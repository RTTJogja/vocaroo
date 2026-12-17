import { useEffect, useRef, useState } from "react";
import {
  Mic,
  Pause,
  Play,
  Square,
  Upload,
  SlidersHorizontal,
} from "lucide-react";
import AudioRecorder from "simple-audio-recorder";
import { api, base, buffer, bytes, finish, flush, root, time } from "./api";
AudioRecorder.preload("/mp3worker.js");

export function Recorder({
  change,
  notice,
  active,
  files,
  progress,
}: {
  change: (id?: string) => void;
  notice: (s: string) => void;
  active: (id: string) => void;
  files: (items: File[]) => void;
  progress: string;
}) {
  const [mode, set] = useState("idle"),
    [clock, tick] = useState(0),
    [status, say] = useState("");
  const [devices, list] = useState<MediaDeviceInfo[]>([]),
    [mic, choose] = useState(""),
    [clean, toggle] = useState(true);
  const [levels, level] = useState<number[]>([]),
    [options, show] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const session = useRef<{ rec: AudioRecorder; stop: () => void } | null>(null);
  const idle = mode === "idle",
    paused = mode === "paused";
  useEffect(() => {
    if (idle) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [idle]);
  async function scan() {
    list(
      (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === "audioinput",
      ),
    );
  }
  async function start() {
    set("starting");
    tick(0);
    say("Allow microphone access");
    show(false);
    const rec = new AudioRecorder({
      streaming: true,
      streamBufferSize: 24000,
      encoderBitRate: 128,
      constraints: {
        noiseSuppression: clean,
        autoGainControl: clean,
        echoCancellation: clean,
        channelCount: 1,
        ...(mic ? { deviceId: { exact: mic } } : {}),
      },
    });
    let id = "",
      sent = 0,
      length = 0,
      writing = Promise.resolve(),
      transfer: Promise<void> | undefined,
      failed = false;
    function sync() {
      if (transfer || !length) return transfer;
      transfer = flush(id, (n) => {
        sent = n;
        say(bytes(n) + " saved to server");
      })
        .then((n) => {
          sent = n;
        })
        .catch(() => say("Waiting for connection · buffered on device"))
        .finally(() => {
          transfer = undefined;
        });
      return transfer;
    }
    try {
      if (!navigator.mediaDevices)
        throw Error("Use HTTPS and allow microphone access.");
      const title = "Recording " + new Date().toLocaleString();
      id = (
        await api(root, "POST", {
          kind: "record",
          title,
          filename: "recording.mp3",
        })
      ).id;
      active(id);
      rec.ondataavailable = (data) => {
        const blob = new Blob([data]),
          offset = length;
        length += blob.size;
        writing = writing
          .then(async () => {
            await buffer(id, offset, blob);
            void sync();
          })
          .catch(() => {
            failed = true;
            notice(
              "Local buffer full. Recover the saved portion from your library.",
            );
            session.current?.stop();
          });
      };
      await rec.start();
      set("recording");
      say("Listening…");
      const analyser = rec.audioContext.createAnalyser();
      analyser.fftSize = 128;
      rec.sourceNode.connect(analyser);
      const signal = new Uint8Array(analyser.frequencyBinCount);
      const timer = setInterval(() => {
        tick(rec.time / 1000);
        analyser.getByteFrequencyData(signal);
        level(Array.from(signal, (x) => x / 255));
      }, 100);
      const retry = setInterval(() => {
        if (sent < length) void sync();
      }, 4000);
      async function stop() {
        if (!session.current) return;
        session.current = null;
        set("saving");
        say("Saving…");
        clearInterval(timer);
        clearInterval(retry);
        try {
          await rec.stop();
          await writing;
          await transfer;
          if (!failed && length > 0) {
            await sync();
            if (sent === length) {
              await finish(id, length);
              change(id);
              return;
            }
          }
          notice("Open the unfinished recording below to recover saved audio.");
        } catch (e) {
          notice(String(e));
        } finally {
          set("idle");
          active("");
          change();
        }
      }
      session.current = { rec, stop };
      rec.stream.getAudioTracks()[0].onended = stop;
    } catch (e) {
      if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
      if (id)
        await api(base(id), "DELETE", undefined, {
          "X-Confirm-Delete": id,
        }).catch(() => {});
      notice("Cannot start recording. " + String(e));
      set("idle");
      active("");
    }
  }
  const bars = (reverse: boolean) => (
    <div className={"bars " + (reverse ? "reverse" : "")} aria-hidden="true">
      {Array.from({ length: 58 }, (_, i) => {
        const h = idle
          ? Math.abs(Math.cos(i * 0.42) * Math.sin(i * 1.93)) * (1 - i / 64)
          : paused
            ? 0
            : levels[i] || 0;
        return (
          <i
            key={i}
            style={{ height: 4 + 60 * h, opacity: idle ? 1 - i / 65 : 1 }}
          />
        );
      })}
    </div>
  );
  return (
    <section
      className="studio"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (idle) files(Array.from(e.dataTransfer.files));
      }}
    >
      {idle && (
        <button
          title="Microphone settings"
          className="options"
          onClick={() => {
            show(!options);
            void scan().catch(() => notice("Microphone unavailable"));
          }}
        >
          <SlidersHorizontal size={18} />
        </button>
      )}
      {options && (
        <div className="popover">
          <label>
            Microphone
            <select value={mic} onChange={(e) => choose(e.target.value)}>
              <option value="">System default</option>
              {devices
                .filter((d) => d.deviceId)
                .map((d, i) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || "Microphone " + (i + 1)}
                  </option>
                ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={clean}
              onChange={() => toggle(!clean)}
            />{" "}
            Noise reduction & auto gain
          </label>
        </div>
      )}
      <div className="controls">
        {bars(true)}
        <button
          className={"record " + mode}
          aria-label={idle ? "Start recording" : "Stop recording"}
          disabled={["saving", "starting"].includes(mode)}
          onClick={() => (idle ? start() : session.current?.stop())}
        >
          {idle ? (
            <Mic size={40} strokeWidth={2.2} />
          ) : (
            <Square fill="currentColor" size={28} />
          )}
        </button>
        {bars(false)}
      </div>
      {idle ? (
        <>
          <h2>Tap to record</h2>
          <button className="upload" onClick={() => input.current?.click()}>
            <Upload size={16} /> Upload audio
          </button>
          <input
            hidden
            ref={input}
            type="file"
            multiple
            accept="audio/*,.webm,.m4a,.opus"
            onChange={(e) => {
              files(Array.from(e.target.files || []));
              e.target.value = "";
            }}
          />
        </>
      ) : (
        <>
          <div className="line">
            <strong>{time(clock)}</strong>
            {session.current && (
              <button
                className="pill"
                onClick={() => {
                  const rec = session.current!.rec;
                  if (paused) rec.resume();
                  else rec.pause();
                  set(paused ? "recording" : "paused");
                }}
              >
                {paused ? (
                  <>
                    <Play /> Resume
                  </>
                ) : (
                  <>
                    <Pause /> Pause
                  </>
                )}
              </button>
            )}
          </div>
          <small>{status}</small>
        </>
      )}
      {progress && <small role="status">{progress}</small>}
    </section>
  );
}
