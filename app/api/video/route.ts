import { NextResponse } from "next/server";
import { isVideoId } from "@/lib/youtube";

// Looks up a single video's title from a pasted link, using YouTube's public
// oEmbed endpoint (no API key needed).
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!isVideoId(id)) return NextResponse.json({ error: "That doesn't look like a YouTube link." }, { status: 400 });
  const res = await fetch(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
    { next: { revalidate: 86400 } },
  );
  if (!res.ok) {
    return NextResponse.json(
      { error: "That video can't be found or can't be played outside YouTube." },
      { status: 404 },
    );
  }
  const data = await res.json();
  return NextResponse.json({
    result: {
      videoId: id,
      title: String(data.title ?? "YouTube video"),
      channel: String(data.author_name ?? ""),
      thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    },
  });
}
