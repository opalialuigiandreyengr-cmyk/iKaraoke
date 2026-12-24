import type { Song } from "./types";
import { decodeEntities, isVideoId } from "./youtube";

/*
 * Keyless song search through public Invidious and Piped instances: free,
 * open-source YouTube front ends run by volunteers. They come and go, so we
 * ask several at once and take the first good answer. Results are only used
 * for their video ids; playback still uses YouTube's official player.
 */

export interface Mirror {
  kind: "invidious" | "piped";
  base: string; // https://host
}

// Fallbacks used when the live lists can't be fetched.
export const FALLBACK_MIRRORS: Mirror[] = [
  { kind: "invidious", base: "https://inv.nadeko.net" },
  { kind: "invidious", base: "https://invidious.nerdvpn.de" },
  { kind: "invidious", base: "https://yewtu.be" },
  { kind: "invidious", base: "https://invidious.f5.si" },
  { kind: "invidious", base: "https://inv.tux.pizza" },
  { kind: "piped", base: "https://pipedapi.kavin.rocks" },
  { kind: "piped", base: "https://pipedapi.adminforge.de" },
  { kind: "piped", base: "https://api.piped.private.coffee" },
];

const TIMEOUT_MS = 5000;
const BATCH = 3;

function karaokeQuery(q: string) {
  return /karaoke|videoke|minus one|instrumental/i.test(q) ? q : `${q} karaoke`;
}

function cleanBase(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    const url = new URL(u);
    if (url.protocol !== "https:") return null;
    return `https://${url.host}`;
  } catch {
    return null;
  }
}

/** Live list of instances that allow API use. Falls back to the built-in list. */
export async function discoverMirrors(fetcher: typeof fetch = fetch): Promise<Mirror[]> {
  const found: Mirror[] = [];
  const get = async (url: string) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetcher(url, { signal: ctrl.signal, cache: "no-store" });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };
  const [inv, piped] = await Promise.all([
    get("https://api.invidious.io/instances.json?sort_by=type,health"),
    get("https://piped-instances.kavin.rocks/"),
  ]);
  if (Array.isArray(inv)) {
    for (const row of inv) {
      const info = Array.isArray(row) ? row[1] : null;
      if (info?.type === "https" && info?.api === true) {
        const base = cleanBase(info.uri);
        if (base) found.push({ kind: "invidious", base });
      }
    }
  }
  if (Array.isArray(piped)) {
    for (const row of piped) {
      const base = cleanBase(row?.api_url);
      if (base) found.push({ kind: "piped", base });
    }
  }
  // Live entries first, then any built-in ones not already listed.
  const seen = new Set(found.map((m) => m.base));
  return [...found.slice(0, 12), ...FALLBACK_MIRRORS.filter((m) => !seen.has(m.base))];
}

async function searchOne(m: Mirror, q: string, fetcher: typeof fetch): Promise<Song[]> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const url =
      m.kind === "invidious"
        ? `${m.base}/api/v1/search?type=video&q=${encodeURIComponent(q)}`
        : `${m.base}/search?filter=videos&q=${encodeURIComponent(q)}`;
    const res = await fetcher(url, { signal: ctrl.signal, cache: "no-store", headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const songs = m.kind === "invidious" ? fromInvidious(data) : fromPiped(data);
    if (!songs.length) throw new Error("no results");
    return songs;
  } finally {
    clearTimeout(t);
  }
}

function song(videoId: string, title: unknown, channel: unknown): Song {
  return {
    videoId,
    title: decodeEntities(String(title ?? "")).slice(0, 200) || "YouTube video",
    channel: decodeEntities(String(channel ?? "")).slice(0, 100),
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
  };
}

function fromInvidious(data: unknown): Song[] {
  if (!Array.isArray(data)) return [];
  return data
    .filter((it) => it?.type === "video" && isVideoId(String(it.videoId)) && !it.liveNow)
    .map((it) => song(it.videoId, it.title, it.author));
}

function fromPiped(data: unknown): Song[] {
  const items = (data as { items?: unknown[] })?.items;
  if (!Array.isArray(items)) return [];
  const out: Song[] = [];
  for (const it of items as { type?: string; url?: string; title?: string; uploaderName?: string; duration?: number }[]) {
    if (it?.type !== "stream" || typeof it.url !== "string") continue;
    const id = it.url.match(/[?&]v=([A-Za-z0-9_-]{11})/)?.[1];
    if (id && it.duration !== -1) out.push(song(id, it.title, it.uploaderName));
  }
  return out;
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

/**
 * Asks mirrors a few at a time and returns the first good answer.
 * Mirrors that answered recently go first.
 */
export async function keylessSearch(
  q: string,
  mirrors: Mirror[],
  opts: { fetcher?: typeof fetch; preferred?: string[] } = {},
): Promise<{ results: Song[]; mirror: string }> {
  const fetcher = opts.fetcher ?? fetch;
  const query = karaokeQuery(q);
  const preferred = new Set(opts.preferred ?? []);
  const ordered = [...mirrors.filter((m) => preferred.has(m.base)), ...shuffle(mirrors.filter((m) => !preferred.has(m.base)))];
  for (let i = 0; i < ordered.length; i += BATCH) {
    const batch = ordered.slice(i, i + BATCH);
    try {
      return await Promise.any(
        batch.map(async (m) => ({ results: dedupe(await searchOne(m, query, fetcher)).slice(0, 20), mirror: m.base })),
      );
    } catch {
      // whole batch failed; try the next few
    }
  }
  throw new Error("All the free search servers are busy right now.");
}

function dedupe(songs: Song[]): Song[] {
  const seen = new Set<string>();
  return songs.filter((s) => (seen.has(s.videoId) ? false : (seen.add(s.videoId), true)));
}
