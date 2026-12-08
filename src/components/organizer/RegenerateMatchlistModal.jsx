import { useState } from 'react';
import { Loader2, RefreshCw, RotateCcw, Wand2 } from 'lucide-react';
import Modal from '../ui/Modal';

function Option({ icon: Icon, title, description, note, action, onClick, disabled, busy, tone = 'brand' }) {
  const button =
    tone === 'danger'
      ? 'bg-rose-600 text-white hover:bg-rose-700'
      : 'bg-brand-600 text-white hover:bg-brand-700';
  return (
    <div className={`rounded-2xl border p-4 ${disabled ? 'border-ink-100 bg-ink-50/60' : 'border-ink-200 bg-white'}`}>
      <div className="flex items-start gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${disabled ? 'bg-ink-100 text-ink-400' : 'bg-brand-50 text-brand-600'}`}>
          <Icon size={17} strokeWidth={2.3} />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`text-sm font-bold ${disabled ? 'text-ink-500' : 'text-ink-900'}`}>{title}</p>
          <p className="mt-0.5 text-xs text-ink-500">{description}</p>
          {note && <p className="mt-1.5 text-xs font-semibold text-amber-700">{note}</p>}
          <button
            type="button"
            onClick={onClick}
            disabled={disabled || busy}
            className={`mt-3 flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold shadow-sm transition active:scale-[0.97] disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-400 disabled:shadow-none ${button}`}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} {action}
          </button>
        </div>
      </div>
    </div>
  );
}

// Regenerate on the Match List. Two ways, by how much has happened:
// - Update: keeps every played match, removes unplayed ones that no longer
//   fit the brackets and adds missing matchups (regenerateMatchListForCategory).
//   Round Robin family only.
// - Start over: deletes the whole match list and builds it fresh. Only while
//   nothing in the category has been started or scored (the database checks
//   again, in case another organizer just started a match).
export default function RegenerateMatchlistModal({ categoryName, canUpdate, hasPlayed, onUpdate, onStartOver, onClose }) {
  const [busy, setBusy] = useState(null);
  const run = (which, fn) => async () => {
    setBusy(which);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Regenerate — ${categoryName}`} icon={RefreshCw} maxWidth="max-w-md">
      <div className="flex flex-col gap-3">
        <Option
          icon={Wand2}
          title="Update match list"
          description="Keeps every match that's been played. Removes unplayed matches that no longer fit the brackets, and adds any matchups that are missing (e.g. after adding or moving a player)."
          note={canUpdate ? null : 'Only available for Round Robin categories.'}
          action="Update match list"
          onClick={run('update', onUpdate)}
          disabled={!canUpdate || Boolean(busy && busy !== 'update')}
          busy={busy === 'update'}
        />
        <Option
          icon={RotateCcw}
          title="Start over"
          description="Deletes the whole match list and builds it again from the current brackets, with fresh match codes and order."
          note={hasPlayed ? 'Some matches have already been started or scored, so this can’t be used. Use Update match list instead.' : null}
          action="Delete and rebuild"
          onClick={run('reset', onStartOver)}
          disabled={hasPlayed || Boolean(busy && busy !== 'reset')}
          busy={busy === 'reset'}
          tone="danger"
        />
        <div className="flex justify-end">
          <button type="button" onClick={onClose} disabled={Boolean(busy)} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100 disabled:opacity-50">
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}
