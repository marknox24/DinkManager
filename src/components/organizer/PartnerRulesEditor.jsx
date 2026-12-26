import { Check, X } from 'lucide-react';
import {
  RULE_PRESETS,
  allCombos,
  comboLabel,
  isBlockedCombo,
  matchingPreset,
  presetBlocked,
  rulesSummary,
  toggleCombo,
  toneFor,
} from '../../utils/partnerLevels';

// "Can't be partners": which skill-level combinations the partner draw keeps
// apart. Up to 4 levels it's a small grid (each combination once: the lower
// half of a levels × levels table, same-level pairs on the diagonal); with
// more it's two chip groups. Quick presets on top, and the plain sentence the
// organizer reads back to players underneath. Shared by the category editor
// and the draw screen, so both edit the same setting the same way.

function Cell({ a, b, blocked, onToggle, disabled }) {
  const on = isBlockedCombo(blocked, a, b);
  return (
    <button
      type="button"
      onClick={() => onToggle(a, b)}
      disabled={disabled}
      aria-pressed={on}
      aria-label={`${comboLabel([a, b])}: ${on ? 'not allowed' : 'allowed'}. Tap to ${on ? 'allow' : 'block'}.`}
      title={`${comboLabel([a, b])}: ${on ? 'not allowed' : 'allowed'}`}
      className={`press-scale flex h-11 w-full min-w-11 items-center justify-center rounded-xl ring-1 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${
        on ? 'bg-rose-50 text-rose-600 ring-rose-200 hover:bg-rose-100' : 'bg-white text-brand-600 ring-ink-200 hover:bg-ink-50'
      }`}
    >
      {on ? <X size={18} strokeWidth={2.75} /> : <Check size={16} strokeWidth={2.5} />}
    </button>
  );
}

function LevelName({ levels, name, short = false }) {
  const tone = toneFor(levels, name);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-xs font-bold text-ink-700 ${short ? 'max-w-28 leading-tight' : ''}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden="true" />
      <span className={short ? 'text-left' : ''}>{name}</span>
    </span>
  );
}

function Grid({ levels, blocked, onToggle, disabled }) {
  return (
    <div className="overflow-x-auto">
      <table className="border-separate border-spacing-1.5">
        <thead>
          <tr>
            <th className="sr-only">Level</th>
            {levels.map((l) => (
              <th key={l.name} scope="col" className="px-1 pb-0.5 text-center align-bottom">
                <LevelName levels={levels} name={l.name} short />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {levels.map((row, i) => (
            <tr key={row.name}>
              <th scope="row" className="pr-1 text-left">
                <LevelName levels={levels} name={row.name} short />
              </th>
              {levels.map((col, j) => (
                <td key={col.name} className="w-14">
                  {j <= i ? <Cell a={col.name} b={row.name} blocked={blocked} onToggle={onToggle} disabled={disabled} /> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Chips({ levels, blocked, onToggle, disabled }) {
  const { same, mixed } = allCombos(levels);
  const group = (title, combos) => (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] font-bold uppercase tracking-wide text-ink-400">{title}</span>
      <div className="flex flex-wrap gap-1.5">
        {combos.map(([a, b]) => {
          const on = isBlockedCombo(blocked, a, b);
          return (
            <button
              key={`${a}|${b}`}
              type="button"
              onClick={() => onToggle(a, b)}
              disabled={disabled}
              aria-pressed={on}
              className={`press-scale inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold ring-1 disabled:opacity-60 ${
                on ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50'
              }`}
            >
              {on ? <X size={13} strokeWidth={2.75} /> : <Check size={13} className="text-brand-600" strokeWidth={2.5} />}
              {comboLabel([a, b])}
            </button>
          );
        })}
      </div>
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      {group('Same level', same)}
      {group('Mixed levels', mixed)}
    </div>
  );
}

export default function PartnerRulesEditor({ levels, blocked, onChange, disabled = false, pairs = false }) {
  const preset = matchingPreset(blocked, levels);
  const toggle = (a, b) => onChange(toggleCombo(blocked, a, b));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick rules">
        {RULE_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => onChange(presetBlocked(p.key, levels))}
            disabled={disabled}
            aria-pressed={preset === p.key}
            className={`press-scale min-h-9 rounded-full px-3.5 text-xs font-bold ring-1 disabled:opacity-60 ${
              preset === p.key ? 'bg-ink-900 text-white ring-ink-900' : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>
      {levels.length <= 4 ? (
        <Grid levels={levels} blocked={blocked} onToggle={toggle} disabled={disabled} />
      ) : (
        <Chips levels={levels} blocked={blocked} onToggle={toggle} disabled={disabled} />
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1">
          <Check size={12} className="text-brand-600" strokeWidth={2.5} /> Allowed
        </span>
        <span className="inline-flex items-center gap-1">
          <X size={12} className="text-rose-600" strokeWidth={2.75} /> Can&apos;t be partners
        </span>
        <span>Tap a box to change it.</span>
      </div>
      <p className="rounded-xl bg-white px-3 py-2 text-sm font-semibold text-ink-800 ring-1 ring-ink-100">{rulesSummary(blocked, levels, pairs)}</p>
    </div>
  );
}
