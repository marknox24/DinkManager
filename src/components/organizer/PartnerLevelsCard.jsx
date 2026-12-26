import { useRef } from 'react';
import { ArrowDown, ArrowUp, Layers, Plus, Trash2 } from 'lucide-react';
import { countPlayersAtLevel, movePlayersToLevel } from '../../data/eventsApi';
import { useConfirm } from '../../context/ConfirmContext';
import { useToast } from '../../context/ToastContext';
import { LEVEL_PRESETS, MAX_LEVELS, blockedOf, isPairCategory, levelsOf, toneFor } from '../../utils/partnerLevels';
import { inputClass } from '../ui/FormField';
import Switch from '../ui/Switch';
import PartnerRulesEditor from './PartnerRulesEditor';

// Category editor → "Skill levels" of a doubles category: small groups
// inside it (e.g. Beginner, Novice) that players pick when they register,
// plus the "can't be partners" rules, followed by the partner draw (random
// partner) or by the sign-up form (players bring a partner). Names and
// notes save when the field loses focus; renaming a level carries its
// players along, removing one asks where they go.

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

export default function PartnerLevelsCard({ category, commit, disabled = false }) {
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const levels = levelsOf(category);
  const blocked = blockedOf(category, levels);
  const on = levels.length > 0;
  const pairs = isPairCategory(category);
  // Presets are offered only while the levels are still a preset as it was
  // applied (no descriptions yet), so a tap can't wipe custom levels.
  const untouched =
    levels.every((l) => !l.note) && LEVEL_PRESETS.some((p) => p.levels.length === levels.length && p.levels.every((n, i) => n === levels[i].name));
  const listRef = useRef(null);

  const save = (nextLevels, nextBlocked = blocked) =>
    commit({ partner_levels: nextLevels.length ? nextLevels : null, partner_blocked: nextLevels.length && nextBlocked.length ? nextBlocked : null });

  const start = (names) => save(names.map((name) => ({ name, note: '' })), []);

  const turnOff = async () => {
    const ok = await confirm({
      title: 'Turn off skill levels?',
      message: `${pairs ? 'Players are no longer asked their level' : 'Players are then paired from one pool'}, and the "can’t be partners" rules are removed. Levels players already picked are kept on their registration.`,
      confirmLabel: 'Turn off',
      danger: false,
    });
    if (ok) save([], []);
  };

  const rename = async (index, value) => {
    const name = value.trim();
    const old = levels[index].name;
    if (name === old) return;
    if (!name || levels.some((l, i) => i !== index && sameName(l.name, name))) {
      pushToast(name ? `There's already a level called ${name}.` : 'A level needs a name.', 'error');
      return false;
    }
    const nextLevels = levels.map((l, i) => (i === index ? { ...l, name } : l));
    const nextBlocked = blocked.map((pair) => pair.map((n) => (sameName(n, old) ? name : n)));
    save(nextLevels, nextBlocked);
    try {
      const count = await countPlayersAtLevel(category.id, old);
      if (count > 0) {
        await movePlayersToLevel(category.id, old, name);
        pushToast(`${count} player${count === 1 ? '' : 's'} moved to ${name} with the new name`, 'success');
      }
    } catch (e) {
      pushToast(e.message, 'error');
    }
    return true;
  };

  const setNote = (index, value) => {
    const note = value.trim();
    if (note === levels[index].note) return;
    save(levels.map((l, i) => (i === index ? { ...l, note } : l)));
  };

  const move = (index, dir) => {
    const next = [...levels];
    [next[index], next[index + dir]] = [next[index + dir], next[index]];
    save(next);
  };

  const add = () => {
    let n = levels.length + 1;
    while (levels.some((l) => sameName(l.name, `Level ${n}`))) n++;
    save([...levels, { name: `Level ${n}`, note: '' }]);
    // Focus the new name so it can be typed over straight away.
    requestAnimationFrame(() => {
      const inputs = listRef.current?.querySelectorAll('input[data-level-name]');
      const last = inputs?.[inputs.length - 1];
      if (last) {
        last.focus();
        last.select();
      }
    });
  };

  const remove = async (index) => {
    const gone = levels[index];
    const target = levels[index > 0 ? index - 1 : 1];
    let count = 0;
    try {
      count = await countPlayersAtLevel(category.id, gone.name);
    } catch (e) {
      pushToast(e.message, 'error');
      return;
    }
    if (count > 0) {
      const ok = await confirm({
        title: `Remove ${gone.name}?`,
        message: target
          ? `${count} player${count === 1 ? ' is' : 's are'} ${gone.name}. They move to ${target.name}.`
          : `${count} player${count === 1 ? ' is' : 's are'} ${gone.name}. They'll have no level.`,
        confirmLabel: target ? `Move them to ${target.name}` : 'Remove level',
      });
      if (!ok) return;
    }
    const nextLevels = levels.filter((_, i) => i !== index);
    save(
      nextLevels,
      blocked.filter((pair) => !pair.some((n) => sameName(n, gone.name)))
    );
    if (count > 0 && target) {
      try {
        await movePlayersToLevel(category.id, gone.name, target.name);
      } catch (e) {
        pushToast(e.message, 'error');
      }
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-white p-3 ring-1 ring-ink-100 sm:col-span-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-bold text-ink-900">
            <Layers size={15} className="text-brand-600" /> Skill levels
            <span className="font-semibold text-ink-400">· optional</span>
          </div>
          <p className="text-xs text-ink-500">
            {on
              ? pairs
                ? levels.length > 1
                  ? 'Both players pick their level when they register, and you see it in Registrations. You can change it later.'
                  : 'Add another level. With only one, players aren’t asked.'
                : 'Like small groups inside this category. Players pick one when they register; you can move them later.'
              : pairs
                ? 'Off · Turn on to see who is Novice, Intermediate and so on.'
                : 'Off · Players are paired from one pool.'}
          </p>
        </div>
        <Switch checked={on} disabled={disabled} onChange={(v) => (v ? start(LEVEL_PRESETS[0].levels) : turnOff())} />
      </div>

      {on && (
        <>
          {untouched && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-ink-400">Start from</span>
            {LEVEL_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                disabled={disabled}
                onClick={() => start(p.levels)}
                className="press-scale min-h-8 rounded-full bg-ink-50 px-3 text-xs font-bold text-ink-700 ring-1 ring-ink-100 hover:bg-ink-100 disabled:opacity-60"
              >
                {p.label}
              </button>
            ))}
          </div>
          )}

          <ol ref={listRef} className="flex flex-col gap-2" aria-label="Skill levels, lowest first">
            {levels.map((l, i) => {
              const tone = toneFor(levels, l.name);
              return (
                <li key={`${i}-${l.name}`} className="flex flex-col gap-2 rounded-xl bg-ink-50/70 p-2.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className={`mx-1 h-3 w-3 shrink-0 rounded-full ${tone.dot}`} aria-hidden="true" />
                    <input
                      data-level-name
                      defaultValue={l.name}
                      disabled={disabled}
                      maxLength={40}
                      aria-label={`Level ${i + 1} name`}
                      onBlur={async (e) => {
                        const ok = await rename(i, e.target.value);
                        if (ok === false) e.target.value = l.name;
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                      className={`${inputClass} min-w-0 flex-1 font-semibold`}
                    />
                    {(i === 0 || i === levels.length - 1) && levels.length > 1 && (
                      <span className="hidden shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-ink-500 ring-1 ring-ink-100 sm:inline">
                        {i === 0 ? 'Lowest' : 'Highest'}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => move(i, -1)}
                      disabled={disabled || i === 0}
                      aria-label={`Move ${l.name} up`}
                      className="press-scale flex h-10 w-9 shrink-0 items-center justify-center rounded-lg text-ink-500 hover:bg-white disabled:opacity-30"
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => move(i, 1)}
                      disabled={disabled || i === levels.length - 1}
                      aria-label={`Move ${l.name} down`}
                      className="press-scale flex h-10 w-9 shrink-0 items-center justify-center rounded-lg text-ink-500 hover:bg-white disabled:opacity-30"
                    >
                      <ArrowDown size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(i)}
                      disabled={disabled}
                      aria-label={`Remove ${l.name}`}
                      className="press-scale flex h-10 w-9 shrink-0 items-center justify-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <input
                    defaultValue={l.note}
                    disabled={disabled}
                    maxLength={80}
                    placeholder="Short description players see, e.g. New to tournaments (optional)"
                    aria-label={`${l.name} description`}
                    onBlur={(e) => setNote(i, e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    className={`${inputClass} text-xs sm:ml-6 sm:w-[calc(100%-1.5rem)]`}
                  />
                </li>
              );
            })}
          </ol>
          {levels.length < MAX_LEVELS && (
            <button
              type="button"
              onClick={add}
              disabled={disabled}
              className="press-scale inline-flex min-h-9 items-center gap-1.5 self-start rounded-full px-3 text-xs font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-60"
            >
              <Plus size={14} /> Add level
            </button>
          )}

          <div className="flex flex-col gap-2 border-t border-ink-100 pt-3">
            <div>
              <div className="text-sm font-bold text-ink-900">Can&apos;t be partners</div>
              <p className="text-xs text-ink-500">
                {pairs ? 'Players can’t sign up together with these levels.' : 'Choose which levels the draw keeps apart. You can also change this on the draw screen.'}
              </p>
            </div>
            <PartnerRulesEditor pairs={pairs} levels={levels} blocked={blocked} disabled={disabled} onChange={(next) => save(levels, next)} />
          </div>
        </>
      )}
    </div>
  );
}
