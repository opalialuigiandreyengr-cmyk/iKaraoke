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

export type Phase = "lobby" | "intro" | "playing" | "score";

/** Everything the TV shares with the phones. The TV is the only source of truth. */
export interface RoomState {
  code: string;
  phase: Phase;
  current: QueueItem | null;
  queue: QueueItem[]; // waiting songs, in order
  isPlaying: boolean;
  volume: number;
  muted: boolean;
  held: boolean; // stopped by someone; waits for Play
}

export type CommandType = "play" | "pause" | "toggle" | "next" | "stop" | "restart" | "volume" | "mute";

export interface Command {
  type: CommandType;
  value?: number;
}

/** Phone -> TV */
export type PhoneMessage =
  | { t: "hello" }
  | { t: "add"; song: Song; singer: string; addedBy: string }
  | { t: "remove"; id: string }
  | { t: "move"; id: string; dir: -1 | 1 }
  | { t: "singNext"; id: string }
  | { t: "cmd"; cmd: Command };

/** TV -> phone */
export type TVMessage =
  | { t: "state"; state: RoomState }
  | { t: "notice"; text: string };
