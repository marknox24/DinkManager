import { useMemo, useState } from 'react';
import { AlertTriangle, Layers, ListChecks, Lock, SlidersHorizontal, Trophy } from 'lucide-react';
import Modal from '../ui/Modal';
import Switch from '../ui/Switch';
import Select from '../ui/Select';
import FormField, { inputClass } from '../ui/FormField';
import { deriveLadder, expandFirstStageSlots, expandSinglePoolSlots, readPlan, unpairedPools } from '../../data/playoffApi';
import {
  POINTS_METRICS,
  SEMIFINAL_PAIRINGS,
  defaultSemifinalPairs,
  hasSemifinal,
  isDefaultSemifinalPairs,
  isValidSemifinalPairs,
  semifinalEntrantLabel,
  semifinalEntrants,
  semifinalOpensKnockout,
} from '../../utils/playoffLadder';
import { PPL3_QUARTERFINALS, PPL_LABEL, PPL_POOL_COUNTS, PPL_PRESET, pplFeeders, pplRoundOf16, pplSlotLabel } from '../../utils/pplPreset';
import { SemifinalCrossoverFields, SemifinalPointsFields, SemifinalSeedingCards } from './SemifinalSetupFields';

// Same visual language as RandomizerModal's bracket cards, so a pool looks
// the same everywhere it shows up in the app.
const BRACKET_COLORS = [
  'border-brand-300 bg-brand-50/60 text-brand-700',
  'border-sky-300 bg-sky-50/60 text-sky-700',
  'border-violet-300 bg-violet-50/60 text-violet-700',
  'border-amber-300 bg-amber-50/60 text-amber-700',
  'border-rose-300 bg-rose-50/60 text-rose-700',
  'border-teal-300 bg-teal-50/60 text-teal-700',
];

function letterAt(i) {
  return String.fromCharCode(65 + i);
}

// [[A,C],[B,D]] for 4 pools, [[A,E],[B,F],[C,G],[D,H]] for 8, etc. — pairs
// the first half of the alphabet with the second half so a pool never faces
// itself, matching the plan's "adjacent" default crossover.
// 1 (single pool, seeds its own top-N) plus every even count a pairing-based
// draw realistically needs. A plain number input's up/down arrows can't
// represent this unevenly-spaced set correctly — stepping from 2 by any
// fixed amount either skips 1 or overshoots the next valid even number.
const POOL_COUNT_OPTIONS = [1, 2, 4, 6, 8, 10, 12, 16];

function defaultPairs(poolCount) {
  const half = Math.floor(poolCount / 2);
  return Array.from({ length: half }, (_, i) => [letterAt(i), letterAt(i + half)]);
}

