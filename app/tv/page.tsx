"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { DataConnection, Peer as PeerType } from "peerjs";
import type { Command, PhoneMessage, QueueItem, RoomState, TVMessage } from "@/lib/types";
import { isValidRoomCode, makeRoomCode, normalizeRoomCode } from "@/lib/roomCode";
import { describeYTError, loadYouTubeApi, YT_STATE, type YTPlayer } from "@/lib/ytApi";
import { loadPeer, tvPeerId } from "@/lib/peer";
import { isVideoId } from "@/lib/youtube";

const ROOM_KEY = "videoke_tv_room";
const stateKey = (code: string) => `videoke_tv_state_${code}`;
const INTRO_SECONDS = 6;
const SCORE_SECONDS = 6;
const MAX_QUEUE = 200;

type LinkStatus = "connecting" | "ready" | "offline" | "taken";

export default function TVPage() {
  const [code, setCode] = useState<string | null>(null);

  useEffect(() => {
    const fromUrl = normalizeRoomCode(new URLSearchParams(window.location.search).get("room") || "");
    let c = isValidRoomCode(fromUrl) ? fromUrl : localStorage.getItem(ROOM_KEY) || "";
    if (!isValidRoomCode(c)) c = makeRoomCode();
    localStorage.setItem(ROOM_KEY, c);
    setCode(c);
  }, []);

  const newRoom = useCallback(() => {
    const c = makeRoomCode();
    localStorage.setItem(ROOM_KEY, c);
    window.history.replaceState(null, "", "/tv");
    setCode(c);
  }, []);

  if (!code) return <main className="tv" />;
  return <TV key={code} code={code} onNewRoom={newRoom} />;
}

function freshState(code: string): RoomState {
  return { code, phase: "lobby", current: null, queue: [], isPlaying: false, volume: 80, muted: false, held: false };
}

function loadSaved(code: string): RoomState {
  try {
    const raw = localStorage.getItem(stateKey(code));
    if (raw) {
      const s = JSON.parse(raw) as RoomState;
      if (Array.isArray(s.queue)) return { ...freshState(code), ...s, code, phase: "lobby", isPlaying: false };
    }
  } catch {
    // ignore a broken save
  }
  return freshState(code);
}

function scoreLine(score: number) {
  if (score >= 98) return "Perfect! Pang-concert!";
  if (score >= 94) return "Excellent singing!";
  if (score >= 90) return "Great job!";
  return "Nice one!";
}

const clip = (v: unknown, n: number) => String(v ?? "").slice(0, n);

