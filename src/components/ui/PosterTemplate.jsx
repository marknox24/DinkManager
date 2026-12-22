import { useEffect, useId, useRef, useState } from 'react';

// Stand-in posters for events without one: five pickleball designs in the
// brand colours, drawn as SVG (no download, sharp at any size). The design is
// picked from the event's id, so each event always gets the same one, and a
// list of events gets a mix. They fill any box (cards, the event page top)
// by cropping from the centre.

export const POSTER_TEMPLATE_COUNT = 5;

export function posterTemplateIndex(seed) {
  const s = String(seed || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % POSTER_TEMPLATE_COUNT;
}

// For a list of events: the same picks, except a card skips any design the
// four posterless cards before it already use, so a list shows all five
// before any repeats.
export function posterIndexesFor(events) {
  const picks = new Map();
  const recent = [];
  (events || []).forEach((e) => {
    if (!e || e.cover_photo_path) return;
    let i = posterTemplateIndex(e.id);
    for (let tries = 0; tries < POSTER_TEMPLATE_COUNT && recent.includes(i); tries += 1) i = (i + 1) % POSTER_TEMPLATE_COUNT;
    picks.set(e.id, i);
    recent.push(i);
    if (recent.length > POSTER_TEMPLATE_COUNT - 1) recent.shift();
  });
  return picks;
}

const BALL_HOLES = [
  [0, -0.58],
  [-0.55, -0.18],
  [0.55, -0.18],
  [-0.34, 0.47],
  [0.34, 0.47],
  [0, 0],
];

function Ball({ cx, cy, r, id, holes = '#8aa310' }) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill={`url(#${id}-ball)`} />
      <g fill={holes} opacity="0.5">
        {BALL_HOLES.map(([x, y], i) => (
          <circle key={i} cx={cx + x * r} cy={cy + y * r} r={r * (i === 5 ? 0.1 : 0.12)} />
        ))}
      </g>
    </g>
  );
}

function BallGradient({ id }) {
  return (
    <radialGradient id={`${id}-ball`} cx="35%" cy="30%" r="75%">
      <stop offset="0%" stopColor="#f4ff7a" />
      <stop offset="60%" stopColor="#d6ef2f" />
      <stop offset="100%" stopColor="#a9c21a" />
    </radialGradient>
  );
}

// 1. Court from above, teal.
function Court({ id }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1fd1bf" />
          <stop offset="100%" stopColor="#0c8a7f" />
        </linearGradient>
        <BallGradient id={id} />
      </defs>
      <rect x="-300" width="1080" height="200" fill={`url(#${id}-bg)`} />
      <g transform="rotate(-10 240 100)" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="3">
        <rect x="40" y="-10" width="400" height="220" rx="2" fill="#0f9e92" fillOpacity="0.35" />
        <line x1="240" y1="-10" x2="240" y2="210" strokeWidth="5" strokeOpacity="0.8" strokeDasharray="2 6" />
        <line x1="185" y1="-10" x2="185" y2="210" />
        <line x1="295" y1="-10" x2="295" y2="210" />
        <line x1="40" y1="100" x2="185" y2="100" />
        <line x1="295" y1="100" x2="440" y2="100" />
      </g>
      <ellipse cx="342" cy="146" rx="20" ry="5" fill="#063f3a" opacity="0.3" />
      <Ball cx={336} cy={124} r={17} id={id} />
    </>
  );
}

// 2. Sunset with a paddle, coral to amber.
function Sunset({ id }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ff6b6b" />
          <stop offset="100%" stopColor="#ffc93c" />
        </linearGradient>
        <BallGradient id={id} />
      </defs>
      <rect x="-300" width="1080" height="200" fill={`url(#${id}-bg)`} />
      <circle cx="120" cy="150" r="110" fill="#fff" opacity="0.14" />
      <circle cx="120" cy="150" r="70" fill="#fff" opacity="0.14" />
      <g transform="rotate(28 330 110)">
        <rect x="282" y="30" width="96" height="112" rx="44" fill="#1c2733" opacity="0.88" />
        <rect x="292" y="40" width="76" height="92" rx="36" fill="none" stroke="#fff" strokeOpacity="0.18" strokeWidth="2" />
        <rect x="318" y="138" width="24" height="58" rx="8" fill="#1c2733" opacity="0.88" />
        <rect x="318" y="160" width="24" height="5" fill="#ff6b6b" opacity="0.8" />
        <rect x="318" y="172" width="24" height="5" fill="#ff6b6b" opacity="0.8" />
      </g>
      <g stroke="#fff" strokeOpacity="0.7" strokeWidth="3" strokeLinecap="round">
        <line x1="178" y1="62" x2="214" y2="62" />
        <line x1="168" y1="76" x2="208" y2="76" />
        <line x1="182" y1="90" x2="210" y2="90" />
      </g>
      <Ball cx={238} cy={76} r={18} id={id} />
    </>
  );
}

