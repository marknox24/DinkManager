import { useRef, useState } from 'react';
import { Loader2, Lock, Trash2 } from 'lucide-react';
import { formatRelativeTime } from '../../utils/format';

// Starting points for the notes organizers write most; tapping one fills the
// box so only the amount or detail needs typing.
const QUICK_STARTS = ['Balance remaining: ₱', 'Paid in full', 'Refund due: ₱', 'Check ID at the desk'];

// A registration's private notes: newest first, each with author and time,
// plus a box to add another. Used in the Notes modal and the Review modal.
export default function RegistrationNotesPanel({ notes, onAdd, onDelete, canDelete, autoFocus = false }) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const inputRef = useRef(null);

  const save = async () => {
    const body = draft.trim();
    if (!body || saving) return;
    setSaving(true);
    try {
      await onAdd(body);
      setDraft('');
    } catch {
      // onAdd already told the user why; keep their text so nothing is lost.
    } finally {
      setSaving(false);
    }
  };

  const remove = async (note) => {
    setDeletingId(note.id);
    try {
      await onDelete(note);
    } finally {
      setDeletingId(null);
    }
  };

  const applyQuickStart = (text) => {
    setDraft(text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl border border-ink-200 bg-white focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-100">
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              save();
            }
          }}
          autoFocus={autoFocus}
          rows={2}
          maxLength={1000}
          placeholder="Paid ₱300 at the desk, ₱200 balance remaining"
          className="block w-full resize-none rounded-t-xl bg-transparent px-3.5 pt-3 pb-1 text-sm text-ink-800 outline-none placeholder:text-ink-300"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 pb-2.5">
          <div className="flex flex-wrap gap-1">
            {QUICK_STARTS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => applyQuickStart(q)}
                className="rounded-full bg-ink-50 px-2.5 py-1 text-[11px] font-semibold text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink-700"
              >
                {q.replace(/: ₱$/, '')}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={save}
            disabled={!draft.trim() || saving}
            className="press-scale ml-auto flex items-center gap-1.5 rounded-full bg-brand-600 px-4 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-40 disabled:shadow-none"
          >
            {saving && <Loader2 size={12} className="animate-spin" />}
            Add note
          </button>
        </div>
      </div>

      {notes.length === 0 ? (
        <p className="py-4 text-center text-xs text-ink-400">No notes yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-ink-100 rounded-xl border border-ink-100">
          {notes.map((n) => (
            <li key={n.id} className="group flex items-start gap-3 px-3.5 py-3">
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-line break-words text-sm text-ink-800">{n.body}</p>
                <p className="mt-1 text-[11px] text-ink-400" title={new Date(n.created_at).toLocaleString()}>
                  {n.author_name || 'Staff'} · {formatRelativeTime(n.created_at)}
                </p>
              </div>
              {canDelete(n) && (
                <button
                  type="button"
                  onClick={() => remove(n)}
                  disabled={deletingId === n.id}
                  aria-label="Delete note"
                  title="Delete note"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-300 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                >
                  {deletingId === n.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="flex items-center gap-1.5 text-[11px] text-ink-400">
        <Lock size={11} /> Private — only organizers and event staff can see these notes.
      </p>
    </div>
  );
}
