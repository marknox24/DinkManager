import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Logo from './Logo';

// The loading animation: a pickleball dinking over the net (styles in
// index.css, "Loading screen"). Two sizes:
//   <LoadingScreen />      fills the screen (app start, sign-in check, pages
//                          that load before they can draw anything)
//   <LoadingBlock />       sits inside a page while one section loads
//
// Small details that make the hand-offs invisible:
// - It waits 180 ms before fading in, so a quick load never flashes it.
// - Loaders often hand over to each other (app → sign-in check → event →
//   page). Every ball shares one start time, so the next loader picks the
//   rally up mid-flight instead of restarting, and skips the fade-in.

const HANDOFF_MS = 400;

// The first-visit copy in index.html is still on screen when this file loads
// (just before the app replaces it): carry on from its rally and its fade.
const splash = typeof document !== 'undefined' ? document.querySelector('#root .dm-loader') : null;
let lastShownAt = splash && typeof performance !== 'undefined' ? performance.now() : -Infinity;
let rallyOrigin = 0;
try {
  const first = splash?.getAnimations({ subtree: true }).find((a) => a.animationName === 'dm-ball-y');
  if (first?.startTime != null) rallyOrigin = first.startTime;
} catch {
  // Older browsers: start from the page clock.
}

function useLoaderSync(ref) {
  const [instant] = useState(() => typeof performance !== 'undefined' && performance.now() - lastShownAt < HANDOFF_MS);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.getAnimations) return undefined;
    // Every ball shares one start time, so a new loader joins mid-rally.
    el.getAnimations({ subtree: true }).forEach((a) => {
      if (a.animationName?.startsWith('dm-ball')) a.startTime = rallyOrigin;
    });
    lastShownAt = performance.now();
    return () => {
      lastShownAt = performance.now();
    };
  }, [ref]);
  return instant;
}

function PickleballRally({ size = 'md' }) {
  return (
    <div className={size === 'sm' ? 'dm-loader-sm' : undefined} aria-hidden="true">
      <div className="dm-loader-stage">
        <div className="dm-loader-court" />
        <div className="dm-shadow-x">
          <div className="dm-shadow" />
        </div>
        <div className="dm-loader-net" />
        <div className="dm-ball-x">
          <div className="dm-ball-y">
            <div className="dm-ball-squash">
              <PickleballSvg />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// A pickleball: bright yellow-green with its holes, lit from the top left.
export function PickleballSvg({ size = 22 }) {
  return (
    <svg className="dm-ball-spin" width={size} height={size} viewBox="0 0 22 22">
      <defs>
        <radialGradient id="dm-ball-shade" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#f4ff7a" />
          <stop offset="60%" stopColor="#d6ef2f" />
          <stop offset="100%" stopColor="#a9c21a" />
        </radialGradient>
      </defs>
      <circle cx="11" cy="11" r="10.5" fill="url(#dm-ball-shade)" />
      <g fill="#8aa310" opacity="0.55">
        <circle cx="11" cy="4.6" r="1.3" />
        <circle cx="5.2" cy="9" r="1.3" />
        <circle cx="16.8" cy="9" r="1.3" />
        <circle cx="7.4" cy="15.6" r="1.3" />
        <circle cx="14.6" cy="15.6" r="1.3" />
        <circle cx="11" cy="11" r="1.1" />
      </g>
    </svg>
  );
}

const SLOW_MS = 8000;

function useSlow() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, []);
  return slow;
}

export default function LoadingScreen({ label = 'Loading', dark = false }) {
  const ref = useRef(null);
  const instant = useLoaderSync(ref);
  const slow = useSlow();
  return (
    <div className={`flex min-h-screen items-center justify-center px-6 ${dark ? 'bg-ink-950' : 'bg-[#f3f6f8]'}`}>
      <div ref={ref} className="dm-loader flex flex-col items-center" data-instant={instant || undefined} role="status" aria-live="polite">
        <PickleballRally />
        <div className={`mt-5 flex items-center gap-2 ${dark ? 'text-white' : 'text-ink-900'}`}>
          <Logo size={18} />
          <span className="font-display text-[15px] font-bold tracking-tight">DinkManager</span>
        </div>
        <p className={`mt-1.5 text-center text-sm ${dark ? 'text-white/60' : 'text-ink-500'}`}>
          {label}…
        </p>
        <p className={`mt-1 min-h-5 text-center text-xs transition-opacity duration-300 ${slow ? 'opacity-100' : 'opacity-0'} ${dark ? 'text-white/45' : 'text-ink-400'}`}>
          {slow ? 'Still loading. A slow connection can take a moment.' : ''}
        </p>
      </div>
    </div>
  );
}

export function LoadingBlock({ label = 'Loading', className = 'py-16' }) {
  const ref = useRef(null);
  const instant = useLoaderSync(ref);
  return (
    <div className={`flex justify-center ${className}`}>
      <div ref={ref} className="dm-loader flex flex-col items-center" data-instant={instant || undefined} role="status" aria-live="polite">
        <PickleballRally size="sm" />
        <p className="mt-2 text-center text-sm text-ink-400">{label}…</p>
      </div>
    </div>
  );
}