// 3. Night rally: a glowing ball on a deep purple court.
function Night({ id }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#211c4d" />
          <stop offset="100%" stopColor="#392f80" />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#e4f14a" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#e4f14a" stopOpacity="0" />
        </radialGradient>
        <BallGradient id={id} />
      </defs>
      <rect x="-300" width="1080" height="200" fill={`url(#${id}-bg)`} />
      <g fill="#fff">
        {[[40, 30], [96, 58], [150, 22], [210, 44], [420, 30], [372, 64], [452, 80], [300, 18], [-60, 40], [-140, 70], [-220, 26], [540, 44], [610, 20], [690, 66]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 1.6 : 1} opacity={i % 2 ? 0.5 : 0.8} />
        ))}
      </g>
      <path d="M-300 182.5 L780 137.5 L780 200 L-300 200 Z" fill="#6c5ce7" opacity="0.45" />
      <path d="M-300 182.5 L780 137.5" stroke="#fff" strokeOpacity="0.5" strokeWidth="2" />
      <line x1="240" y1="112" x2="240" y2="161" stroke="#fff" strokeOpacity="0.5" strokeWidth="3" />
      <rect x="236" y="108" width="8" height="5" rx="2" fill="#fff" opacity="0.8" />
      <path d="M70 160 Q170 20 300 70" fill="none" stroke="#e4f14a" strokeOpacity="0.55" strokeWidth="2.5" strokeDasharray="1 9" strokeLinecap="round" />
      <circle cx="318" cy="80" r="46" fill={`url(#${id}-glow)`} />
      <Ball cx={318} cy={80} r={16} id={id} />
    </>
  );
}

// 4. Bracket lines on brand purple, the ball in the final.
function Bracket({ id }) {
  const lines = [];
  // Eight teams in, two rounds, the final.
  for (let i = 0; i < 8; i += 1) {
    const y = 22 + i * 22;
    lines.push(`M200 ${y} H250`);
  }
  for (let i = 0; i < 4; i += 1) {
    const y1 = 22 + i * 44;
    lines.push(`M250 ${y1} V${y1 + 22} M250 ${y1 + 11} H300`);
  }
  for (let i = 0; i < 2; i += 1) {
    const y1 = 33 + i * 88;
    lines.push(`M300 ${y1} V${y1 + 44} M300 ${y1 + 22} H350`);
  }
  lines.push('M350 55 V143 M350 99 H392');
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7d6ce9" />
          <stop offset="100%" stopColor="#473aa3" />
        </linearGradient>
        <BallGradient id={id} />
      </defs>
      <rect x="-300" width="1080" height="200" fill={`url(#${id}-bg)`} />
      <circle cx="70" cy="40" r="120" fill="#17c3b2" opacity="0.18" />
      <circle cx="90" cy="200" r="80" fill="#ff6b6b" opacity="0.18" />
      <path d={lines.join(' ')} fill="none" stroke="#fff" strokeOpacity="0.5" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="410" cy="99" r="26" fill="#fff" opacity="0.12" />
      <Ball cx={410} cy={99} r={17} id={id} />
    </>
  );
}

// 5. A big ball rolling in, on lime with stripes.
function BigBall({ id }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffc93c" />
          <stop offset="100%" stopColor="#ff9f43" />
        </linearGradient>
        <BallGradient id={id} />
      </defs>
      <rect x="-300" width="1080" height="200" fill={`url(#${id}-bg)`} />
      <g opacity="0.16" fill="#fff">
        {[-7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map((i) => (
          <rect key={i} x={-40 + i * 46} y="-40" width="18" height="300" transform={`rotate(24 ${-40 + i * 46} 100)`} />
        ))}
      </g>
      <circle cx="372" cy="150" r="104" fill="#1c2733" opacity="0.12" />
      <Ball cx={364} cy={138} r={100} id={id} holes="#7a9210" />
      <circle cx="120" cy="64" r="10" fill="#fff" opacity="0.5" />
      <circle cx="160" cy="112" r="6" fill="#fff" opacity="0.4" />
      <circle cx="84" cy="128" r="4" fill="#fff" opacity="0.4" />
    </>
  );
}

const DESIGNS = [Court, Sunset, Night, Bracket, BigBall];

// Each design is drawn in a 480 × 200 box, with its background running on
// past both sides. A box wider than that shows more of the sides instead of
// zooming in and cutting the top and bottom off.
function useViewBox(ref) {
  const [width, setWidth] = useState(480);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => {
      const { width: w, height: h } = entry.contentRect;
      if (!w || !h) return;
      setWidth(Math.round(Math.min(1080, Math.max(480, (200 * w) / h))));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return `${240 - width / 2} 0 ${width} 200`;
}

export default function PosterTemplate({ seed, index, className = '' }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const ref = useRef(null);
  const viewBox = useViewBox(ref);
  const Design = DESIGNS[index ?? posterTemplateIndex(seed)];
  return (
    <svg ref={ref} className={className} viewBox={viewBox} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <Design id={`pt${id}`} />
    </svg>
  );
}
