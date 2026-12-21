import { useEffect, useMemo, useState } from 'react';
import { Search, Shuffle, Sparkles, Users } from 'lucide-react';
import { listPublicPartnerDraw } from '../../data/eventsApi';
import Select from '../ui/Select';
import { findPartner, formatRating, pairRating, pairsFromPublicRows, revealDurationMs, revealState } from '../../utils/partnerDraw';
import { levelsOf, playerLevel, toneFor } from '../../utils/partnerLevels';

// Revealed partner pairs for one event (all random partner categories),
// polled so a reveal the organizer starts shows up without a reload. Polls
// faster while a reveal is about to start or playing.
export function usePartnerDraw(eventId, categoryId = null) {
  const [pairs, setPairs] = useState([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!eventId) return undefined;
    let cancelled = false;
    let timer;
    const load = async () => {
      try {
        const rows = await listPublicPartnerDraw(eventId, categoryId);
        if (cancelled) return;
        setPairs(pairsFromPublicRows(rows));
        setLoaded(true);
      } catch {
        // Keep what we have; the next poll tries again.
      }
      if (!cancelled) timer = setTimeout(load, document.hidden ? 30000 : 8000);
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [eventId, categoryId]);
  return { pairs, loaded };
}

// A clock that ticks while a reveal is playing, and stops when it's done.
function useRevealClock(drawnAt, count) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!drawnAt || count === 0) return undefined;
    const end = new Date(drawnAt).getTime() + revealDurationMs(count);
    if (Date.now() >= end) return undefined;
    const id = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= end) clearInterval(id);
    }, 250);
    return () => clearInterval(id);
  }, [drawnAt, count]);
  return now;
}

