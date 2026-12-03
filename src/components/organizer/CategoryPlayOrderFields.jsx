import { useState } from 'react';
import { Clock, Layers, MapPin } from 'lucide-react';
import Select from '../ui/Select';
import Switch from '../ui/Switch';
import { useToast } from '../../context/ToastContext';
import { updateCategory } from '../../data/eventsApi';
import { usableCourts } from '../../utils/courts';
import { bracketSets, categoryCourts, courtsLabel, formatClock, setsEnabled } from '../../utils/bracketSets';

// A category's play order: when it starts, which courts it uses, and whether
// its brackets play in sets (A, B, C first, then D, E, F, ...). Nothing here
// touches the matches — the estimated Match Schedule, the Match List and
// the score sheets just order them by it (utils/bracketSets.js), so it can
// change before or after the match list is generated.
//
// Each change saves on its own, straight away, like the tournament-day
// picker in Settings. `onChange(patch)` keeps the parent's copy of the
// category in step (and is called again with the old values if the save
// fails). `letters` are the category's pool letters (empty before the draw).
export default function CategoryPlayOrderFields({ category, event, letters = [], onChange, disabled = false }) {
  const { pushToast } = useToast();
  const [saving, setSaving] = useState(false);
  const totalCourts = Math.max(1, usableCourts(event));
  const courts = categoryCourts(category, event);
  const ownCourts = courts.length < totalCourts;
  const on = setsEnabled(category);
  const poolCount = letters.length;
  // Before the draw the pool count isn't known: offer up to 8 (or the courts).
  const maxPerSet = Math.max(poolCount || 8, courts.length);
  const sets = poolCount ? bracketSets(category, letters) : [];

  const save = async (patch) => {
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, category[k] ?? null]));
    onChange?.(patch);
    setSaving(true);
    try {
      await updateCategory(category.id, patch);
    } catch (e) {
      onChange?.(before);
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleCourt = (n) => {
    const picked = new Set(ownCourts ? courts : []);
    if (picked.has(n)) picked.delete(n);
    else picked.add(n);
    const list = [...picked].sort((a, b) => a - b);
    const patch = { court_numbers: list.length === 0 || list.length === totalCourts ? null : list };
    // Keep "brackets at a time" in step with the courts while it still
    // matches the old court count (the organizer hasn't picked another).
    if (on && category.brackets_at_once === courts.length) patch.brackets_at_once = Math.max(1, list.length || totalCourts);
    save(patch);
  };

  const timeValue = (category.start_time || '').slice(0, 5);
  const fallbackTime = event?.daily_start_time ? formatClock(event.daily_start_time) : null;
  const chip = (active) =>
    `min-w-9 rounded-full px-3 py-1.5 text-xs font-bold ring-1 transition active:scale-[0.97] disabled:opacity-50 ${
      active ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-600 ring-ink-200 hover:ring-brand-300'
    }`;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
          <Clock size={13} /> Start time
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="time"
            value={timeValue}
            disabled={disabled}
            onChange={(e) => save({ start_time: e.target.value || null })}
            aria-label={`Start time for ${category.name}`}
            className="w-36 rounded-xl border border-ink-200 px-3 py-2 text-sm font-semibold outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
          />
          {category.start_time ? (
            <button type="button" disabled={disabled} onClick={() => save({ start_time: null })} className="text-xs font-bold text-ink-400 transition hover:text-ink-700">
              Clear
            </button>
          ) : (
            <span className="text-xs text-ink-400">{fallbackTime ? `Uses the daily start time (${fallbackTime})` : 'Not set: follows the categories before it'}</span>
          )}
        </div>
      </div>

      <div>
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
          <MapPin size={13} /> Courts
          <span className="font-normal normal-case text-ink-400">{ownCourts ? `· ${courtsLabel(courts)}` : '· all courts'}</span>
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" disabled={disabled} onClick={() => save({ court_numbers: null, ...(on && category.brackets_at_once === courts.length ? { brackets_at_once: totalCourts } : {}) })} className={chip(!ownCourts)}>
            All
          </button>
          {Array.from({ length: totalCourts }, (_, i) => i + 1).map((n) => (
            <button key={n} type="button" disabled={disabled} onClick={() => toggleCourt(n)} aria-pressed={ownCourts && courts.includes(n)} className={chip(ownCourts && courts.includes(n))}>
              {n}
            </button>
          ))}
        </div>
        {totalCourts > 1 && <p className="mt-1.5 text-[11px] text-ink-400">Pick courts so another category can play on the others at the same time.</p>}
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
            <Layers size={13} /> Play brackets in sets
          </p>
          <Switch
            checked={on}
            disabled={disabled}
            onChange={(next) => save({ brackets_at_once: next ? Math.max(1, Math.min(courts.length, poolCount || courts.length)) : null })}
          />
        </div>
        <p className="mt-1 text-[11px] text-ink-500">
          {on
            ? 'A set’s brackets play their round robin together on these courts. As courts free up, the next set’s matches take them, so no court sits empty and players wait less between games.'
            : 'Off: every bracket plays round 1, then round 2, and so on, across all its courts.'}
        </p>
        {on && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Select
              value={category.brackets_at_once}
              disabled={disabled}
              onChange={(e) => save({ brackets_at_once: Number(e.target.value) })}
              aria-label="Brackets at a time"
              className="rounded-xl border border-ink-200 bg-white py-2 pl-3 text-sm font-semibold"
            >
              {Array.from({ length: maxPerSet }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? 'bracket' : 'brackets'} at a time
                </option>
              ))}
            </Select>
            {sets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {sets.map((s) => (
                  <span key={s.index} className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-700">
                    Set {s.index + 1}: {s.letters.join(', ')}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {saving && <p className="-mt-2 text-[11px] text-ink-400">Saving…</p>}
    </div>
  );
}
