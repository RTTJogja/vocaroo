import { useState, useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Star,
  Search,
  Archive,
  Link2,
  Copy,
  Sun,
  Moon,
  Settings,
  X,
  Download,
  Play,
  Ellipsis,
  Trash2,
  AudioLines,
  ArrowDownWideNarrow,
  ChevronDown,
  Unlink,
  FileAudio,
  Inbox,
} from "lucide-react";
import QRCode from "qrcode";
import {
  api,
  base,
  bytes,
  time,
  clearBuffer,
  flush,
  finish,
  upload,
  root,
  type Clip,
  type Profile,
} from "./api";
import { Recorder } from "./Recorder";
import { Player } from "./Player";
import "./style.css";
const tabs = ["all", "favorites", "shared", "archive"];
const date = (n: number) =>
  new Date(n).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
function Dialog({
  close,
  children,
}: {
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialog">
        <button className="close" aria-label="Close" onClick={close}>
          <X />
        </button>
        {children}
      </div>
    </dialog>
  );
}
function Share({ link, revoke }: { link: string; revoke: () => void }) {
  const [qr, set] = useState(""),
    [copied, copy] = useState(false);
  useEffect(() => {
    QRCode.toDataURL(link, { width: 160, margin: 2 }).then(set);
  }, [link]);
  return (
    <>
      <div className="line">
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
        <button
          className="pill"
          onClick={() =>
            navigator.clipboard
              .writeText(link)
              .then(() => copy(true))
              .catch(() => alert("Select and copy the link manually."))
          }
        >
          <Copy />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="line">
        <img alt="Sharing QR code" width="130" src={qr || undefined} />
        <div>
          <p>
            Anyone with this link and access to Vocaroo on Tailscale can listen.
          </p>
          <button className="danger" onClick={revoke}>
            <Unlink /> Revoke link
          </button>
        </div>
      </div>
    </>
  );
}
function Shared() {
  const url = "/api/shared/" + location.pathname.split("/")[2];
  const [clip, set] = useState<Clip>(),
    [error, fail] = useState("");
  useEffect(() => {
    api(url)
      .then(set)
      .catch((e) => fail(e.message));
  }, []);
  return (
    <section className="card">
      {clip ? (
        <>
          <small>Shared recording · {date(clip.created)}</small>
          <h1>{clip.title}</h1>
          <Player clip={clip} url={url + "/audio"} />
          <a className="pill" href={url + "/audio?download=mp3"}>
            <Download /> Download MP3
          </a>
        </>
      ) : (
        error || "Opening recording…"
      )}
    </section>
  );
}
function Library({ profile }: { profile: Profile }) {
  const path = () =>
    tabs.includes(location.pathname.slice(1))
      ? location.pathname.slice(1)
      : "all";
  const [tab, select] = useState(path),
    [search, query] = useState(""),
    [sort, order] = useState("recent"),
    [page, go] = useState(0);
  const [items, list] = useState<Clip[]>([]),
    [count, total] = useState(0),
    [loading, load] = useState(true);
  const [revision, refresh] = useState(0),
    [error, notice] = useState(""),
    [playing, play] = useState("");
  const [selected, pick] = useState<Clip>(),
    [deleting, confirm] = useState(false),
    [progress, report] = useState(""),
    [active, record] = useState("");
  const autoEdit = useRef(""),
    container = useRef<HTMLInputElement>(null),
    resume = useRef<Clip | undefined>(undefined);
  const uploading = useRef(false);
  function change(id?: string) {
    if (id) {
      autoEdit.current = id;
      switchTab("all");
      order("recent");
    }
    refresh((n) => n + 1);
  }
  function switchTab(t: string) {
    history.pushState({}, "", t === "all" ? "/" : "/" + t);
    select(t);
    go(0);
    query("");
    play("");
  }
  useEffect(() => {
    const back = () => {
      select(path());
      go(0);
      play("");
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  useEffect(() => {
    let live = true,
      timer: number;
    async function fetchPage() {
      try {
        const data = await api<{ items: Clip[]; count: number }>(
          root +
            "?" +
            new URLSearchParams({
              tab,
              search,
              sort,
              offset: String(page * 30),
            }),
        );
        if (!live) return;
        if (!data.items.length && page) {
          go(page - 1);
          return;
        }
        list(data.items);
        total(data.count);
        load(false);
        const done = data.items.find(
          (c) => c.id === autoEdit.current && c.state === "ready",
        );
        if (done) {
          autoEdit.current = "";
          edit(done);
        }
        if (data.items.some((c) => c.state === "processing"))
          timer = window.setTimeout(fetchPage, 1300);
      } catch (e) {
        if (live) {
          notice(String(e));
          load(false);
        }
      }
    }
    timer = window.setTimeout(fetchPage, search ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [tab, search, sort, page, revision]);
  function edit(c: Clip) {
    play("");
    confirm(false);
    pick(c);
  }
  async function patch(c: Clip, body: object, keep = false) {
    try {
      const updated = await api(base(c.id), "PATCH", body);
      if (keep) pick({ ...c, share: updated.share });
      else pick(undefined);
      change();
    } catch (e) {
      alert(String(e));
    }
  }
  async function remove(c: Clip) {
    try {
      await api(base(c.id), "DELETE", undefined, { "X-Confirm-Delete": c.id });
      pick(undefined);
      change();
      await clearBuffer(c.id);
    } catch (e) {
      alert(String(e));
    }
  }
  async function send(files: File[], pending?: Clip) {
    if (uploading.current) {
      notice("Please wait for the current transfer.");
      return;
    }
    uploading.current = true;
    notice("");
    try {
      for (const file of files) {
        report("Uploading " + file.name);
        await upload(file, pending, (msg) => report(file.name + " · " + msg));
        change();
      }
    } catch (e) {
      notice(
        String(e) + " Re-select the file from its unfinished entry to resume.",
      );
    } finally {
      uploading.current = false;
      report("");
      change();
    }
  }
  async function recover(c: Clip) {
    if (c.kind === "upload" && c.bytes !== c.total) {
      resume.current = c;
      container.current?.click();
      return;
    }
    try {
      const n = await flush(c.id, () => {});
      if (!n)
        throw Error("No audio found. Try recovery on the original device.");
      await finish(c.id, n);
      change(c.id);
    } catch (e) {
      notice(String(e));
    }
  }
  const remember = (id: string) => (t: number) =>
    list((prev) => prev.map((c) => (c.id === id ? { ...c, position: t } : c)));
  const s = selected;
  return (
    <>
      <Recorder
        change={change}
        notice={notice}
        active={(id) => {
          record(id);
          if (id) play("");
        }}
        files={send}
        progress={progress}
      />
      <input
        hidden
        type="file"
        ref={container}
        onChange={(e) => {
          if (e.target.files?.length)
            void send([e.target.files[0]], resume.current);
          e.target.value = "";
        }}
      />
      {profile.free < profile.capacity * 0.15 && (
        <p role="alert">
          Storage is low. {bytes(profile.free)} available. No recordings will be
          removed automatically.
        </p>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => notice("")}>
            <X />
          </button>
        </div>
      )}
      <div className="heading">
        <h1>My recordings</h1>
        <span className="count">{count}</span>
        <label className="search">
          <Search size={17} />
          <input
            type="search"
            aria-label="Search recordings"
            placeholder="Search recordings"
            value={search}
            onChange={(e) => {
              query(e.target.value);
              go(0);
            }}
          />
        </label>
        <label className="sort" title="Sort recordings">
          <ArrowDownWideNarrow />
          <select
            aria-label="Sort recordings"
            value={sort}
            onChange={(e) => {
              order(e.target.value);
              go(0);
            }}
          >
            {["recent", "oldest", "title", "duration", "size"].map((v, i) => (
              <option key={v} value={v}>
                {
                  [
                    "Newest first",
                    "Oldest first",
                    "Title",
                    "Duration",
                    "File size",
                  ][i]
                }
              </option>
            ))}
          </select>
        </label>
      </div>
      <nav>
        {tabs.map((v, i) => (
          <button
            key={v}
            className={tab === v ? "selected" : ""}
            onClick={() => switchTab(v)}
          >
            {[<AudioLines />, <Star />, <Link2 />, <Archive />][i]}
            {["All", "Favorites", "Shared", "Archive"][i]}
          </button>
        ))}
      </nav>
      {loading ? (
        <p>Loading recordings…</p>
      ) : !items.length ? (
        <div className="empty">
          <Inbox size={32} />
          <h3>
            {search
              ? "No matches"
              : tab === "all"
                ? "No recordings yet"
                : "Nothing here yet"}
          </h3>
          <small>
            {search
              ? "Try another title, note or tag."
              : tab === "all"
                ? "Record a message or drop an audio file above."
                : "Your " + tab + " list is empty."}
          </small>
        </div>
      ) : (
        items.map((c, index) => {
          const open = playing === c.id,
            ready = c.state === "ready",
            day = date(c.created);
          const locked =
            active === c.id ||
            c.state === "processing" ||
            (!!progress && !ready);
          return (
            <div key={c.id}>
              {(index === 0 || day !== date(items[index - 1].created)) && (
                <h4>{day === date(Date.now()) ? "Today" : day}</h4>
              )}
              <article>
                <div className="row">
                  <button
                    className="play"
                    aria-label={open ? "Collapse player" : "Play " + c.title}
                    disabled={!ready}
                    onClick={() => play(open ? "" : c.id)}
                  >
                    {!ready ? (
                      <FileAudio />
                    ) : open ? (
                      <ChevronDown />
                    ) : (
                      <Play size={16} fill="currentColor" />
                    )}
                  </button>
                  <button
                    className="title"
                    disabled={locked}
                    onClick={() => edit(c)}
                  >
                    <strong>{c.title}</strong>
                    <small>
                      {new Date(c.created).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}{" "}
                      · {bytes(c.bytes)}{" "}
                      {ready
                        ? c.share
                          ? " · Shared"
                          : ""
                        : " · " + (active === c.id ? "Recording" : c.state)}
                    </small>
                  </button>
                  {ready ? (
                    <>
                      <div className="mini">
                        {Array.from({ length: 50 }, (_, i) => (
                          <i
                            key={i}
                            style={{
                              height: Math.max(
                                3,
                                c.peaks[Math.floor((i * c.peaks.length) / 50)] *
                                  0.32,
                              ),
                            }}
                          />
                        ))}
                      </div>
                      <small>{time(c.duration)}</small>
                      <button
                        aria-label="Favorite"
                        aria-pressed={!!c.favorite}
                        className={c.favorite ? "gold" : ""}
                        onClick={() => patch(c, { favorite: !c.favorite })}
                      >
                        <Star fill={c.favorite ? "currentColor" : "none"} />
                      </button>
                    </>
                  ) : (
                    !locked && (
                      <button className="pill" onClick={() => recover(c)}>
                        {c.state === "failed"
                          ? "Retry"
                          : c.kind === "record"
                            ? "Recover"
                            : "Resume"}
                      </button>
                    )
                  )}
                  <button
                    aria-label="Recording details"
                    disabled={locked}
                    onClick={() => edit(c)}
                  >
                    <Ellipsis />
                  </button>
                </div>
                {open && (
                  <Player
                    auto
                    clip={c}
                    url={base(c.id) + "/audio"}
                    remember={remember(c.id)}
                  />
                )}
              </article>
            </div>
          );
        })
      )}
      {count > 30 && (
        <div className="pages">
          <button disabled={!page} onClick={() => go(page - 1)}>
            Previous
          </button>
          {page + 1} / {Math.ceil(count / 30)}
          <button
            disabled={(page + 1) * 30 >= count}
            onClick={() => go(page + 1)}
          >
            Next
          </button>
        </div>
      )}
      {s && (
        <Dialog close={() => pick(undefined)}>
          {deleting ? (
            <>
              <h2>Delete permanently?</h2>
              <p>
                “{s.title}” and its audio files will be removed. This cannot be
                undone.
              </p>
              <div className="line">
                <button className="pill" onClick={() => confirm(false)}>
                  Cancel
                </button>
                <button className="danger" onClick={() => remove(s)}>
                  Delete permanently
                </button>
              </div>
            </>
          ) : (
            <>
              <h2>Recording details</h2>
              <small>
                {date(s.created)} · {bytes(s.bytes)}
              </small>
              {s.state === "ready" && (
                <Player
                  clip={s}
                  url={base(s.id) + "/audio"}
                  remember={remember(s.id)}
                />
              )}
              {s.state === "failed" && (
                <p>
                  Audio processing failed. Check the original file and available
                  space before retrying.
                </p>
              )}
              <label>
                Title
                <input
                  value={s.title}
                  maxLength={300}
                  onChange={(e) => pick({ ...s, title: e.target.value })}
                />
              </label>
              <label>
                Notes
                <textarea
                  value={s.notes}
                  rows={2}
                  maxLength={20000}
                  onChange={(e) => pick({ ...s, notes: e.target.value })}
                />
              </label>
              <label>
                Tags
                <input
                  placeholder="Meeting, field notes…"
                  maxLength={1000}
                  value={s.tags}
                  onChange={(e) => pick({ ...s, tags: e.target.value })}
                />
              </label>
              <div className="actions">
                <button
                  className="primary"
                  onClick={() =>
                    patch(s, { title: s.title, notes: s.notes, tags: s.tags })
                  }
                >
                  Save changes
                </button>
                {s.state === "ready" && (
                  <>
                    <a href={base(s.id) + "/audio?download=mp3"}>
                      <Download /> MP3
                    </a>
                    {s.kind === "upload" && (
                      <a href={base(s.id) + "/audio?download=original"}>
                        <Download /> Original
                      </a>
                    )}
                  </>
                )}
                {s.state === "failed" && (
                  <a href={base(s.id) + "/audio?download=original"}>
                    Download original
                  </a>
                )}
              </div>
              {s.state === "ready" &&
                (s.share ? (
                  <Share
                    link={(profile.alias || location.origin) + "/r/" + s.share}
                    revoke={() => patch(s, { share: false }, true)}
                  />
                ) : (
                  <button
                    className="pill"
                    onClick={() => patch(s, { share: true }, true)}
                  >
                    <Link2 /> Create share link
                  </button>
                ))}
              <div className="actions">
                {s.state === "ready" && (
                  <button onClick={() => patch(s, { archived: !s.archived })}>
                    <Archive />
                    {s.archived ? "Restore" : "Archive"}
                  </button>
                )}
                <button className="danger" onClick={() => confirm(true)}>
                  <Trash2 />
                  Delete
                </button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}
function App() {
  const [profile, set] = useState<Profile>(),
    [settings, show] = useState(false),
    [error, fail] = useState("");
  const [dark, theme] = useState(
    localStorage.theme === "dark" ||
      (!localStorage.theme &&
        matchMedia("(prefers-color-scheme:dark)").matches),
  );
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    api<Profile>("/api/me")
      .then(set)
      .catch((e) => fail(String(e)));
  }, [settings]);
  return (
    <>
      <header>
        <div>
          <a className="brand" href="/">
            <img width="35" alt="" src="/icon.svg" />
            Vocaroo
          </a>
          <button
            aria-label="Toggle theme"
            onClick={() => {
              theme(!dark);
              localStorage.theme = dark ? "light" : "dark";
            }}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          <button aria-label="Settings" onClick={() => show(true)}>
            <Settings />
          </button>
          <button className="avatar" onClick={() => show(true)}>
            {profile?.user.slice(0, 1).toUpperCase()}
          </button>
        </div>
      </header>
      <main>
        {location.pathname.startsWith("/r/") ? (
          <Shared />
        ) : profile ? (
          <Library profile={profile} />
        ) : (
          error || "Opening your library…"
        )}
      </main>
      {settings && profile && (
        <Dialog close={() => show(false)}>
          <h2>Settings</h2>
          <p>Library for {profile.user}</p>
          <p>
            All devices signed in with this Tailscale account share one library.
          </p>
          <h3>Storage</h3>
          <meter
            value={profile.capacity - profile.free}
            max={profile.capacity}
          />
          <p>
            {bytes(profile.free)} free of {bytes(profile.capacity)}
          </p>
          <p>
            Recordings stay on this server until you delete them. Archiving
            keeps the audio and any active links.
          </p>
          <button
            className="pill"
            onClick={() => {
              theme(!dark);
              localStorage.theme = dark ? "light" : "dark";
            }}
          >
            Use {dark ? "light" : "dark"} theme
          </button>
        </Dialog>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
if ("serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js");
