import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Coins, Trophy } from 'lucide-react';
import Modal from '../ui/Modal';
import Select from '../ui/Select';
import FormField, { inputClass } from '../ui/FormField';
import { useToast } from '../../context/ToastContext';
import { getFirstRoundCandidates } from '../../data/playoffApi';
import {
  FIRST_ROUND_MODES,
  PLAYOFF_STAGES,
  POINTS_METRICS,
  formatPointsValue,
  hasPointsTie,
  rankByPoints,
  samePoolMatchups,
  seededBracketPairs,
  stageMatchCode,
} from '../../utils/playoffLadder';
import { teamLabel } from '../../utils/match';

// Shown when generating the first knockout round (Round of 32, Round of 16 or
// Quarterfinals) of a pools-then-playoffs category. The organizer picks how
// it's matched, for this generation only:
// - Pool crossover: the category's set-up crossover (confirmed in the next step,
//   or generated straight away for a single pool);
// - Points differential: every qualifier ranked by round-robin point
//   differential, 1 v N, 2 v N-1, ... in bracket order. Tied teams are
//   flagged, only they can be moved, and Generate stays off until the
//   organizer confirms the coin toss, so ties are never broken by the app;
// - Manual: every matchup chosen by the organizer (pre-filled from points).
// `onConfirm` resolves false when generating was refused, so the popup stays
// open with the organizer's choices and reloads the standings.
export default function FirstRoundSetupModal({ level, category, nextLevel, onConfirm, onClose }) {
  const { pushToast } = useToast();
  const [mode, setMode] = useState('crossover');
  const [metric, setMetric] = useState(category.playoff_points_metric === 'average' ? 'average' : 'total');
  const [candidates, setCandidates] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [tieOrder, setTieOrder] = useState([]);
  const [tieSettled, setTieSettled] = useState(false);
  const [manualPairs, setManualPairs] = useState(null); // [[idA, idB], ...]
  const [submitting, setSubmitting] = useState(false);

  const singlePool = category.playoff_pool_count === 1;
  const needsCandidates = mode !== 'crossover';

  useEffect(() => {
    if (!needsCandidates || candidates || loadError) return undefined;
    let cancelled = false;
    getFirstRoundCandidates(category.id)
      .then((result) => !cancelled && setCandidates(result))
      .catch((e) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [needsCandidates, candidates, loadError, category.id]);

  const ranked = useMemo(() => {
    if (!candidates) return [];
    const rank = new Map(tieOrder.map((id, i) => [id, i]));
    const ordered = [...candidates].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
    return rankByPoints(ordered, metric);
  }, [candidates, metric, tieOrder]);

  const teamById = useMemo(() => new Map((candidates || []).map((t) => [t.id, t])), [candidates]);
  const seedOf = useMemo(() => new Map(ranked.map((r, i) => [r.team.id, i + 1])), [ranked]);
  const tiedGroups = new Set(ranked.filter((r, i) => ranked.some((o, j) => j !== i && o.group === r.group)).map((r) => r.group));
  const sizeOk = candidates && candidates.length === level.matchCount * 2;

  const pointsPairs = useMemo(
    () => (sizeOk ? seededBracketPairs(ranked.length).map(([a, b]) => [ranked[a - 1].team.id, ranked[b - 1].team.id]) : []),
    [sizeOk, ranked]
  );
  // Manual starts from the points matchups, the moment the teams are known.
  const pairsShown = mode === 'manual' ? manualPairs || pointsPairs : pointsPairs;
  const samePool = new Set(samePoolMatchups(pairsShown, teamById));

  const move = (index, delta) => {
    const ids = ranked.map((r) => r.team.id);
    [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]];
    setTieOrder(ids);
  };

  const changeMetric = (value) => {
    setMetric(value);
    setTieSettled(false);
  };

  // Picking a team already placed elsewhere swaps the two, so every team
  // appears exactly once.
  const setSlot = (row, side, teamId) => {
    const next = pairsShown.map((p) => [...p]);
    const current = next[row][side];
    for (const p of next) {
      for (let s = 0; s < 2; s++) if (p[s] === teamId) p[s] = current;
    }
    next[row][side] = teamId;
    setManualPairs(next);
  };

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const firstRound =
        mode === 'points'
          ? { mode, metric, seedOrder: ranked.map((r) => r.team.id) }
          : mode === 'manual'
            ? { mode, metric, pairs: pairsShown }
            : { mode: 'crossover' };
      const generated = await onConfirm(firstRound);
      if (generated === false && mode !== 'crossover') {
        setCandidates(null);
        setLoadError(null);
        setTieSettled(false);
        setManualPairs(null);
      }
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const tieOpen = mode === 'points' && hasPointsTie(ranked) && !tieSettled;
  const ready = mode === 'crossover' || (candidates && !loadError && sizeOk);
  const canConfirm = !submitting && ready && !tieOpen;
  const nextStep = mode === 'crossover' && !singlePool;
  const seedText = (id) => {
    const t = teamById.get(id);
    return t ? `#${seedOf.get(id)} ${teamLabel(t)}` : '';
  };

  return (
    <Modal open onClose={onClose} title={`Generate ${level.label}`} icon={Trophy} maxWidth="max-w-xl">
      <p className="mb-3 text-sm text-ink-600">
        Choose how <span className="font-semibold text-ink-900">{category.name}</span>'s {level.label} is matched. Who qualifies stays the same: each pool's top{' '}
        {category.playoff_advance_per_pool}.
      </p>

      <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {Object.entries(FIRST_ROUND_MODES).map(([value, opt]) => (
          <button
            key={value}
            type="button"
            onClick={() => setMode(value)}
            aria-pressed={mode === value}
            className={`rounded-xl border-2 px-3 py-2.5 text-left transition ${mode === value ? 'border-brand-500 bg-brand-50/60' : 'border-ink-100 bg-white hover:border-ink-200'}`}
          >
            <span className="block text-sm font-bold text-ink-900">{value === 'crossover' && singlePool ? 'Pool standings' : opt.title}</span>
            <span className="block text-[11px] text-ink-500">{value === 'crossover' && singlePool ? '1st vs last, 2nd vs 2nd last…' : opt.hint}</span>
          </button>
        ))}
      </div>

      {mode === 'crossover' ? (
        <p className="mb-4 rounded-xl bg-ink-50 px-3.5 py-2.5 text-xs text-ink-600">
          {singlePool ? 'Seeded by the pool standings.' : "Pools meet as paired for this category. You'll confirm the pairing in the next step."}
        </p>
      ) : (
        <>
          <div className="mb-3">
            <FormField label="Rank by">
              <Select value={metric} onChange={(e) => changeMetric(e.target.value)} className={inputClass}>
                {Object.entries(POINTS_METRICS).map(([key, m]) => (
                  <option key={key} value={key}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>

          {loadError ? (
            <p className="mb-4 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">{loadError}</p>
          ) : !candidates ? (
            <p className="mb-4 text-sm text-ink-400">Loading the standings…</p>
          ) : !sizeOk ? (
            <p className="mb-4 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">
              {level.label} needs {level.matchCount * 2} teams, but {candidates.length} qualified. Check the playoff plan in Event Details.
            </p>
          ) : (
            <>
              {mode === 'points' && (
                <>
                  <p className="mb-3 text-xs text-ink-500">
                    All {ranked.length} qualifiers are ranked by <span className="font-semibold text-ink-700">{POINTS_METRICS[metric].label.toLowerCase()}</span> from round robin.
                    Wins and losses don't count.
                  </p>
                  {hasPointsTie(ranked) && (
                    <div className="mb-3 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                      <div className="flex items-start gap-2">
                        <Coins size={14} className="mt-0.5 shrink-0" />
                        <span>
                          <span className="font-semibold">Tied teams.</span> Settle it with a coin toss, then use the arrows to put the winner of the toss higher.
                        </span>
                      </div>
                      <label className="mt-2 flex cursor-pointer items-center gap-2 pl-[22px] font-semibold">
                        <input type="checkbox" checked={tieSettled} onChange={(e) => setTieSettled(e.target.checked)} className="h-4 w-4 shrink-0 rounded border-amber-300 accent-brand-600" />
                        Coin toss done. The order below is the result.
                      </label>
                    </div>
                  )}
                  <ol className="mb-3 flex flex-col gap-1.5 sm:max-h-72 sm:overflow-y-auto sm:pr-1">
                    {ranked.map((r, i) => {
                      const tied = tiedGroups.has(r.group);
                      const canUp = i > 0 && ranked[i - 1].group === r.group;
                      const canDown = i < ranked.length - 1 && ranked[i + 1].group === r.group;
                      return (
                        <li key={r.team.id} className={`flex items-center gap-3 rounded-xl border px-3 py-1.5 ${tied ? 'border-amber-200 bg-amber-50/50' : 'border-ink-100 bg-white'}`}>
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[11px] font-extrabold text-white">{i + 1}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-ink-900">{teamLabel(r.team)}</span>
                            <span className="block text-[11px] text-ink-500">
                              Pool {r.team.pool_letter} · {r.team.wins}–{r.team.losses}
                              {tied && <span className="ml-1.5 font-bold text-amber-700">Tied</span>}
                            </span>
                          </span>
                          <span className="shrink-0 text-sm font-bold tabular-nums text-ink-800">{formatPointsValue(r.team, metric)}</span>
                          {tied && (
                            <span className="flex shrink-0 flex-col">
                              <button type="button" onClick={() => move(i, -1)} disabled={!canUp} aria-label={`Move ${teamLabel(r.team)} up`} className="rounded p-0.5 text-ink-500 transition hover:bg-amber-100 disabled:opacity-25">
                                <ArrowUp size={14} />
                              </button>
                              <button type="button" onClick={() => move(i, 1)} disabled={!canDown} aria-label={`Move ${teamLabel(r.team)} down`} className="rounded p-0.5 text-ink-500 transition hover:bg-amber-100 disabled:opacity-25">
                                <ArrowDown size={14} />
                              </button>
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </>
              )}

              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">Matchups</div>
              {mode === 'manual' && <p className="mb-2 text-xs text-ink-500">Started from the points matchups. Pick a team that's already placed and the two swap.</p>}
              <div className="mb-3 flex flex-col gap-1.5 sm:max-h-80 sm:overflow-y-auto sm:pr-1">
                {pairsShown.map(([a, b], i) => (
                  <div key={i} className={`rounded-xl px-3 py-2 text-xs ${samePool.has(i) ? 'bg-amber-50 ring-1 ring-amber-200' : 'bg-ink-50'}`}>
                    <div className={`flex gap-x-2 gap-y-1.5 ${mode === 'manual' ? 'flex-col sm:flex-row sm:items-center' : 'items-center'}`}>
                      <span className="w-12 shrink-0 font-bold text-ink-800">{stageMatchCode(level.kind, i + 1)}</span>
                      {mode === 'manual' ? (
                        <>
                          <TeamSelect value={a} ranked={ranked} onChange={(id) => setSlot(i, 0, id)} label={`Match ${i + 1} first team`} />
                          <span className="text-center text-ink-400">vs</span>
                          <TeamSelect value={b} ranked={ranked} onChange={(id) => setSlot(i, 1, id)} label={`Match ${i + 1} second team`} />
                        </>
                      ) : (
                        <span className="min-w-0 text-ink-700">
                          {seedText(a)} <span className="text-ink-400">vs</span> {seedText(b)}
                        </span>
                      )}
                    </div>
                    {samePool.has(i) && (
                      <div className="mt-1 flex items-start gap-1 text-[11px] font-semibold text-amber-700 sm:pl-14">
                        <AlertTriangle size={11} className="mt-0.5 shrink-0" /> Both from Pool {teamById.get(a)?.pool_letter}: they already met in round robin.
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {nextLevel && (
                <p className="mb-4 text-[11px] text-ink-500">
                  {PLAYOFF_STAGES[nextLevel.kind].label}: winners of {stageMatchCode(level.kind, 1)} & {stageMatchCode(level.kind, 2)} meet, then {stageMatchCode(level.kind, 3)} &{' '}
                  {stageMatchCode(level.kind, 4)}, and so on.
                  {mode === 'points' && ' Seeds 1 and 2 can only meet in the final.'}
                </p>
              )}
            </>
          )}
        </>
      )}

      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="rounded-xl border border-ink-200 px-4 py-2.5 text-sm font-semibold text-ink-600 transition hover:bg-ink-50">
          Cancel
        </button>
        <button
          onClick={handleConfirm}
          disabled={!canConfirm}
          className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
        >
          {submitting ? 'Generating…' : nextStep ? 'Next' : `Generate ${level.label}`}
        </button>
      </div>
    </Modal>
  );
}

function TeamSelect({ value, ranked, onChange, label }) {
  return (
    <Select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      wrapperClassName="min-w-0 sm:flex-1"
      className="w-full rounded-lg border border-ink-200 bg-white py-1.5 pl-2.5 text-xs font-semibold text-ink-800"
    >
      {ranked.map((r, i) => (
        <option key={r.team.id} value={r.team.id}>
          #{i + 1} {teamLabel(r.team)} · Pool {r.team.pool_letter}
        </option>
      ))}
    </Select>
  );
}
