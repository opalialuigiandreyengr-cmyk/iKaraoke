"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import type { DataConnection, Peer as PeerType } from "peerjs";
import type { Command, PhoneMessage, RoomState, Song, TVMessage } from "@/lib/types";
import { isValidRoomCode, normalizeRoomCode } from "@/lib/roomCode";
import { loadPeer, tvPeerId } from "@/lib/peer";
import { parseVideoId } from "@/lib/youtube";

const NAME_KEY = "videoke_singer";
const ID_KEY = "videoke_phone_id";

type LinkState = "connecting" | "connected" | "no-tv" | "offline";

export default function RemotePage() {
  const params = useParams<{ code: string }>();
  const code = normalizeRoomCode(String(params?.code || ""));
  if (!isValidRoomCode(code)) {
    return (
      <main className="remote">
        <p className="notice">That room code doesn&apos;t look right.</p>
        <Link className="btn btn-primary" href="/">
          Back
        </Link>
      </main>
    );
  }
  return <Remote code={code} />;
}

function Remote({ code }: { code: string }) {
  const [singer, setSinger] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [phoneId, setPhoneId] = useState("");
  const [room, setRoom] = useState<RoomState | null>(null);
  const [link, setLink] = useState<LinkState>("connecting");
  const [tab, setTab] = useState<"add" | "list">("add");
  const [notice, setNotice] = useState("");
  const [input, setInput] = useState("");
  const [results, setResults] = useState<Song[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [reserved, setReserved] = useState<Set<string>>(new Set());
  const [searchError, setSearchError] = useState("");

  const connRef = useRef<DataConnection | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);

  const flash = (text: string, ms = 3500) => {
    setNotice(text);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), ms);
  };

  useEffect(() => {
    const name = localStorage.getItem(NAME_KEY) || "";
    setSinger(name);
    if (!name) setEditingName(true);
    let id = localStorage.getItem(ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(ID_KEY, id);
    }
    setPhoneId(id);
  }, []);

  // Connect to the TV and stay connected.
  useEffect(() => {
    let peer: PeerType | null = null;
    let closed = false;
    let retry: number | undefined;

    const scheduleRetry = (ms: number) => {
      window.clearTimeout(retry);
      if (!closed) retry = window.setTimeout(connectToTV, ms);
    };

    const connectToTV = () => {
      if (closed || !peer || peer.destroyed || connRef.current?.open) return;
      if (peer.disconnected) {
        peer.reconnect();
        return;
      }
      const conn = peer.connect(tvPeerId(code), { reliable: true });
      connRef.current = conn;
      conn.on("open", () => {
        setLink("connected");
        conn.send({ t: "hello" } satisfies PhoneMessage);
      });
      conn.on("data", (raw) => {
        const msg = raw as TVMessage;
        if (msg?.t === "state") setRoom(msg.state);
        else if (msg?.t === "notice") flash(msg.text, 5000);
      });
      conn.on("close", () => {
        if (connRef.current === conn) connRef.current = null;
        setLink("connecting");
        scheduleRetry(1500);
      });
      conn.on("error", () => scheduleRetry(3000));
    };

    (async () => {
      try {
        const Peer = await loadPeer();
        if (closed) return;
        peer = new Peer({ debug: 0 });
        peer.on("open", () => connectToTV());
        peer.on("disconnected", () => {
          setLink((l) => (l === "connected" ? l : "offline"));
          window.setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000);
        });
        peer.on("error", (err: Error & { type?: string }) => {
          if (err.type === "peer-unavailable") {
            setLink("no-tv");
            scheduleRetry(4000);
          } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type || "")) {
            setLink("offline");
            scheduleRetry(5000);
          }
        });
      } catch {
        setLink("offline");
      }
    })();

    // Phones lock and drop the link; reconnect when the page is visible again.
    const onVisible = () => {
      if (document.visibilityState === "visible" && !connRef.current?.open) scheduleRetry(200);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", onVisible);
      connRef.current?.close();
      peer?.destroy();
    };
  }, [code]);

  const send = (msg: PhoneMessage) => {
    const c = connRef.current;
    if (!c?.open) {
      flash("Not connected to the TV yet. Hang on a moment.");
      return false;
    }
    c.send(msg);
    return true;
  };
  const cmd = (c: Command) => send({ t: "cmd", cmd: c });

  const saveName = (name: string) => {
    const n = name.trim().slice(0, 30);
    if (!n) return;
    setSinger(n);
    localStorage.setItem(NAME_KEY, n);
    setEditingName(false);
  };

  const reserve = (song: Song) => {
    if (!singer) {
      setEditingName(true);
      flash("Add your name first so the TV can call you up.");
      return;
    }
    if (reserved.has(song.videoId) && !window.confirm(`You already reserved “${song.title}”. Reserve it again?`)) return;
    // Keep the search and results so more songs can be picked from the same list.
    if (send({ t: "add", song, singer, addedBy: phoneId })) {
      setReserved((prev) => new Set(prev).add(song.videoId));
    }
  };

  const onFind = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;
    setSearchError("");
    setSearchFailed(false);
    setReserved(new Set());
    const id = parseVideoId(text);
    setSearching(true);
    try {
      if (id) {
        const res = await fetch(`/api/video?id=${id}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "That link didn't work.");
        setResults([data.result]);
      } else {
        const res = await fetch(`/api/search?q=${encodeURIComponent(text)}`);
        const data = await res.json();
        let found: Song[] = data.results ?? [];
        if (!res.ok) {
          // The server couldn't reach a search mirror; try them straight from this phone.
          if (!Array.isArray(data.mirrors) || !data.mirrors.length) throw new Error(data.error || "Search failed.");
          const { keylessSearch } = await import("@/lib/keylessSearch");
          found = (await keylessSearch(text, data.mirrors, { preferred: data.preferred })).results;
        }
        setResults(found);
        if (!found.length) setSearchError("No songs found. Try other words.");
      }
    } catch (err) {
      setResults([]);
      setSearchFailed(true);
      setSearchError(`${(err as Error).message} Try again, or find the song on YouTube and paste its link.`);
    } finally {
      setSearching(false);
    }
  };

  const ytSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
    `${input.trim() && !parseVideoId(input) ? input.trim() + " " : ""}karaoke`,
  )}`;

  const current = room?.current ?? null;
  const queue = room?.queue ?? [];
  const phase = room?.phase ?? "lobby";
  const statusLine =
    link === "connected"
      ? null
      : link === "no-tv"
        ? `Can't find the TV for room ${code}. Make sure the TV screen is open and started.`
        : link === "offline"
          ? "No connection. Check your internet; it will keep trying."
          : "Connecting to the TV…";

  return (
    <main className="remote">
      <header className="remote-head">
        <div>
          <span className="muted">Room</span> <b className="room-code">{code}</b>
          <span className={`dot ${link === "connected" ? "ok" : "bad"}`} />
        </div>
        {!editingName && (
          <button className="link-btn" onClick={() => setEditingName(true)}>
            🎤 {singer || "Set name"}
          </button>
        )}
      </header>

      {statusLine && <p className="notice warn">{statusLine}</p>}

      {editingName && (
        <form
          className="card name-card"
          onSubmit={(e) => {
            e.preventDefault();
            saveName(new FormData(e.currentTarget).get("name") as string);
          }}
        >
          <label htmlFor="name">Your name (shown on the TV when it&apos;s your turn)</label>
          <div className="row">
            <input id="name" name="name" className="input" defaultValue={singer} maxLength={30} autoFocus />
            <button className="btn btn-primary">Save</button>
          </div>
        </form>
      )}

      <section className="card now">
        {current && phase !== "lobby" ? (
          <div className="now-song">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={current.thumbnail} alt="" />
            <div>
              <div className="muted small">
                {phase === "intro" ? "Starting soon" : phase === "score" ? "Just finished" : room?.isPlaying ? "Now singing" : "Paused"}
              </div>
              <div className="now-singer">{current.singer}</div>
              <div className="now-title">{current.title}</div>
            </div>
          </div>
        ) : (
          <div className="muted">
            {room?.held && queue.length ? "Stopped. Press Play to start the next song." : "Nothing playing yet."}
          </div>
        )}
        <div className="controls">
          <button className="ctl" onClick={() => cmd({ type: "restart" })} aria-label="Restart song">
            ⟲<span>Restart</span>
          </button>
          <button className="ctl ctl-main" onClick={() => cmd({ type: "toggle" })} aria-label="Play or pause">
            {room?.isPlaying ? "❚❚" : "▶"}
            <span>{room?.isPlaying ? "Pause" : "Play"}</span>
          </button>
          <button className="ctl" onClick={() => cmd({ type: "next" })} aria-label="Next song">
            ⏭<span>Next</span>
          </button>
          <button
            className="ctl ctl-stop"
            onClick={() => window.confirm("Stop this song for everyone?") && cmd({ type: "stop" })}
            aria-label="Stop"
          >
            ■<span>Stop</span>
          </button>
        </div>
        <div className="volume">
          <button className="btn btn-small" onClick={() => cmd({ type: "volume", value: (room?.volume ?? 80) - 10 })}>
            Vol −
          </button>
          <span className="vol-label">{room?.muted ? "Muted" : `Volume ${room?.volume ?? "–"}`}</span>
          <button className="btn btn-small" onClick={() => cmd({ type: "volume", value: (room?.volume ?? 80) + 10 })}>
            Vol +
          </button>
          <button className="btn btn-small" onClick={() => cmd({ type: "mute" })}>
            {room?.muted ? "Unmute" : "Mute"}
          </button>
        </div>
      </section>

      {notice && <p className="notice ok">{notice}</p>}

      <nav className="tabs">
        <button className={tab === "add" ? "active" : ""} onClick={() => setTab("add")}>
          Reserve a song
        </button>
        <button className={tab === "list" ? "active" : ""} onClick={() => setTab("list")}>
          Song list ({queue.length})
        </button>
      </nav>

      {tab === "add" && (
        <section className="card">
          <form className="find" onSubmit={onFind}>
            <input
              className="input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Song or artist"
              enterKeyHint="search"
              autoComplete="off"
            />
            <button className="btn btn-primary" disabled={searching || !input.trim()}>
              {searching ? "Searching…" : parseVideoId(input) ? "Find" : "Search"}
            </button>
          </form>

          {searchFailed && (
            <div className="how">
              <a className="btn btn-yt" href={ytSearchUrl} target="_blank" rel="noopener noreferrer">
                Search on YouTube
              </a>
              <p className="muted small">
                Find the karaoke version, tap <b>Share</b>, then <b>Copy link</b>, come back here and paste it above.
              </p>
            </div>
          )}

          {searchError && <p className="notice warn">{searchError}</p>}

          <ul className="results">
            {results.map((r) => (
              <li key={r.videoId}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={r.thumbnail} alt="" loading="lazy" />
                <div className="res-text">
                  <div className="res-title">{r.title}</div>
                  <div className="muted small">{r.channel}</div>
                </div>
                <button
                  className={`btn btn-small ${reserved.has(r.videoId) ? "btn-done" : "btn-primary"}`}
                  onClick={() => reserve(r)}
                >
                  {reserved.has(r.videoId) ? "Reserved ✓" : "Reserve"}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {tab === "list" && (
        <section className="card">
          {queue.length === 0 && <p className="muted">No songs waiting. Reserve one!</p>}
          <ol className="queue">
            {queue.map((s, i) => (
              <li key={s.id} className={s.addedBy === phoneId ? "mine" : ""}>
                <div className="q-num">{i + 1}</div>
                <div className="q-text">
                  <div className="q-singer">
                    {s.singer}
                    {s.addedBy === phoneId && <span className="tag">you</span>}
                  </div>
                  <div className="q-title">{s.title}</div>
                </div>
                <div className="q-actions">
                  {i > 0 && (
                    <button className="icon" onClick={() => send({ t: "singNext", id: s.id })} title="Sing next">
                      ⤒
                    </button>
                  )}
                  <button
                    className="icon"
                    disabled={i === 0}
                    onClick={() => send({ t: "move", id: s.id, dir: -1 })}
                    title="Move up"
                  >
                    ↑
                  </button>
                  <button
                    className="icon"
                    disabled={i === queue.length - 1}
                    onClick={() => send({ t: "move", id: s.id, dir: 1 })}
                    title="Move down"
                  >
                    ↓
                  </button>
                  <button
                    className="icon danger"
                    onClick={() => window.confirm(`Remove “${s.title}”?`) && send({ t: "remove", id: s.id })}
                    title="Remove"
                  >
                    ✕
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {queue.length > 1 && <p className="muted small">⤒ sings next · ↑↓ move · ✕ remove</p>}
        </section>
      )}
    </main>
  );
}
