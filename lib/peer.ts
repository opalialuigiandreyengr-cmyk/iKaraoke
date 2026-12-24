// Phones and the TV talk directly over WebRTC using PeerJS. PeerJS's free
// public server only introduces them to each other; no account or key needed.
export const PEER_PREFIX = "videoke-night-v1-";

export function tvPeerId(code: string) {
  return `${PEER_PREFIX}${code}`;
}

export async function loadPeer() {
  const mod = await import("peerjs");
  return mod.default;
}
