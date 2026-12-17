// Run with the app stopped. Always copy into a fresh directory.
import { DatabaseSync, backup } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, mkdir, rename, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

const [mode, input, output] = process.argv.slice(2);
if (
  !["backup", "restore", "verify"].includes(mode) ||
  !input ||
  (!output && mode !== "verify")
)
  throw Error(
    "Usage: node scripts/library.ts verify SOURCE | backup SOURCE NEW_DIR | restore SOURCE NEW_DIR",
  );
const src = resolve(input);
const dest = output ? resolve(output) : "";
const staging = dest + ".partial";
if (dest && (existsSync(dest) || dest.startsWith(src + "/")))
  throw Error("Use a fresh destination outside the source");
const db = new DatabaseSync(join(src, "library.sqlite"), { readOnly: true });
if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
  throw Error("Library database failed integrity check");
if (dest) {
  await mkdir(staging, { mode: 0o700 });
  await backup(db, join(staging, "library.sqlite"));
}
const hash = async (path: string) => {
  const sha = createHash("sha256");
  for await (const buf of createReadStream(path)) sha.update(buf);
  return sha.digest("hex");
};
let count = 0;
for (const row of db.prepare("SELECT * FROM clips").iterate()) {
  const id = String(row.id);
  if (!/^[a-zA-Z0-9_-]{24}$/.test(id)) throw Error("Unexpected file ID");
  if (row.state === "pending" && !existsSync(join(src, id))) continue;
  for (const name of [
    id,
    ...(row.state === "ready" && !row.originalMp3 ? [id + ".mp3"] : []),
  ]) {
    const path = join(src, name);
    const checksum = await hash(path);
    if (name === id && row.hash && row.hash !== checksum)
      throw Error("Original mismatch " + id);
    if (
      name === id &&
      row.state === "ready" &&
      (await stat(path)).size !== row.total
    )
      throw Error("Size mismatch " + id);
    if (dest) {
      const copy = join(staging, name);
      await copyFile(path, copy);
      if ((await hash(copy)) !== checksum) throw Error("Copy mismatch " + name);
    }
    count++;
  }
}
db.close();
if (dest) await rename(staging, dest);
console.log("Verified", count, "audio files");