// One row of the vertical level timeline in the preview column — a numbered
// circle connected to the next row by a line, so the whole ladder reads as
// one continuous journey rather than a flat stack of cards.
function TimelineRow({ num, isLast, locked, children }) {
  return (
    <div className="relative flex gap-3 pb-5 last:pb-0">
      {!isLast && <div className="absolute bottom-0 left-[15px] top-8 w-px bg-ink-200" />}
      <div
        className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
          locked ? 'bg-ink-100 text-ink-400' : 'bg-brand-600 text-white'
        }`}
      >
        {locked ? <Lock size={12} /> : num}
      </div>
      <div className="flex-1 pt-0.5">{children}</div>
    </div>
  );
}

// startEnabled: opened from "Set up knockout stage" — show the levels straight
// away instead of making the organizer find and flip the switch first.
export default function PlayoffStagesEditor({ category, onSave, onClose, startEnabled = false }) {
  const initial = useMemo(() => readPlan(category), [category]);
  const [enabled, setEnabled] = useState(initial.playoff_enabled || startEnabled);
  const [poolCount, setPoolCount] = useState(initial.playoff_pool_count || 4);
  const [advance, setAdvance] = useState(initial.playoff_advance_per_pool || 2);
  const [pairs, setPairs] = useState(initial.playoff_pool_pairs.length > 0 ? initial.playoff_pool_pairs : defaultPairs(initial.playoff_pool_count || 4));
  const [thirdPlace, setThirdPlace] = useState(initial.playoff_third_place);
  const [seeding, setSeeding] = useState(initial.playoff_semifinal_seeding);
  const [pairing, setPairing] = useState(initial.playoff_semifinal_pairing);
  const [metric, setMetric] = useState(initial.playoff_points_metric);
  const [isPpl, setIsPpl] = useState(initial.playoff_preset === PPL_PRESET);
  const [semiPairsRaw, setSemiPairs] = useState(initial.playoff_semifinal_pairs || null);

  const choosePreset = (ppl) => {
    setIsPpl(ppl);
    if (ppl) {
      if (!PPL_POOL_COUNTS.includes(poolCount)) setPoolCount(3);
    } else {
      // Back to pool pairs: a count they support, with fresh default pairs.
      handlePoolCountChange(POOL_COUNT_OPTIONS.includes(poolCount) ? poolCount : 4);
    }
  };

  // Every option POOL_COUNT_OPTIONS offers is already a legal value (1, or
  // even), so there's no clamping/rounding to do here — unlike the old
  // native number input, which silently rejected decrementing below 2 (or
  // let an odd typed value through and left one pool unpaired).
  const handlePoolCountChange = (value) => {
    const n = parseInt(value, 10);
    setPoolCount(n);
    setPairs(n === 1 ? [] : defaultPairs(n));
  };

  // Swaps the two pairs' right-hand letters if the newly-picked one was
  // already assigned elsewhere, so every pool still appears exactly once.
  const setPairRight = (index, newRight) => {
    setPairs((prev) => {
      const next = prev.map((p) => [...p]);
      const conflictIndex = next.findIndex((p, i) => i !== index && p[1] === newRight);
      if (conflictIndex !== -1) next[conflictIndex][1] = next[index][1];
      next[index][1] = newRight;
      return next;
    });
  };

  const ladder = useMemo(
    () => deriveLadder({ poolCount, poolPairs: pairs, advancePerPool: advance, thirdPlace, preset: isPpl ? PPL_PRESET : null }),
    [poolCount, pairs, advance, thirdPlace, isPpl]
  );
  // The PPL preset's fixtures, as the chips under each level of the preview.
  const pplChips = useMemo(() => {
    if (!isPpl) return null;
    const winnerOrSeed = (src) => (src.seed ? pplSlotLabel(src.seed) : `Winner ${src.winnerOf}`);
    const chips = {};
    chips[poolCount === 3 ? 'quarterfinal' : 'round_of_16'] = (poolCount === 3 ? PPL3_QUARTERFINALS : pplRoundOf16()).map(
      ([a, b]) => `${pplSlotLabel(a)} vs ${pplSlotLabel(b)}`
    );
    for (const kind of ['quarterfinal']) {
      const feeders = pplFeeders(kind, poolCount);
      if (feeders) chips[kind] = feeders.map(([a, b]) => `${winnerOrSeed(a)} vs ${winnerOrSeed(b)}`);
    }
    return chips;
  }, [isPpl, poolCount]);
  const firstStageSlots = useMemo(
    () => (poolCount === 1 ? expandSinglePoolSlots('A', advance) : expandFirstStageSlots(pairs, advance)),
    [poolCount, pairs, advance]
  );
  const allLetters = useMemo(() => Array.from({ length: poolCount }, (_, i) => letterAt(i)), [poolCount]);
  // Belt-and-suspenders: deriveLadder only checks pairs against each other,
  // not against every pool that's supposed to exist — a plan saved before
  // poolCount was forced even (or loaded from a stale record) could still
  // leave one pool out entirely. Not applicable to a single pool — there's
  // nothing for it to be paired with.
  const missing = useMemo(() => (poolCount === 1 || isPpl ? [] : unpairedPools(allLetters, pairs)), [poolCount, allLetters, pairs, isPpl]);

  // Points seeding is a semifinal-only choice, offered whenever the ladder
  // has a semifinal round and saved as crossover for any other ladder so a
  // stale choice never lingers. Chosen up front (even though it only takes
  // effect once the semifinalists are known) so nothing is forgotten on the
  // day. When the semifinals open the knockout it replaces the pool crossover;
  // after an earlier round it only seeds the semifinals.
  const hasSemis = hasSemifinal(ladder) && !isPpl;
  const semisFirst = semifinalOpensKnockout(ladder);
  const semisFollow = hasSemis && !semisFirst;
  const pointsSeeding = hasSemis && seeding === 'points';
  const crossoverByPoints = pointsSeeding && semisFirst;
  // Which semifinal entrants meet, when the semifinals follow an earlier
  // round and aren't points-seeded. A saved choice that no longer fits (the
  // ladder changed) falls back to bracket order.
  const semiEntrants = useMemo(
    () => semifinalEntrants({ playoff_preset: isPpl ? PPL_PRESET : null, playoff_pool_count: poolCount }, ladder),
    [isPpl, poolCount, ladder]
  );
  const showSemiCrossover = Boolean(semiEntrants) && !pointsSeeding;
  const semiPairs = isValidSemifinalPairs(semiPairsRaw, semiEntrants) ? semiPairsRaw : defaultSemifinalPairs(semiEntrants);
  const semiPairChips = showSemiCrossover ? semiPairs.map(([a, b]) => `${semifinalEntrantLabel(a)} vs ${semifinalEntrantLabel(b)}`) : null;
  const semisPriorLabel = semisFollow ? ladder.levels[ladder.levels.findIndex((l) => l.kind === 'semifinal') - 1]?.label : null;

  const canSave = !enabled || (ladder.valid && missing.length === 0);

  const handleSave = () => {
    onSave({
      playoff_enabled: enabled,
      playoff_pool_count: poolCount,
      playoff_advance_per_pool: isPpl ? 2 : advance,
      playoff_pool_pairs: isPpl ? [] : pairs,
      playoff_third_place: thirdPlace,
      playoff_semifinal_seeding: pointsSeeding ? 'points' : 'crossover',
      playoff_semifinal_pairing: pairing,
      playoff_points_metric: metric,
      // Only sent when it means something, so a database that predates the
      // column keeps saving ordinary plans.
      ...(isPpl || initial.playoff_preset !== undefined ? { playoff_preset: isPpl ? PPL_PRESET : null } : {}),
      ...(() => {
        const custom = showSemiCrossover && !isDefaultSemifinalPairs(semiPairs, semiEntrants) ? semiPairs : null;
        return custom || initial.playoff_semifinal_pairs !== undefined ? { playoff_semifinal_pairs: custom } : {};
      })(),
    });
  };

  return (
    <Modal open onClose={onClose} title="Knockout stage" icon={Trophy} maxWidth="max-w-4xl">
      <div className="mb-5 flex items-center justify-between gap-4 rounded-xl border border-ink-100 bg-ink-50/50 p-4">
        <div>
          <div className="text-sm font-bold text-ink-900">Knockout stage after pool play</div>
          <div className="text-xs text-ink-500">On: the top teams of each pool play quarterfinals / semifinals / final. Off: the pool standings are the final result.</div>
        </div>
        <Switch checked={enabled} onChange={setEnabled} />
      </div>

      {!enabled ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-ink-200 bg-white p-4 text-ink-400">
          <Lock size={15} />
          <div className="text-xs font-semibold">Level 1 · Round Robin — each pair plays every other pair once (already set up).</div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Left: everything the organizer actually configures. */}
          <div>
            <div className="mb-3 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
              <SlidersHorizontal size={13} /> Configure
            </div>

            <div className="mb-4 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Playoff setup">
              {[
                { ppl: false, title: 'Pool crossover', hint: 'Pools pair up (A v C, B v D)' },
                { ppl: true, title: PPL_LABEL, hint: '3 or 6 groups, fixed layout' },
              ].map((o) => (
                <button
                  key={o.title}
                  type="button"
                  role="radio"
                  aria-checked={isPpl === o.ppl}
                  onClick={() => choosePreset(o.ppl)}
                  className={`press-scale rounded-xl border-2 p-3 text-left transition-colors ${
                    isPpl === o.ppl ? 'border-brand-500 bg-brand-50/60' : 'border-ink-100 bg-white hover:border-ink-200'
                  }`}
                >
                  <div className={`text-sm font-bold ${isPpl === o.ppl ? 'text-brand-800' : 'text-ink-800'}`}>{o.title}</div>
                  <div className="mt-0.5 text-[11px] text-ink-500">{o.hint}</div>
                </button>
              ))}
            </div>

            {isPpl ? (
              <div className="flex flex-col gap-3">
                <FormField label="Number of groups">
                  <Select value={poolCount} onChange={(e) => setPoolCount(parseInt(e.target.value, 10))} className={inputClass}>
                    {PPL_POOL_COUNTS.map((n) => (
                      <option key={n} value={n}>
                        {n} groups
                      </option>
                    ))}
                  </Select>
                </FormField>
                <p className="rounded-xl border border-ink-100 bg-ink-50/50 p-3 text-xs leading-relaxed text-ink-600">
                  {poolCount === 3 ? (
                    <>
                      The top 2 of each group go through. They're ranked across groups by wins, then point differential, as{' '}
                      <span className="font-semibold text-ink-800">Seeds 1–6</span>. Seeds 1 and 2 wait in the Semifinals; Seeds 3–6 play the
                      Quarterfinals. You can change the order by hand when you generate.
                    </>
                  ) : (
                    <>
                      The top 2 of each group and the <span className="font-semibold text-ink-800">best four 3rd-place teams</span> (wins, then
                      point differential, then points scored) play a Round of 16. Which 3rd-place team meets which group winner follows the
                      standard 15-row table.
                    </>
                  )}
                </p>
              </div>
            ) : (
            <div className="grid grid-cols-2 gap-3">
              <FormField label="Number of pools">
                <Select value={poolCount} onChange={(e) => handlePoolCountChange(e.target.value)} className={inputClass}>
                  {POOL_COUNT_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? '1 (no crossover)' : n}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="Advance per pool">
                <Select value={advance} onChange={(e) => setAdvance(parseInt(e.target.value, 10))} className={inputClass}>
                  <option value={1}>Top 1 (winner)</option>
                  <option value={2}>Top 2</option>
                  <option value={4}>Top 4</option>
                </Select>
              </FormField>
            </div>
            )}
            {ladder.valid && !isPpl && (
              <p className="mt-2 text-xs text-ink-500">
                {ladder.levels[0].matchCount * 2} teams advance, starting at the {ladder.levels[0].label}.
              </p>
            )}

            <div className="mt-3 flex items-center justify-between gap-4 rounded-xl border border-ink-100 bg-white p-3.5">
              <div>
                <div className="text-sm font-semibold text-ink-800">Fight for 3rd place</div>
                <div className="text-xs text-ink-500">Both semifinal losers play a decider for bronze.</div>
              </div>
              <Switch checked={thirdPlace} onChange={setThirdPlace} />
            </div>

            {/* Shown even when it can't apply, so organizers can find the
                option and see what setup unlocks it. */}
            {ladder.valid && !hasSemis && !isPpl && (
              <div className="mt-4">
                <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">Semifinal matchups</div>
                <div className="rounded-xl border border-dashed border-ink-200 bg-ink-50/50 p-3.5 text-xs text-ink-500">
                  <span className="font-semibold text-ink-700">Points system</span> (seeding the semifinals by point differential) needs a Semifinals
                  round, and this setup goes straight to the Final. Advance 4 or more teams to choose how the Semifinals are matched.
                </div>
              </div>
            )}

            {hasSemis && (
              <div className="mt-4">
                <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">Semifinal matchups</div>
                <SemifinalSeedingCards poolCount={poolCount} opensKnockout={semisFirst} value={seeding} onChange={setSeeding} />
                {pointsSeeding && (
                  <div className="animate-slide-down mt-3 flex flex-col gap-3 rounded-xl border border-brand-100 bg-brand-50/30 p-3.5">
                    <p className="text-xs text-ink-600">
                      {semisFirst
                        ? 'The 4 semifinalists qualify exactly as before. '
                        : `The ${semisPriorLabel} are played as set up below. The 4 teams that win them go through to the Semifinals. `}
                      They're then ranked 1–4 by point differential from round robin. Wins and losses don't count. If teams are tied, you choose
                      their order (e.g. by coin toss) when you generate the Semifinals.
                    </p>
                    <SemifinalPointsFields pairing={pairing} onPairingChange={setPairing} metric={metric} onMetricChange={setMetric} showMetricHint />
                  </div>
                )}
              </div>
            )}

            {showSemiCrossover && (
              <div className="mt-4">
                <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">Semifinal crossover</div>
                <p className="mb-2 text-xs text-ink-400">
                  Who meets in each semifinal. You can still change it when you generate the Semifinals.
                </p>
                <SemifinalCrossoverFields pairs={semiPairs} onChange={setSemiPairs} />
              </div>
            )}

            {poolCount > 1 && !crossoverByPoints && !isPpl && (
            <div className="mt-4">
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">Pool crossover</div>
              <p className="mb-2 text-xs text-ink-400">Which pools feed into each other for the first knockout round.</p>
              <div className="flex flex-col gap-2">
                {pairs.map((pair, i) => (
                  <div key={i} className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2 ${BRACKET_COLORS[i % BRACKET_COLORS.length]}`}>
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-xs font-extrabold">{pair[0]}</span>
                    <span className="text-xs font-bold uppercase tracking-wide opacity-70">crosses with</span>
                    <Select
                      value={pair[1]}
                      onChange={(e) => setPairRight(i, e.target.value)}
                      className="ml-auto w-20 rounded-lg border-0 bg-white/80 py-1.5 text-center text-xs font-extrabold"
                      dense
                    >
                      {allLetters
                        .filter((l) => l !== pair[0])
                        .map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                    </Select>
                  </div>
                ))}
              </div>
            </div>
            )}
          </div>

          {/* Right: a live, always-in-sync preview of the resulting ladder. */}
          <div>
            <div className="mb-3 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
              <Layers size={13} /> Your bracket
            </div>

            <div className="rounded-2xl border border-ink-100 bg-white p-4">
              <TimelineRow num={1} locked isLast={!ladder.valid && ladder.levels.length === 0}>
                <div className="text-sm font-bold text-ink-400">Round Robin</div>
                <div className="text-xs text-ink-400">Already set up — every pair plays once.</div>
              </TimelineRow>

              {!ladder.valid || missing.length > 0 ? (
                <TimelineRow num={2} isLast>
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span>
                      {missing.length > 0
                        ? `Pool${missing.length === 1 ? '' : 's'} ${missing.join(', ')} ${missing.length === 1 ? "isn't" : "aren't"} paired with anything — every pool needs a crossover partner.`
                        : ladder.error}
                    </span>
                  </div>
                </TimelineRow>
              ) : (
                ladder.levels.map((level, i) => (
                  <TimelineRow key={level.kind} num={i + 2} isLast={i === ladder.levels.length - 1}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-bold text-ink-900">{level.label}</div>
                      <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-bold text-ink-500">
                        {level.matchCount} match{level.matchCount === 1 ? '' : 'es'}
                      </span>
                    </div>
                    {pointsSeeding && level.kind === 'semifinal' && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {SEMIFINAL_PAIRINGS[pairing].matches.map(([a, b]) => (
                          <span key={`${a}-${b}`} className="flex items-center gap-1 rounded-full bg-ink-50 px-2 py-1 text-[11px] font-semibold text-ink-600">
                            <ListChecks size={11} className="text-ink-300" />
                            Seed {a} vs Seed {b}
                          </span>
                        ))}
                        <span className="w-full text-[11px] text-ink-400">
                          Seeds ranked by {POINTS_METRICS[metric].short}
                          {semisFollow ? ` among the ${semisPriorLabel} winners` : ''}
                        </span>
                      </div>
                    )}
                    {level.kind === 'semifinal' && semiPairChips && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {semiPairChips.map((text) => (
                          <span key={text} className="flex items-center gap-1 rounded-full bg-ink-50 px-2 py-1 text-[11px] font-semibold text-ink-600">
                            <ListChecks size={11} className="text-ink-300" />
                            {text}
                          </span>
                        ))}
                      </div>
                    )}
                    {pplChips?.[level.kind] && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {pplChips[level.kind].map((text) => (
                          <span key={text} className="flex items-center gap-1 rounded-full bg-ink-50 px-2 py-1 text-[11px] font-semibold text-ink-600">
                            <ListChecks size={11} className="text-ink-300" />
                            {text}
                          </span>
                        ))}
                      </div>
                    )}
                    {i === 0 && !crossoverByPoints && !isPpl && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {firstStageSlots.map((slot, si) => (
                          <span key={si} className="flex items-center gap-1 rounded-full bg-ink-50 px-2 py-1 text-[11px] font-semibold text-ink-600">
                            <ListChecks size={11} className="text-ink-300" />
                            {poolCount === 1 ? (
                              <>
                                {slot.a.rank} vs {slot.b.rank}
                              </>
                            ) : (
                              <>
                                {slot.a.letter}
                                {slot.a.rank} vs {slot.b.letter}
                                {slot.b.rank}
                              </>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </TimelineRow>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <div className="mt-6 flex justify-end gap-2">
        <button onClick={onClose} className="rounded-xl border border-ink-200 px-4 py-2.5 text-sm font-semibold text-ink-600 transition hover:bg-ink-50">
          Cancel
        </button>
        <button
          onClick={handleSave}
          disabled={!canSave}
          className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
        >
          Save knockout stage
        </button>
      </div>
    </Modal>
  );
}