// A player's skill level next to their name (only in categories with levels):
// the level's colour dot plus its name, sized to the card.
function LevelTag({ levels, player, size, highlight }) {
  const name = playerLevel(player, levels);
  if (!levels.length || !name) return null;
  const tone = toneFor(levels, name);
  const text = size === 'lg' ? 'text-sm' : size === 'tv' ? 'text-xs xl:text-sm' : 'text-[10px]';
  return (
    <span
      className={`ml-1.5 inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 align-middle font-bold ring-1 ${text} ${
        highlight ? 'bg-white/15 text-white ring-white/30' : tone.chip
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
      {name}
    </span>
  );
}

function PairCard({ pair, size = 'md', highlight = false, animate = false, levels = [] }) {
  const avg = pairRating(pair);
  const big = size === 'lg';
  const tv = size === 'tv';
  return (
    <div
      className={`flex items-center gap-3 rounded-2xl ${big ? 'px-6 py-5' : tv ? 'px-4 py-3.5' : 'px-3.5 py-3'} ${
        highlight ? 'bg-brand-600 text-white shadow-lg shadow-brand-600/25' : 'bg-white text-ink-900 ring-1 ring-ink-100'
      } ${animate ? 'animate-partner-flip' : ''}`}
    >
      <span
        className={`flex shrink-0 items-center justify-center rounded-full font-extrabold tabular-nums ${big ? 'h-12 w-12 text-lg' : tv ? 'h-10 w-10 text-sm' : 'h-8 w-8 text-xs'} ${
          highlight ? 'bg-white/20 text-white' : 'bg-brand-50 text-brand-700'
        }`}
      >
        {pair.order}
      </span>
      <div className={`min-w-0 flex-1 font-bold leading-tight ${big ? 'text-2xl sm:text-3xl' : tv ? 'text-base xl:text-xl' : 'text-sm'}`}>
        <div className="truncate">
          {pair.a.player_name}
          <LevelTag levels={levels} player={pair.a} size={size} highlight={highlight} />
        </div>
        <div className={`truncate ${big ? 'mt-1' : ''}`}>
          <span className={highlight ? 'text-white/70' : 'text-ink-300'}>&amp; </span>
          {pair.b.player_name}
          <LevelTag levels={levels} player={pair.b} size={size} highlight={highlight} />
        </div>
      </div>
      {avg != null && (
        <span className={`shrink-0 rounded-full px-2 py-0.5 font-bold tabular-nums ${big ? 'text-base' : tv ? 'text-sm' : 'text-[11px]'} ${highlight ? 'bg-white/20' : 'bg-ink-50 text-ink-500'}`}>
          {formatRating(avg)}
        </span>
      )}
    </div>
  );
}

// The pair-by-pair reveal and the finished list for one category. Every
// screen times it from the same drawn_at, so the TV and phones agree.
// variant 'tv' is the big-screen layout (PreviewDisplayPage).
export function PartnerReveal({ pairs, variant = 'page', category = null }) {
  const levels = useMemo(() => levelsOf(category), [category]);
  const drawnAt = pairs[0]?.drawnAt;
  const now = useRevealClock(drawnAt, pairs.length);
  const state = revealState(pairs.length, drawnAt, now);
  const tv = variant === 'tv';
  const shown = pairs.slice(0, state.shown);
  const current = state.current != null ? pairs[state.current] : null;

  if (!state.done) {
    return (
      <div className={`flex flex-col gap-4 ${tv ? 'lg:flex-row lg:items-start' : ''}`}>
        <div className={`flex flex-col items-center justify-center gap-3 rounded-3xl bg-gradient-to-br from-brand-50 to-white p-6 text-center ring-1 ring-brand-100 ${tv ? 'lg:w-[44%] lg:p-10' : ''}`}>
          <span className="flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-bold uppercase tracking-wide text-brand-700 ring-1 ring-brand-200">
            <Shuffle size={13} className="animate-pulse-soft" /> Partner draw · live
          </span>
          {current ? (
            <div key={current.order} className="w-full">
              <PairCard pair={current} size="lg" highlight animate levels={levels} />
              <p className="mt-3 text-sm font-semibold text-ink-500">
                Pair {current.order} of {pairs.length}
              </p>
            </div>
          ) : (
            <p className="py-6 font-display text-xl font-extrabold text-ink-800 sm:text-2xl">Shuffling {pairs.length * 2} players…</p>
          )}
        </div>
        {shown.length > 0 && (
          <div className={`grid flex-1 grid-cols-1 gap-2 ${tv ? 'sm:grid-cols-2' : 'sm:grid-cols-2'}`}>
            {[...shown].reverse().map((p) => (
              <PairCard key={p.order} pair={p} size={tv ? 'tv' : 'md'} animate={p.order === current?.order} levels={levels} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`grid grid-cols-1 gap-2 ${tv ? 'sm:grid-cols-2 xl:grid-cols-3' : 'sm:grid-cols-2'}`}>
      {pairs.map((p) => (
        <PairCard key={p.order} pair={p} size={tv ? 'tv' : 'md'} levels={levels} />
      ))}
    </div>
  );
}

// The public event page's Partners tab: pick a level, watch the reveal,
// and find your partner by name.
export default function PartnerRevealView({ event, categories }) {
  const randomCats = categories.filter((c) => c.random_partner);
  const { pairs, loaded } = usePartnerDraw(event.id);
  const [catId, setCatId] = useState(() => randomCats[0]?.id ?? null);
  const [query, setQuery] = useState('');
  const catPairs = useMemo(() => pairs.filter((p) => p.categoryId === catId), [pairs, catId]);
  const activeCat = randomCats.find((c) => c.id === catId);
  const drawnAt = catPairs[0]?.drawnAt;
  const now = useRevealClock(drawnAt, catPairs.length);
  const done = revealState(catPairs.length, drawnAt, now).done;
  // Search only what's already revealed, so a name lookup can't spoil the show.
  const searchable = done ? catPairs : catPairs.slice(0, revealState(catPairs.length, drawnAt, now).shown);
  const hits = useMemo(() => findPartner(searchable, query), [searchable, query]);

  if (randomCats.length === 0) return null;

  return (
    <div className="flex flex-col gap-4">
      {randomCats.length > 1 && (
        <Select value={catId ?? ''} onChange={(e) => setCatId(e.target.value)} wrapperClassName="w-full sm:w-72" className="h-10 w-full rounded-xl border border-ink-200 bg-white pl-3 text-sm font-semibold text-ink-800" aria-label="Category">
          {randomCats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      )}

      {!loaded ? (
        <p className="py-6 text-center text-sm text-ink-400">Loading…</p>
      ) : catPairs.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-ink-200 px-5 py-8 text-center">
          <Users size={22} className="text-ink-300" />
          <p className="text-sm font-semibold text-ink-700">Partners aren’t drawn yet for {activeCat?.name}</p>
          <p className="max-w-sm text-xs text-ink-500">
            Everyone signs up alone and the organizer draws partners before play. Keep this page open — the draw plays here live.
          </p>
        </div>
      ) : (
        <>
          <label className="flex items-center gap-2 rounded-xl border border-ink-200 bg-white px-3 focus-within:border-brand-400">
            <Search size={15} className="shrink-0 text-ink-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find my partner — type your name"
              className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none"
              aria-label="Find my partner"
            />
          </label>
          {query.trim().length >= 2 &&
            (hits.length > 0 ? (
              <div className="flex flex-col gap-2">
                {hits.slice(0, 3).map((h) => (
                  <div key={h.me.id} className="flex items-center gap-3 rounded-2xl bg-brand-600 px-4 py-3 text-white animate-rise-in">
                    <Sparkles size={18} className="shrink-0" />
                    <p className="text-sm">
                      <span className="font-bold">{h.me.player_name}</span>, you’re paired with{' '}
                      <span className="font-extrabold">{h.partner.player_name}</span>
                      {playerLevel(h.partner, levelsOf(activeCat)) ? ` · ${playerLevel(h.partner, levelsOf(activeCat))}` : ''}
                      {h.partner.player_rating != null ? ` (${formatRating(h.partner.player_rating)})` : ''} · Pair {h.pair.order}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-ink-500">{done ? 'No player by that name in this level.' : 'Not revealed yet — keep watching.'}</p>
            ))}
          <PartnerReveal pairs={catPairs} category={activeCat} />
        </>
      )}
    </div>
  );
}
