import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, LayoutGrid, Loader2, Wand2 } from 'lucide-react';
import Modal from '../ui/Modal';
import Select from '../ui/Select';
import { useToast } from '../../context/ToastContext';
import { listBracketsForCategory } from '../../data/bracketsApi';
import { updateCategory } from '../../data/eventsApi';
import { usableCourts } from '../../utils/courts';
import { bracketCourtMap, courtPerBracket, planCourtsAcrossCategories, poolLetters } from '../../utils/bracketSets';

// Match List › Court plan: give the brackets of several categories their own
// courts in one place (e.g. Men's A–C on Courts 1–3, Women's A–C on 4–6).
// Saving turns on "One court per bracket" for every ticked category, with
// its courts set to the ones its brackets use. Untouched categories keep
// their play order as it is.
export default function CourtPlanModal({ event: eventProp, categories: categoriesProp, onSaved, onClose }) {
  const { pushToast } = useToast();
  // A snapshot from when the window opened: the Match List keeps refreshing
  // its categories in the background, which mustn't reset what's being edited.
  const [{ event, categories }] = useState(() => ({ event: eventProp, categories: categoriesProp }));
  const allCourts = useMemo(() => Array.from({ length: Math.max(1, usableCourts(event)) }, (_, i) => i + 1), [event]);
  const [letters, setLetters] = useState(null); // { [categoryId]: ['A', 'B', …] }
  const [selected, setSelected] = useState([]);
  const [draft, setDraft] = useState({}); // { [categoryId]: { [letter]: court } }
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all(categories.map((c) => listBracketsForCategory(c.id).then((rows) => [c.id, poolLetters(rows.filter((b) => b.kind === 'pool'))])))
      .then((entries) => {
        if (cancelled) return;
        const byId = Object.fromEntries(entries);
        setLetters(byId);
        const drawn = categories.filter((c) => byId[c.id]?.length);
        const on = drawn.filter((c) => courtPerBracket(c));
        const initial = on.length ? on : drawn;
        setSelected(initial.map((c) => c.id));
        // Categories already on one court per bracket start from their
        // current courts; the rest from an automatic split.
        const auto = planCourtsAcrossCategories(
          initial.map((c) => ({ id: c.id, letters: byId[c.id] })),
          allCourts
        );
        setDraft(
          Object.fromEntries(
            initial.map((c) => [c.id, courtPerBracket(c) ? Object.fromEntries(bracketCourtMap(c, event, byId[c.id])) : auto[c.id]])
          )
        );
      })
      .catch((e) => pushToast(e.message, 'error'));
    return () => {
      cancelled = true;
    };
  }, [categories, event, allCourts, pushToast]); // stable: snapshot state

  const drawn = categories.filter((c) => letters?.[c.id]?.length);
  const chosen = drawn.filter((c) => selected.includes(c.id));

  const autoAssign = () =>
    setDraft(planCourtsAcrossCategories(chosen.map((c) => ({ id: c.id, letters: letters[c.id] })), allCourts));

  const toggle = (cat) => {
    if (selected.includes(cat.id)) {
      setSelected((s) => s.filter((id) => id !== cat.id));
      return;
    }
    setSelected((s) => drawn.filter((c) => s.includes(c.id) || c.id === cat.id).map((c) => c.id));
    if (!draft[cat.id]) {
      // A newly ticked category takes the courts nobody else is using, so
      // the others' courts don't move.
      const used = new Set(chosen.flatMap((c) => Object.values(draft[c.id] || {})));
      const free = allCourts.filter((n) => !used.has(n));
      const pool = free.length ? free : allCourts;
      setDraft((d) => ({ ...d, [cat.id]: Object.fromEntries(letters[cat.id].map((l, i) => [l, pool[i % pool.length]])) }));
    }
  };

  const pick = (catId, letter, court) => setDraft((d) => ({ ...d, [catId]: { ...d[catId], [letter]: court } }));

  // What plays on each court, in play order (category order, then letter).
  const byCourt = new Map(allCourts.map((n) => [n, []]));
  for (const c of chosen) for (const l of letters?.[c.id] || []) byCourt.get(draft[c.id]?.[l])?.push({ cat: c, letter: l });

  const save = async () => {
    setSaving(true);
    try {
      const updated = [];
      for (const c of chosen) {
        const picks = draft[c.id] || {};
        const used = [...new Set(Object.values(picks))].sort((a, b) => a - b);
        updated.push(
          await updateCategory(c.id, {
            bracket_courts: picks,
            court_numbers: used.length === 0 || used.length === allCourts.length ? null : used,
          })
        );
      }
      onSaved(updated);
      pushToast(`Court plan saved for ${updated.length} ${updated.length === 1 ? 'category' : 'categories'}`, 'success');
      onClose();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={saving ? () => {} : onClose} title="Court plan" icon={LayoutGrid} maxWidth="max-w-3xl">
      {!letters ? (
        <p className="py-10 text-center text-sm text-ink-400">Loading brackets…</p>
      ) : drawn.length === 0 ? (
        <p className="py-10 text-center text-sm text-ink-500">Draw brackets for a Round Robin category first.</p>
      ) : (
        <div className="flex flex-col gap-5">
          <p className="text-xs text-ink-500">
            Pick the categories to plan, then give each bracket a court. Every bracket plays all its matches on its court; a court with more than one bracket
            plays them one after another. Saving turns on <span className="font-semibold text-ink-700">One court per bracket</span> for these categories.
          </p>

          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Categories</p>
            <div className="flex flex-wrap gap-1.5">
              {drawn.map((c) => {
                const on = selected.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(c)}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ring-1 transition-[background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.97] ${
                      on ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-600 ring-ink-200 hover:ring-brand-300'
                    }`}
                  >
                    {on && <Check size={12} />} {c.name}
                    <span className={on ? 'text-white/70' : 'text-ink-400'}>· {letters[c.id].length}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {chosen.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-ink-500">
                  {chosen.reduce((s, c) => s + letters[c.id].length, 0)} brackets on {allCourts.length} {allCourts.length === 1 ? 'court' : 'courts'}
                </p>
                <button
                  type="button"
                  onClick={autoAssign}
                  className="flex items-center gap-1.5 rounded-full bg-brand-50 px-3.5 py-1.5 text-xs font-bold text-brand-700 transition hover:bg-brand-100 active:scale-[0.97]"
                >
                  <Wand2 size={13} /> Auto-assign across courts
                </button>
              </div>

              {chosen.map((c) => (
                <section key={c.id} className="rounded-2xl border border-ink-100 p-4">
                  <p className="mb-2.5 font-display text-sm font-bold text-ink-900">{c.name}</p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
                    {letters[c.id].map((l) => (
                      <label key={l} className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-ink-200">
                        <span className="whitespace-nowrap text-xs font-bold text-ink-700">Bracket {l}</span>
                        <Select
                          value={draft[c.id]?.[l] ?? ''}
                          onChange={(e) => pick(c.id, l, Number(e.target.value))}
                          aria-label={`${c.name} Bracket ${l} court`}
                          className="shrink-0 rounded-lg border border-ink-200 bg-white py-1 pl-2 text-xs font-semibold"
                        >
                          {allCourts.map((n) => (
                            <option key={n} value={n}>
                              Court {n}
                            </option>
                          ))}
                        </Select>
                      </label>
                    ))}
                  </div>
                </section>
              ))}

              <div>
                <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">By court</p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {allCourts.map((n) => {
                    const items = byCourt.get(n);
                    const shared = new Set(items.map((i) => i.cat.id)).size > 1;
                    return (
                      <div key={n} className={`rounded-xl px-3 py-2 text-xs ring-1 ${shared ? 'bg-amber-50 ring-amber-200' : 'bg-ink-50/60 ring-ink-100'}`}>
                        <span className="font-bold text-ink-800">Court {n}</span>
                        <span className="text-ink-500">
                          {' · '}
                          {items.length ? items.map((i) => `${i.cat.name} ${i.letter}`).join(' → ') : 'free'}
                        </span>
                        {shared && (
                          <span className="mt-0.5 flex items-center gap-1 font-semibold text-amber-700">
                            <AlertTriangle size={11} /> Shared by two categories: they play one after the other.
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <div className="flex justify-end gap-2.5">
            <button type="button" onClick={onClose} disabled={saving} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100 disabled:opacity-50">
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={saving || chosen.length === 0}
              className="flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97] disabled:opacity-60"
            >
              {saving && <Loader2 size={14} className="animate-spin" />} Save court plan
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
