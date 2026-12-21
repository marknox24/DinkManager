import { Award, Crown, Medal } from 'lucide-react';

// Awarding strip for the Preview Screen: Champion, 1st runner-up and 2nd
// runner-up side by side (stacked on phones), so whoever hands out the
// prizes can read the names straight off the TV. podiums: utils/podium.js
// output, one per bracket that has finished (a title shows when there are
// several).
const TONES = {
  1: { tile: 'bg-amber-50 ring-amber-300', label: 'text-amber-700', icon: 'text-amber-500', name: 'text-amber-950' },
  2: { tile: 'bg-slate-50 ring-slate-300', label: 'text-slate-600', icon: 'text-slate-400', name: 'text-ink-900' },
  3: { tile: 'bg-orange-50 ring-orange-200', label: 'text-orange-700', icon: 'text-orange-400', name: 'text-ink-900' },
  // Split Double Elimination: the Lower bracket's own prize.
  4: { tile: 'bg-sky-50 ring-sky-200', label: 'text-sky-700', icon: 'text-sky-500', name: 'text-ink-900' },
};

function PlaceTile({ place, compact }) {
  const tone = TONES[place.place];
  const Icon = place.place === 1 ? Crown : place.place === 4 ? Award : Medal;
  return (
    <div className={`flex min-w-0 items-start gap-2.5 rounded-2xl px-3.5 py-2.5 ring-1 ${tone.tile}`}>
      <Icon size={compact ? 18 : 22} className={`mt-0.5 shrink-0 ${tone.icon}`} />
      <div className="min-w-0">
        <div className={`text-[10px] font-extrabold uppercase tracking-wider sm:text-[11px] ${tone.label}`}>
          {place.label}
          {place.tied && <span className="ml-1.5 rounded-full bg-white/80 px-1.5 py-px text-[9px] text-rose-600">Tied: check tie-breakers</span>}
        </div>
        {place.names.length > 0 ? (
          place.names.map((n) => (
            <div key={n} className={`break-words font-display font-extrabold leading-tight ${compact ? 'text-sm' : 'text-base xl:text-lg'} ${tone.name}`}>
              {n}
            </div>
          ))
        ) : (
          <div className="text-sm font-semibold text-ink-400">{place.pending ? 'Still to be decided' : '—'}</div>
        )}
      </div>
    </div>
  );
}

export default function PodiumBar({ podiums, compact = false, className = '' }) {
  if (!podiums?.length) return null;
  const showTitles = podiums.length > 1;
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      {podiums.map((p) => (
        <div key={p.key} className="min-w-0">
          {showTitles && <div className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wide text-ink-400">{p.title}</div>}
          <div className={`grid grid-cols-1 gap-2 ${p.places.length >= 4 ? 'sm:grid-cols-2 xl:grid-cols-4' : p.places.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            {p.places.map((place) => (
              <PlaceTile key={place.place} place={place} compact={compact} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
