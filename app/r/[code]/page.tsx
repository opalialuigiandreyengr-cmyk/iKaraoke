"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import type { DataConnection, Peer as PeerType } from "peerjs";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsUp,
  Crown,
  FastForward,
  History,
  ListMusic,
  LoaderCircle,
  Mic,
  MicOff,
  Pause,
  Pencil,
  Play,
  Plus,
  Rewind,
  RotateCcw,
  Search,
  SkipForward,
  Square,
  Trash2,
  Trophy,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  leaderboard,
  REACTIONS,
  type Command,
  type PhoneMessage,
  type RoomState,
  type Song,
  type TVMessage,
} from "@/lib/types";
import { isValidRoomCode, normalizeRoomCode } from "@/lib/roomCode";
import { loadPeer, tvPeerId } from "@/lib/peer";
import { parseVideoId } from "@/lib/youtube";
import { led2, songNumber } from "@/lib/songNo";
import { startMicScorer, type MicScorer } from "@/lib/micScore";

const NAME_KEY = "videoke_singer";
const ID_KEY = "videoke_phone_id";
const PING_MS = 15_000;
const SILENT_MS = 40_000; // reconnect if the TV has been quiet this long

type LinkState = "connecting" | "connected" | "no-tv" | "offline";
type Tab = "add" | "list" | "tonight";

export default function RemotePage() {
  const params = useParams<{ code: string }>();
  const code = normalizeRoomCode(String(params?.code || ""));
  if (!isValidRoomCode(code)) {
    return (
      <main className="remote">
        <p className="notice warn">That room code doesn&apos;t look right.</p>
        <Link className="btn btn-primary" href="/">
          Back
        </Link>
      </main>
    );
  }
  return <Remote code={code} />;
}

