/*
 * Moving scenery behind the TV screens, like the looping landscapes a
 * videoke machine plays between songs: the sky turns from day to sunset to
 * night, clouds drift, and hills and sea scroll by. Plain shapes and CSS
 * transforms only, so it stays light on TV browsers.
 */

function rand(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/** A ridge that repeats every 1000 units, drawn twice so it can loop. */
function ridge(seed: number, base: number, amp: number, steps: number): string {
  const r = rand(seed);
  const ys: number[] = [];
  for (let i = 0; i < steps; i++) ys.push(base - r() * amp);
  ys.push(ys[0]); // ends where it starts, so the loop is seamless
  const pts: string[] = [];
  for (let copy = 0; copy < 2; copy++) {
    ys.forEach((y, i) => {
      if (copy === 1 && i === 0) return;
      const x = copy * 1000 + (i / steps) * 1000;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    });
  }
  return `M0,300 L${pts.join(" L")} L2000,300 Z`;
}

/** Smooth rolling hills with curves. */
function hills(seed: number, base: number, amp: number, n: number): string {
  const r = rand(seed);
  const ys: number[] = [];
  for (let i = 0; i < n; i++) ys.push(base - r() * amp);
  const seg = 1000 / n;
  let d = `M0,300 L0,${ys[0].toFixed(1)}`;
  for (let copy = 0; copy < 2; copy++) {
    for (let i = 0; i < n; i++) {
      const x0 = copy * 1000 + i * seg;
      const y0 = ys[i];
      const y1 = ys[(i + 1) % n];
      d += ` C${(x0 + seg / 2).toFixed(1)},${y0.toFixed(1)} ${(x0 + seg / 2).toFixed(1)},${y1.toFixed(1)} ${(x0 + seg).toFixed(1)},${y1.toFixed(1)}`;
    }
  }
  return `${d} L2000,300 Z`;
}

const FAR = ridge(7, 170, 110, 14);
const MID = hills(21, 230, 60, 6);
const NEAR = hills(42, 268, 34, 5);

const STARS = (() => {
  const r = rand(99);
  return Array.from({ length: 40 }, () => ({ x: r() * 100, y: r() * 45, s: r() < 0.2 ? 3 : 2 }));
})();

function Cloud({ className }: { className: string }) {
  return (
    <svg className={`cloud ${className}`} viewBox="0 0 200 80" aria-hidden>
      <path d="M20 70 Q0 70 8 54 Q12 38 34 42 Q40 18 70 24 Q90 4 118 20 Q150 10 160 38 Q192 36 192 56 Q192 70 172 70 Z" />
    </svg>
  );
}

export default function Scenery() {
  return (
    <div className="scenery" aria-hidden>
      <div className="sky sky-day" />
      <div className="sky sky-sunset" />
      <div className="sky sky-night">
        {STARS.map((s, i) => (
          <span key={i} className="star-dot" style={{ left: `${s.x}%`, top: `${s.y}%`, width: s.s, height: s.s }} />
        ))}
      </div>
      <div className="sun" />
      <Cloud className="c1" />
      <Cloud className="c2" />
      <Cloud className="c3" />
      <Cloud className="c4" />
      <div className="layer far">
        <svg viewBox="0 0 2000 300" preserveAspectRatio="none">
          <path d={FAR} />
        </svg>
      </div>
      <div className="layer mid">
        <svg viewBox="0 0 2000 300" preserveAspectRatio="none">
          <path d={MID} />
        </svg>
      </div>
      <div className="sea">
        <div className="waves w1" />
        <div className="waves w2" />
      </div>
      <div className="layer near">
        <svg viewBox="0 0 2000 300" preserveAspectRatio="none">
          <path d={NEAR} />
        </svg>
      </div>
      <div className="shade" />
    </div>
  );
}
