export interface Song {
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
}

export interface QueueItem extends Song {
  id: string;
  singer: string;
  addedBy: string; // the phone that reserved it
  addedAt: number;
}

export interface SungItem extends Song {
  id: string;
  singer: string;
  score: number | null; // null when the song was skipped
  mic: boolean; // scored from a phone's mic, not just for fun
  at: number;
}

export type Phase = "lobby" | "intro" | "playing" | "score";

/** Everything the TV shares with the phones. The TV is the only source of truth. */
export interface RoomState {
  code: string;
  phase: Phase;
  current: QueueItem | null;
  queue: QueueItem[]; // waiting songs, in order
  history: SungItem[]; // newest first, sung tonight
  isPlaying: boolean;
  volume: number;
  muted: boolean;
  held: boolean; // stopped by someone; waits for Play
  lastScore: { singer: string; score: number; mic: boolean } | null;
}

export type CommandType = "play" | "pause" | "toggle" | "next" | "stop" | "restart" | "volume" | "mute" | "seek";

export interface Command {
  type: CommandType;
  value?: number;
}

/** What a phone's mic heard during one song, totals so far. */
export interface MicStats {
  songId: string;
  frames: number;
  voiced: number;
  steady: number;
}

export const REACTIONS = ["👏", "🎉", "❤️", "🔥", "😂", "🎤"] as const;

/** Phone -> TV */
export type PhoneMessage =
  | { t: "hello" }
  | { t: "ping" }
  | { t: "add"; song: Song; singer: string; addedBy: string }
  | { t: "remove"; id: string }
  | { t: "move"; id: string; dir: -1 | 1 }
  | { t: "singNext"; id: string }
  | { t: "cmd"; cmd: Command }
  | { t: "react"; emoji: string; from: string }
  | { t: "mic"; stats: MicStats };

/** TV -> phone */
export type TVMessage =
  | { t: "state"; state: RoomState }
  | { t: "progress"; songId: string; pos: number; dur: number }
  | { t: "pong" }
  | { t: "notice"; text: string };

/** Best score per singer tonight, highest first. */
export function leaderboard(history: SungItem[]) {
  const best = new Map<string, { singer: string; best: number; songs: number }>();
  for (const h of history) {
    if (h.score == null) continue;
    const key = h.singer.toLowerCase();
    const e = best.get(key) ?? { singer: h.singer, best: 0, songs: 0 };
    e.best = Math.max(e.best, h.score);
    e.songs += 1;
    best.set(key, e);
  }
  return [...best.values()].sort((a, b) => b.best - a.best || b.songs - a.songs);
}
