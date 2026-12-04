import { Timer } from 'lucide-react';
import { formatClock, formatDurationMinutes } from '../../../utils/calculator/timeFormat.js';

// When each category starts and finishes, for tournaments with 2+
// categories. The bar shows where each sits in the whole day, so overlaps
// and late finishers are visible at a glance.
export default function CategoryTimesCard({ brackets, summary }) {
  const rows = brackets.filter((b) => b.timing);
  if (brackets.length < 2 || rows.length === 0) return null;
  const dayStart = summary.startAtMs;
  const span = Math.max(1, summary.finishMs - dayStart);
  const sequential = summary.categoryOrder !== 'parallel';

  return (
    <div className="rounded-2xl border border-ink-100 bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
          <Timer size={15} />
        </span>
        <div>
          <div className="text-sm font-bold text-ink-900">Time per category</div>
          <div className="text-[11px] text-ink-400">
            {sequential
              ? `One after another on all ${summary.courtCount} court${summary.courtCount === 1 ? '' : 's'}: each category starts when the one before it finishes.`
              : 'All at the same time: categories share the courts, so their times overlap. The total isn’t the sum.'}
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-3">
        {brackets.map((b, i) => {
          const t = b.timing;
          if (!t) {
            return (
              <div key={b.bracketId} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-semibold text-ink-800">{b.name}</span>
                <span className="text-xs text-ink-400">No matches</span>
              </div>
            );
          }
          const left = ((t.startMs - dayStart) / span) * 100;
          const width = Math.max(2, ((t.finishMs - t.startMs) / span) * 100);
          return (
            <div key={b.bracketId}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
                <span className="flex min-w-0 items-center gap-2 font-semibold text-ink-800">
                  {sequential && (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[10px] font-bold text-white">{i + 1}</span>
                  )}
                  <span className="truncate">{b.name}</span>
                </span>
                <span className="tabular-nums text-ink-600">
                  {formatClock(t.startMs, dayStart)} – {formatClock(t.finishMs, dayStart)}
                  <span className="ml-2 font-bold text-ink-900">{formatDurationMinutes(t.durationMinutes)}</span>
                </span>
              </div>
              <div className="relative mt-1.5 h-2 overflow-hidden rounded-full bg-ink-100">
                <div className="absolute inset-y-0 rounded-full bg-brand-500" style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
