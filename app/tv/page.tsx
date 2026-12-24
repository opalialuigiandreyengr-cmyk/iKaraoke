"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { DataConnection, Peer as PeerType } from "peerjs";
import { Crown, ListMusic, Mic, Play, Smartphone, Star, Trophy, Volume2, VolumeX, Wifi, WifiOff } from "lucide-react";
import { led2, songNumber } from "@/lib/songNo";
import { playDing, playFanfare, unlockAudio } from "@/lib/fanfare";
import Scenery from "@/components/Scenery";
import {
  leaderboard,
  REACTIONS,
  type Command,
  type MicStats,
  type PhoneMessage,
  type QueueItem,
  type RoomState,
  type SungItem,
  type TVMessage,
} from "@/lib/types";
import { isValidRoomCode, makeRoomCode, normalizeRoomCode } from "@/lib/roomCode";
import { describeYTError, loadYouTubeApi, YT_STATE, type YTPlayer } from "@/lib/ytApi";
import { loadPeer, tvPeerId } from "@/lib/peer";
import { isVideoId } from "@/lib/youtube";
import { micScore } from "@/lib/micScore";

const ROOM_KEY = "videoke_tv_room";
const stateKey = (code: string) => `videoke_tv_state_${code}`;
const INTRO_SECONDS = 6;
const SCORE_SECONDS = 7;
const MAX_QUEUE = 200;
const MAX_HISTORY = 60;
const STALE_MS = 45_000; // drop phones we haven't heard from in this long

type LinkStatus = "connecting" | "ready" | "offline" | "taken";
interface Floater {
  id: number;
  emoji: string;
  left: number;
}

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
  return {
    code,
    phase: "lobby",
    current: null,
    queue: [],
    history: [],
    isPlaying: false,
    volume: 80,
    muted: false,
    held: false,
    lastScore: null,
  };
}

function loadSaved(code: string): RoomState {
  try {
    const raw = localStorage.getItem(stateKey(code));
    if (raw) {
      const s = JSON.parse(raw) as Partial<RoomState>;
      if (Array.isArray(s.queue)) {
        return {
          ...freshState(code),
          ...s,
          history: Array.isArray(s.history) ? s.history : [],
          code,
          phase: "lobby",
          isPlaying: false,
        };
      }
    }
  } catch {
    // ignore a broken save
  }
  return freshState(code);
}

function scoreLine(score: number) {
  if (score >= 98) return "Perfect! Pang-concert!";
  if (score >= 94) return "Excellent singing!";
  if (score >= 88) return "Great job!";
  if (score >= 78) return "Nice one!";
  return "Keep singing!";
}

const clip = (v: unknown, n: number) => String(v ?? "").slice(0, n);

