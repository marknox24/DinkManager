import { useState } from 'react';
import { Check } from 'lucide-react';
import { CLASSIC, DEFAULT_LOWER_PRIZE, SPLIT, SPLIT_MIN_TEAMS, elimStyle, expectedMatchCount } from '../../utils/doubleElimination';
import FormField, { inputClass } from '../ui/FormField';
import Select from '../ui/Select';
import Switch from '../ui/Switch';

// Double Elimination "Bracket style": two option cards (Classic / Split after
// Round 1), each with a tiny diagram and what it costs in matches for this
// category's size, then the options that belong to the chosen style. A
// bracket keeps the style it was drawn with (it's frozen in its Round 1
// rows), so changing it later only affects brackets not drawn yet.

// Mini diagrams: Classic = upper tree with a lower tree feeding back into the
// final; Split = one placement column splitting into two trees whose
// champions meet in a Grand Final (or stay apart when it's turned off).
function ClassicDiagram() {
  return (
    <svg viewBox="0 0 64 36" className="h-9 w-16 shrink-0" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M4 5h10v8H4M14 9h10M24 9h10v9" className="text-emerald-500" />
        <path d="M4 27h10v-4M14 27h10M24 27h10v-9" className="text-sky-500" />
        <path d="M34 18h12" className="text-ink-400" />
        <path d="M12 13v8" strokeDasharray="2 3" className="text-ink-300" />
      </g>
      <circle cx="52" cy="18" r="5" className="fill-amber-400" />
    </svg>
  );
}

