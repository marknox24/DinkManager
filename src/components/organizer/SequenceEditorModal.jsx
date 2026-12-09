import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Check, GripVertical, ListOrdered, X } from 'lucide-react';
import { SAMPLE_SEQUENCES, autoSequence, checkSequence } from '../../utils/matchSequence';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// Edits the round-robin match order for n-team pools. Rows are fixed (one
// per matchup, n·(n−1)/2 of them); the organizer drags rows (or uses the
// arrows) to change the order and can change who plays in a row. A repeat
// matchup is blocked: the row turns red and "Use this order" stays disabled
// until every pair plays exactly once. Back-to-back games are a warning only.
export default function SequenceEditorModal({ n, initial, library, onSave, onClose }) {
  const [rows, setRows] = useState(() => (initial || autoSequence(n)).map(([a, b], i) => ({ id: `${i}`, a, b })));
  const [toLibrary, setToLibrary] = useState(!library);
  const [drag, setDrag] = useState(null); // { from, over, dy }
  const listRef = useRef(null);
  const startY = useRef(0);

  const pairs = rows.map((r) => [r.a, r.b]);
  const check = useMemo(() => checkSequence(pairs, n), [pairs, n]);
  const repeatSet = new Set(check.repeats);
  const invalidSet = new Set(check.invalid);
  const b2b = new Map(check.backToBack.map((x) => [x.index, x.team]));
  const firstOf = (i) => {
    const k = [rows[i].a, rows[i].b].sort((x, y) => x - y).join('-');
    return rows.findIndex((r) => [r.a, r.b].sort((x, y) => x - y).join('-') === k) + 1;
  };

  const load = (seq) => setRows(seq.map(([a, b], i) => ({ id: `${Date.now()}-${i}`, a, b })));
  const setTeam = (i, side, v) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [side]: Number(v) } : r)));
  const move = (from, to) =>
    setRows((rs) => {
      if (to < 0 || to >= rs.length || from === to) return rs;
      const next = [...rs];
      const [row] = next.splice(from, 1);
      next.splice(to, 0, row);
      return next;
    });
  // A missing matchup goes into the first row that's a repeat or invalid.
  const fillMissing = ([a, b]) => {
    const target = check.repeats[0] ?? check.invalid[0];
    if (target == null) return;
    setRows((rs) => rs.map((r, j) => (j === target ? { ...r, a, b } : r)));
  };

  // Pointer drag on the grip: works with a mouse and on touch screens.
  const rowIndexAt = (y) => {
    const els = [...(listRef.current?.children || [])];
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return els.length - 1;
  };
  const onGripDown = (e, i) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    startY.current = e.clientY;
    setDrag({ from: i, over: i, dy: 0 });
  };
  const onGripMove = (e) => {
    if (!drag) return;
    setDrag({ ...drag, over: rowIndexAt(e.clientY), dy: e.clientY - startY.current });
  };
  const onGripUp = () => {
    if (drag) move(drag.from, drag.over);
    setDrag(null);
  };

  const sample = SAMPLE_SEQUENCES[n];
  const opts = Array.from({ length: n }, (_, i) => i + 1);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-ink-950/50 p-3" onClick={onClose}>
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl bg-white shadow-2xl transition-[opacity,transform] duration-200 ease-out starting:scale-[0.97] starting:opacity-0"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="seq-title"
      >
        <div className="flex items-start gap-3 border-b border-ink-100 px-5 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
            <ListOrdered size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <h3 id="seq-title" className="font-display text-base font-bold text-ink-900">
              Match order · {n}-team pools
            </h3>
            <p className="text-xs leading-snug text-ink-500">
              Team numbers follow each bracket's list (Team 1 = the bracket's first team). Every bracket with {n} teams plays this order.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 text-ink-400 hover:bg-ink-100" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-ink-100 px-5 py-2.5">
          <span className="mr-1 text-[11px] font-bold uppercase tracking-wide text-ink-400">Start from</span>
          <button type="button" onClick={() => load(autoSequence(n))} className={`rounded-full border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-700 hover:border-ink-300 ${press}`}>
            Automatic
          </button>
          {sample && (
            <button type="button" onClick={() => load(sample)} className={`rounded-full border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-700 hover:border-ink-300 ${press}`}>
              Sample order
            </button>
          )}
          {library && (
            <button type="button" onClick={() => load(library)} className={`rounded-full border border-ink-200 px-2.5 py-1 text-xs font-semibold text-ink-700 hover:border-ink-300 ${press}`}>
              My saved order
            </button>
          )}
        </div>

        <ol ref={listRef} className="flex-1 overflow-y-auto px-3 py-2" style={drag ? { touchAction: 'none' } : undefined}>
          {rows.map((r, i) => {
            const bad = repeatSet.has(i) || invalidSet.has(i);
            const dragging = drag?.from === i;
            const showLine = drag && drag.over === i && drag.from !== i;
            return (
              <li
                key={r.id}
                className={`relative my-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl border px-2 py-1.5 ${
                  dragging ? 'z-10 border-brand-300 bg-white shadow-lg' : bad ? 'border-rose-200 bg-rose-50' : 'border-ink-100 bg-white'
                }`}
                style={dragging ? { transform: `translateY(${drag.dy}px) scale(1.02)` } : undefined}
              >
                {showLine && <span className={`absolute inset-x-2 h-0.5 rounded-full bg-brand-500 ${drag.over > drag.from ? '-bottom-1.5' : '-top-1.5'}`} />}
                <button
                  type="button"
                  onPointerDown={(e) => onGripDown(e, i)}
                  onPointerMove={onGripMove}
                  onPointerUp={onGripUp}
                  onPointerCancel={() => setDrag(null)}
                  className="flex h-9 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-ink-300 hover:bg-ink-50 hover:text-ink-500 active:cursor-grabbing"
                  aria-label={`Drag match ${i + 1}`}
                >
                  <GripVertical size={16} />
                </button>
                <span className="w-7 shrink-0 text-center text-xs font-extrabold tabular-nums text-ink-400">{i + 1}</span>
                <select value={r.a} onChange={(e) => setTeam(i, 'a', e.target.value)} className="min-h-9 min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-2 text-sm font-semibold text-ink-800" aria-label={`Match ${i + 1} first team`}>
                  {opts.map((t) => (
                    <option key={t} value={t}>
                      Team {t}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] font-bold text-ink-400">vs</span>
                <select value={r.b} onChange={(e) => setTeam(i, 'b', e.target.value)} className="min-h-9 min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-2 text-sm font-semibold text-ink-800" aria-label={`Match ${i + 1} second team`}>
                  {opts.map((t) => (
                    <option key={t} value={t}>
                      Team {t}
                    </option>
                  ))}
                </select>
                <span className="flex shrink-0 flex-col">
                  <button type="button" onClick={() => move(i, i - 1)} disabled={i === 0} className="rounded p-0.5 text-ink-400 hover:text-ink-700 disabled:opacity-25" aria-label={`Move match ${i + 1} up`}>
                    <ArrowUp size={13} />
                  </button>
                  <button type="button" onClick={() => move(i, i + 1)} disabled={i === rows.length - 1} className="rounded p-0.5 text-ink-400 hover:text-ink-700 disabled:opacity-25" aria-label={`Move match ${i + 1} down`}>
                    <ArrowDown size={13} />
                  </button>
                </span>
                {(bad || b2b.has(i)) && (
                  <span className={`w-full pb-0.5 pl-[4.25rem] text-[11px] font-bold ${bad ? 'text-rose-700' : 'text-amber-700'}`}>
                    {invalidSet.has(i) ? 'Pick two different teams' : repeatSet.has(i) ? `Already plays in match ${firstOf(i)}` : `Team ${b2b.get(i)} plays back-to-back`}
                  </span>
                )}
              </li>
            );
          })}
        </ol>

        <div className="border-t border-ink-100 px-5 py-3">
          {check.missing.length > 0 ? (
            <div className="mb-3 rounded-xl bg-rose-50 px-3 py-2">
              <p className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                <AlertTriangle size={13} /> Not scheduled yet — tap one to put it in place of a repeat:
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {check.missing.map(([a, b]) => (
                  <button key={`${a}-${b}`} type="button" onClick={() => fillMissing([a, b])} className={`rounded-full bg-white px-2.5 py-1 text-xs font-bold text-rose-700 ring-1 ring-rose-200 ${press}`}>
                    Team {a} vs Team {b}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
              <Check size={13} /> Every team meets every other team exactly once.
              {check.backToBack.length > 0 && <span className="font-normal text-amber-700"> {check.backToBack.length} back-to-back {check.backToBack.length === 1 ? 'game' : 'games'}.</span>}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <label className="mr-auto flex items-center gap-2 text-xs font-semibold text-ink-600">
              <input type="checkbox" checked={toLibrary} onChange={(e) => setToLibrary(e.target.checked)} className="h-4 w-4 rounded border-ink-300 accent-brand-600" />
              Save as my {n}-team order for future events
            </label>
            <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm font-bold text-ink-600 hover:bg-ink-100">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onSave(pairs, { toLibrary })}
              disabled={!check.ok}
              className={`rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-40 ${press}`}
            >
              Use this order
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
