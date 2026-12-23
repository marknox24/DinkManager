import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import BracketTreeView from './BracketTreeView';

// How long each half of a Double Elimination bracket stays on a TV before it
// slides to the other one.
const SIDE_MS = 10000;
// After someone taps a tab on a big screen, give them this long to read
// before the TV starts sliding again.
const PAUSE_AFTER_TAP_MS = 30000;

// The thin line under the active tab that fills while the TV waits to slide.
function TabProgress({ ms }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const frame = requestAnimationFrame(() => {
      el.style.transition = `transform ${ms}ms linear`;
      el.style.transform = 'scaleX(1)';
    });
    return () => cancelAnimationFrame(frame);
  }, [ms]);
  return (
    <span aria-hidden="true" className="absolute inset-x-3 bottom-1 h-0.5 overflow-hidden rounded-full bg-ink-100 motion-reduce:hidden">
      <span ref={ref} className="block h-full origin-left rounded-full bg-brand-500" style={{ transform: 'scaleX(0)' }} />
    </span>
  );
}

// A Double Elimination tree is too tall to show both brackets on one screen,
// so it shows one at a time: Upper bracket, then Lower bracket. On the venue
// TV (`autoRotate`) it slides between them on its own; on a phone or tablet
// nothing moves by itself and the viewer picks a side with the tabs. Any
// other tree (or a Double Elimination one with no Lower bracket yet) is
// drawn as before.
export default function BracketTreeSlides({ tree, fullNames = false, autoRotate = false, intervalMs = SIDE_MS }) {
  const baseId = useId();
  const split = tree.style === 'split';
  const sides =
    tree.kind === 'double' && tree.losers?.length > 0
      ? [
          { id: 'upper', label: 'Upper bracket', note: split ? (tree.grandFinal ? 'With the Grand Final' : 'For the title') : null },
          { id: 'lower', label: 'Lower bracket', note: split ? tree.lowerPrize : '1 life left' },
        ]
      : null;
  const [index, setIndex] = useState(0);
  const [pausedUntil, setPausedUntil] = useState(0);
  const tabRefs = useRef([]);
  const panelRefs = useRef([]);
  // The slide area takes the height of the bracket on show, so a short Lower
  // bracket doesn't leave the taller Upper one's empty space under it.
  const [height, setHeight] = useState(null);
  const hasSides = Boolean(sides);
  useLayoutEffect(() => {
    const el = panelRefs.current[index];
    if (!hasSides || !el) return undefined;
    const update = () => setHeight(el.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [index, hasSides]);

  const rotating = Boolean(sides) && autoRotate && pausedUntil === 0;

  useEffect(() => {
    if (!rotating) return undefined;
    const id = setTimeout(() => setIndex((i) => (i + 1) % 2), intervalMs);
    return () => clearTimeout(id);
  }, [rotating, index, intervalMs]);

  useEffect(() => {
    if (!pausedUntil) return undefined;
    const id = setTimeout(() => setPausedUntil(0), Math.max(0, pausedUntil - Date.now()));
    return () => clearTimeout(id);
  }, [pausedUntil]);

  if (!sides) return <BracketTreeView tree={tree} fullNames={fullNames} />;

  const pick = (i) => {
    setIndex(i);
    if (autoRotate) setPausedUntil(Date.now() + PAUSE_AFTER_TAP_MS);
  };

  const onKeyDown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = (index + 1) % 2;
    pick(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="flex w-full min-w-0 flex-col">
      <div
        role="tablist"
        aria-label="Which bracket to show"
        onKeyDown={onKeyDown}
        className="mb-3 flex shrink-0 gap-1 self-center rounded-full bg-ink-100 p-1"
      >
        {sides.map((s, i) => {
          const active = i === index;
          return (
            <button
              key={s.id}
              ref={(el) => (tabRefs.current[i] = el)}
              type="button"
              role="tab"
              id={`${baseId}-tab-${s.id}`}
              aria-selected={active}
              aria-controls={`${baseId}-panel-${s.id}`}
              tabIndex={active ? 0 : -1}
              onClick={() => pick(i)}
              className={`press-scale relative min-h-[44px] rounded-full px-4 text-sm font-bold transition-colors duration-150 sm:px-5 ${
                active ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800'
              }`}
            >
              {s.label}
              {s.note && <span className={`ml-1.5 hidden text-xs font-semibold sm:inline ${active ? 'text-ink-500' : 'text-ink-400'}`}>· {s.note}</span>}
              {active && rotating && <TabProgress key={index} ms={intervalMs} />}
            </button>
          );
        })}
      </div>
      <div
        className="min-w-0 overflow-hidden transition-[height] duration-500 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none"
        style={height ? { height } : undefined}
      >
        <div
          className="flex items-start transition-transform duration-500 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none"
          style={{ transform: `translateX(-${index * 100}%)` }}
        >
          {sides.map((s, i) => (
            <div
              key={s.id}
              ref={(el) => (panelRefs.current[i] = el)}
              role="tabpanel"
              id={`${baseId}-panel-${s.id}`}
              aria-labelledby={`${baseId}-tab-${s.id}`}
              aria-hidden={i !== index}
              inert={i !== index}
              className="w-full min-w-0 shrink-0"
            >
              <BracketTreeView tree={tree} fullNames={fullNames} side={s.id} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
