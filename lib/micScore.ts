/*
 * Mic scoring on the singer's phone, with the Web Audio API.
 * It listens for a pitched voice that is clearly louder than the room
 * (the TV music), and how steady that pitch is. It is a fun estimate of
 * how much and how steadily you sang, not a judge of the right notes.
 */

export interface MicFrameStats {
  frames: number;
  voiced: number;
  steady: number;
  level: number; // 0..1 for the meter
}

export interface MicScorer {
  stop(): void;
  reset(): void;
  stats(): MicFrameStats;
}

const FRAME_MS = 50;

export async function startMicScorer(onFrame?: (s: MicFrameStats) => void): Promise<MicScorer> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use the microphone.");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  await ctx.resume().catch(() => {});
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  let frames = 0;
  let voiced = 0;
  let steady = 0;
  let level = 0;
  let lastPitch = 0;
  const recent: number[] = []; // recent loudness, to learn how loud the room is

  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    recent.push(rms);
    if (recent.length > 200) recent.shift(); // about 10 seconds
    const sorted = [...recent].sort((a, b) => a - b);
    const floor = Math.max(0.004, sorted[Math.floor(sorted.length * 0.3)] ?? 0);

    frames += 1;
    level = Math.min(1, rms / 0.25);
    let isVoiced = false;
    if (rms > floor * 1.8 && rms > 0.01) {
      const pitch = detectPitch(buf, ctx.sampleRate);
      if (pitch > 80 && pitch < 1100) {
        isVoiced = true;
        voiced += 1;
        if (lastPitch && Math.abs(pitch - lastPitch) / lastPitch < 0.04) steady += 1;
        lastPitch = pitch;
      }
    }
    if (!isVoiced) lastPitch = 0;
    onFrame?.({ frames, voiced, steady, level });
  }, FRAME_MS);

  return {
    stop() {
      window.clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
    },
    reset() {
      frames = voiced = steady = 0;
      lastPitch = 0;
    },
    stats: () => ({ frames, voiced, steady, level }),
  };
}

/** Autocorrelation pitch estimate; returns 0 when there's no clear pitch. */
function detectPitch(buf: Float32Array, sampleRate: number): number {
  const n = buf.length;
  const minLag = Math.floor(sampleRate / 1100);
  const maxLag = Math.min(Math.floor(sampleRate / 80), n - 1);
  let best = 0;
  let bestLag = 0;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += buf[i] * buf[i];
  if (energy === 0) return 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0;
    for (let i = 0; i < n - lag; i++) c += buf[i] * buf[i + lag];
    if (c > best) {
      best = c;
      bestLag = lag;
    }
  }
  const clarity = best / energy;
  return clarity > 0.5 && bestLag ? sampleRate / bestLag : 0;
}

/** Score from mic totals: how much of the song had singing, plus steadiness. 60..100. */
export function micScore(frames: number, voiced: number, steady: number): number {
  if (frames <= 0) return 60;
  const coverage = Math.min(1, voiced / frames / 0.5); // singing half the song counts as full
  const steadiness = voiced ? steady / voiced : 0;
  return Math.max(60, Math.min(100, Math.round(60 + 30 * coverage + 10 * Math.min(1, steadiness * 1.6))));
}
