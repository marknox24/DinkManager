import { Shirt } from 'lucide-react';

// How many shirts to order per size, across every category (denied and
// refunded entries left out). Shown on Registrations when the event asks
// for T-shirt sizes.
export default function ShirtSizeTally({ tally }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-ink-100 bg-white px-4 py-3 shadow-sm">
      <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
        <Shirt size={14} className="text-brand-600" /> T-shirts
      </span>
      {tally.total === 0 ? (
        <span className="text-xs text-ink-400">No sizes picked yet.</span>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {tally.sizes.map(({ size, count }) => (
            <span key={size} className="rounded-full bg-ink-50 px-2.5 py-1 text-xs font-bold text-ink-700 ring-1 ring-ink-100">
              {size} <span className="tabular-nums text-brand-700">{count}</span>
            </span>
          ))}
          <span className="text-xs font-semibold text-ink-500">· {tally.total} total</span>
        </div>
      )}
      {tally.claimed > 0 && (
        <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
          {tally.claimed} claimed
        </span>
      )}
      {tally.missing > 0 && <span className="text-xs text-ink-400">{tally.missing} player{tally.missing === 1 ? '' : 's'} without a size</span>}
    </div>
  );
}
