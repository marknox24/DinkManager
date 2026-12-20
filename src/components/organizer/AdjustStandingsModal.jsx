import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ListOrdered, Loader2, Lock, RotateCcw } from 'lucide-react';
import Modal from '../ui/Modal';
import { teamLabel } from '../../utils/match';
import { applyManualOrder, calculatedOrderIds, hasManualOrder } from '../../utils/standings';
import { clearManualStandings, knockoutState, saveManualStandings, undoKnockoutDraw } from '../../data/standingsApi';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';
const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

// How many of this pool go through, when the category's knockout takes a
// fixed top N from every pool. PPL (best 3rd places across groups) has no
// single per-pool cut, so none is drawn.
export function playoffCutFor(category) {
  if (!category?.playoff_enabled || !/round robin/i.test(category.format || '') || category.playoff_preset) return null;
  return category.playoff_advance_per_pool || null;
}

// "Adjust standings": the organizer puts one pool's teams in the order they
// decide (a coin toss, a rule agreed on the day) with a reason players see.
// calculated: rankWithWithdrawn output for the pool (tie-breakers only).
// Saving stores brackets.manual_order (+ note, the calculated order it was
// based on, time); "Back to calculated order" clears it. Locked once the
// knockout has been drawn, since its qualifiers were taken already; while
// none of its matches has started the draw can be undone from here.
export default function AdjustStandingsModal({ bracket, category, calculated, onClose, onSaved }) {
  const saved = hasManualOrder(bracket);
  const byId = useMemo(() => new Map(calculated.map((t) => [t.id, t])), [calculated]);
  const calcIds = useMemo(() => calculatedOrderIds(calculated), [calculated]);
  const [order, setOrder] = useState(() => calculatedOrderIds(applyManualOrder(calculated, bracket)));
  const [note, setNote] = useState(bracket.manual_order_note || '');
  const [knockout, setKnockout] = useState(null); // null = checking; { drawn, started }
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cut = playoffCutFor(category);
  const withdrawn = calculated.filter((t) => t.withdrawn_at);

  useEffect(() => {
    let live = true;
    knockoutState(category.id)
      .then((v) => live && setKnockout(v))
      .catch(() => live && setKnockout({ drawn: false, started: false }));
    return () => {
      live = false;
    };
  }, [category.id]);
  const locked = knockout === null ? null : knockout.drawn;

  const undoDraw = async () => {
    setBusy(true);
    setError('');
    try {
      await undoKnockoutDraw(category.id);
      setKnockout({ drawn: false, started: false });
      setConfirmUndo(false);
    } catch (e) {
      setError(e.message || 'Could not undo the knockout draw.');
    }
    setBusy(false);
  };

  const move = (i, d) => {
    setOrder((prev) => {
      const next = [...prev];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });
  };

  const changed = order.join() !== calcIds.join();
  const noteOk = note.trim().length >= 3;
  const canEdit = locked === false && !busy;

  const save = async () => {
    if (!noteOk) {
      setError('Add a short reason, e.g. "Tie for 2nd settled by coin toss". Players see it with the standings.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      onSaved(await saveManualStandings(bracket.id, { order, note, base: calcIds }));
    } catch (e) {
      setError(e.message || 'Could not save. Check your connection and try again.');
      setBusy(false);
    }
  };

  const backToCalculated = async () => {
    if (!saved) {
      setOrder(calcIds);
      return;
    }
    setBusy(true);
    setError('');
    try {
      onSaved(await clearManualStandings(bracket.id));
    } catch (e) {
      setError(e.message || 'Could not reset. Check your connection and try again.');
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`Adjust standings · Bracket ${bracket.letter}`} icon={ListOrdered} maxWidth="max-w-xl">
      <p className="mb-4 text-sm leading-relaxed text-ink-600">
        For anything the tie-breakers don't settle: a coin toss, or a decision made on the day. Move teams into the order you decide.
        {cut ? ` The top ${cut} go through to the knockout.` : ''} The standings, TV and playoff draw follow your order.
      </p>

      {locked && (
        <div className="mb-4 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs leading-snug text-amber-800">
          <div className="flex items-start gap-2 font-semibold">
            <Lock size={14} className="mt-px shrink-0" />
            {knockout.started
              ? 'The knockout has started, so who qualified can no longer change.'
              : 'The knockout has already been drawn from these standings, so the order is locked. None of its matches has started: you can undo the draw, change the order, then generate it again in Match List.'}
          </div>
          {!knockout.started &&
            (confirmUndo ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 pl-[22px]">
                <span className="font-semibold">Delete the drawn knockout matches?</span>
                <button type="button" onClick={undoDraw} disabled={busy} className={`rounded-full bg-amber-600 px-3 py-1.5 font-bold text-white hover:bg-amber-700 disabled:opacity-50 ${press}`}>
                  Yes, undo the draw
                </button>
                <button type="button" onClick={() => setConfirmUndo(false)} disabled={busy} className={`rounded-full px-3 py-1.5 font-bold text-amber-800 hover:bg-amber-100 ${press}`}>
                  Keep it
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmUndo(true)} className={`ml-[22px] mt-2 rounded-full border border-amber-300 bg-white px-3 py-1.5 font-bold text-amber-800 hover:bg-amber-100 ${press}`}>
                Undo the knockout draw
              </button>
            ))}
        </div>
      )}

      <ol className="flex flex-col gap-1.5">
        {order.map((id, i) => {
          const t = byId.get(id);
          if (!t) return null;
          const place = i + 1;
          const wasPlace = calcIds.indexOf(id) + 1;
          const qualifies = cut != null && place <= cut;
          return (
            <li key={id} className="flex flex-col">
              <div
                className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors duration-150 ${
                  qualifies ? 'border-emerald-200 bg-emerald-50/50' : 'border-ink-100 bg-white'
                }`}
              >
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${qualifies ? 'bg-emerald-600 text-white' : 'bg-ink-100 text-ink-600'}`}>{place}</span>
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-[13px] font-bold leading-snug text-ink-900">{teamLabel(t)}</span>
                  <span className="flex flex-wrap items-center gap-x-2 text-[11px] text-ink-500">
                    <span className="font-mono">
                      {t.wins}–{t.losses} · {t.diff >= 0 ? `+${t.diff}` : t.diff}
                    </span>
                    {wasPlace !== place && <span className="font-semibold text-brand-700">calculated {ordinal(wasPlace)}</span>}
                    {qualifies && <span className="font-bold text-emerald-700">Qualifies</span>}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => move(i, -1)}
                    disabled={!canEdit || i === 0}
                    aria-label={`Move ${teamLabel(t)} up`}
                    className={`flex h-9 w-9 items-center justify-center rounded-lg border border-ink-200 text-ink-600 hover:bg-ink-50 disabled:opacity-30 ${press}`}
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(i, 1)}
                    disabled={!canEdit || i === order.length - 1}
                    aria-label={`Move ${teamLabel(t)} down`}
                    className={`flex h-9 w-9 items-center justify-center rounded-lg border border-ink-200 text-ink-600 hover:bg-ink-50 disabled:opacity-30 ${press}`}
                  >
                    <ArrowDown size={15} />
                  </button>
                </span>
              </div>
              {cut != null && place === cut && i < order.length - 1 && (
                <div className="my-1.5 flex items-center gap-2 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                  <span className="h-px flex-1 border-t border-dashed border-emerald-300" />
                  Playoff cut: top {cut} go through
                  <span className="h-px flex-1 border-t border-dashed border-emerald-300" />
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {withdrawn.length > 0 && (
        <div className="mt-2 rounded-xl bg-ink-50 px-3 py-2 text-[11px] text-ink-500">
          Withdrawn (can't advance): {withdrawn.map((t) => teamLabel(t)).join(', ')}
        </div>
      )}

      <label className="mt-4 block">
        <span className="mb-1 block text-xs font-bold text-ink-700">Reason (shown with the standings)</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, 300))}
          disabled={!canEdit}
          rows={2}
          placeholder="e.g. Tie for 2nd settled by coin toss"
          className="w-full resize-none rounded-xl border border-ink-200 px-3 py-2 text-sm text-ink-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-500/20 disabled:bg-ink-50"
        />
      </label>

      {error && <p className="mt-2 text-xs font-semibold text-rose-600">{error}</p>}

      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={backToCalculated}
          disabled={!canEdit || (!saved && !changed)}
          className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-bold text-ink-600 hover:bg-ink-50 disabled:opacity-40 ${press}`}
        >
          <RotateCcw size={13} /> Back to calculated order
        </button>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={`flex-1 rounded-full border border-ink-200 px-4 py-2.5 text-sm font-bold text-ink-700 hover:bg-ink-50 sm:flex-none ${press}`}>
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={!canEdit || (!changed && !saved && !noteOk)}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50 sm:flex-none ${press}`}
          >
            {busy || locked === null ? <Loader2 size={15} className="animate-spin" /> : null}
            Save order
          </button>
        </div>
      </div>
    </Modal>
  );
}
