/** A 5-digit "song number" like a videoke song book. Same video, same number. */
export function songNumber(videoId: string): string {
  let h = 2166136261;
  for (let i = 0; i < videoId.length; i++) {
    h ^= videoId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return String(10000 + ((h >>> 0) % 90000));
}

/** Two-digit LED style, e.g. 3 -> "03". */
export function led2(n: number): string {
  return String(Math.max(0, Math.min(99, n))).padStart(2, "0");
}
