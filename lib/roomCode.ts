// Letters only, without ones that are easy to mix up (I, O).
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";

export function makeRoomCode(length = 5): string {
  let out = "";
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export function normalizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8);
}

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z]{4,8}$/.test(code);
}
