import Select from '../ui/Select';
import FormField, { inputClass } from '../ui/FormField';
import { POINTS_METRICS, SEMIFINAL_PAIRINGS, crossoverOption, semifinalEntrantLabel } from '../../utils/playoffLadder';
import { teamLabel } from '../../utils/match';

// Same colors as the pool crossover rows, so the two read as one idea.
const PAIR_COLORS = ['border-brand-300 bg-brand-50/60 text-brand-700', 'border-sky-300 bg-sky-50/60 text-sky-700'];

// Which semifinal entrants meet: one row per semifinal, the first entrant
// fixed and its opponent picked, like the pool crossover. Picking a team
// already placed elsewhere swaps the two, so each one appears exactly once.
// `names` ({ QF1: team, S1: team }) shows who an entrant is once known.
export function SemifinalCrossoverFields({ pairs, onChange, names = {} }) {
  const entrants = pairs.flat();
  const shortLabel = (e) => (e.startsWith('S') && !e.startsWith('SF') ? `Seed ${e.slice(1)}` : `W ${e}`);
  const optionLabel = (e) => `${semifinalEntrantLabel(e)}${names[e] ? ` · ${teamLabel(names[e])}` : ''}`;
  const setOpponent = (row, entrant) => {
    const next = pairs.map((p) => [...p]);
    const current = next[row][1];
    for (const p of next) {
      const at = p.indexOf(entrant);
      if (at !== -1) p[at] = current;
    }
    next[row][1] = entrant;
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-2">
      {pairs.map(([a, b], row) => (
        <div key={row} className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2 ${PAIR_COLORS[row]}`}>
          <span className="shrink-0 text-[11px] font-extrabold uppercase tracking-wide opacity-70">SF{row + 1}</span>
          <span className="min-w-0 shrink truncate rounded-full bg-white px-2.5 py-1 text-xs font-extrabold" title={optionLabel(a)}>
            {shortLabel(a)}
            {names[a] && <span className="ml-1 font-semibold text-ink-600">{teamLabel(names[a])}</span>}
          </span>
          <span className="shrink-0 text-xs font-bold uppercase tracking-wide opacity-70">plays</span>
          <Select
            value={b}
            onChange={(e) => setOpponent(row, e.target.value)}
            wrapperClassName="ml-auto min-w-0 max-w-[60%]"
            className="w-full truncate rounded-lg border-0 bg-white/80 py-1.5 pl-2.5 text-xs font-extrabold"
            dense
            aria-label={`Semifinal ${row + 1} opponent`}
          >
            {entrants
              .filter((e) => e !== a)
              .map((e) => (
                <option key={e} value={e}>
                  {optionLabel(e)}
                </option>
              ))}
          </Select>
        </div>
      ))}
    </div>
  );
}

// The semifinal setup controls, shared by Event Details (PlayoffStagesEditor,
// set ahead of time) and the Match List's generate popup (SemifinalSetupModal,
// confirmed on the day), so both always offer the same choices.

// The two ways to match the semifinals, as a pair of option cards.
export function SemifinalSeedingCards({ poolCount, opensKnockout, value, onChange }) {
  const options = [
    { value: 'crossover', ...crossoverOption(poolCount, opensKnockout) },
    { value: 'points', title: 'Points system', hint: 'Seeded by point differential' },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          aria-pressed={value === opt.value}
          className={`rounded-xl border-2 px-3 py-2.5 text-left transition ${
            value === opt.value ? 'border-brand-500 bg-brand-50/60' : 'border-ink-100 bg-white hover:border-ink-200'
          }`}
        >
          <span className="block text-sm font-bold text-ink-900">{opt.title}</span>
          <span className="block text-[11px] text-ink-500">{opt.hint}</span>
        </button>
      ))}
    </div>
  );
}

// The points system's Matchups and Rank by choices. The caller lays them out
// (stacked in the editor, side by side in the popup).
export function SemifinalPointsFields({ pairing, onPairingChange, metric, onMetricChange, showMetricHint = false }) {
  const metricHint = !showMetricHint
    ? undefined
    : metric === 'average'
      ? 'Point differential divided by games played, so a team from a smaller pool isn’t disadvantaged.'
      : 'The +/− shown in the standings table.';
  return (
    <>
      <FormField label="Matchups">
        <Select value={pairing} onChange={(e) => onPairingChange(e.target.value)} className={inputClass}>
          {Object.entries(SEMIFINAL_PAIRINGS).map(([key, p]) => (
            <option key={key} value={key}>
              {p.label}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Rank by" hint={metricHint}>
        <Select value={metric} onChange={(e) => onMetricChange(e.target.value)} className={inputClass}>
          {Object.entries(POINTS_METRICS).map(([key, m]) => (
            <option key={key} value={key}>
              {m.label}
            </option>
          ))}
        </Select>
      </FormField>
    </>
  );
}
