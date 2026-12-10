import { useEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';

export const TIMEOUT_SECONDS = 60;

// Full-screen countdown for a timeout. Driven by the timeout's own timestamp,
// so a reload mid-timeout shows the right time left.
export default function TimeoutTimer({ teamName, at, onDone, announce }) {
  const [now, setNow] = useState(() => Date.now());
  const said = useRef(new Set());
  const left = Math.max(0, TIMEOUT_SECONDS - Math.floor((now - at) / 1000));

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  // An old timeout (e.g. reopening the scorer long after) closes by itself.
  const stale = now - at > (TIMEOUT_SECONDS + 15) * 1000;
  useEffect(() => {
    if (stale) onDone();
  }, [stale, onDone]);

  useEffect(() => {
    if (stale) return;
    if (left === 10 && !said.current.has(10)) {
      said.current.add(10);
      announce('Ten seconds.');
    }
    if (left === 0 && !said.current.has(0)) {
      said.current.add(0);
      announce('Time. Players ready.');
    }
  }, [left, announce, stale]);

  const mm = Math.floor(left / 60);
  const ss = String(left % 60).padStart(2, '0');
  return (
    <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-3 bg-ink-950/95 p-6 text-white" role="dialog" aria-label="Timeout">
      <p className="flex items-center gap-2 text-sm font-extrabold uppercase tracking-[0.2em] text-amber-300">
        <Timer size={16} /> Timeout · {teamName}
      </p>
      <p className={`font-black tabular-nums leading-none ${left <= 10 ? 'text-amber-300' : ''}`} style={{ fontSize: 'min(38vw, 45vh)' }}>
        {mm}:{ss}
      </p>
      <button type="button" onClick={onDone} className="min-h-14 rounded-2xl bg-white px-8 text-lg font-extrabold text-ink-900 active:scale-[0.97]">
        {left === 0 ? 'Resume play' : 'End timeout early'}
      </button>
    </div>
  );
}
