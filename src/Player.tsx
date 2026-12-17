import { useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import { Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { api, base, time, type Clip } from "./api";

export function Player({
  clip,
  url,
  auto = false,
  remember,
}: {
  clip: Clip;
  url: string;
  auto?: boolean;
  remember?: (t: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null),
    wave = useRef<WaveSurfer | null>(null);
  const [playing, set] = useState(false),
    [pos, position] = useState(clip.position || 0),
    [error, fail] = useState("");
  useEffect(() => {
    const ws = WaveSurfer.create({
      container: el.current!,
      height: 52,
      waveColor: "#97bfb2",
      progressColor: "#098563",
      cursorColor: "#098563",
      barWidth: 3,
      barGap: 2,
      barRadius: 2,
      barMinHeight: 3,
      url,
      peaks: [clip.peaks.map((n) => n / 100)],
      duration: clip.duration,
    });
    wave.current = ws;
    let last = Date.now();
    const save = () => {
      if (!remember) return;
      const t =
        ws.getCurrentTime() >= clip.duration - 0.5 ? 0 : ws.getCurrentTime();
      remember(t);
      last = Date.now();
      void api(base(clip.id), "PATCH", { position: t }).catch(() =>
        fail("Could not save position"),
      );
    };
    ws.on("ready", () => {
      if (clip.position) ws.setTime(clip.position);
      if (auto) void ws.play().catch(() => {});
    });
    ws.on("play", () => set(true));
    ws.on("pause", () => {
      set(false);
      save();
    });
    ws.on("timeupdate", (t) => {
      position(t);
      if (Date.now() - last > 5000 && ws.isPlaying()) save();
    });
    ws.on("error", () =>
      fail("Playback unavailable. Please check your connection."),
    );
    return () => {
      if (ws.isPlaying()) save();
      ws.destroy();
    };
  }, [url]);
  return (
    <div className="player">
      <div ref={el} />
      <div className="transport">
        <button
          aria-label="Back 10 seconds"
          title="Back 10 seconds"
          onClick={() => wave.current?.skip(-10)}
        >
          <RotateCcw />
        </button>
        <button
          aria-label={playing ? "Pause playback" : "Play recording"}
          className="play"
          onClick={() =>
            wave.current?.playPause().catch(() => fail("Playback unavailable"))
          }
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <button
          aria-label="Forward 10 seconds"
          title="Forward 10 seconds"
          onClick={() => wave.current?.skip(10)}
        >
          <RotateCw />
        </button>
        <small>
          {time(pos)} / {time(clip.duration)}
        </small>
        <select
          aria-label="Playback speed"
          defaultValue="1"
          onChange={(e) =>
            wave.current?.setPlaybackRate(Number(e.target.value))
          }
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((x) => (
            <option key={x} value={x}>
              {x}×
            </option>
          ))}
        </select>
      </div>
      {error && <small>{error}</small>}
    </div>
  );
}
