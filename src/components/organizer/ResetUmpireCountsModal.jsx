import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import Modal from '../ui/Modal';
import { gamesLabel } from '../../utils/umpireRotation';

// Umpires page: start the game count again for the umpires picked here, or
// the whole pool. Matches and results are untouched; only games finished
// after the reset count towards who goes next.
export default function ResetUmpireCountsModal({ rows, onReset, onClose }) {
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const allPicked = rows.length > 0 && picked.size === rows.length;

  const toggle = (id) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const run = async (ids) => {
    setBusy(true);
    try {
      await onReset(ids);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={busy ? () => {} : onClose} title="Reset game counts" icon={RotateCcw}>
      <p className="mb-4 text-sm text-ink-500">
        Counts start again from 0 for the umpires you reset. Match results don&rsquo;t change, and new games count from now.
      </p>

      <label className="mb-2 flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-xs font-bold uppercase tracking-wide text-ink-500 hover:bg-ink-50">
        <input
          type="checkbox"
          checked={allPicked}
          onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.umpire.id)))}
          className="h-4 w-4 shrink-0 rounded border-ink-300 accent-brand-600"
        />
        Select all
      </label>

      <div className="flex max-h-[45vh] flex-col gap-1.5 overflow-y-auto">
        {rows.map((row) => (
          <label
            key={row.umpire.id}
            className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 transition ${picked.has(row.umpire.id) ? 'bg-brand-50' : 'bg-ink-50 hover:bg-ink-100'}`}
          >
            <input
              type="checkbox"
              checked={picked.has(row.umpire.id)}
              onChange={() => toggle(row.umpire.id)}
              className="h-4 w-4 shrink-0 rounded border-ink-300 accent-brand-600"
            />
            <span className="min-w-0 flex-1 break-words text-sm font-semibold text-ink-800">{row.umpire.name}</span>
            <span className="shrink-0 text-xs font-bold tabular-nums text-ink-500">{gamesLabel(row.count)}</span>
          </label>
        ))}
      </div>

      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          onClick={() => run(null)}
          disabled={busy || rows.length === 0}
          className="press-scale rounded-xl px-4 py-2.5 text-sm font-bold text-rose-600 ring-1 ring-rose-200 transition hover:bg-rose-50 disabled:opacity-50"
        >
          Reset all ({rows.length})
        </button>
        <button
          onClick={() => run([...picked])}
          disabled={busy || picked.size === 0}
          className="press-scale rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
        >
          {busy ? 'Resetting…' : `Reset selected (${picked.size})`}
        </button>
      </div>
    </Modal>
  );
}
