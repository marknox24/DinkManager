import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import BracketTreeView from './BracketTreeView';
import PlacementBoard from './PlacementBoard';
import { fitScale } from '../../utils/tvFit';

// How long each half of a Double Elimination bracket stays on a TV before it
// slides to the other one.
export const SIDE_MS = 15000;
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

// Scales one bracket so all of it is on screen: a TV can't be scrolled.
// `minWidth` is the narrowest the bracket can be drawn before scaling.
function FitBox({ minWidth, children }) {
  const outerRef = useRef(null);
  const innerRef = useRef(null);
  const [fit, setFit] = useState({ scale: 1, width: 0 });
  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return undefined;
    const update = () => {
      const width = outer.clientWidth;
      const scale = fitScale({ width, height: outer.clientHeight, contentHeight: inner.offsetHeight, minWidth });
      setFit((prev) => (Math.abs(prev.scale - scale) < 0.005 && prev.width === width ? prev : { scale, width }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [minWidth]);
  return (
    <div ref={outerRef} className="relative h-full w-full overflow-hidden">
      <div
        ref={innerRef}
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: fit.width ? fit.width / fit.scale : '100%', transform: `scale(${fit.scale})` }}
      >
        {children}
      </div>
    </div>
  );
}

// The narrowest a side can be drawn: its round columns, the lines between
// them, and the finals or champion at the end.
const sideMinWidth = (tree, side) => {
  const n = (side === 'lower' ? tree.losers : tree.rounds).length;
  const trailing = side === 'lower' && tree.style !== 'split' ? 0 : 290;
  return n * 200 + (n - 1) * 22 + trailing + 16;
};

// A Double Elimination tree is too tall to show both brackets on one screen,
// so it shows one at a time: Upper bracket, then Lower bracket. On the venue
// TV (`autoRotate`) it slides between them on its own; on a phone or tablet
// nothing moves by itself and the viewer picks a side with the tabs. A Split
// one shows only its placement round until that's all played. Any
// other tree (or a Double Elimination one with no Lower bracket yet) is
// drawn as before.
export default function BracketTreeSlides({ tree, fullNames = false, autoRotate = false, intervalMs = SIDE_MS, liveMatches }) {
  const baseId = useId();
  const split = tree.style === 'split';
  const inPlacement = split && tree.placement?.length > 0 && !tree.placementResults;
  const sides =
    !inPlacement && tree.kind === 'double' && tree.losers?.length > 0
      ? [
          { id: 'upper', label: 'Upper bracket', note: split ? (tree.grandFinal ? 'Winner plays the Grand Final' : 'For the title') : null },
          { id: 'lower', label: 'Lower bracket', note: split ? (tree.grandFinal ? 'Winner plays the Grand Final' : tree.lowerPrize) : '1 life left' },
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
    if (!hasSides || autoRotate || !el) return undefined;
    const update = () => setHeight(el.offsetHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [index, hasSides, autoRotate]);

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

  if (inPlacement) return <PlacementBoard tree={tree} fit={autoRotate} liveMatches={liveMatches} />;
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
    <div className={`flex w-full min-w-0 flex-col ${autoRotate ? 'h-full min-h-0' : ''}`}>
      <div className={autoRotate ? 'mb-3 flex shrink-0 items-center justify-between gap-6 px-1' : 'contents'}>
      {/* The TV names the bracket in letters the room can read. */}
      {autoRotate && (
        <h2 key={index} className="min-w-0 animate-fade-in truncate font-display text-3xl font-extrabold leading-tight text-ink-900">
          {sides[index].label}
          {sides[index].note && <span className="ml-3 text-lg font-semibold text-ink-600">{sides[index].note}</span>}
        </h2>
      )}
      <div
        role="tablist"
        aria-label="Which bracket to show"
        onKeyDown={onKeyDown}
        className={`flex shrink-0 gap-1 self-center rounded-full bg-ink-100 p-1 ${autoRotate ? '' : 'mb-3'}`}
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
              {s.note && !autoRotate && <span className={`ml-1.5 hidden text-xs font-semibold sm:inline ${active ? 'text-ink-500' : 'text-ink-400'}`}>· {s.note}</span>}
              {active && rotating && <TabProgress key={index} ms={intervalMs} />}
            </button>
          );
        })}
      </div>
      </div>
      <div
        className={`min-w-0 overflow-hidden ${autoRotate ? 'min-h-0 flex-1' : ''} transition-[height] duration-500 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none`}
        style={!autoRotate && height ? { height } : undefined}
      >
        <div
          className={`flex transition-transform duration-500 ease-[cubic-bezier(0.77,0,0.175,1)] motion-reduce:transition-none ${autoRotate ? 'h-full' : 'items-start'}`}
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
              {autoRotate ? (
                <FitBox minWidth={sideMinWidth(tree, s.id)}>
                  <BracketTreeView tree={tree} fullNames={fullNames} side={s.id} tv />
                </FitBox>
              ) : (
                <BracketTreeView tree={tree} fullNames={fullNames} side={s.id} />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
