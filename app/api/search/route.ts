import { NextResponse } from "next/server";
import { decodeEntities } from "@/lib/youtube";
import { discoverMirrors, keylessSearch, type Mirror } from "@/lib/keylessSearch";
import type { Song } from "@/lib/types";

export const dynamic = "force-dynamic";

/*
 * Song search for the phones.
 * - No key (default): public Invidious/Piped mirrors, several tried at once.
 * - Optional: if YOUTUBE_API_KEY is set, the official YouTube Data API is used instead.
 */

const DAY = 24 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; results: Song[] }>();
let mirrors: { at: number; list: Mirror[] } | null = null;
const goodMirrors: string[] = []; // mirrors that answered recently, newest first

async function getMirrors(): Promise<Mirror[]> {
  if (!mirrors || Date.now() - mirrors.at > 60 * 60 * 1000) {
    mirrors = { at: Date.now(), list: await discoverMirrors() };
  }
  return mirrors.list;
}

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const key = process.env.YOUTUBE_API_KEY;
  if (params.has("status")) return NextResponse.json({ enabled: true, source: key ? "youtube" : "mirrors" });

  const q = (params.get("q") || "").trim().slice(0, 100);
  if (!q) return NextResponse.json({ results: [] });

  const cacheKey = `${key ? "yt" : "m"}:${q.toLowerCase()}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < DAY) return respond(hit.results);

  try {
    const results = key ? await youtubeSearch(q, key) : await mirrorSearch(q);
    cache.set(cacheKey, { at: Date.now(), results });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return respond(results);
  } catch (e) {
    // Tell the phone which mirrors to try itself; phones aren't blocked the way servers sometimes are.
    const list = key ? [] : await getMirrors().catch(() => []);
    return NextResponse.json(
      { error: (e as Error).message, mirrors: list.slice(0, 16), preferred: goodMirrors.slice(0, 3) },
      { status: 502 },
    );
  }
}

async function mirrorSearch(q: string): Promise<Song[]> {
  const list = await getMirrors();
  const { results, mirror } = await keylessSearch(q, list, { preferred: goodMirrors.slice(0, 3) });
  const i = goodMirrors.indexOf(mirror);
  if (i >= 0) goodMirrors.splice(i, 1);
  goodMirrors.unshift(mirror);
  goodMirrors.length = Math.min(goodMirrors.length, 5);
  return results;
}

async function youtubeSearch(q: string, key: string): Promise<Song[]> {
  const query = /karaoke|videoke|minus one|instrumental/i.test(q) ? q : `${q} karaoke`;
  const params = new URLSearchParams({
    part: "snippet",
    type: "video",
    videoEmbeddable: "true",
    maxResults: "20",
    q: query,
    key,
  });
  const region = process.env.YOUTUBE_REGION;
  if (region && /^[A-Z]{2}$/.test(region)) params.set("regionCode", region);
  const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params}`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(
      res.status === 403
        ? "YouTube search limit reached for today, or the API key isn't allowed."
        : "YouTube search failed. Try again in a moment.",
    );
  }
  const data = await res.json();
  type Item = {
    id?: { videoId?: string };
    snippet?: { title?: string; channelTitle?: string; liveBroadcastContent?: string };
  };
  return ((data.items ?? []) as Item[])
    .filter((it) => it.id?.videoId && it.snippet?.liveBroadcastContent !== "live")
    .map((it) => ({
      videoId: it.id!.videoId!,
      title: decodeEntities(it.snippet?.title ?? ""),
      channel: decodeEntities(it.snippet?.channelTitle ?? ""),
      thumbnail: `https://i.ytimg.com/vi/${it.id!.videoId}/mqdefault.jpg`,
    }));
}

function respond(results: Song[]) {
  return NextResponse.json(
    { results },
    { headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" } },
  );
}
