import { Check, Plus, X } from 'lucide-react';
import { inputClass } from '../ui/FormField';
import Select from '../ui/Select';
import { GENDERS, rosterCounts, rosterHints, TEAM_MIN } from '../../utils/teamRoster';

// The players under a Team Event team: a name and Man / Woman for each, plus
// "Add substitute" up to the category's max. Used on the public sign-up, the
// captain's status link, and the organizer's Add / Edit windows.
//
// `value` is the full list of rows, blank ones included, so typing never
// loses a row; save it through normalizeRoster.
export default function TeamRosterEditor({
  value,
  onChange,
  max = 6,
  shirtSizes = null,
  showProblems = true,
  error,
  disabled = false,
  idPrefix = 'roster',
}) {
  const rows = Array.isArray(value) ? value : [];
  const { men, women } = rosterCounts(rows);
  // Nothing typed yet: the counts chip says enough, no list of problems.
  const hints = showProblems && rosterCounts(rows).total > 0 ? rosterHints(rows, max) : [];
  const problems = hints.filter((h) => !h.later);
  const notes = hints.filter((h) => h.later);
  const ready = men >= 2 && women >= 2;

  const update = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const remove = (i) => onChange(rows.filter((_, j) => j !== i));
  const add = () => onChange([...rows, { name: '', gender: men <= women ? 'M' : 'F' }]);

  return (
    <div className="flex flex-col gap-2.5" data-invalid={error ? 'true' : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`text-xs font-bold uppercase tracking-wide ${error ? 'text-rose-600' : 'text-ink-500'}`}>Players</p>
        <span
          className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1 ${
            ready ? 'bg-brand-50 text-brand-700 ring-brand-200' : 'bg-amber-50 text-amber-800 ring-amber-200'
          }`}
        >
          {ready && <Check size={12} aria-hidden="true" />}
          {men} {men === 1 ? 'man' : 'men'} · {women} {women === 1 ? 'woman' : 'women'}
        </span>
      </div>

      <ol className="flex flex-col gap-2">
        {rows.map((row, i) => {
          const label = i < TEAM_MIN ? `Player ${i + 1}` : 'Substitute';
          const nameId = `${idPrefix}-name-${i}`;
          return (
            <li key={i} className="rounded-xl border border-ink-100 bg-ink-50/40 p-2.5">
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor={nameId} className="text-[11px] font-bold text-ink-500">
                  {label}
                </label>
                {rows.length > TEAM_MIN && !disabled && (
                  <button
                    type="button"
                    onClick={() => remove(i)}
                    aria-label={`Remove ${row.name || label.toLowerCase()}`}
                    className="-m-1 flex h-7 w-7 items-center justify-center rounded-full text-ink-400 transition hover:bg-ink-100 hover:text-ink-700 active:scale-[0.97]"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id={nameId}
                  value={row.name || ''}
                  onChange={(e) => update(i, { name: e.target.value })}
                  placeholder="Full name"
                  autoCapitalize="words"
                  autoComplete="off"
                  maxLength={80}
                  disabled={disabled}
                  className={`${inputClass} min-w-[10rem] flex-1`}
                />
                <div role="radiogroup" aria-label={`${label}: man or woman`} className="flex shrink-0 rounded-xl bg-white p-0.5 ring-1 ring-ink-200">
                  {GENDERS.map((g) => {
                    const on = row.gender === g.key;
                    return (
                      <button
                        key={g.key}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        disabled={disabled}
                        onClick={() => update(i, { gender: g.key })}
                        className={`min-h-10 rounded-[10px] px-3 text-xs font-bold transition-colors duration-150 ${
                          on ? (g.key === 'F' ? 'bg-rose-500 text-white' : 'bg-sky-600 text-white') : 'text-ink-600 hover:bg-ink-50'
                        }`}
                      >
                        {g.label}
                      </button>
                    );
                  })}
                </div>
                {shirtSizes && (
                  <Select
                    value={row.shirt || ''}
                    onChange={(e) => update(i, { shirt: e.target.value })}
                    aria-label={`${label} T-shirt size`}
                    disabled={disabled}
                    wrapperClassName="shrink-0"
                    className={`${inputClass} w-auto`}
                  >
                    <option value="">Shirt</option>
                    {shirtSizes.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      {rows.length < max && !disabled && (
        <button
          type="button"
          onClick={add}
          className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-dashed border-ink-300 text-sm font-semibold text-ink-600 transition hover:border-brand-400 hover:bg-brand-50/50 hover:text-brand-700 active:scale-[0.99]"
        >
          <Plus size={15} /> Add {rows.length >= TEAM_MIN ? 'substitute' : 'player'}
          <span className="font-normal text-ink-400">
            ({rows.length} of {max})
          </span>
        </button>
      )}

      {error ? (
        <p role="alert" className="text-[11px] font-semibold text-rose-600">
          {error}
        </p>
      ) : (
        <>
          {problems.length > 0 && (
            <ul className="flex flex-col gap-0.5 rounded-xl bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200">
              {problems.map((p) => (
                <li key={p.text}>{p.text}</li>
              ))}
            </ul>
          )}
          {notes.map((n) => (
            <p key={n.text} className="rounded-xl bg-ink-50 px-3 py-2 text-[11px] font-medium text-ink-600">
              {n.text}
            </p>
          ))}
        </>
      )}
    </div>
  );
}