function TV({ code, onNewRoom }: { code: string; onNewRoom: () => void }) {
  const [origin, setOrigin] = useState("");
  const [started, setStarted] = useState(false);
  const [state, setState] = useState<RoomState>(() => freshState(code));
  const [countdown, setCountdown] = useState(INTRO_SECONDS);
  const [score, setScore] = useState(0);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [link, setLink] = useState<LinkStatus>("connecting");
  const [phones, setPhones] = useState(0);

  const stateRef = useRef<RoomState>(state);
  const playerRef = useRef<YTPlayer | null>(null);
  const playerHostRef = useRef<HTMLDivElement | null>(null);
  const startedRef = useRef(false);
  const conns = useRef(new Set<DataConnection>());
  const timers = useRef<number[]>([]);
  const toastTimer = useRef<number | undefined>(undefined);

  // ---- state -----------------------------------------------------------------

  const commit = (patch: Partial<RoomState>) => {
    const next = { ...stateRef.current, ...patch };
    stateRef.current = next;
    setState(next);
    try {
      localStorage.setItem(stateKey(code), JSON.stringify(next));
    } catch {
      // storage full or blocked; the party goes on
    }
    broadcast({ t: "state", state: next });
  };

  const broadcast = (msg: TVMessage) => {
    conns.current.forEach((c) => {
      if (c.open) c.send(msg);
    });
  };

  const clearTimers = () => {
    timers.current.forEach((t) => {
      window.clearTimeout(t);
      window.clearInterval(t);
    });
    timers.current = [];
  };

  const showToast = (msg: string, ms = 5000) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), ms);
  };

  // ---- playback flow ----------------------------------------------------------

  const playCurrent = () => {
    clearTimers();
    const cur = stateRef.current.current;
    if (!cur) return;
    commit({ phase: "playing" });
    const player = playerRef.current;
    if (!player) {
      showToast("The YouTube player is still loading…");
      return;
    }
    player.loadVideoById({ videoId: cur.videoId });
    player.setVolume(stateRef.current.volume);
    if (stateRef.current.muted) player.mute();
    else player.unMute();
  };

  const beginIntro = () => {
    clearTimers();
    playerRef.current?.stopVideo();
    commit({ phase: "intro", isPlaying: false });
    let n = INTRO_SECONDS;
    setCountdown(n);
    const t = window.setInterval(() => {
      n -= 1;
      setCountdown(n);
      if (n <= 0) playCurrent();
    }, 1000);
    timers.current.push(t);
  };

  /** Finish the current song (if any) and move to the next reserved one. */
  const startNext = () => {
    clearTimers();
    const [next, ...rest] = stateRef.current.queue;
    if (!next) {
      playerRef.current?.stopVideo();
      commit({ current: null, phase: "lobby", isPlaying: false });
      return;
    }
    commit({ current: next, queue: rest, held: false });
    beginIntro();
  };

  const maybeAutoStart = () => {
    const s = stateRef.current;
    if (startedRef.current && s.phase === "lobby" && !s.held && s.queue.length > 0) startNext();
  };

  const showScore = () => {
    clearTimers();
    // For fun only: this is not real pitch scoring.
    const r = Math.random();
    setScore(r < 0.5 ? 88 + Math.floor(Math.random() * 8) : 95 + Math.floor(Math.random() * 6));
    commit({ phase: "score", isPlaying: false });
    timers.current.push(window.setTimeout(() => startNext(), SCORE_SECONDS * 1000));
  };

  const stopSong = () => {
    clearTimers();
    playerRef.current?.stopVideo();
    commit({ current: null, phase: "lobby", isPlaying: false, held: true });
    showToast("Stopped. Press Play on a phone when you're ready for the next song.", 8000);
  };

  const setVolume = (v: number, muted = false) => {
    const volume = Math.max(0, Math.min(100, Math.round(v)));
    const p = playerRef.current;
    if (p) {
      p.setVolume(volume);
      if (muted) p.mute();
      else p.unMute();
    }
    commit({ volume, muted });
    showToast(muted ? "Muted" : `Volume ${volume}`, 2500);
  };

  const togglePlay = () => {
    const s = stateRef.current;
    if (s.phase === "playing" && playerRef.current) {
      const ps = playerRef.current.getPlayerState();
      if (ps === YT_STATE.PLAYING || ps === YT_STATE.BUFFERING) playerRef.current.pauseVideo();
      else playerRef.current.playVideo();
    } else {
      handleCommand({ type: "play" });
    }
  };

  const handleCommand = (cmd: Command) => {
    if (!startedRef.current) return;
    const phase = stateRef.current.phase;
    const player = playerRef.current;
    switch (cmd.type) {
      case "play":
        if (phase === "lobby" || phase === "score") {
          commit({ held: false });
          startNext();
        } else if (phase === "intro") playCurrent();
        else player?.playVideo();
        break;
      case "pause":
        if (phase === "playing") player?.pauseVideo();
        break;
      case "toggle":
        togglePlay();
        break;
      case "next":
        commit({ held: false });
        startNext();
        break;
      case "stop":
        stopSong();
        break;
      case "restart":
        if (phase === "playing" && player) {
          player.seekTo(0, true);
          player.playVideo();
        } else if (phase === "intro") playCurrent();
        break;
      case "volume":
        if (typeof cmd.value === "number") setVolume(cmd.value, false);
        break;
      case "mute":
        setVolume(stateRef.current.volume, !stateRef.current.muted);
        break;
    }
  };

  // ---- messages from phones -----------------------------------------------------

  const handlePhone = (conn: DataConnection, raw: unknown) => {
    const msg = raw as PhoneMessage;
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;
    const s = stateRef.current;
    const reply = (text: string) => conn.open && conn.send({ t: "notice", text } satisfies TVMessage);
    switch (msg.t) {
      case "hello":
        if (conn.open) conn.send({ t: "state", state: s } satisfies TVMessage);
        break;
      case "add": {
        const song = msg.song;
        if (!song || !isVideoId(String(song.videoId))) return reply("That song couldn't be added.");
        if (s.queue.length >= MAX_QUEUE) return reply("The list is full. Try again after a few songs.");
        const item: QueueItem = {
          id: crypto.randomUUID(),
          videoId: song.videoId,
          title: clip(song.title, 200) || "YouTube video",
          channel: clip(song.channel, 100),
          thumbnail: `https://i.ytimg.com/vi/${song.videoId}/mqdefault.jpg`,
          singer: clip(msg.singer, 30).trim() || "Guest",
          addedBy: clip(msg.addedBy, 64),
          addedAt: Date.now(),
        };
        commit({ queue: [...s.queue, item] });
        const busy = s.current || !startedRef.current || s.held;
        reply(busy ? `Reserved! You're number ${s.queue.length + 1} in line.` : "Reserved! It's starting now.");
        showToast(`${item.singer} reserved “${item.title}”`);
        maybeAutoStart();
        break;
      }
      case "remove":
        commit({ queue: s.queue.filter((q) => q.id !== msg.id) });
        break;
      case "move": {
        const i = s.queue.findIndex((q) => q.id === msg.id);
        const j = i + (msg.dir === -1 ? -1 : 1);
        if (i < 0 || j < 0 || j >= s.queue.length) return;
        const q = [...s.queue];
        [q[i], q[j]] = [q[j], q[i]];
        commit({ queue: q });
        break;
      }
      case "singNext": {
        const item = s.queue.find((q) => q.id === msg.id);
        if (!item) return;
        commit({ queue: [item, ...s.queue.filter((q) => q.id !== msg.id)] });
        break;
      }
      case "cmd":
        if (!startedRef.current) return reply("The TV hasn't started yet. Press OK on the TV remote first.");
        handleCommand(msg.cmd);
        break;
    }
  };

  // Keep the latest handlers reachable from listeners registered once.
  const api = useRef({ handleCommand, handlePhone, showScore, togglePlay, setVolume, stopSong, startNext, commit });
  api.current = { handleCommand, handlePhone, showScore, togglePlay, setVolume, stopSong, startNext, commit };

  // ---- setup --------------------------------------------------------------------

  // Saved queue from before a refresh.
  useEffect(() => {
    setOrigin(window.location.origin);
    const saved = loadSaved(code);
    stateRef.current = saved;
    setState(saved);
  }, [code]);

  // Let phones connect to this TV.
  useEffect(() => {
    let peer: PeerType | null = null;
    let closed = false;
    let retryTimer: number | undefined;
    let takenTries = 0;

    const connect = async () => {
      if (closed) return;
      setLink("connecting");
      try {
        const Peer = await loadPeer();
        if (closed) return;
        peer = new Peer(tvPeerId(code), { debug: 0 });
        peer.on("open", () => {
          takenTries = 0;
          setLink("ready");
        });
        peer.on("connection", (conn) => {
          conn.on("open", () => {
            conns.current.add(conn);
            setPhones(conns.current.size);
            conn.send({ t: "state", state: stateRef.current } satisfies TVMessage);
          });
          conn.on("data", (data) => api.current.handlePhone(conn, data));
          const drop = () => {
            conns.current.delete(conn);
            setPhones(conns.current.size);
          };
          conn.on("close", drop);
          conn.on("error", drop);
        });
        peer.on("disconnected", () => {
          // Lost the introduction server; phones already connected keep working.
          if (!closed && peer && !peer.destroyed) {
            setLink("offline");
            window.setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000);
          }
        });
        peer.on("error", (err: Error & { type?: string }) => {
          if (closed) return;
          if (err.type === "unavailable-id") {
            // After a refresh the old connection can linger for a few seconds.
            peer?.destroy();
            takenTries += 1;
            if (takenTries > 5) {
              setLink("taken");
              return;
            }
            retryTimer = window.setTimeout(connect, 4000);
          } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type || "")) {
            setLink("offline");
            peer?.destroy();
            retryTimer = window.setTimeout(connect, 5000);
          }
          // "peer-unavailable" etc. don't apply to the TV side.
        });
      } catch {
        setLink("offline");
        retryTimer = window.setTimeout(connect, 5000);
      }
    };
    connect();
    const currentConns = conns.current;
    return () => {
      closed = true;
      window.clearTimeout(retryTimer);
      currentConns.forEach((c) => c.close());
      currentConns.clear();
      peer?.destroy();
    };
  }, [code]);

  // The official YouTube player.
  useEffect(() => {
    let destroyed = false;
    loadYouTubeApi()
      .then((YT) => {
        if (destroyed || !playerHostRef.current) return;
        const host = document.createElement("div");
        playerHostRef.current.appendChild(host);
        playerRef.current = new YT.Player(host, {
          width: "100%",
          height: "100%",
          // Official options for a clean screen: no control bar, no keyboard shortcuts
          // (the TV remote and phones drive it), no annotations, related videos from the same channel only.
          playerVars: { autoplay: 1, controls: 0, disablekb: 1, rel: 0, playsinline: 1, fs: 0, iv_load_policy: 3 },
          events: {
            onReady: (e) => e.target.setVolume(stateRef.current.volume),
            onStateChange: (e) => {
              const s = stateRef.current;
              if (s.phase !== "playing") return;
              if (e.data === YT_STATE.PLAYING && !s.isPlaying) api.current.commit({ isPlaying: true });
              else if (e.data === YT_STATE.PAUSED && s.isPlaying) api.current.commit({ isPlaying: false });
              else if (e.data === YT_STATE.ENDED) api.current.showScore();
            },
            onError: (e) => {
              const title = stateRef.current.current?.title ?? "This song";
              setToast(`Skipping “${title}”: ${describeYTError(e.data)}.`);
              window.setTimeout(() => setToast(""), 7000);
              timers.current.push(window.setTimeout(() => api.current.startNext(), 3000));
            },
          },
        });
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      destroyed = true;
      playerRef.current?.destroy();
      playerRef.current = null;
    };
  }, []);

  // TV remote keys.
  useEffect(() => {
    if (!started) return;
    const onKey = (e: KeyboardEvent) => {
      const a = api.current;
      switch (e.key) {
        case "Enter":
        case " ":
        case "MediaPlayPause":
          e.preventDefault();
          a.togglePlay();
          break;
        case "ArrowRight":
        case "MediaTrackNext":
          e.preventDefault();
          a.handleCommand({ type: "next" });
          break;
        case "ArrowLeft":
          e.preventDefault();
          a.handleCommand({ type: "restart" });
          break;
        case "ArrowUp":
          e.preventDefault();
          a.setVolume(stateRef.current.volume + 10, false);
          break;
        case "ArrowDown":
          e.preventDefault();
          a.setVolume(stateRef.current.volume - 10, false);
          break;
        case "MediaStop":
          e.preventDefault();
          a.stopSong();
          break;
        case "f":
          toggleFullscreen();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [started]);

  useEffect(() => () => clearTimers(), []);

  const start = () => {
    startedRef.current = true;
    setStarted(true);
    toggleFullscreen(true);
    // A TV refreshed mid-song picks that song up again.
    if (stateRef.current.current) beginIntro();
    else maybeAutoStart();
  };

  const clearList = () => {
    if (window.confirm("Clear all reserved songs?")) commit({ queue: [], current: null });
  };

  const { phase, current, queue, held } = state;
  const joinUrl = origin ? `${origin}/r/${code}` : "";
  const shortHost = origin.replace(/^https?:\/\//, "");
  const linkText =
    link === "ready"
      ? phones === 1
        ? "1 phone connected"
        : `${phones} phones connected`
      : link === "connecting"
        ? "Getting the room ready…"
        : link === "taken"
          ? "This room code is open on another screen. Close it there, or pick a new room code."
          : "Phones can't connect right now. Check the TV's internet; it will keep trying.";

  return (
    <main className="tv">
      <div className="stage">
        <div ref={playerHostRef} className={`player ${phase === "playing" && started ? "" : "player-hidden"}`} />

        {!started && (
          <div className="screen start-screen">
            <h1 className="brand tv-brand">
              <span className="mic">🎤</span> Videoke Night
            </h1>
            <p className="tv-sub">Room code</p>
            <div className="tv-code">{code}</div>
            <button className="btn btn-primary btn-huge" autoFocus onClick={start}>
              Press OK to start
            </button>
            <div className="row">
              <button className="btn btn-ghost" onClick={onNewRoom}>
                New room code
              </button>
              {(queue.length > 0 || current) && (
                <button className="btn btn-ghost" onClick={clearList}>
                  Clear saved songs ({queue.length + (current ? 1 : 0)})
                </button>
              )}
            </div>
            <p className={`tv-note ${link === "ready" ? "" : "warn"}`}>{linkText}</p>
            {error && <p className="tv-error">{error}</p>}
          </div>
        )}

        {started && phase === "lobby" && (
          <div className="screen lobby">
            <div className="lobby-left">
              <h1 className="brand tv-brand">
                <span className="mic">🎤</span> Videoke Night
              </h1>
              {joinUrl && (
                <div className="qr-big">
                  <QRCodeSVG value={joinUrl} size={512} marginSize={2} style={{ width: "100%", height: "auto" }} />
                </div>
              )}
              <p className="tv-sub">Scan to reserve songs, or go to</p>
              <p className="tv-url">
                {shortHost}/r/<b>{code}</b>
              </p>
            </div>
            <div className="lobby-right">
              <h2 className="tv-h2">{queue.length ? "Up next" : "No songs reserved yet"}</h2>
              {queue.length === 0 && <p className="tv-sub">Grab your phone and pick the first song!</p>}
              {held && queue.length > 0 && (
                <p className="tv-hint">Paused. Press Play on a phone, or OK on the TV remote, to start.</p>
              )}
              <ol className="tv-list">
                {queue.slice(0, 7).map((s) => (
                  <li key={s.id}>
                    <span className="tv-singer">{s.singer}</span>
                    <span className="tv-title">{s.title}</span>
                  </li>
                ))}
              </ol>
              {queue.length > 7 && <p className="tv-sub">+ {queue.length - 7} more</p>}
              <p className={`tv-note ${link === "ready" ? "" : "warn"}`}>{linkText}</p>
              {error && <p className="tv-error">{error}</p>}
            </div>
          </div>
        )}

        {started && phase === "intro" && current && (
          <div className="screen intro">
            <p className="tv-sub">Up next</p>
            <div className="intro-singer">{current.singer}</div>
            <div className="intro-title">{current.title}</div>
            <div className="intro-count">{countdown > 0 ? countdown : "🎶"}</div>
            <p className="tv-sub">Get the mic ready! Press Play to start now.</p>
          </div>
        )}

        {started && phase === "score" && current && (
          <div className="screen score">
            <p className="tv-sub">{current.singer}&apos;s score</p>
            <div className="score-num">{score}</div>
            <div className="score-line">{scoreLine(score)}</div>
            <p className="tv-sub small">{queue.length ? `Next: ${queue[0].singer}` : "Reserve another song!"}</p>
          </div>
        )}
      </div>

      {started && (
        <footer className="tv-bar">
          <div className="bar-now">
            {current && phase !== "lobby" ? (
              <>
                <span className="bar-label">Now singing</span>
                <span className="bar-singer">{current.singer}</span>
                <span className="bar-title">{current.title}</span>
              </>
            ) : (
              <span className="bar-label">Waiting for songs</span>
            )}
          </div>
          <div className="bar-next">
            {toast ? (
              <span className="bar-toast">{toast}</span>
            ) : queue.length && phase !== "lobby" ? (
              <>
                <span className="bar-label">Next</span>
                <span className="bar-singer">{queue[0].singer}</span>
                <span className="bar-title">{queue[0].title}</span>
              </>
            ) : null}
          </div>
          <div className="bar-room">
            <div className="bar-code">
              <span className="bar-label">Room</span>
              <b>{code}</b>
              <span className={`dot ${link === "ready" ? "ok" : "bad"}`} title={linkText} />
            </div>
            {joinUrl && (
              <div className="qr-small">
                <QRCodeSVG value={joinUrl} size={160} marginSize={1} style={{ width: "100%", height: "100%" }} />
              </div>
            )}
          </div>
        </footer>
      )}
    </main>
  );
}

function toggleFullscreen(enterOnly = false) {
  try {
    const doc = document as Document & { webkitFullscreenElement?: Element };
    const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
    if (!document.fullscreenElement && !doc.webkitFullscreenElement) {
      if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
      else el.webkitRequestFullscreen?.();
    } else if (!enterOnly) {
      document.exitFullscreen?.().catch(() => {});
    }
  } catch {
    // Some TV browsers don't support full screen; the page still fills the window.
  }
}
