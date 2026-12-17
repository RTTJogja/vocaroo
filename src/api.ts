import { openDB } from "idb";
export type Clip = {
  id: string;
  created: number;
  kind: string;
  title: string;
  filename: string;
  bytes: number;
  total: number;
  state: string;
  duration: number;
  peaks: number[];
  notes: string;
  tags: string;
  favorite: number;
  archived: number;
  position: number;
  share: string | null;
};
export type Profile = {
  user: string;
  alias: string;
  free: number;
  capacity: number;
};
export const root = "/api/clips";
export const base = (id: string) => root + "/" + id;
export async function api<T = Clip>(
  url: string,
  method = "GET",
  body?: any,
  headers: Record<string, string> = {},
): Promise<T> {
  const binary = body instanceof Blob;
  const r = await fetch(url, {
    method,
    headers: {
      "X-Vocaroo": "1",
      ...(body !== undefined
        ? {
            "Content-Type": binary
              ? "application/octet-stream"
              : "application/json",
          }
        : {}),
      ...headers,
    },
    body: binary ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error || "Request failed");
  return data;
}
export const time = (s: number) => {
  const t = Math.floor(s || 0);
  return [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60]
    .slice(t >= 3600 ? 0 : 1)
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
};
export function bytes(n: number) {
  const i = Math.min(4, Math.floor(Math.log(Math.max(n, 1)) / Math.log(1024)));
  return (
    (n / 1024 ** i).toFixed(i ? 1 : 0) + " " + ["B", "KB", "MB", "GB", "TB"][i]
  );
}
async function sha(data: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export async function append(id: string, offset: number, data: Blob) {
  return (
    await api<{ bytes: number }>(base(id) + "/chunk", "PUT", data, {
      "X-Offset": String(offset),
      "X-Sha256": await sha(data),
    })
  ).bytes;
}
export const finish = (id: string, length: number) =>
  api(base(id) + "/finish", "POST", { bytes: length });
const queue = openDB("vocaroo", 1, {
  upgrade(db) {
    db.createObjectStore("chunks");
  },
});
export async function buffer(id: string, offset: number, data: Blob) {
  await (await queue).put("chunks", data, [id, offset]);
}
export async function clearBuffer(id: string) {
  await (
    await queue
  ).delete("chunks", IDBKeyRange.bound([id, 0], [id, Infinity]));
}
// On retry, discard acknowledged chunks even if their original response was lost.
export async function flush(id: string, notify: (n: number) => void) {
  const db = await queue;
  let offset = (await api(base(id))).bytes;
  const range = IDBKeyRange.bound([id, 0], [id, Infinity]);
  for (;;) {
    const key = (await db.getKey("chunks", range)) as
      [string, number] | undefined;
    if (!key) return offset;
    const blob = (await db.get("chunks", key)) as Blob;
    if (!blob) continue;
    if (key[1] > offset) throw Error("Missing audio data. Retry recovery.");
    if (offset < key[1] + blob.size)
      offset = await append(id, offset, blob.slice(offset - key[1]));
    await db.delete("chunks", key);
    notify(offset);
  }
}
export async function upload(
  file: File,
  resume: Clip | undefined,
  report: (msg: string) => void,
) {
  const c =
    resume ||
    (await api<Clip>(root, "POST", {
      kind: "upload",
      title: file.name.replace(/\.[^.]+$/, ""),
      filename: file.name,
      total: file.size,
    }));
  if (resume && (file.size !== c.total || file.name !== c.filename))
    throw Error("Choose the original file to resume.");
  let n = c.bytes || 0;
  const start = performance.now(),
    initial = n;
  while (n < file.size) {
    const chunk = file.slice(n, n + 4 * 1024 * 1024);
    n = await append(c.id, n, chunk);
    const speed = ((n - initial) * 1000) / (performance.now() - start);
    report(
      Math.floor((n / file.size) * 100) +
        "% · " +
        bytes(speed) +
        "/s · " +
        time((file.size - n) / speed) +
        " left",
    );
  }
  await finish(c.id, n);
}
