import Fastify, { type FastifyRequest } from "fastify";
import staticFiles from "@fastify/static";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  statSync,
  statfsSync,
  rmSync,
  renameSync,
  createReadStream,
  existsSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:http";
import { processAudio } from "./media.ts";

const dir = resolve(process.env.DATA_DIR || "data");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(dir, "library.sqlite"));
db.exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS clips (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, created INTEGER NOT NULL, kind TEXT NOT NULL,
 title TEXT NOT NULL, filename TEXT NOT NULL, total INTEGER, state TEXT DEFAULT 'pending',
 duration REAL, peaks TEXT, hash TEXT, originalMp3 INTEGER, notes TEXT DEFAULT '', tags TEXT DEFAULT '',
 favorite INTEGER DEFAULT 0, archived INTEGER DEFAULT 0, position REAL DEFAULT 0, share TEXT UNIQUE
 );
 CREATE INDEX IF NOT EXISTS library ON clips(owner,created DESC);
`);
type Clip = {
  id: string;
  owner: string;
  created: number;
  kind: string;
  title: string;
  filename: string;
  total: number | null;
  state: string;
  duration: number;
  peaks: string;
  hash: string;
  originalMp3: number;
  notes: string;
  tags: string;
  favorite: number;
  archived: number;
  position: number;
  share: string | null;
};
const pathFor = (id: string) => join(dir, id);
const size = (id: string) =>
  existsSync(pathFor(id)) ? statSync(pathFor(id)).size : 0;
const uid = () => randomBytes(18).toString("base64url");
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const user = (r: FastifyRequest) =>
  String(r.headers["tailscale-user-login"] || "");
const owned = (r: FastifyRequest) => {
  const row = db
    .prepare("SELECT * FROM clips WHERE id=? AND owner=?")
    .get((r.params as any).id, user(r)) as Clip | undefined;
  return row || fail(404, "Recording not found");
};
function shared(r: FastifyRequest) {
  return (
    (db
      .prepare("SELECT * FROM clips WHERE share=? AND state='ready'")
      .get((r.params as any).token) as Clip | undefined) ||
    fail(404, "Link unavailable")
  );
}
function view(c: Clip, publicView = false) {
  const { owner, hash, originalMp3, ...rest } = c;
  const { title, duration, created, peaks } = rest;
  return {
    ...(publicView ? { title, duration, created } : rest),
    bytes: size(c.id),
    peaks: JSON.parse(peaks || "[]"),
  };
}
function field(v: unknown, limit: number) {
  if (typeof v !== "string" || v.length > limit)
    return fail(400, "Invalid text");
  return v.trim();
}
const busy = new Set<string>();
let working = false;
async function processQueue() {
  if (working) return;
  working = true;
  try {
    for (;;) {
      const item = db
        .prepare(
          "SELECT id FROM clips WHERE state='processing' ORDER BY created LIMIT 1",
        )
        .get() as { id: string } | undefined;
      if (!item) break;
      const { id } = item,
        path = pathFor(id);
      try {
        const audio = await processAudio(path);
        if (!audio.mp3) renameSync(path + ".tmp.mp3", path + ".mp3");
        db.prepare(
          "UPDATE clips SET state='ready',duration=?,peaks=?,hash=?,originalMp3=? WHERE id=?",
        ).run(audio.duration, audio.peaks, audio.hash, +audio.mp3, id);
      } catch (e) {
        rmSync(path + ".tmp.mp3", { force: true });
        console.error("Processing failed", id, e);
        db.prepare("UPDATE clips SET state='failed' WHERE id=?").run(id);
      }
    }
  } finally {
    working = false;
  }
}
void processQueue();

const app = Fastify({ bodyLimit: 5 * 1024 * 1024 });
app.addContentTypeParser(
  "application/octet-stream",
  { parseAs: "buffer" },
  (_r, b, done) => done(null, b),
);
app.setErrorHandler((error: any, _req, res) => {
  if (!error.statusCode || error.statusCode >= 500) console.error(error);
  res.code(error.code === "ENOSPC" ? 507 : error.statusCode || 500).send({
    error: error.statusCode
      ? error.message
      : "Storage or server error. Your transfer can be retried.",
  });
});
app.addHook("onRequest", async (r, res) => {
  res.headers({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "private, no-store",
    "Content-Security-Policy":
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; worker-src 'self' blob:; script-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  });
  if (
    ["/health", "/sw.js", "/manifest.webmanifest", "/icon.svg"].includes(r.url)
  )
    return;
  if (!user(r)) fail(403, "Connect from a signed-in Tailscale user device.");
  if (!["GET", "HEAD"].includes(r.method) && r.headers["x-vocaroo"] !== "1")
    fail(403, "Invalid request");
});
app.get("/health", async () => ({ ok: db.prepare("SELECT 1").get() != null }));
app.get("/api/me", async (r) => {
  const s = statfsSync(dir);
  // virtiofs reports a preferred I/O size much larger than its allocation unit.
  const unit = (s as typeof s & { frsize?: number }).frsize || s.bsize;
  return {
    user: user(r),
    free: s.bavail * unit,
    capacity: s.blocks * unit,
    alias: process.env.CANONICAL_HOST ? "http://vocaroo" : "",
  };
});
app.get("/api/clips", async (r) => {
  const q = r.query as Record<string, string>;
  const sorts: Record<string, string> = {
    oldest: "created ASC",
    title: "title COLLATE NOCASE",
    duration: "duration DESC",
    size: "total DESC",
  };
  const sort = Object.hasOwn(sorts, q.sort) ? sorts[q.sort] : "created DESC";
  const filter =
    q.tab === "archive"
      ? "archived=1"
      : q.tab === "shared"
        ? "share IS NOT NULL"
        : q.tab === "favorites"
          ? "favorite=1 AND archived=0"
          : "archived=0";
  const offset = Math.max(0, parseInt(q.offset) || 0);
  const rows = db
    .prepare(
      `SELECT *, COUNT(*) OVER() as matches FROM clips WHERE owner=? AND ${filter}
 AND instr(lower(title||' '||tags||' '||notes),lower(?))>0 ORDER BY ${sort},id LIMIT 30 OFFSET ?`,
    )
    .all(user(r), q.search || "", offset);
  return {
    count: rows[0]?.matches || 0,
    items: rows.map((c) => view(c as Clip)),
  };
});
app.post("/api/clips", async (r) => {
  const { kind, title, filename, total } = (r.body || {}) as any;
  if (
    !["record", "upload"].includes(kind) ||
    (kind === "upload" && (!Number.isSafeInteger(total) || total <= 0))
  )
    fail(400, "Invalid recording");
  const id = uid();
  db.prepare(
    "INSERT INTO clips(id,owner,created,kind,title,filename,total) VALUES(?,?,?,?,?,?,?)",
  ).run(
    id,
    user(r),
    Date.now(),
    kind,
    field(title, 300) || "Untitled",
    field(filename, 300),
    kind === "upload" ? total : null,
  );
  return { id };
});
app.get("/api/clips/:id", async (r) => view(owned(r)));
app.get("/api/shared/:token", async (r) => view(shared(r), true));
app.put("/api/clips/:id/chunk", async (r) => {
  const c = owned(r),
    b = r.body as Buffer;
  const offset = Number(r.headers["x-offset"]);
  if (c.state !== "pending" || busy.has(c.id) || offset !== size(c.id))
    fail(409, "Recheck the upload offset");
  if (
    !Buffer.isBuffer(b) ||
    !b.length ||
    (c.total && offset + b.length > c.total) ||
    createHash("sha256").update(b).digest("hex") !== r.headers["x-sha256"]
  )
    fail(400, "Invalid chunk");
  busy.add(c.id);
  try {
    const file = await open(pathFor(c.id), "a", 0o600);
    try {
      await file.writeFile(b);
      await file.sync();
    } catch (e) {
      await file.truncate(offset);
      throw e;
    } finally {
      await file.close();
    }
    return { bytes: offset + b.length };
  } finally {
    busy.delete(c.id);
  }
});
app.post("/api/clips/:id/finish", async (r) => {
  const c = owned(r),
    bytes = size(c.id);
  if (
    !["pending", "failed"].includes(c.state) ||
    busy.has(c.id) ||
    !bytes ||
    (c.total && c.total !== bytes) ||
    bytes !== (r.body as any)?.bytes
  )
    fail(409, "Incomplete recording");
  db.prepare("UPDATE clips SET state='processing',total=? WHERE id=?").run(
    bytes,
    c.id,
  );
  void processQueue();
  return { ok: true };
});
app.patch("/api/clips/:id", async (r) => {
  const c = owned(r);
  const data = (r.body || {}) as any;
  const position = data.position ?? c.position;
  if (!Number.isFinite(position) || position < 0) fail(400, "Invalid position");
  const share =
    data.share === true && c.state === "ready"
      ? c.share || uid()
      : data.share === false
        ? null
        : c.share;
  db.prepare(
    "UPDATE clips SET title=?, notes=?, tags=?, favorite=?, archived=?, position=?, share=? WHERE id=?",
  ).run(
    field(data.title ?? c.title, 300) || c.title,
    field(data.notes ?? c.notes, 20000),
    field(data.tags ?? c.tags, 1000),
    +!!(data.favorite ?? c.favorite),
    +!!(data.archived ?? c.archived),
    position,
    share,
    c.id,
  );
  return view(owned(r));
});
app.delete("/api/clips/:id", async (r) => {
  const c = owned(r);
  if (c.state === "processing" || busy.has(c.id)) fail(409, "Still processing");
  if (r.headers["x-confirm-delete"] !== c.id)
    fail(400, "Confirm permanent deletion");
  rmSync(pathFor(c.id) + ".mp3", { force: true });
  rmSync(pathFor(c.id), { force: true });
  db.prepare("DELETE FROM clips WHERE id=?").run(c.id);
  return { ok: true };
});
for (const route of ["/api/clips/:id/audio", "/api/shared/:token/audio"]) {
  app.get(route, async (r, res) => {
    const isShared = route.includes("shared");
    const c = isShared ? shared(r) : owned(r);
    const download = (r.query as any).download;
    const original = !isShared && download === "original";
    if (c.state !== "ready" && !original) fail(404, "Audio unavailable");
    const path = pathFor(c.id) + (original || c.originalMp3 ? "" : ".mp3");
    const length = statSync(path).size;
    res
      .type(original ? "application/octet-stream" : "audio/mpeg")
      .header("Accept-Ranges", "bytes");
    if (download) {
      const name = (original ? c.filename : c.title + ".mp3").replace(
        /[\/\\\x00-\x1f]/g,
        "_",
      );
      res.header(
        "Content-Disposition",
        "attachment; filename*=UTF-8''" +
          encodeURIComponent(name).replace(/'/g, "%27"),
      );
    }
    let start = 0,
      end = length - 1;
    if (r.headers.range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(r.headers.range);
      if (m) {
        start = m[1] ? Number(m[1]) : Math.max(0, length - Number(m[2]));
        if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
      }
      if (!m || start > end)
        return res
          .code(416)
          .header("Content-Range", "bytes */" + length)
          .send();
      res.code(206).header("Content-Range", `bytes ${start}-${end}/${length}`);
    }
    res.header("Content-Length", end - start + 1);
    return res.send(createReadStream(path, { start, end }));
  });
}
await app.register(staticFiles, { root: resolve("dist"), wildcard: false });
app.setNotFoundHandler((req, res) =>
  req.method === "GET" && !req.url.startsWith("/api/")
    ? res.sendFile("index.html")
    : res.code(404).send({ error: "Not found" }),
);
const host = process.env.CANONICAL_HOST;
if (host) {
  if (!/^vocaroo\.[\w-]+\.ts\.net$/.test(host))
    throw Error("Check CANONICAL_HOST");
  createServer((req, res) => {
    const path = (req.url || "/").replace(/^\/+/, "/");
    res
      .writeHead(308, {
        Location: "https://" + host + path,
        "Cache-Control": "no-store",
      })
      .end();
  }).listen(3001, "127.0.0.1");
}
await app.listen({ port: Number(process.env.PORT || 3000), host: "127.0.0.1" });