function fmt(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function Remote({ code }: { code: string }) {
  const [singer, setSinger] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [phoneId, setPhoneId] = useState("");
  const [room, setRoom] = useState<RoomState | null>(null);
  const [link, setLink] = useState<LinkState>("connecting");
  const [tab, setTab] = useState<Tab>("add");
  const [notice, setNotice] = useState("");
  const [input, setInput] = useState("");
  const [results, setResults] = useState<Song[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchFailed, setSearchFailed] = useState(false);
  const [reserved, setReserved] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<{ songId: string; pos: number; dur: number } | null>(null);
  const [micOn, setMicOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState("");
  const [volDraft, setVolDraft] = useState<number | null>(null);
  const volSentAt = useRef(0);

  const connRef = useRef<DataConnection | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const lastHeard = useRef(Date.now());
  const micRef = useRef<MicScorer | null>(null);
  const micSongRef = useRef<string | null>(null);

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
        lastHeard.current = Date.now();
        setLink("connected");
        conn.send({ t: "hello" } satisfies PhoneMessage);
      });
      conn.on("data", (raw) => {
        lastHeard.current = Date.now();
        const msg = raw as TVMessage;
        if (msg?.t === "state") setRoom(msg.state);
        else if (msg?.t === "progress") setProgress({ songId: msg.songId, pos: msg.pos, dur: msg.dur });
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

    // Heartbeat: tells the TV we're still here, and notices a dead link.
    const beat = window.setInterval(() => {
      const c = connRef.current;
      if (c?.open) {
        try {
          c.send({ t: "ping" } satisfies PhoneMessage);
        } catch {
          // handled below
        }
        if (Date.now() - lastHeard.current > SILENT_MS) {
          c.close();
          connRef.current = null;
          setLink("connecting");
          scheduleRetry(500);
        }
      }
    }, PING_MS);

    // Phones lock and drop the link; reconnect when the page is visible again.
    const onVisible = () => {
      if (document.visibilityState === "visible" && !connRef.current?.open) scheduleRetry(200);
    };
    const onOnline = () => scheduleRetry(300);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      closed = true;
      window.clearTimeout(retry);
      window.clearInterval(beat);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      connRef.current?.close();
      peer?.destroy();
    };
  }, [code]);

  const send = (msg: PhoneMessage, quiet = false) => {
    const c = connRef.current;
    if (!c?.open) {
      if (!quiet) flash("Not connected to the TV yet. Hang on a moment.");
      return false;
    }
    c.send(msg);
    return true;
  };
  const cmd = (c: Command) => send({ t: "cmd", cmd: c });

  // ---- mic scoring -------------------------------------------------------------

  const current = room?.current ?? null;
  const phase = room?.phase ?? "lobby";
  const currentId = current?.id ?? null;

  const stopMic = () => {
    micRef.current?.stop();
    micRef.current = null;
    micSongRef.current = null;
    setMicOn(false);
    setMicLevel(0);
  };

  const startMic = async () => {
    setMicError("");
    try {
      const scorer = await startMicScorer((s) => setMicLevel(s.level));
      micRef.current = scorer;
      micSongRef.current = null;
      setMicOn(true);
    } catch (e) {
      const err = e as Error & { name?: string };
      setMicError(
        err.name === "NotAllowedError"
          ? "Mic access was blocked. Allow the microphone for this site in your browser settings."
          : err.message || "Couldn't start the mic.",
      );
    }
  };

  // Send mic totals for the song that's playing; start fresh for each song.
  useEffect(() => {
    if (!micOn) return;
    const t = window.setInterval(() => {
      const scorer = micRef.current;
      if (!scorer || !currentId || phase !== "playing") return;
      if (micSongRef.current !== currentId) {
        micSongRef.current = currentId;
        scorer.reset();
        return;
      }
      const s = scorer.stats();
      send({ t: "mic", stats: { songId: currentId, frames: s.frames, voiced: s.voiced, steady: s.steady } }, true);
    }, 1000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [micOn, currentId, phase]);

  // Keep the phone awake while it's listening.
  useEffect(() => {
    if (!micOn) return;
    let lock: { release(): Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } };
    nav.wakeLock
      ?.request("screen")
      .then((l) => (lock = l))
      .catch(() => {});
    return () => {
      lock?.release().catch(() => {});
    };
  }, [micOn]);

  useEffect(() => () => micRef.current?.stop(), []);

  // ---- reserving -----------------------------------------------------------------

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

  const queue = room?.queue ?? [];
  const history = room?.history ?? [];
  const board = leaderboard(history);
  const myTurns = queue.filter((q) => q.addedBy === phoneId).length;
  const myNext = queue.findIndex((q) => q.addedBy === phoneId);
  const isMine = current?.addedBy === phoneId;
  const prog = progress && current && progress.songId === current.id && phase === "playing" ? progress : null;
  const volume = room?.volume ?? 80;
  const VolIcon = room?.muted ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const statusLine =
    link === "connected"
      ? null
      : link === "no-tv"
        ? `Can't find the TV for room ${code}. Make sure the TV screen is open and started.`
        : link === "offline"
          ? "No connection. Check your internet; it will keep trying."
          : "Connecting to the TV…";

  return (
    <main className="remote vk-remote">
      <header className="remote-head">
        <div className="room-pill">
          {link === "connected" ? <Wifi className="ic ok" /> : <WifiOff className="ic bad" />}
          <span className="muted">Room</span> <b className="room-code">{code}</b>
        </div>
        {!editingName && (
          <button className="name-btn" onClick={() => setEditingName(true)}>
            <Mic className="ic" /> {singer || "Set name"} <Pencil className="ic dim" />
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
            <button className="btn btn-primary">
              <Check className="ic" /> Save
            </button>
          </div>
        </form>
      )}

      <section className={`card now ${isMine && phase !== "lobby" ? "my-turn" : ""}`}>
        <div className="lcd">
          <div className="lcd-cell">
            <span className="vk-label">{phase === "intro" ? "NEXT" : "NOW"}</span>
            <span className={`led ${current && phase !== "lobby" ? "" : "dim"}`}>
              {current && phase !== "lobby" ? songNumber(current.videoId) : "-----"}
            </span>
          </div>
          <div className="lcd-cell">
            <span className="vk-label">RSV</span>
            <span className="led">{led2(queue.length)}</span>
          </div>
          <div className="lcd-cell">
            <span className="vk-label">VOL</span>
            <span className="led">{room?.muted ? "--" : led2(Math.round(volume / 5))}</span>
          </div>
        </div>
        {current && phase !== "lobby" ? (
          <div className="now-song">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={current.thumbnail} alt="" />
            <div className="now-text">
              <div className="muted small">
                {isMine && phase !== "score"
                  ? "Your turn!"
                  : phase === "intro"
                    ? "Starting soon"
                    : phase === "score"
                      ? "Just finished"
                      : room?.isPlaying
                        ? "Now singing"
                        : "Paused"}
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

        {phase === "score" && room?.lastScore && (
          <div className="score-chip">
            <Trophy className="ic" /> {room.lastScore.singer} scored <b>{room.lastScore.score}</b>
            {room.lastScore.mic ? " with the mic" : ""}
          </div>
        )}

        {prog && prog.dur > 0 && (
          <div className="progress">
            <span>{fmt(prog.pos)}</span>
            <div className="bar">
              <div style={{ width: `${Math.min(100, (prog.pos / prog.dur) * 100)}%` }} />
            </div>
            <span>{fmt(prog.dur)}</span>
          </div>
        )}

        <div className="controls">
          <button className="ctl" onClick={() => cmd({ type: "seek", value: -10 })} aria-label="Back 10 seconds">
            <Rewind />
            <span>-10s</span>
          </button>
          <button className="ctl ctl-main" onClick={() => cmd({ type: "toggle" })} aria-label="Play or pause">
            {room?.isPlaying ? <Pause /> : <Play />}
            <span>{room?.isPlaying ? "Pause" : "Play"}</span>
          </button>
          <button className="ctl" onClick={() => cmd({ type: "seek", value: 10 })} aria-label="Forward 10 seconds">
            <FastForward />
            <span>+10s</span>
          </button>
          <button className="ctl" onClick={() => cmd({ type: "next" })} aria-label="Next song">
            <SkipForward />
            <span>Next</span>
          </button>
          <button className="ctl" onClick={() => cmd({ type: "restart" })} aria-label="Restart song">
            <RotateCcw />
            <span>Restart</span>
          </button>
          <button
            className="ctl ctl-stop"
            onClick={() => window.confirm("Stop this song for everyone?") && cmd({ type: "stop" })}
            aria-label="Stop"
          >
            <Square />
            <span>Stop</span>
          </button>
        </div>

        <div className="volume">
          <button className="icon" onClick={() => cmd({ type: "mute" })} aria-label={room?.muted ? "Unmute" : "Mute"}>
            <VolIcon className="ic" />
          </button>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={volDraft ?? (room?.muted ? 0 : volume)}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolDraft(v);
              // Don't flood the TV while dragging.
              if (Date.now() - volSentAt.current > 150) {
                volSentAt.current = Date.now();
                cmd({ type: "volume", value: v });
              }
            }}
            onPointerUp={(e) => {
              cmd({ type: "volume", value: Number(e.currentTarget.value) });
              setVolDraft(null);
            }}
            onKeyUp={(e) => {
              cmd({ type: "volume", value: Number(e.currentTarget.value) });
              setVolDraft(null);
            }}
            onBlur={() => setVolDraft(null)}
            aria-label="Volume"
          />
          <span className="vol-label">{room?.muted && volDraft == null ? "Muted" : (volDraft ?? volume)}</span>
        </div>

        <div className="mic-row">
          <button
            className={`btn btn-small ${micOn ? "btn-live" : ""}`}
            onClick={() => (micOn ? stopMic() : startMic())}
            aria-pressed={micOn}
          >
            {micOn ? <Mic className="ic" /> : <MicOff className="ic" />} Mic score {micOn ? "on" : "off"}
          </button>
          {micOn && (
            <div className="meter" aria-hidden>
              <div style={{ width: `${Math.round(micLevel * 100)}%` }} />
            </div>
          )}
          {!micOn && <span className="muted small">Hold your phone like a mic to be scored.</span>}
        </div>
        {micError && <p className="notice warn">{micError}</p>}

        <div className="reactions">
          {REACTIONS.map((e) => (
            <button key={e} onClick={() => send({ t: "react", emoji: e, from: phoneId }, true)} aria-label={`Send ${e}`}>
              {e}
            </button>
          ))}
        </div>
      </section>

      {notice && <p className="notice ok">{notice}</p>}
      {myTurns > 0 && myNext >= 0 && (
        <p className="muted small center">
          {myNext === 0 ? "You're next!" : `Your next song is number ${myNext + 1} in line.`}
        </p>
      )}

      <nav className="tabs">
        <button className={tab === "add" ? "active" : ""} onClick={() => setTab("add")}>
          <Search className="ic" /> Reserve
        </button>
        <button className={tab === "list" ? "active" : ""} onClick={() => setTab("list")}>
          <ListMusic className="ic" /> Line ({queue.length})
        </button>
        <button className={tab === "tonight" ? "active" : ""} onClick={() => setTab("tonight")}>
          <History className="ic" /> Tonight
        </button>
      </nav>

      {tab === "add" && (
        <section className="card">
          <form className="find" onSubmit={onFind}>
            <div className="input-wrap">
              <Search className="ic in-input" />
              <input
                className="input with-icon"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Song or artist"
                enterKeyHint="search"
                autoComplete="off"
              />
            </div>
            <button className="btn btn-primary" disabled={searching || !input.trim()}>
              {searching ? <LoaderCircle className="ic spin" /> : parseVideoId(input) ? "Find" : "Search"}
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
                  <div className="muted small">
                    <span className="no-chip">{songNumber(r.videoId)}</span> {r.channel}
                  </div>
                </div>
                <button
                  className={`btn btn-small ${reserved.has(r.videoId) ? "btn-done" : "btn-primary"}`}
                  onClick={() => reserve(r)}
                >
                  {reserved.has(r.videoId) ? (
                    <>
                      <Check className="ic" /> Reserved
                    </>
                  ) : (
                    <>
                      <Plus className="ic" /> Reserve
                    </>
                  )}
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
                  <div className="q-title">
                    <span className="no-chip">{songNumber(s.videoId)}</span> {s.title}
                  </div>
                </div>
                <div className="q-actions">
                  {i > 0 && (
                    <button className="icon" onClick={() => send({ t: "singNext", id: s.id })} aria-label="Sing next">
                      <ChevronsUp className="ic" />
                    </button>
                  )}
                  <button
                    className="icon"
                    disabled={i === 0}
                    onClick={() => send({ t: "move", id: s.id, dir: -1 })}
                    aria-label="Move up"
                  >
                    <ArrowUp className="ic" />
                  </button>
                  <button
                    className="icon"
                    disabled={i === queue.length - 1}
                    onClick={() => send({ t: "move", id: s.id, dir: 1 })}
                    aria-label="Move down"
                  >
                    <ArrowDown className="ic" />
                  </button>
                  <button
                    className="icon danger"
                    onClick={() => window.confirm(`Remove “${s.title}”?`) && send({ t: "remove", id: s.id })}
                    aria-label="Remove"
                  >
                    <Trash2 className="ic" />
                  </button>
                </div>
              </li>
            ))}
          </ol>
          {queue.length > 1 && (
            <p className="muted small legend">
              <ChevronsUp className="ic" /> sing next · <ArrowUp className="ic" />
              <ArrowDown className="ic" /> move · <Trash2 className="ic" /> remove
            </p>
          )}
        </section>
      )}

      {tab === "tonight" && (
        <section className="card">
          <h3 className="card-h">
            <Trophy className="ic" /> Top singers
          </h3>
          {board.length === 0 && <p className="muted small">Scores show up here after each song.</p>}
          <ol className="board">
            {board.slice(0, 10).map((b, i) => (
              <li key={b.singer}>
                <span className="rank">{i === 0 ? <Crown className="ic gold" /> : i + 1}</span>
                <span className="b-name">{b.singer}</span>
                <span className="muted small">
                  {b.songs} {b.songs === 1 ? "song" : "songs"}
                </span>
                <span className="b-score">{b.best}</span>
              </li>
            ))}
          </ol>

          <h3 className="card-h">
            <History className="ic" /> Sung tonight
          </h3>
          {history.length === 0 && <p className="muted small">Nothing yet.</p>}
          <ul className="results">
            {history.map((h) => (
              <li key={h.id}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={h.thumbnail} alt="" loading="lazy" />
                <div className="res-text">
                  <div className="res-title">{h.title}</div>
                  <div className="muted small">
                    <span className="no-chip">{songNumber(h.videoId)}</span> {h.singer} · {h.score == null ? "skipped" : `${h.score}${h.mic ? " (mic)" : ""}`}
                  </div>
                </div>
                <button className="btn btn-small" onClick={() => reserve(h)} aria-label="Reserve again">
                  <Plus className="ic" /> Again
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
