/*
 * A short synthesized fanfare for the score screen, like a videoke machine.
 * Made with the Web Audio API, so there are no sound files to load.
 */
let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    if (!ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new Ctx();
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

/** Call once from a button press so the TV browser allows sound later. */
export function unlockAudio() {
  audio();
}

function tone(c: AudioContext, freq: number, start: number, len: number, gain: number, type: OscillatorType = "square") {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(gain, start + 0.02);
  g.gain.setValueAtTime(gain, start + len - 0.05);
  g.gain.linearRampToValueAtTime(0, start + len);
  o.connect(g).connect(c.destination);
  o.start(start);
  o.stop(start + len + 0.02);
}

/** Drum roll then a chord; bigger for higher scores. volume 0..100. */
export function playFanfare(score: number, volume: number) {
  const c = audio();
  if (!c || volume <= 0) return;
  const v = 0.08 * (volume / 100);
  const t = c.currentTime + 0.05;
  // Drum roll while the score counts up.
  for (let i = 0; i < 16; i++) tone(c, 110 + (i % 2) * 8, t + i * 0.07, 0.05, v * 0.7, "triangle");
  const at = t + 1.2;
  const notes = score >= 94 ? [523.25, 659.25, 783.99, 1046.5] : score >= 85 ? [523.25, 659.25, 783.99] : [392, 493.88, 587.33];
  notes.forEach((f, i) => tone(c, f, at + i * 0.12, 0.18, v));
  notes.forEach((f) => tone(c, f, at + notes.length * 0.12, 0.9, v * 0.8));
}

export function playDing(volume: number) {
  const c = audio();
  if (!c || volume <= 0) return;
  const v = 0.06 * (volume / 100);
  tone(c, 880, c.currentTime + 0.02, 0.12, v, "sine");
  tone(c, 1320, c.currentTime + 0.14, 0.2, v, "sine");
}
