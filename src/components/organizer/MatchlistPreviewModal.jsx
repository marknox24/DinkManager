import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ChevronDown, ListChecks, ListOrdered, Sparkles } from 'lucide-react';
import Modal from '../ui/Modal';
import CategoryPlayOrderFields from './CategoryPlayOrderFields';
import { bracketCourtMap, bracketSetOf, bracketSets, playOrderSummary, poolLetters } from '../../utils/bracketSets';
import { listMatchesForCategory, planMatchListForCategory } from '../../data/bracketsApi';
import { MATCH_STATUS, expectedRoundRobin, matchCounts, progressLabel } from '../../utils/scheduling';
import { resultTag, teamLabel } from '../../utils/match';
import { doubleEliminationLabel, expectedMatchCount } from '../../utils/doubleElimination';
import { SAMPLE_SEQUENCES, sequenceFor } from '../../utils/matchSequence';
import { loadMySequences, saveMySequence } from '../../data/matchSequencesApi';
import { useToast } from '../../context/ToastContext';
import SequenceEditorModal from './SequenceEditorModal';
import { collapseTieMatches } from '../../utils/teamTies';

// One view of a category's matchlist, in two modes picked automatically:
//   - Plan (no matches generated yet): exactly what "Generate" will create —
//     planMatchListForCategory is the same function the generators insert
//     from — every match upcoming (○). Opened from Match List's Generate,
//     or from the Brackets page.
//   - Progress (a matchlist exists): the real matches round by round with
//     their status from the database — ✓ completed (with score), ▶ live,
//     ○ upcoming, ✕ cancelled — and each player/pair's progress.
// Either way, per bracket: team count, target games per team, total
// matches, and a Player/Pair table showing "completed/total" (see
// progressLabel/matchCounts: only status 'completed' counts as completed,
// canceled matches don't count at all). A doubles pair is one row —
// partners are never counted separately. A custom games-per-team bracket
// shows Target vs Generated, with a notice when teams × target is odd.
//
// With `event` and `onCategoryChange`, a "Play order" panel on top sets the
// category's start time, courts and brackets-at-a-time (see
// CategoryPlayOrderFields) — saved straight away, before or after generating.
//
// `focusOrder` (from Match List's "Set match order"): the Match order panel
// comes first, and with one bracket size its editor opens straight away.
// `onRebuild` (only while nothing has been played): the list already exists,
// so the preview shows what a rebuild with the chosen order would create and
// the main button replaces the current list.
export default function MatchlistPreviewModal({ category, event, onCategoryChange, generating, onGenerate, onRebuild, focusOrder = false, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [playOrderOpen, setPlayOrderOpen] = useState(Boolean(onGenerate) && !focusOrder);
  const { pushToast } = useToast();
  // Custom match order by team count, as it will be saved on Generate. Null
  // until the organizer's library has loaded (then: the category's saved
  // order, else their library order, else automatic).
  const [sequences, setSequences] = useState(null);
  const [library, setLibrary] = useState({});
  const [editingSize, setEditingSize] = useState(null);
  const canPickOrder = Boolean(onGenerate);

  useEffect(() => {
    if (!canPickOrder) return undefined;
    let cancelled = false;
    loadMySequences()
      .catch(() => ({}))
      .then((lib) => {
        if (cancelled) return;
        setLibrary(lib || {});
        setSequences({ ...(lib || {}), ...(category.match_sequences || {}) });
      });
    return () => {
      cancelled = true;
    };
  }, [canPickOrder, category.match_sequences]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([planMatchListForCategory(category.id, sequences ? { sequences } : {}), listMatchesForCategory(category.id)])
      .then(([plan, matches]) => {
        if (cancelled) return;
        const poolIds = new Set(plan.brackets.map((b) => b.id));
        const actual = matches.filter((m) => poolIds.has(m.bracket_id));
        setData({ plan, matches: actual.length > 0 ? actual : null });
      })
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [category.id, sequences]);

  const rebuilding = Boolean(onRebuild) && Boolean(data?.matches);
  const isProgress = Boolean(data?.matches) && !rebuilding;
  const plan = data?.plan;
  // Round robin and template formats are both pool schedules; only single
  // elimination differs (Round 1 pairings with byes).
  const isRR = plan?.kind === 'round_robin' || plan?.kind === 'template';
  const isTemplate = plan?.kind === 'template';

  const view = useMemo(() => {
    if (!data) return null;
    const { plan: p } = data;
    // Plan rows are all upcoming; real matches carry their own status.
    // Team Event: one row per meeting, not its three matches.
    const real = !onRebuild && data.matches ? (p.teamEvent ? collapseTieMatches(data.matches) : data.matches) : null;
    const allRows = real || p.rows.map((r) => ({ ...r, id: r.match_code }));
    const teamById = new Map(p.teams.map((t) => [t.id, t]));
    const { byTeam } = matchCounts(allRows);
    const sections = p.brackets.map((b) => {
      const teams = p.teams.filter((t) => t.bracket_id === b.id);
      const rows = allRows.filter((r) => r.bracket_id === b.id);
      const roundNumbers = [...new Set(rows.map((r) => r.round_number ?? null))].sort((x, y) => (x ?? Infinity) - (y ?? Infinity));
      const rounds = roundNumbers.map((n) => {
        const matches = rows.filter((r) => (r.round_number ?? null) === n);
        const playing = new Set(matches.flatMap((m) => [m.team_a_id, m.team_b_id]));
        // A template gives some teams no match in a round by design, so "Bye" would be noise there.
        return { number: n, matches, byes: (!onRebuild && data.matches) || p.kind === 'template' ? [] : teams.filter((t) => !playing.has(t.id)) };
      });
      const games = p.gamesByBracket?.[b.id] ?? null;
      const counts = teams.map((t) => byTeam.get(t.id)?.total ?? 0);
      const live = rows.filter((r) => r.status !== 'canceled');
      return {
        bracket: b,
        teams,
        rounds,
        games,
        total: live.length,
        completed: live.filter((r) => r.status === 'completed').length,
        target: p.kind === 'round_robin' ? (games ?? expectedRoundRobin(teams.length, p.isDouble).perTeam) : null,
        generatedMin: counts.length ? Math.min(...counts) : 0,
        generatedMax: counts.length ? Math.max(...counts) : 0,
        seByes: p.byes.filter((x) => x.bracket.id === b.id).map((x) => x.team),
        skipped: p.skippedByBracket?.[b.id] ?? [],
      };
    });
    const total = sections.reduce((s, x) => s + x.total, 0);
    const completed = sections.reduce((s, x) => s + x.completed, 0);
    return { sections, teamById, byTeam, total, completed, teamCount: p.teams.length };
  }, [data, onRebuild]);

  // Pool sizes that play a full round robin (a custom games-per-team target
  // keeps its own schedule), with their bracket letters.
  const orderSizes = useMemo(() => {
    if (!plan || plan.kind !== 'round_robin' || !plan.teamsByBracket) return [];
    const bySize = new Map();
    plan.brackets.forEach((b) => {
      const n = plan.teamsByBracket[b.id]?.length || 0;
      if (n < 3 || plan.gamesByBracket?.[b.id] != null) return;
      if (!bySize.has(n)) bySize.set(n, []);
      bySize.get(n).push(b.letter);
    });
    return [...bySize.entries()].sort((a, b) => a[0] - b[0]).map(([n, letters]) => ({ n, letters }));
  }, [plan]);
  const orderLabel = (n) => {
    const seq = sequenceFor(sequences, n);
    if (!seq) return 'Automatic';
    const same = (x) => x && JSON.stringify(x) === JSON.stringify(seq);
    if (same(library[String(n)])) return 'My saved order';
    if (same(SAMPLE_SEQUENCES[n])) return 'Sample order';
    return 'Custom order';
  };
  const saveOrder = async (n, pairs, { toLibrary }) => {
    setSequences((s) => ({ ...(s || {}), [String(n)]: pairs }));
    setEditingSize(null);
    if (toLibrary) {
      try {
        setLibrary(await saveMySequence(n, pairs));
        pushToast(`Saved as your ${n}-team order`, 'success');
      } catch (e) {
        pushToast(e.message, 'error');
      }
    }
  };
  const resetOrder = (n) =>
    setSequences((s) => {
      const next = { ...(s || {}) };
      delete next[String(n)];
      return next;
    });

  // Opened from "Set match order" with a single bracket size: skip the
  // preview and go straight to the editor (once, so closing it stays closed).
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!focusOrder || autoOpened.current || !sequences || isProgress || orderSizes.length !== 1) return;
    autoOpened.current = true;
    setEditingSize(orderSizes[0].n);
  }, [focusOrder, sequences, isProgress, orderSizes]);

  const letters = useMemo(() => poolLetters(plan?.brackets || []), [plan]);
  const showSets = bracketSets(category, letters, event).length > 1;
  const courtOf = useMemo(() => bracketCourtMap(category, event, letters), [category, event, letters]);
  const canEditPlayOrder = Boolean(event && onCategoryChange) && isRR;
  const summary = canEditPlayOrder ? playOrderSummary(category, event, letters) : null;

  const orderSection = canPickOrder && !isProgress && orderSizes.length > 0 && (
    <section className={`rounded-2xl border ${focusOrder ? 'border-brand-200 ring-2 ring-brand-100' : 'border-ink-100'}`}>
      <div className="flex items-center gap-2 border-b border-ink-100 px-4 py-3">
        <ListOrdered size={15} className="text-ink-400" />
        <span className="font-display text-sm font-bold text-ink-900">Match order</span>
        <span className="text-xs text-ink-500">· every team meets every other team once, in the order you set</span>
      </div>
      <ul className="divide-y divide-ink-50">
        {orderSizes.map(({ n, letters: ls }) => {
          const label = orderLabel(n);
          return (
            <li key={n} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-ink-800">
                  {n}-team {ls.length === 1 ? 'bracket' : 'brackets'} <span className="font-normal text-ink-500">({ls.join(', ')})</span>
                </span>
                <span className={`block text-xs font-semibold ${label === 'Automatic' ? 'text-ink-400' : 'text-brand-700'}`}>{label}</span>
              </span>
              {label !== 'Automatic' && (
                <button type="button" onClick={() => resetOrder(n)} className="rounded-full px-3 py-1.5 text-xs font-bold text-ink-500 hover:bg-ink-100">
                  Use automatic
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditingSize(n)}
                disabled={!sequences}
                className="rounded-full border border-ink-200 px-3 py-1.5 text-xs font-bold text-ink-700 transition hover:border-brand-300 hover:text-brand-700 active:scale-[0.97] disabled:opacity-50"
              >
                Customize order
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <Modal open onClose={onClose} title={focusOrder ? 'Match order' : 'Matchlist Preview'} icon={ListChecks} maxWidth="max-w-3xl">
      {error ? (
        <p className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>
      ) : !view ? (
        <p className="py-10 text-center text-sm text-ink-400">Building the preview…</p>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="rounded-2xl bg-ink-50/70 px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div>
                <p className="font-display text-sm font-bold uppercase tracking-wide text-ink-900">{category.name}</p>
                <p className="text-xs text-ink-500">
                  {view.teamCount} {view.teamCount === 1 ? 'team' : 'teams'} ·{' '}
                  {plan.teamEvent
                    ? `${view.total} ${view.total === 1 ? 'meeting' : 'meetings'} (${view.total * 3} matches: Women’s, Men’s and Mixed each)`
                    : `${view.total} total ${view.total === 1 ? 'match' : 'matches'}`}
                  {isTemplate
                    ? ` · ${plan.template.label}`
                    : isRR
                      ? plan.isDouble
                        ? ' · Double Round Robin'
                        : ' · Round Robin'
                      : plan.kind === 'double_elimination'
                        ? plan.style === 'split'
                          ? ` · Double Elimination, split after Round 1, seeded by draw order · ${view.sections.reduce((sum, x) => sum + expectedMatchCount(x.teams.filter((t) => !t.withdrawn_at).length, { style: 'split', thirdPlace: plan.thirdPlace, grandFinal: plan.grandFinal }), 0)} matches in all${plan.grandFinal && plan.reset ? ' (+1 per bracket if the Grand Final needs a reset)' : ''}. Placement winners play Upper, losers play Lower${plan.grandFinal ? ', and the two champions meet in the Grand Final' : ''}.`
                          : ` · Double Elimination, seeded by draw order · ${view.sections.reduce((sum, x) => sum + expectedMatchCount(x.teams.filter((t) => !t.withdrawn_at).length), 0)} matches in all${plan.reset ? ' (+1 per bracket if the Grand Final needs a reset)' : ''}`
                        : ' · Single Elimination, Round 1'}
                </p>
              </div>
              {isProgress ? (
                <p className="text-xs text-ink-600">
                  Completed: <strong className="font-bold text-ink-900">{view.completed}/{view.total}</strong> · Remaining:{' '}
                  <strong className="font-bold text-ink-900">{view.total - view.completed}</strong>
                </p>
              ) : (
                <p className="text-xs font-semibold text-ink-500">
                  {rebuilding
                    ? `Preview of the rebuilt list — the current ${data.matches.length} ${data.matches.length === 1 ? 'match is' : 'matches are'} replaced when you rebuild.`
                    : 'Not generated yet — nothing is saved until you generate.'}
                </p>
              )}
            </div>
            {isProgress && (
              <>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-white ring-1 ring-ink-100">
                  <div className="h-full rounded-full bg-brand-600" style={{ width: `${view.total ? (100 * view.completed) / view.total : 0}%` }} />
                </div>
                <p className="mt-1 text-[11px] text-ink-500">
                  {view.completed}/{view.total} matches completed
                </p>
              </>
            )}
            <p className="mt-2 flex flex-wrap gap-x-3 text-[11px] text-ink-500">
              {Object.entries(MATCH_STATUS).map(([key, s]) => (
                <span key={key}>
                  <span className="font-bold">{s.icon}</span> {s.label}
                </span>
              ))}
            </p>
          </div>

          {focusOrder &&
            !isProgress &&
            (orderSection || (
              <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
                A custom match order works for brackets where every team plays every other team once. None of this category's brackets do (a
                games-per-team target keeps its own schedule).
              </p>
            ))}

          {canEditPlayOrder && (
            <section className="rounded-2xl border border-brand-100 bg-brand-50/30">
              <button
                type="button"
                onClick={() => setPlayOrderOpen((v) => !v)}
                aria-expanded={playOrderOpen}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <span className="min-w-0">
                  <span className="block font-display text-sm font-bold text-ink-900">Play order</span>
                  <span className="block truncate text-xs text-ink-500">{summary || 'All brackets round by round, on all courts'}</span>
                </span>
                <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform ${playOrderOpen ? 'rotate-180' : ''}`} />
              </button>
              {playOrderOpen && (
                <div className="border-t border-brand-100 px-4 py-4">
                  <CategoryPlayOrderFields category={category} event={event} letters={letters} onChange={onCategoryChange} showBracketCourts />
                </div>
              )}
            </section>
          )}

          {!focusOrder && orderSection}

          {editingSize && (
            <SequenceEditorModal
              n={editingSize}
              initial={sequenceFor(sequences, editingSize)}
              library={sequenceFor(library, editingSize)}
              onSave={(pairs, opts) => saveOrder(editingSize, pairs, opts)}
              onClose={() => setEditingSize(null)}
            />
          )}

          {view.sections.map(({ bracket, teams, rounds, games, total, completed, target, generatedMin, generatedMax, seByes, skipped }) => (
            <section key={bracket.id} className="rounded-2xl border border-ink-100">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-ink-100 bg-ink-50/60 px-4 py-3">
                <h4 className="flex items-center gap-2 font-display text-sm font-bold text-ink-900">
                  Bracket {bracket.letter}
                  {courtOf.has(bracket.letter) && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-sans text-[11px] font-bold text-emerald-700">Court {courtOf.get(bracket.letter)}</span>
                  )}
                  {showSets && (
                    <span className="rounded-full bg-brand-50 px-2 py-0.5 font-sans text-[11px] font-bold text-brand-700">
                      {courtOf.size
                        ? `${['1st', '2nd', '3rd'][bracketSetOf(category, bracket.letter, letters, event)] ?? `${bracketSetOf(category, bracket.letter, letters, event) + 1}th`} on its court`
                        : `Set ${bracketSetOf(category, bracket.letter, letters) + 1}`}
                    </span>
                  )}
                </h4>
                <p className="text-xs font-semibold text-ink-500">
                  {teams.length} {teams.length === 1 ? 'team' : 'teams'}
                  {target != null && ` · Target: ${target} games/team`}
                  {` · ${total} total ${total === 1 ? 'match' : 'matches'}`}
                  {isProgress
                    ? ` · ${completed}/${total} completed`
                    : games != null && ` · Generated: ${generatedMin === generatedMax ? generatedMin : `${generatedMin}–${generatedMax}`} games/team`}
                </p>
              </div>

              {isTemplate && !isProgress && skipped.length > 0 && (
                <p className="mx-4 mt-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <span>
                    {skipped.map((m) => `${bracket.letter}${m.matchNo}`).join(', ')} skipped — Bracket {bracket.letter} has {teams.length}{' '}
                    {teams.length === 1 ? 'team' : 'teams'} (needs {Math.max(...skipped.map((m) => m.needs))}).
                  </span>
                </p>
              )}

              {!isProgress && games != null && generatedMax > generatedMin && (
                <p className="mx-4 mt-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <span>
                    Because this bracket has an odd number of teams and a target of {games} games/team, exactly {games} games for every team is
                    mathematically impossible. The system generated the most balanced schedule possible.
                  </span>
                </p>
              )}

              <div className="grid grid-cols-1 gap-4 p-4 md:grid-cols-[1fr_220px]">
                <div className="flex min-w-0 flex-col gap-3">
                  {rounds.length === 0 && <p className="text-xs text-ink-400">Not enough teams in this bracket for a match.</p>}
                  {rounds.map((round) => (
                    <div key={round.number ?? 'other'}>
                      <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                        {round.number != null ? (doubleEliminationLabel(round.matches[0]) ?? `Round ${round.number}`) : 'Other matches'}
                      </p>
                      <ul className="flex flex-col gap-1">
                        {round.matches.map((m) => (
                          <MatchRow key={m.id} match={m} teamById={view.teamById} />
                        ))}
                        {isRR &&
                          round.byes.map((t) => (
                            <li key={t.id} className="px-2.5 text-[11px] text-ink-400">
                              Bye: {teamLabel(t)}
                            </li>
                          ))}
                        {!isRR &&
                          !isProgress &&
                          round === rounds[0] &&
                          seByes.map((t) => (
                            <li key={t.id} className="px-2.5 text-[11px] text-ink-400">
                              Bye: {teamLabel(t)}
                            </li>
                          ))}
                      </ul>
                    </div>
                  ))}
                </div>

                <div className="min-w-0">
                  <div className="mb-1.5 flex justify-between text-[11px] font-bold uppercase tracking-wide text-ink-400">
                    <span>{teams.some((t) => t.player2_name) ? 'Pair / Team' : 'Player'}</span>
                    <span>Matches</span>
                  </div>
                  <ul className="flex flex-col divide-y divide-ink-50 rounded-lg ring-1 ring-ink-100">
                    {teams.map((team, position) => {
                      const counts = view.byTeam.get(team.id) ?? { total: 0, completed: 0, remaining: 0 };
                      const p = progressLabel(counts);
                      const aboveTarget = !isProgress && games != null && counts.total > games;
                      return (
                        <li
                          key={team.id}
                          title={p.detail}
                          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs ${aboveTarget ? 'bg-amber-50' : ''}`}
                        >
                          <span className="min-w-0 truncate text-ink-700">
                            {/* Template formats number teams by position in the bracket. */}
                            {isTemplate && <span className="mr-1.5 font-mono text-[10px] font-bold text-ink-400">T{position + 1}</span>}
                            {teamLabel(team)}
                          </span>
                          <span className="shrink-0 text-right">
                            <span className={`block font-mono font-bold ${aboveTarget ? 'text-amber-700' : 'text-ink-900'}`}>{p.short}</span>
                            <span className={`block text-[10px] ${p.done ? 'font-semibold text-emerald-600' : 'text-ink-400'}`}>{p.secondary}</span>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            </section>
          ))}

          <div className="sticky bottom-0 -mx-6 -mb-6 flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 bg-white/95 px-6 py-4 backdrop-blur">
            {onGenerate ? (
              <Link
                to={`/events/${category.event_id}/brackets`}
                className="mr-auto inline-flex items-center gap-1 rounded-full px-3 py-2 text-sm font-bold text-ink-600 transition hover:bg-ink-100"
              >
                <ArrowLeft size={14} /> Back to Bracket Setup
              </Link>
            ) : (
              <Link
                to={`/events/${category.event_id}/matchlist`}
                className="mr-auto inline-flex items-center gap-1 rounded-full px-3 py-2 text-sm font-bold text-brand-600 transition hover:bg-brand-50"
              >
                Open Match List →
              </Link>
            )}
            <button onClick={onClose} className="rounded-full px-4 py-2 text-sm font-bold text-ink-600 transition hover:bg-ink-100">
              {onGenerate && !isProgress ? 'Cancel' : 'Close'}
            </button>
            {rebuilding && (
              <button
                onClick={() => onRebuild({ sequences: sequences || {} })}
                disabled={generating || plan.rows.length === 0 || !sequences}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97] disabled:opacity-50"
              >
                <Sparkles size={14} /> {generating ? 'Rebuilding…' : 'Rebuild match list with this order'}
              </button>
            )}
            {onGenerate && !isProgress && !rebuilding && (
              <button
                onClick={() => onGenerate(plan.kind === 'round_robin' && sequences ? { sequences } : {})}
                disabled={generating || plan.rows.length === 0 || (canPickOrder && isRR && !sequences)}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97] disabled:opacity-50"
              >
                <Sparkles size={14} /> {generating ? 'Generating…' : isRR ? 'Generate Match List' : 'Generate Round 1'}
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

// One match line: status icon, code, the two teams — with the score and
// winner (✓, bold) once completed, a Live chip while in progress, and struck
// through when cancelled.
function MatchRow({ match, teamById }) {
  const status = MATCH_STATUS[match.status] ?? MATCH_STATUS.scheduled;
  const teamA = teamById.get(match.team_a_id) ?? match.team_a;
  const teamB = teamById.get(match.team_b_id) ?? match.team_b;
  const done = match.status === 'completed';
  const canceled = match.status === 'canceled';
  const aWon = done && match.winner_team_id === match.team_a_id;
  const bWon = done && match.winner_team_id === match.team_b_id;
  const tag = resultTag(match.result_type);
  const side = (team, won, score, align) => (
    <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${align === 'right' ? 'justify-end text-right' : ''}`}>
      {align === 'left' && done && <span className="w-5 shrink-0 font-mono font-bold tabular-nums text-ink-900">{score ?? '–'}</span>}
      <span className={`min-w-0 break-words md:truncate ${won ? 'font-bold text-ink-900' : 'font-semibold text-ink-700'}`}>{teamLabel(team)}</span>
      {align === 'right' && done && <span className="w-5 shrink-0 font-mono font-bold tabular-nums text-ink-900">{score ?? '–'}</span>}
    </span>
  );
  return (
    <li
      title={status.label}
      className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${canceled ? 'bg-ink-50/40 text-ink-400 line-through' : done ? 'bg-emerald-50/60' : 'bg-ink-50/60'}`}
    >
      <span
        className={`w-4 shrink-0 text-center font-bold ${done ? 'text-emerald-600' : match.status === 'in_progress' ? 'text-rose-600' : canceled ? 'text-ink-400' : 'text-ink-300'}`}
        aria-label={status.label}
      >
        {status.icon}
      </span>
      <span className="w-8 shrink-0 font-mono font-bold text-ink-400">{match.match_code}</span>
      {side(teamA, aWon, match.score_a, 'right')}
      <span className="shrink-0 text-ink-400">vs</span>
      {side(teamB, bWon, match.score_b, 'left')}
      {tag && <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5 text-[10px] font-bold text-ink-500">{tag}</span>}
      {match.status === 'in_progress' && (
        <span className="shrink-0 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-600 no-underline">
          Live{match.court ? ` · Court ${match.court}` : ''}
        </span>
      )}
    </li>
  );
}
