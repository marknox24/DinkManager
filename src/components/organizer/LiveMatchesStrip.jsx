import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, GalleryHorizontal, LayoutGrid } from 'lucide-react';
import { useMediaQuery } from '../../hooks/useMediaQuery';

const VIEW_KEY = 'dm:live-cards-view';

function readView() {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === 'row' || v === 'grid' ? v : null;
  } catch {
    return null;
  }
}

// The live-match cards at the top of the Match List. They stay pinned while
// the organizer scrolls the schedule, so with many courts live they used to
// cover the whole screen and the Start buttons below were out of reach.
//   - Row (default once there are more than fit in one grid row): one
//     horizontally scrolling row, pinned. Always one card tall.
//   - All: the full grid. Pinned only while it is a single row; bigger than
//     that it scrolls away with the page so the schedule stays reachable.
// The organizer's pick is remembered on this device.
export default function LiveMatchesStrip({ matches, renderCard }) {
  const wide = useMediaQuery('(min-width: 1024px)');
  const fitsOneRow = matches.length <= (wide ? 4 : 2);
  const [picked, setPicked] = useState(readView);
  const view = picked ?? (fitsOneRow ? 'grid' : 'row');
  const pinned = view === 'row' || fitsOneRow;

  const pick = (v) => {
    setPicked(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  };

  const paused = matches.filter((m) => !m.running_since).length;

  return (
    <section
      aria-label="Live matches"
      className={`-mx-4 mb-5 px-4 pb-3 pt-1 sm:-mx-6 sm:px-6 ${pinned ? 'sticky top-14 z-20 bg-[#f3f6f8]/95 backdrop-blur-sm lg:top-0' : ''}`}
    >
      <div className="mb-2 flex items-center gap-2">
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-bold uppercase tracking-wide text-ink-500">
          <span className="h-1.5 w-1.5 rounded-full bg-brand-600" />
          Live now
        </span>
        <span className="min-w-0 truncate text-[11px] font-semibold text-ink-400">
          {matches.length} {matches.length === 1 ? 'match' : 'matches'}
          {paused ? ` · ${paused} paused` : ''}
        </span>
        {!fitsOneRow && (
          <div role="radiogroup" aria-label="Live cards layout" className="ml-auto flex shrink-0 rounded-full bg-ink-100 p-0.5">
            <ViewButton active={view === 'row'} onClick={() => pick('row')} icon={GalleryHorizontal} label="One row" />
            <ViewButton active={view === 'grid'} onClick={() => pick('grid')} icon={LayoutGrid} label="Show all" />
          </div>
        )}
      </div>

      {view === 'row' ? (
        <ScrollRow>
          {matches.map((m) => (
            <div key={m.id} className="w-[200px] shrink-0 snap-start sm:w-[220px]">
              {renderCard(m)}
            </div>
          ))}
        </ScrollRow>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{matches.map((m) => <div key={m.id}>{renderCard(m)}</div>)}</div>
      )}
    </section>
  );
}

function ViewButton({ active, onClick, icon: Icon, label }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      aria-label={label}
      title={label}
      className={`flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-bold transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] ${
        active ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-800'
      }`}
    >
      <Icon size={12} /> <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

// Horizontal scroller with arrow buttons for mouse users (trackpads and
// touch just swipe). Arrows hide at either end.
function ScrollRow({ children }) {
  const ref = useRef(null);
  const [edges, setEdges] = useState({ start: true, end: true });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  }, []);

  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, children]);

  const scrollBy = (dir) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.8, behavior: 'smooth' });

  return (
    <div className="relative">
      <div ref={ref} onScroll={measure} className="-mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto scroll-px-1 px-1 pb-1 [scrollbar-width:thin]">
        {children}
      </div>
      <EdgeArrow side="left" hidden={edges.start} onClick={() => scrollBy(-1)} />
      <EdgeArrow side="right" hidden={edges.end} onClick={() => scrollBy(1)} />
    </div>
  );
}

function EdgeArrow({ side, hidden, onClick }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      tabIndex={hidden ? -1 : 0}
      aria-hidden={hidden}
      aria-label={side === 'left' ? 'Scroll live matches left' : 'Scroll live matches right'}
      className={`absolute top-1/2 hidden h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-ink-200 bg-white text-ink-700 shadow-md transition-[opacity,transform] duration-150 ease-out active:scale-[0.95] [@media(hover:hover)_and_(pointer:fine)]:flex ${
        side === 'left' ? '-left-2' : '-right-2'
      } ${hidden ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
    >
      <Icon size={16} />
    </button>
  );
}
