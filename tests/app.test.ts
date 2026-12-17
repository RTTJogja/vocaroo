import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

test("resumable upload, validation, isolation, sharing, restart and hard deletion", async (t) => {
  const data = mkdtempSync(join(tmpdir(), "audio-test-"));
  const origin = "http://127.0.0.1:39392";
  async function start() {
    const child = spawn(process.execPath, ["server/index.ts"], {
      stdio: "inherit",
      env: { ...process.env, DATA_DIR: data, PORT: "39392" },
    });
    t.after(async () => {
      if (child.exitCode === null && !child.killed) {
        child.kill();
        await once(child, "exit");
      }
    });
    for (let i = 0; i < 100; i++) {
      if (await fetch(origin + "/health").catch(() => false)) return child;
      await delay(100);
    }
    throw Error("Service startup failed");
  }
  const server = await start();
  function call(
    path: string,
    method = "GET",
    body?: any,
    user = "alice",
    headers = {},
  ) {
    const binary = Buffer.isBuffer(body);
    return fetch(origin + "/api/" + path, {
      method,
      headers: {
        "tailscale-user-login": user,
        "x-vocaroo": "1",
        ...(body
          ? {
              "content-type": binary
                ? "application/octet-stream"
                : "application/json",
            }
          : {}),
        ...headers,
      },
      body: binary ? body : JSON.stringify(body),
    });
  }
  assert.equal((await fetch(origin + "/api/clips")).status, 403);
  const audio = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=duration=2",
    "-f",
    "wav",
    "pipe:1",
  ]);
  const { id } = await (
    await call("clips", "POST", {
      kind: "upload",
      title: "A",
      filename: "A.wav",
      total: audio.length,
    })
  ).json();
  const path = "clips/" + id;
  function chunk(
    b: Buffer,
    offset: number,
    hash = createHash("sha256").update(b).digest("hex"),
  ) {
    return call(path + "/chunk", "PUT", b, "alice", {
      "x-offset": String(offset),
      "x-sha256": hash,
    });
  }
  assert.equal((await chunk(audio, 0, "wrong")).status, 400);
  assert.equal((await chunk(audio.subarray(0, 9999), 0)).status, 200);
  assert.equal((await chunk(audio, 0)).status, 409);
  assert.equal(
    (await call(path + "/finish", "POST", { bytes: 9999 })).status,
    409,
  );
  server.kill();
  await once(server, "exit");
  await start();
  assert.equal((await (await call(path)).json()).bytes, 9999);
  assert.equal((await chunk(audio.subarray(9999), 9999)).status, 200);
  assert.equal(
    (await call(path + "/finish", "POST", { bytes: audio.length })).status,
    200,
  );
  for (let i = 0; i < 100; i++) {
    if ((await (await call(path)).json()).state === "ready") break;
    await delay(100);
  }
  const snapshot = join(tmpdir(), "vocaroo-backup-" + id);
  const restored = snapshot + "-restore";
  t.after(() => {
    for (const path of [snapshot, restored])
      rmSync(path, { recursive: true, force: true });
  });
  for (const args of [
    ["backup", data, snapshot],
    ["restore", snapshot, restored],
    ["verify", restored],
  ])
    execFileSync(process.execPath, ["scripts/library.ts", ...args]);
  const restoredDb = new DatabaseSync(join(restored, "library.sqlite"));
  assert.equal(restoredDb.prepare("SELECT id FROM clips").get()?.id, id);
  restoredDb.close();
  const original = await call(path + "/audio?download=original");
  assert.equal(original.status, 200);
  assert.ok(audio.equals(Buffer.from(await original.arrayBuffer())));
  assert.equal(
    (await call(path + "/audio", "GET", undefined, "bob")).status,
    404,
  );
  assert.equal(
    (await call(path, "PATCH", { favorite: true }, "bob")).status,
    404,
  );
  assert.equal(
    (await (await call("clips", "GET", undefined, "bob")).json()).count,
    0,
  );
  const { share } = await (
    await call(path, "PATCH", { notes: "private", share: true, favorite: true })
  ).json();
  assert.ok(share);
  assert.equal(
    (await (await call("clips?tab=favorites&search=private")).json()).count,
    1,
  );
  const shared = "shared/" + share;
  const meta = await (await call(shared, "GET", undefined, "bob")).json();
  assert.equal(meta.notes, undefined);
  const part = await call(shared + "/audio", "GET", undefined, "bob", {
    Range: "bytes=0-99",
  });
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  await call(path, "PATCH", { share: false, archived: true });
  assert.equal((await call(shared + "/audio")).status, 404);
  assert.equal((await (await call("clips")).json()).count, 0);
  assert.equal((await call(path, "DELETE")).status, 400);
  assert.equal(
    (await call(path, "DELETE", undefined, "alice", { "x-confirm-delete": id }))
      .status,
    200,
  );
  assert.equal((await call(path)).status, 404);
  t.after(() => rmSync(data, { recursive: true, force: true }));
});
