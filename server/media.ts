import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";

export async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Only demux audio containers from local files. Do not follow network playlists.
const formats = [
  "-v",
  "error",
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mp3,wav,flac,aac,mov,matroska,webm,ogg",
];
function run(tool: string, args: string[], data: (chunk: Buffer) => void) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(tool, args, { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", data);
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error("Invalid or unsupported audio")),
    );
  });
}
export async function processAudio(path: string) {
  let meta = "";
  await run(
    "ffprobe",
    [
      ...formats,
      "-show_entries",
      "format=format_name:stream=codec_type,codec_name",
      "-of",
      "json",
      path,
    ],
    (b) => (meta += b),
  );
  const info = JSON.parse(meta);
  if (!info.streams.some((s: any) => s.codec_type === "audio"))
    throw Error("No audio track");
  const mp3 = info.format.format_name === "mp3";
  // Downsample into a bounded peak envelope while decoding for an accurate duration.
  let count = 0,
    step = 100,
    peak = 0;
  let peaks: number[] = [];
  const output = mp3
    ? []
    : [
        "-map",
        "0:a:0",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-map_metadata",
        "-1",
        path + ".tmp.mp3",
      ];
  await run(
    "ffmpeg",
    [
      ...formats,
      "-nostdin",
      "-y",
      "-i",
      path,
      ...output,
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-ar",
      "4000",
      "-f",
      "u8",
      "pipe:1",
    ],
    (b) => {
      for (const sample of b) {
        peak = Math.max(peak, Math.abs(sample - 128));
        if (++count % step === 0) {
          peaks.push(peak);
          peak = 0;
          if (peaks.length === 2048) {
            peaks = peaks
              .filter((_, i) => !(i % 2))
              .map((p, i) => Math.max(p, peaks[i * 2 + 1]));
            step *= 2;
          }
        }
      }
    },
  );
  if (!count) throw Error("Empty recording");
  if (count % step) peaks.push(peak);
  const max = Math.max(1, ...peaks);
  return {
    mp3,
    duration: count / 4000,
    peaks: JSON.stringify(peaks.map((n) => Math.round((100 * n) / max))),
    hash: await digest(path),
  };
}