function SplitDiagram({ grandFinal }) {
  if (grandFinal) {
    return (
      <svg viewBox="0 0 64 36" className="h-9 w-16 shrink-0" aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 18h8M12 18V8h8M12 18v10h8" className="text-ink-400" />
          <path d="M20 8h18v10" className="text-emerald-500" />
          <path d="M20 28h18v-10" className="text-sky-500" />
          <path d="M38 18h10" className="text-ink-400" />
        </g>
        <circle cx="54" cy="18" r="5" className="fill-amber-400" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 64 36" className="h-9 w-16 shrink-0" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M4 18h10M14 18V8h8M14 18v10h8" className="text-ink-400" />
        <path d="M22 8h16v0h10" className="text-emerald-500" />
        <path d="M22 28h26" className="text-sky-500" />
      </g>
      <circle cx="54" cy="8" r="4.5" className="fill-amber-400" />
      <circle cx="54" cy="28" r="4.5" className="fill-sky-400" />
    </svg>
  );
}

function StyleOption({ selected, onSelect, title, body, cost, diagram }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`press-scale flex min-h-[44px] flex-col gap-2 rounded-2xl p-3 text-left ring-1 transition-colors ${
        selected ? 'bg-brand-50 ring-2 ring-brand-500' : 'bg-white ring-ink-200 hover:bg-ink-50'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        {diagram}
        <span
          className={`flex h-5 w-5 items-center justify-center rounded-full ${selected ? 'bg-brand-600 text-white' : 'ring-1 ring-ink-300'}`}
          aria-hidden="true"
        >
          {selected && <Check size={12} strokeWidth={3} />}
        </span>
      </div>
      <div>
        <div className="text-sm font-bold text-ink-900">{title}</div>
        <p className="mt-0.5 text-xs text-ink-600">{body}</p>
      </div>
      <div className="mt-auto rounded-lg bg-ink-50 px-2 py-1 text-[11px] font-semibold text-ink-600">{cost}</div>
    </button>
  );
}

export default function BracketStyleCard({ local, commit }) {
  const style = elimStyle(local);
  const [prize, setPrize] = useState(local.elim_lower_prize || '');
  // Size the cost line to the category's cap when there is one (players pair
  // up in random-partner categories), otherwise a typical 16.
  const cap = local.max_slots ? (local.random_partner ? Math.floor(local.max_slots / 2) : local.max_slots) : null;
  const teams = cap && cap >= 2 ? cap : 16;
  const thirdPlace = local.playoff_third_place !== false;
  const reset = local.elim_grand_final_reset !== false;
  // Split: Grand Final between the two champions (default) or none.
  const splitGrandFinal = local.elim_split_grand_final !== false;
  const range = (low, high) => (low === high ? `${low}` : `${low}–${high}`);
  const classicCost = `${teams} teams · ${range(expectedMatchCount(teams, { reset: false }), expectedMatchCount(teams, { reset }))} matches`;
  const splitOpts = { style: SPLIT, thirdPlace, grandFinal: splitGrandFinal };
  const splitCost =
    teams < SPLIT_MIN_TEAMS
      ? `Needs at least ${SPLIT_MIN_TEAMS} teams`
      : `${teams} teams · ${range(expectedMatchCount(teams, { ...splitOpts, reset: false }), expectedMatchCount(teams, { ...splitOpts, reset }))} matches`;
  const splitFinalValue = !splitGrandFinal ? 'off' : reset ? 'reset' : 'single';

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-ink-100 bg-ink-50/60 p-3 sm:col-span-2">
      <div>
        <div className="text-sm font-bold text-ink-900">Bracket style</div>
        <p className="text-xs text-ink-500">
          Used when Round 1 is generated. A bracket already drawn keeps the style it was drawn with.
          {!cap && ' Match counts shown for 16 teams.'}
        </p>
      </div>
      <div role="radiogroup" aria-label="Bracket style" className="grid gap-2 sm:grid-cols-2">
        <StyleOption
          selected={style === CLASSIC}
          onSelect={() => style !== CLASSIC && commit({ elim_style: CLASSIC })}
          title="Classic"
          body="Everyone gets a second chance. The Lower bracket can still win it all."
          cost={classicCost}
          diagram={<ClassicDiagram />}
        />
        <StyleOption
          selected={style === SPLIT}
          onSelect={() => style !== SPLIT && commit({ elim_style: SPLIT })}
          title="Split after Round 1"
          body={
            splitGrandFinal
              ? 'Round 1 sorts teams: winners play the Upper bracket, losers the Lower bracket. The two champions meet in the Grand Final.'
              : 'Round 1 sorts teams: winners play the Upper bracket for the title, losers the Lower bracket for its own prize. No crossing back.'
          }
          cost={splitCost}
          diagram={<SplitDiagram grandFinal={splitGrandFinal} />}
        />
      </div>

      {style === CLASSIC ? (
        <FormField label="Grand Final">
          <Select
            value={local.elim_grand_final_reset === false ? 'single' : 'reset'}
            onChange={(e) => commit({ elim_grand_final_reset: e.target.value === 'reset' })}
            className={inputClass}
          >
            <option value="reset">Reset match if needed (everyone loses twice)</option>
            <option value="single">One Grand Final match</option>
          </Select>
        </FormField>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField
            label="Grand Final"
            hint={
              splitFinalValue === 'off'
                ? 'The Upper bracket champion wins the title. The Lower bracket only plays for its own prize.'
                : splitFinalValue === 'reset'
                  ? 'Upper champion vs Lower champion. If the Lower champion wins, Grand Final 2 decides it, so the Upper champion also gets a second chance.'
                  : 'Upper champion vs Lower champion. One match decides the title.'
            }
            className="sm:col-span-2"
          >
            <Select
              value={splitFinalValue}
              onChange={(e) => {
                const v = e.target.value;
                commit(v === 'off' ? { elim_split_grand_final: false } : { elim_split_grand_final: true, elim_grand_final_reset: v === 'reset' });
              }}
              className={inputClass}
            >
              <option value="reset">Upper vs Lower champion · reset match if needed</option>
              <option value="single">Upper vs Lower champion · one match</option>
              <option value="off">No Grand Final · Lower bracket has its own prize</option>
            </Select>
          </FormField>
          <FormField label="Lower bracket prize name" hint="Shown on the bracket and the awarding strip, e.g. Plate champion.">
            <input
              value={prize}
              maxLength={40}
              placeholder={DEFAULT_LOWER_PRIZE}
              onChange={(e) => setPrize(e.target.value)}
              onBlur={() => {
                const next = prize.trim() || null;
                if (next !== (local.elim_lower_prize || null)) commit({ elim_lower_prize: next });
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              className={inputClass}
            />
          </FormField>
          {splitGrandFinal ? (
            <p className="self-end rounded-xl bg-white px-3 py-2.5 text-xs text-ink-500 ring-1 ring-ink-100">
              No 3rd place match needed: the team that loses the Upper Final is 2nd runner-up.
            </p>
          ) : (
            <div className="flex items-center justify-between gap-3 self-end rounded-xl bg-white px-3 py-2.5 ring-1 ring-ink-100">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink-900">3rd place match</div>
                <p className="text-xs text-ink-500">Upper bracket semifinal losers play for 3rd.</p>
              </div>
              <Switch checked={thirdPlace} onChange={(on) => commit({ playoff_third_place: on })} />
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-ink-500">
        Works with any number of teams — 6, 10, 12, 14, 16 and more. Empty spots are byes for the top seeds (draw order is the
        seeding).
      </p>
    </div>
  );
}
