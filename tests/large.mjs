import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
const dir = mkdtempSync(tmpdir() + "/vocaroo-large-");
const child = spawn(process.execPath, ["server/index.ts"], {
  env: { ...process.env, DATA_DIR: dir, PORT: "39393" },
  stdio: "inherit",
});
const root = "http://127.0.0.1:39393/api/clips";
async function api(path = "", body, headers = {}) {
  const binary = Buffer.isBuffer(body);
  const res = await fetch(root + path, {
    method: binary ? "PUT" : body ? "POST" : "GET",
    headers: {
      "tailscale-user-login": "test",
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
  assert.ok(res.ok, String(res.status));
  return res.json();
}
try {
  await wait(1200);
  // 96 kHz stereo silence, just over 2 GiB
  const total = 2 ** 31 + 44,
    block = Buffer.alloc(4 * 1024 * 1024),
    header = Buffer.from(
      "524946460000000057415645666d742010000000010002000077010000dc0500040010006461746100000000",
      "hex",
    );
  header.writeUInt32LE(total - 8, 4);
  header.writeUInt32LE(total - 44, 40);
  const { id } = await api("", {
    kind: "upload",
    title: "Long audio",
    filename: "long.wav",
    total,
  });
  let offset = 0;
  for (let i = 0; i <= 512; i++) {
    const b = i ? block : header;
    const { bytes } = await api("/" + id + "/chunk", b, {
      "x-offset": String(offset),
      "x-sha256": createHash("sha256").update(b).digest("hex"),
    });
    offset = bytes;
  }
  assert.equal(offset, total);
  console.log("Accepted", offset, "bytes");
  await api("/" + id + "/finish", { bytes: offset });
  for (;;) {
    await wait(1000);
    const clip = await api("/" + id);
    if (clip.state === "processing") continue;
    assert.equal(clip.state, "ready");
    assert.ok(clip.duration > 3600);
    console.log("Ready, seconds", clip.duration);
    break;
  }
} finally {
  child.kill();
  await once(child, "exit");
  rmSync(dir, { recursive: true, force: true });
}