function TV({ code, onNewRoom }: { code: string; onNewRoom: () => void }) {
  const [origin, setOrigin] = useState("");
  const [started, setStarted] = useState(false);
  const [state, setState] = useState<RoomState>(() => freshState(code));
  const [countdown, setCountdown] = useState(INTRO_SECONDS);
  const [shownScore, setShownScore] = useState(0);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [link, setLink] = useState<LinkStatus>("connecting");
  const [phones, setPhones] = useState(0);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [micLive, setMicLive] = useState(false);

  const stateRef = useRef<RoomState>(state);
  const playerRef = useRef<YTPlayer | null>(null);
  const playerHostRef = useRef<HTMLDivElement | null>(null);
  const startedRef = useRef(false);
  const conns = useRef(new Map<DataConnection, number>()); // connection -> last heard from
  const timers = useRef<number[]>([]);
  const toastTimer = useRef<number | undefined>(undefined);
  const micStats = useRef(new Map<string, MicStats>()); // song id -> best totals from any phone
  const floaterId = useRef(0);
  const lastReact = useRef(new Map<string, number>());
  const playStartedAt = useRef(0);

  // ---- state -----------------------------------------------------------------

  const broadcast = (msg: TVMessage) => {
    conns.current.forEach((_, c) => {
      if (c.open) {
        try {
          c.send(msg);
        } catch {
          // a dropped phone; cleaned up by the stale check
        }
      }
    });
  };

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

  /** Moves the current song into tonight's history. */
  const archiveCurrent = (score: number | null, mic: boolean): SungItem[] => {
    const cur = stateRef.current.current;
    if (!cur) return stateRef.current.history;
    micStats.current.delete(cur.id);
    const item: SungItem = {
      id: cur.id,
      videoId: cur.videoId,
      title: cur.title,
      channel: cur.channel,
      thumbnail: cur.thumbnail,
      singer: cur.singer,
      score,
      mic,
      at: Date.now(),
    };
    return [item, ...stateRef.current.history.filter((h) => h.id !== cur.id)].slice(0, MAX_HISTORY);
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
    playStartedAt.current = Date.now();
    player.loadVideoById({ videoId: cur.videoId });
    player.setVolume(stateRef.current.volume);
    if (stateRef.current.muted) player.mute();
    else player.unMute();
    // Some TV browsers block playback until a button is pressed.
    timers.current.push(
      window.setTimeout(() => {
        const s = playerRef.current?.getPlayerState();
        if (stateRef.current.phase === "playing" && s !== YT_STATE.PLAYING && s !== YT_STATE.PAUSED) {
          showToast("Song not starting? Press OK on the TV remote, or Next on a phone.", 10000);
        }
      }, 12000),
    );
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

  /** Moves to the next reserved song. The current one (if any) goes to history as skipped. */
  const startNext = (finished = false) => {
    clearTimers();
    setMicLive(false);
    const history = finished ? stateRef.current.history : archiveCurrent(null, false);
    const [next, ...rest] = stateRef.current.queue;
    if (!next) {
      playerRef.current?.stopVideo();
      commit({ current: null, phase: "lobby", isPlaying: false, history });
      return;
    }
    commit({ current: next, queue: rest, held: false, history });
    beginIntro();
  };

  const maybeAutoStart = () => {
    const s = stateRef.current;
    if (startedRef.current && s.phase === "lobby" && !s.held && s.queue.length > 0) startNext();
  };

  const showScore = () => {
    clearTimers();
    const cur = stateRef.current.current;
    if (!cur) return startNext();
    const stats = micStats.current.get(cur.id);
    let score: number;
    let mic = false;
    if (stats && stats.frames >= 200) {
      // at least ~10 seconds of listening
      score = micScore(stats.frames, stats.voiced, stats.steady);
      mic = true;
    } else {
      score = Math.random() < 0.5 ? 86 + Math.floor(Math.random() * 9) : 95 + Math.floor(Math.random() * 6);
    }
    const history = archiveCurrent(score, mic);
    setMicLive(false);
    commit({ phase: "score", isPlaying: false, history, lastScore: { singer: cur.singer, score, mic } });
    if (!stateRef.current.muted) playFanfare(score, stateRef.current.volume);
    // Count up for drama, in time with the drum roll.
    let shown = 0;
    setShownScore(shown);
    const counter = window.setInterval(() => {
      shown = Math.min(score, shown + 2);
      setShownScore(shown);
      if (shown >= score) window.clearInterval(counter);
    }, 24);
    timers.current.push(counter);
    timers.current.push(window.setTimeout(() => startNext(true), SCORE_SECONDS * 1000));
  };

  const stopSong = () => {
    clearTimers();
    playerRef.current?.stopVideo();
    const history = archiveCurrent(null, false);
    setMicLive(false);
    commit({ current: null, phase: "lobby", isPlaying: false, held: true, history });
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

  const seekBy = (delta: number) => {
    const p = playerRef.current;
    if (!p || stateRef.current.phase !== "playing") return;
    const dur = p.getDuration() || 0;
    const to = Math.max(0, Math.min(dur ? dur - 1 : Infinity, (p.getCurrentTime() || 0) + delta));
    p.seekTo(to, true);
    showToast(delta > 0 ? `Forward ${delta}s` : `Back ${-delta}s`, 1500);
  };

  const handleCommand = (cmd: Command) => {
    if (!startedRef.current) return;
    const phase = stateRef.current.phase;
    const player = playerRef.current;
    switch (cmd.type) {
      case "play":
        if (phase === "lobby") {
          commit({ held: false });
          startNext();
        } else if (phase === "score") startNext(true);
        else if (phase === "intro") playCurrent();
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
        if (phase === "score") startNext(true);
        else startNext();
        break;
      case "stop":
        stopSong();
        break;
      case "restart":
        if (phase === "playing" && player) {
          micStats.current.delete(stateRef.current.current?.id ?? "");
          player.seekTo(0, true);
          player.playVideo();
        } else if (phase === "intro") playCurrent();
        break;
      case "seek":
        if (typeof cmd.value === "number" && Math.abs(cmd.value) <= 60) seekBy(Math.round(cmd.value));
        break;
      case "volume":
        if (typeof cmd.value === "number") setVolume(cmd.value, false);
        break;
      case "mute":
        setVolume(stateRef.current.volume, !stateRef.current.muted);
        break;
    }
  };

  const addFloater = (emoji: string) => {
    const id = ++floaterId.current;
    setFloaters((f) => [...f.slice(-14), { id, emoji, left: 5 + Math.random() * 55 }]);
    window.setTimeout(() => setFloaters((f) => f.filter((x) => x.id !== id)), 3000);
  };

  // ---- messages from phones -----------------------------------------------------

  const handlePhone = (conn: DataConnection, raw: unknown) => {
    conns.current.set(conn, Date.now());
    const msg = raw as PhoneMessage;
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;
    const s = stateRef.current;
    const reply = (text: string) => {
      if (conn.open) conn.send({ t: "notice", text } satisfies TVMessage);
    };
    switch (msg.t) {
      case "hello":
        if (conn.open) conn.send({ t: "state", state: s } satisfies TVMessage);
        break;
      case "ping":
        if (conn.open) conn.send({ t: "pong" } satisfies TVMessage);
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
        showToast(`${item.singer} reserved ${songNumber(item.videoId)} “${item.title}”`);
        if (s.phase !== "playing" && !s.muted) playDing(s.volume);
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
      case "react": {
        if (!(REACTIONS as readonly string[]).includes(msg.emoji)) return;
        const from = clip(msg.from, 64);
        const last = lastReact.current.get(from) ?? 0;
        if (Date.now() - last < 350) return; // gentle rate limit per phone
        lastReact.current.set(from, Date.now());
        addFloater(msg.emoji);
        break;
      }
      case "mic": {
        const st = msg.stats;
        const cur = s.current;
        if (!st || !cur || st.songId !== cur.id || s.phase !== "playing") return;
        const nums = [st.frames, st.voiced, st.steady];
        if (!nums.every((n) => Number.isFinite(n) && n >= 0)) return;
        // Can't have heard more than the song has been playing (50 ms frames, with slack).
        const maxFrames = ((Date.now() - playStartedAt.current) / 50) * 1.2 + 40;
        const frames = Math.min(st.frames, maxFrames);
        const prev = micStats.current.get(cur.id);
        if (!prev || frames > prev.frames) {
          micStats.current.set(cur.id, {
            songId: cur.id,
            frames,
            voiced: Math.min(st.voiced, frames),
            steady: Math.min(st.steady, st.voiced, frames),
          });
        }
        setMicLive(true);
        break;
      }
    }
  };

  // Keep the latest handlers reachable from listeners registered once.
  const api = useRef({ handleCommand, handlePhone, showScore, togglePlay, setVolume, stopSong, startNext, commit, broadcast });
  api.current = { handleCommand, handlePhone, showScore, togglePlay, setVolume, stopSong, startNext, commit, broadcast };

  // ---- setup --------------------------------------------------------------------

  // Saved song list from before a refresh.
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
    const map = conns.current;

    const dropConn = (conn: DataConnection) => {
      if (map.delete(conn)) setPhones(map.size);
    };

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
            map.set(conn, Date.now());
            setPhones(map.size);
            conn.send({ t: "state", state: stateRef.current } satisfies TVMessage);
          });
          conn.on("data", (data) => api.current.handlePhone(conn, data));
          conn.on("close", () => dropConn(conn));
          conn.on("error", () => dropConn(conn));
        });
        peer.on("disconnected", () => {
          // Lost the introduction server; phones already connected keep working.
          if (!closed && peer && !peer.destroyed) {
            setLink("offline");
            retryTimer = window.setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000);
          }
        });
        peer.on("error", (err: Error & { type?: string }) => {
          if (closed) return;
          if (err.type === "unavailable-id") {
            // After a refresh the old connection can linger for a few seconds.
            peer?.destroy();
            takenTries += 1;
            if (takenTries > 6) {
              setLink("taken");
              return;
            }
            retryTimer = window.setTimeout(connect, 4000);
          } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type || "")) {
            setLink("offline");
            peer?.destroy();
            retryTimer = window.setTimeout(connect, 5000);
          }
        });
      } catch {
        setLink("offline");
        retryTimer = window.setTimeout(connect, 5000);
      }
    };
    connect();

    // Forget phones that went quiet (locked screens often don't say goodbye).
    const sweep = window.setInterval(() => {
      const now = Date.now();
      map.forEach((last, conn) => {
        if (now - last > STALE_MS || !conn.open) {
          conn.close();
          dropConn(conn);
        }
      });
    }, 10_000);

    // Back online after a wifi drop: get a fresh connection right away.
    const onOnline = () => {
      if (peer?.disconnected && !peer.destroyed) peer.reconnect();
    };
    window.addEventListener("online", onOnline);

    return () => {
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(sweep);
      window.removeEventListener("online", onOnline);
      map.forEach((_, c) => c.close());
      map.clear();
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

  // Song progress for the phones.
  useEffect(() => {
    const t = window.setInterval(() => {
      const s = stateRef.current;
      const p = playerRef.current;
      if (s.phase !== "playing" || !s.current || !p) return;
      try {
        api.current.broadcast({
          t: "progress",
          songId: s.current.id,
          pos: Math.round(p.getCurrentTime() || 0),
          dur: Math.round(p.getDuration() || 0),
        });
      } catch {
        // player not ready yet
      }
    }, 2000);
    return () => window.clearInterval(t);
  }, []);

  // Keep the TV screen awake while the room is open.
  useEffect(() => {
    if (!started) return;
    let lock: { release(): Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } };
    const request = () => {
      nav.wakeLock
        ?.request("screen")
        .then((l) => (lock = l))
        .catch(() => {});
    };
    request();
    const onVis = () => document.visibilityState === "visible" && request();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      lock?.release().catch(() => {});
    };
  }, [started]);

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
    unlockAudio();
    startedRef.current = true;
    setStarted(true);
    toggleFullscreen(true);
    // A TV refreshed mid-song picks that song up again.
    if (stateRef.current.current) beginIntro();
    else maybeAutoStart();
  };

  const clearList = () => {
    if (window.confirm("Clear all reserved songs and tonight's scores?")) {
      commit({ queue: [], current: null, history: [], lastScore: null });
    }
  };

  const { phase, current, queue, held, history, lastScore, muted } = state;
  const joinUrl = origin ? `${origin}/r/${code}` : "";
  const shortHost = origin.replace(/^https?:\/\//, "");
  const top = leaderboard(history).slice(0, 3);
  const saved = queue.length + (current ? 1 : 0) + history.length;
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

  const stars = !lastScore ? 0 : lastScore.score >= 95 ? 5 : lastScore.score >= 90 ? 4 : lastScore.score >= 85 ? 3 : lastScore.score >= 75 ? 2 : 1;
  const nowNo = current && phase !== "lobby" ? songNumber(current.videoId) : null;

  return (
    <main className="tv vk">
      <div className="stage">
        <div ref={playerHostRef} className={`player ${phase === "playing" && started ? "" : "player-hidden"}`} />
        {!(started && phase === "playing") && <Scenery />}

        {!started && (
          <div className="screen start-screen vk-bg">
            <div className="ik-logo vk-logo">
              <Mic className="brand-icon" />
              <span>
                <span className="i">i</span>Karaoke
              </span>
            </div>
            <div className="vk-panel vk-room">
              <div className="vk-label">ROOM CODE</div>
              <div className="led led-xl">{code}</div>
            </div>
            <button className="btn btn-huge vk-start" autoFocus onClick={start}>
              <Play className="ic" /> PRESS OK TO START
            </button>
            <div className="row">
              <button className="btn btn-ghost" onClick={onNewRoom}>
                New room code
              </button>
              {saved > 0 && (
                <button className="btn btn-ghost" onClick={clearList}>
                  Clear songs and scores
                </button>
              )}
            </div>
            <p className={`tv-note ${link === "ready" ? "" : "warn"}`}>
              {link === "ready" ? <Wifi className="ic" /> : <WifiOff className="ic" />} {linkText}
            </p>
            {error && <p className="tv-error">{error}</p>}
          </div>
        )}

        {started && phase === "lobby" && (
          <div className="screen lobby vk-bg">
            <div className="lobby-left">
              <div className="ik-logo vk-logo">
                <Mic className="brand-icon" />
                <span>
                <span className="i">i</span>Karaoke
              </span>
              </div>
              {joinUrl && (
                <div className="qr-big">
                  <QRCodeSVG value={joinUrl} size={512} marginSize={2} style={{ width: "100%", height: "auto" }} />
                </div>
              )}
              <p className="vk-label">SCAN TO RESERVE</p>
              <p className="tv-url">
                {shortHost}/r/<b>{code}</b>
              </p>
            </div>
            <div className="lobby-right">
              <div className="vk-panel">
                <div className="vk-panel-head">
                  <span>
                    <ListMusic className="ic" /> RESERVED SONGS
                  </span>
                  <span className="led led-md">{led2(queue.length)}</span>
                </div>
                {queue.length === 0 ? (
                  <div className="vk-empty">
                    <b>RESERVE NA!</b> Pick a song on your phone.
                  </div>
                ) : (
                  <ol className="vk-rows">
                    {queue.slice(0, 7).map((s) => (
                      <li key={s.id}>
                        <span className="led led-sm">{songNumber(s.videoId)}</span>
                        <span className="vk-title">{s.title}</span>
                        <span className="vk-singer">{s.singer}</span>
                      </li>
                    ))}
                  </ol>
                )}
                {queue.length > 7 && <div className="vk-more">+ {queue.length - 7} more</div>}
              </div>
              {held && queue.length > 0 && (
                <p className="tv-hint">Paused. Press Play on a phone, or OK on the TV remote, to start.</p>
              )}
              {top.length > 0 && (
                <div className="vk-panel vk-top">
                  <div className="vk-panel-head">
                    <span>
                      <Trophy className="ic" /> TOP SINGERS
                    </span>
                  </div>
                  <ol className="vk-rows">
                    {top.map((t, i) => (
                      <li key={t.singer}>
                        <span className="vk-rank">{i === 0 ? <Crown className="ic gold" /> : i + 1}</span>
                        <span className="vk-title">{t.singer}</span>
                        <span className="led led-sm">{t.best}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              <p className={`tv-note ${link === "ready" ? "" : "warn"}`}>
                {link === "ready" ? <Smartphone className="ic" /> : <WifiOff className="ic" />} {linkText}
              </p>
              {error && <p className="tv-error">{error}</p>}
            </div>
          </div>
        )}

        {started && phase === "intro" && current && (
          <div className="screen intro vk-bg">
            <div className="vk-card">
            <div className="vk-label">NEXT SONG</div>
            <div className="led led-xxl">{songNumber(current.videoId)}</div>
            <div className="intro-title">{current.title}</div>
            {current.channel && <div className="intro-channel">{current.channel}</div>}
            <div className="vk-singer-card">
              <Mic className="ic" /> {current.singer}
            </div>
            <div className="vk-countdown">
              <span className="led led-lg">{countdown > 0 ? led2(countdown) : "GO"}</span>
            </div>
            <p className="tv-sub small">Turn on Mic score on your phone for a real score.</p>
            </div>
          </div>
        )}

        {started && phase === "score" && lastScore && (
          <div className="screen score vk-bg">
            <div className="vk-card">
            <div className="vk-label">YOUR SCORE</div>
            <div className="led led-score">{shownScore}</div>
            <div className="stars" aria-label={`${stars} of 5 stars`}>
              {[1, 2, 3, 4, 5].map((i) => (
                <Star key={i} className={`star ${shownScore >= lastScore.score && i <= stars ? "on" : ""}`} />
              ))}
            </div>
            <div className="score-line">{scoreLine(lastScore.score)}</div>
            <p className="tv-sub">
              {lastScore.singer} ·{" "}
              {lastScore.mic ? (
                <>
                  <Mic className="ic" /> scored from the phone mic
                </>
              ) : (
                "just for fun (turn on Mic score for a real one)"
              )}
            </p>
            <p className="tv-sub small">
              {queue.length ? `Next: ${songNumber(queue[0].videoId)} · ${queue[0].singer}` : "Reserve another song!"}
            </p>
            </div>
          </div>
        )}
      </div>

      {started && (
        <footer className="tv-bar vk-bar">
          <div className="floaters" aria-hidden>
            {floaters.map((f) => (
              <span key={f.id} className="floater" style={{ left: `${f.left}%` }}>
                {f.emoji}
              </span>
            ))}
          </div>
          <div className="vk-seg vk-now">
            <span className="vk-label">{micLive && phase === "playing" ? <Mic className="ic live" /> : "NOW"}</span>
            {nowNo && current ? (
              <>
                <span className="led led-sm">{nowNo}</span>
                <span className="bar-singer">{current.singer}</span>
                <span className="bar-title">{current.title}</span>
              </>
            ) : (
              <span className="led led-sm dim">-----</span>
            )}
          </div>
          <div className="vk-seg vk-next">
            {toast ? (
              <span className="bar-toast">{toast}</span>
            ) : queue.length && phase !== "lobby" ? (
              <>
                <span className="vk-label">NEXT</span>
                <span className="led led-sm">{songNumber(queue[0].videoId)}</span>
                <span className="bar-singer">{queue[0].singer}</span>
              </>
            ) : null}
          </div>
          <div className="vk-seg vk-counter">
            <span className="vk-label">RSV</span>
            <span className="led led-sm">{led2(queue.length)}</span>
          </div>
          <div className="vk-seg vk-counter">
            <span className="vk-label">{muted ? <VolumeX className="ic warn" /> : <Volume2 className="ic" />}</span>
            <span className="led led-sm">{muted ? "--" : led2(Math.round(state.volume / 5))}</span>
          </div>
          <div className="bar-room">
            <div className="bar-code">
              <span className="vk-label">ROOM</span>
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
