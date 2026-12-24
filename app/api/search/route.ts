import { NextResponse } from "next/server";
import { decodeEntities } from "@/lib/youtube";
import type { Song } from "@/lib/types";

export const dynamic = "force-dynamic";

// Song search through the official YouTube Data API v3.
// Each search costs 100 of the free 10,000 daily quota units, so results are
// cached for a day on Vercel's edge and in memory here.
const cache = new Map<string, { at: number; results: Song[] }>();
const DAY = 24 * 60 * 60 * 1000;

export async function GET(req: Request) {
  const params0 = new URL(req.url).searchParams;
  const key = process.env.YOUTUBE_API_KEY;
  // Phones ask this first to decide whether to show the search box.
  if (params0.has("status")) return NextResponse.json({ enabled: Boolean(key) });

  const q = (params0.get("q") || "").trim().slice(0, 100);
  if (!q) return NextResponse.json({ results: [] });

  if (!key) {
    return NextResponse.json(
      { error: "Song search isn't set up yet (no YouTube API key). You can still paste a YouTube link." },
      { status: 503, headers: { "x-search-disabled": "1" } },
    );
  }

  const query = /karaoke|videoke|minus one|instrumental/i.test(q) ? q : `${q} karaoke`;
  const cacheKey = query.toLowerCase();
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < DAY) return respond(hit.results);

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
    const quota = res.status === 403;
    return NextResponse.json(
      {
        error: quota
          ? "YouTube search limit reached for today, or the API key isn't allowed. You can still paste a YouTube link."
          : "YouTube search failed. Try again in a moment.",
      },
      { status: 502 },
    );
  }
  const data = await res.json();
  type Item = {
    id?: { videoId?: string };
    snippet?: { title?: string; channelTitle?: string; thumbnails?: Record<string, { url?: string }>; liveBroadcastContent?: string };
  };
  const results: Song[] = ((data.items ?? []) as Item[])
    .filter((it) => it.id?.videoId && it.snippet?.liveBroadcastContent !== "live")
    .map((it) => ({
      videoId: it.id!.videoId!,
      title: decodeEntities(it.snippet?.title ?? ""),
      channel: decodeEntities(it.snippet?.channelTitle ?? ""),
      thumbnail:
        it.snippet?.thumbnails?.medium?.url ||
        it.snippet?.thumbnails?.default?.url ||
        `https://i.ytimg.com/vi/${it.id!.videoId}/mqdefault.jpg`,
    }));
  cache.set(cacheKey, { at: Date.now(), results });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return respond(results);
}

function respond(results: Song[]) {
  return NextResponse.json(
    { results },
    { headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" } },
  );
}
