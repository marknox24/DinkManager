import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeftRight, ArrowRight, ArrowRightLeft, CheckCircle2, ChevronDown, Crown, Download, GitBranch, History, ListChecks, ListOrdered, Lock, Radio, RefreshCw, Scale, Settings2, Shuffle, Timer, Undo2, UserMinus, UserPlus, X } from 'lucide-react';
import { listCategories, listRegistrations } from '../../../data/eventsApi';
import {
  deleteBracketsForCategory,
  generateBrackets,
  generateSingleEliminationRound1,
  getBracketProgressForCategory,
  listBracketChanges,
  listBracketsForCategory,
  listLiveMatchesForEvent,
  listMatchesForBracket,
  listMatchesForCategory,
  listTeamsForBracket,
  recordBracketRandomization,
  regenerateMatchListForCategory,
  reinstateTeam,
  resetCategoryMatchlist,
  setBracketCapacity,
  setGamesPerTeam,
  withdrawTeam,
} from '../../../data/bracketsApi';
import { useToast } from '../../../context/ToastContext';
import { useConfirm } from '../../../context/ConfirmContext';
import { useEventAccess } from '../../../context/EventAccessContext';
import { useOfflineSync } from '../../../context/OfflineSyncContext';
import { useOnlineOnlyGuard } from '../../../hooks/useConnectivity';
import { isOnline } from '../../../lib/connectivity';
import { readWithFallback, TRANSIENT_RETRY_DELAYS_MS } from '../../../lib/offlineRead';
import {
  cacheBrackets,
  getCachedBrackets,
  cacheCategories,
  getCachedCategories,
  cacheMatches,
  getCachedLiveMatchesForEvent,
  getCachedMatchesForCategory,
  cacheTeams,
  getCachedTeamsForBracket,
  getCachedCompletedMatchesForBracket,
} from '../../../hooks/useOfflineCache';
import EventWorkspaceLayout from '../../../components/organizer/EventWorkspaceLayout';
import ConnectionStatusPill from '../../../components/organizer/ConnectionStatusPill';
import OfflineQueueBanner from '../../../components/organizer/OfflineQueueBanner';
import RandomizerModal from '../../../components/organizer/RandomizerModal';
import PlacementDrawModal from '../../../components/organizer/PlacementDrawModal';
import PartnerDrawPanel, { PartnerSteps } from '../../../components/organizer/PartnerDrawPanel';
import { isRandomPartner, pairsAsEntries } from '../../../utils/partnerDraw';
import { PLACEMENT_MIN_TEAMS, placementStarted, usesPlacementDraw } from '../../../utils/placementDraw';
import AddPlayerToBracketModal from '../../../components/organizer/AddPlayerToBracketModal';
import MoveTeamModal from '../../../components/organizer/MoveTeamModal';
import TransferBadge from '../../../components/organizer/TransferBadge';
import TransferPlayerModal from '../../../components/organizer/TransferPlayerModal';
import BalanceBracketsModal from '../../../components/organizer/BalanceBracketsModal';
import MatchlistPreviewModal from '../../../components/organizer/MatchlistPreviewModal';
import GamesPerTeamPanel from '../../../components/organizer/GamesPerTeamPanel';
import LiveMatchCard from '../../../components/organizer/LiveMatchCard';
// Lazy: pulls in jspdf/html-to-image via utils/pdf.js, deferred until the
// organizer actually opens the export modal (same reasoning as MatchListPage's
// RoundRobinSheetsModal/BlankScoreSheetsModal).
const DownloadBracketsListModal = lazy(() => import('../../../components/organizer/DownloadBracketsListModal'));
import { useNow } from '../../../hooks/useNow';
import { useOrganizerLiveSync } from '../../../hooks/useOrganizerLiveSync';
import { useUmpireResultAdvance } from '../../../hooks/useUmpireResultAdvance';
import { isPermanentRejection } from '../../../lib/syncQueue';
import { usableCourts } from '../../../utils/courts';
import { formatDuration } from '../../../utils/format';
import { FORFEIT_POINTS } from '../../../utils/forfeit';
import { liveElapsedSeconds, matchResultLabel, teamLabel } from '../../../utils/match';
import { collapseTieMatches, slotLabel } from '../../../utils/teamTies';
import { computeMissingPairs, effectiveGames, expectedRoundRobin, matchCounts, missingTemplatePairs, planCustomAdjust, planTemplateRounds, progressLabel } from '../../../utils/scheduling';
import { getCustomFormat } from '../../../data/customFormats';
import { applyManualOrder, hasManualOrder, manualOrderStale, rankWithWithdrawn } from '../../../utils/standings';
import AdjustStandingsModal from '../../../components/organizer/AdjustStandingsModal';
import { bracketTreeApplies } from '../../../utils/bracketTree';
import { isKnockoutFormat } from '../../../utils/formats';
import BracketView from '../../../components/brackets/BracketView';
import { LoadingBlock } from '../../../components/ui/LoadingScreen';
import { isTeamEvent, teamWithLineup } from '../../../utils/teamRoster';

const PLACEMENT_LOCKED = 'A placement match has started. Draw again is no longer available.';

// One collapsible section per drawn pool — standings + its own recent
// matches. Starting/logging matches lives on Match List; this page draws
// brackets, lets the organizer fine-tune them (Move / drag a team to
// another bracket, Balance Brackets), and shows progress and results.
// (Printable Round Robin score sheets also moved to Match List — see its
// header action — since a print run spans every pool bracket in a
// category, grouped by round, rather than one bracket at a time.)
//
// Drag-and-drop (desktop): team rows are draggable when canMove; dropping
// one on another bracket's section opens the same Move dialog with that
// bracket pre-selected, so every move goes through one confirm/validate
// path. On touch screens the [Move] button is the way to do it.
//
// Match counts come from the real matchlist (teamCounts / progress —
// see matchCounts in utils/scheduling.js): Matches is every non-canceled
// match the player/pair is in, Completed the completed ones, Remaining the
// rest. Before a matchlist exists, only the round-robin expectation is
// known, shown as "expected" with no completed/remaining.
function BracketSection({ bracket, progress, expanded, onToggle, teams, matches, tieBreakers, teamEvent = false, onAdjust, teamCounts, isDouble, games, template, knockoutLabel, canMove, canWithdraw, onMove, onWithdraw, onReinstate, onTransfer, dragging, onDragTeam, onDropTeam }) {
  // calculated = the tie-breakers alone; rankedTeams also follows the
  // organizer's "Adjust standings" order when one is saved.
  const calculated = useMemo(() => rankWithWithdrawn(teams || [], { matches, order: tieBreakers }), [teams, matches, tieBreakers]);
  const rankedTeams = useMemo(() => applyManualOrder(calculated, bracket), [calculated, bracket]);
  const adjusted = hasManualOrder(bracket);
  const adjustedStale = adjusted && manualOrderStale(calculated, bracket);
  // Teams still level after every tie-breaker (once they've played) — the
  // organizer settles these by hand before playoffs.
  const unresolved = useMemo(() => {
    const ids = new Set();
    const played = (t) => (t.wins ?? 0) + (t.losses ?? 0) > 0;
    rankedTeams.forEach((t, i) => {
      const next = rankedTeams[i + 1];
      if (t.tiedWithNext && next && played(t) && played(next)) {
        ids.add(t.id);
        ids.add(next.id);
      }
    });
    return ids;
  }, [rankedTeams]);
  const loaded = !!teams;
  const [dragOver, setDragOver] = useState(false);
  const isDropTarget = dragging && dragging.fromBracketId !== bracket.id;
  // games = this bracket's custom games-per-team target (null = full).
  const expected = expectedRoundRobin(teams?.length ?? 0, isDouble, games);
  const perTeam = expected.perTeamMax > expected.perTeam ? `${expected.perTeam}–${expected.perTeamMax}` : expected.perTeam;
  // Planned matches per team position, for the "0/n not generated" cell —
  // capped to `games` rounds when this template has a custom games-per-team
  // target (a team outside the template's reach still gets 0).
  const templateExpected = useMemo(() => {
    if (!template) return null;
    const ids = (teams || []).map((t) => t.id);
    const counts = new Map(ids.map((id) => [id, 0]));
    planTemplateRounds(template, bracket.letter, ids, games).rounds.forEach((r) =>
      r.matches.forEach((m) => {
        counts.set(m.a, counts.get(m.a) + 1);
        counts.set(m.b, counts.get(m.b) + 1);
      })
    );
    return counts;
  }, [template, teams, bracket.letter, games]);
  const hasList = progress && !progress.expected;

  return (
    <div
      onDragOver={(e) => {
        if (!isDropTarget) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (isDropTarget) onDropTeam(bracket);
      }}
      className={`overflow-hidden rounded-2xl border bg-white shadow-sm transition ${
        dragOver ? 'border-brand-500 ring-2 ring-brand-500/40' : isDropTarget ? 'border-dashed border-brand-300' : 'border-ink-100'
      }`}
    >
      <div
        onClick={onToggle}
        className="flex cursor-pointer items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-ink-50/60"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-sm font-extrabold text-brand-700">
            {bracket.letter}
          </span>
          <div>
            <div className="text-sm font-bold text-ink-900">
              Bracket {bracket.letter}
              {teams && <span className="ml-1.5 text-xs font-semibold text-ink-400">· {teams.length} {teams.length === 1 ? 'team' : 'teams'}</span>}
            </div>
            {progress && (
              <div className="text-xs text-ink-500">
                {knockoutLabel || (template ? `Template: ${template.label}` : `Target: ${perTeam} ${teamEvent ? 'meetings' : 'games'}/team`)} · {progress.totalMatches} total{' '}
                {teamEvent ? (progress.totalMatches === 1 ? 'meeting' : 'meetings') : progress.totalMatches === 1 ? 'match' : 'matches'}
                {hasList ? (
                  <>
                    {' · '}
                    <strong className="font-bold text-ink-800">
                      {progress.completedCount}/{progress.totalMatches}
                    </strong>{' '}
                    completed · {progress.remaining > 0 ? `${progress.remaining} remaining` : 'Complete'}
                  </>
                ) : (
                  ' expected'
                )}
              </div>
            )}
          </div>
        </div>
        <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </div>

      {expanded && (
        <div className="border-t border-ink-100">
          {!loaded ? (
            <LoadingBlock className="py-8" />
          ) : (
            <>
              {(adjusted || onAdjust) && (
                <div
                  className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-2.5 ${
                    adjustedStale ? 'border-amber-200 bg-amber-50' : adjusted ? 'border-brand-100 bg-brand-50/50' : 'border-ink-100'
                  }`}
                >
                  <div className="min-w-0 flex-1 text-xs leading-snug">
                    {adjusted ? (
                      <>
                        <span className="font-bold text-brand-800">Adjusted by organizer</span>
                        {bracket.manual_order_note && <span className="text-ink-600"> · {bracket.manual_order_note}</span>}
                        {adjustedStale && (
                          <span className="mt-0.5 flex items-center gap-1 font-semibold text-amber-800">
                            <AlertTriangle size={12} className="shrink-0" /> Results changed since you adjusted this order. Review it.
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-ink-500">Need to settle a tie or change who qualifies? Set the final order yourself.</span>
                    )}
                  </div>
                  {onAdjust && (
                    <button
                      type="button"
                      onClick={() => onAdjust(bracket, calculated)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 py-1.5 text-xs font-bold text-ink-700 transition hover:border-ink-300 active:scale-[0.97]"
                    >
                      <ListOrdered size={13} /> {adjusted ? (adjustedStale ? 'Review order' : 'Edit order') : 'Adjust standings'}
                    </button>
                  )}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b-2 border-ink-100 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                      <th className="px-3 py-2.5 text-center">Rank</th>
                      <th className="px-3 py-2.5 text-left">Team</th>
                      <th className="px-3 py-2.5 text-left">Club</th>
                      <th className="px-3 py-2.5 text-center" title={teamEvent ? 'Meetings won (each meeting is 3 matches)' : undefined}>
                        {teamEvent ? 'Won' : 'W'}
                      </th>
                      <th className="px-3 py-2.5 text-center" title={teamEvent ? 'Meetings lost' : undefined}>
                        {teamEvent ? 'Lost' : 'L'}
                      </th>
                      <th className="px-3 py-2.5 text-center" title={teamEvent ? 'Points won in all matches' : undefined}>RF</th>
                      <th className="px-3 py-2.5 text-center" title={teamEvent ? 'Points lost in all matches' : undefined}>RA</th>
                      <th className="px-3 py-2.5 text-center">Diff</th>
                      <th className="border-l border-ink-100 px-3 py-2.5 text-center" title={teamEvent ? 'Completed / total meetings (3 matches each)' : 'Completed / total scheduled matches'}>
                        {teamEvent ? 'Meetings' : 'Matches'}
                      </th>
                      {(canMove || canWithdraw || onTransfer) && <th className="px-3 py-2.5" />}
                    </tr>
                  </thead>
                  <tbody>
                    {rankedTeams.map((t) => (
                      <tr
                        key={t.id}
                        draggable={canMove && !t.withdrawn_at}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', t.id);
                          onDragTeam({ team: t, fromBracketId: bracket.id });
                        }}
                        onDragEnd={() => onDragTeam(null)}
                        className={`border-b border-ink-50 ${t.rank === 1 ? 'bg-amber-50/70' : ''} ${canMove ? 'cursor-grab active:cursor-grabbing' : ''}`}
                      >
                        <td className="px-3 py-2.5 text-center">
                          <span
                            className={`inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full px-1.5 text-xs font-extrabold ${t.rank === 1 ? 'bg-amber-400 text-amber-950' : 'bg-ink-100 text-ink-600'}`}
                          >
                            {t.rank === 1 && <Crown size={11} />}
                            {t.rank ?? '—'}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-semibold text-ink-800">
                          {teamLabel(t)}
                          {t.manual && t.calculatedRank !== t.rank && (
                            <span className="ml-1.5 rounded-full bg-brand-50 px-1.5 py-0.5 text-[10px] font-bold text-brand-700" title="Placed by the organizer (Adjust standings)">
                              calculated #{t.calculatedRank}
                            </span>
                          )}
                          {unresolved.has(t.id) && (
                            <span
                              className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800"
                              title="Level after every tie-breaker — settle it (e.g. coin toss) before playoffs"
                            >
                              Tied
                            </span>
                          )}
                          {t.transferred_in_at && <TransferBadge className="ml-1.5" title={t.transferred_from ? `Transferred from ${t.transferred_from}` : undefined} />}
                          {t.transferred_out_at ? (
                            <TransferBadge variant="out" className="ml-1.5" title={t.transferred_to ? `Moved to ${t.transferred_to}` : undefined} />
                          ) : (
                            t.withdrawn_at && <span className="ml-1.5 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-600">Withdrawn</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-ink-500">{t.club_name || '—'}</td>
                        <td className="px-3 py-2.5 text-center font-mono">{t.wins}</td>
                        <td className="px-3 py-2.5 text-center font-mono">{t.losses}</td>
                        <td className="px-3 py-2.5 text-center font-mono">{t.points_for}</td>
                        <td className="px-3 py-2.5 text-center font-mono">{t.points_against}</td>
                        <td className={`px-3 py-2.5 text-center font-mono font-bold ${t.diff >= 0 ? 'text-brand-600' : 'text-rose-600'}`}>
                          {t.diff >= 0 ? `+${t.diff}` : t.diff}
                        </td>
                        {hasList ? (
                          (() => {
                            const p = progressLabel(teamCounts.get(t.id));
                            return (
                              <td className="border-l border-ink-100 px-3 py-2 text-center" title={p.detail}>
                                <div className="font-mono text-sm font-bold text-ink-900">{p.short}</div>
                                <div className={`text-[10px] font-semibold ${p.done ? 'text-emerald-600' : 'text-ink-400'}`}>{p.secondary}</div>
                              </td>
                            );
                          })()
                        ) : (
                          <td className="border-l border-ink-100 px-3 py-2 text-center" title="Expected once the matchlist is generated">
                            {/* A knockout team's match count depends on its results, so no
                                round robin style "0/7" target here. */}
                            <div className="font-mono text-sm font-bold text-ink-400">
                              {knockoutLabel ? '—' : `0/${templateExpected ? (templateExpected.get(t.id) ?? 0) : expected.perTeam}`}
                            </div>
                            <div className="text-[10px] font-semibold text-ink-400">not generated</div>
                          </td>
                        )}
                        {(canMove || canWithdraw || onTransfer) && (
                          <td className="px-3 py-2.5 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {/* A random partner pair can't move as one registration; redraw partners instead. */}
                              {onTransfer && !t.withdrawn_at && t.registration_id && !t.registration2_id && (
                                <button
                                  onClick={() => onTransfer(t)}
                                  title="Transfer to another category"
                                  aria-label="Transfer"
                                  className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700 transition hover:bg-amber-100 active:scale-[0.97]"
                                >
                                  <ArrowLeftRight size={11} /> <span className="sm:hidden xl:inline">Transfer</span>
                                </button>
                              )}
                              {canMove && !t.withdrawn_at && (
                                <button onClick={() => onMove(t, bracket)} title="Move to another bracket" aria-label="Move" className="inline-flex items-center gap-1 rounded-full border border-ink-200 px-2.5 py-1 text-[11px] font-bold text-ink-600 transition hover:bg-ink-50 active:scale-[0.97]">
                                  <ArrowRightLeft size={11} /> <span className="sm:hidden xl:inline">Move</span>
                                </button>
                              )}
                              {canWithdraw &&
                                !t.transferred_out_at &&
                                (t.withdrawn_at ? (
                                  <button onClick={() => onReinstate(t)} title="Reinstate" aria-label="Reinstate" className="inline-flex items-center gap-1 rounded-full border border-ink-200 px-2.5 py-1 text-[11px] font-bold text-ink-600 transition hover:bg-ink-50 active:scale-[0.97]">
                                    <Undo2 size={11} /> <span className="sm:hidden xl:inline">Reinstate</span>
                                  </button>
                                ) : (
                                  <button onClick={() => onWithdraw(t)} title="Withdraw" aria-label="Withdraw" className="inline-flex items-center gap-1 rounded-full border border-ink-200 px-2.5 py-1 text-[11px] font-bold text-ink-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 active:scale-[0.97]">
                                    <UserMinus size={11} /> <span className="sm:hidden xl:inline">Withdraw</span>
                                  </button>
                                ))}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {matches.length > 0 && (
                <div className="border-t border-ink-100 bg-ink-50/40 p-4">
                  <div className="mb-2.5 flex items-center gap-2 text-xs font-bold text-ink-700">
                    <Radio size={13} className="text-ink-400" /> Recent matches
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {matches.slice(0, 8).map((m) => {
                      const teamA = teams.find((t) => t.id === m.team_a_id);
                      const teamB = teams.find((t) => t.id === m.team_b_id);
                      return (
                        <div key={m.id} className="rounded-lg bg-white px-3 py-2 text-xs text-ink-600 ring-1 ring-ink-100">
                          {m.tie_slot && <span className="font-bold text-ink-500">{slotLabel(m.tie_slot)}: </span>}
                          <span className="font-semibold text-ink-800">{teamA ? (m.tie_slot ? teamWithLineup(teamLabel(teamA), m.lineup_a) : teamLabel(teamA)) : '—'}</span> vs{' '}
                          <span className="font-semibold text-ink-800">{teamB ? (m.tie_slot ? teamWithLineup(teamLabel(teamB), m.lineup_b) : teamLabel(teamB)) : '—'}</span> — {matchResultLabel(m)}
                          {m.court ? ` · Court ${m.court}` : ''}
                          {m.umpire_name ? ` · ${m.umpire_name}` : ''}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// Groups the two settings an organizer sets once when brackets are drawn and
// rarely touches again (how many games each team plays, how big a bracket
// can get) behind a single disclosure — collapsed by default, with a
// one-line summary so the current values are still visible without opening
// it. Balance Brackets / Randomize Again stay outside this, in BracketsPage's
// own render — those are actions you might reach for without touching a
// setting first, not configuration. Same chevron + grid-template-rows
// animation as FaqAccordion.jsx, since this opens often enough to earn a
// smoother reveal than the plain <details> used for "Bracket changes" below.
function MatchSettingsSection({ gamesPerTeamApplies, poolsWithTeams, categoryGames, canMove, matchlistExists, onSaveGames, capacity, capacityInput, onCapacityInputChange, savingCapacity, onSaveCapacity }) {
  const [open, setOpen] = useState(false);
  if (!(gamesPerTeamApplies && poolsWithTeams) && !canMove) return null;

  const gamesSummary = gamesPerTeamApplies ? (categoryGames ? `${categoryGames} games/team` : 'Full Round Robin') : null;
  const capacitySummary = capacity != null ? `Max ${capacity} per bracket` : 'No bracket size limit';

  return (
    <div className="mt-4 border-t border-ink-100 pt-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between gap-3 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <Settings2 size={14} className="text-ink-400" />
          <span className="text-sm font-bold text-ink-800">Match settings</span>
          <span className="text-xs font-medium text-ink-400">
            {[gamesSummary, capacitySummary].filter(Boolean).join(' · ')}
          </span>
        </div>
        <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform duration-200 ease-out ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className="grid transition-[grid-template-rows] duration-300 ease-out" style={{ gridTemplateRows: open ? '1fr' : '0fr' }}>
        <div className="overflow-hidden">
          {gamesPerTeamApplies && poolsWithTeams && (
            <GamesPerTeamPanel pools={poolsWithTeams} categoryGames={categoryGames} canEdit={canMove} matchlistExists={matchlistExists} onSave={onSaveGames} />
          )}
          {canMove && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSaveCapacity();
              }}
              className="mt-4 flex items-center gap-2 border-t border-ink-100 pt-4"
            >
              <label htmlFor="max-per-bracket" className="text-xs font-semibold text-ink-600">
                Max teams per bracket
              </label>
              <input
                id="max-per-bracket"
                type="number"
                min={1}
                placeholder="No limit"
                value={capacityInput ?? capacity ?? ''}
                onChange={(e) => onCapacityInputChange(e.target.value)}
                className="w-20 rounded-lg border border-ink-200 px-2.5 py-1.5 text-sm tabular-nums focus:border-brand-500 focus:outline-none"
              />
              {capacityInput != null && String(capacityInput) !== String(capacity ?? '') && (
                <button
                  type="submit"
                  disabled={savingCapacity}
                  className="rounded-full bg-ink-900 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-ink-800 disabled:opacity-50"
                >
                  {savingCapacity ? 'Saving…' : 'Save'}
                </button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default function BracketsPage() {
  const { eventId } = useParams();
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const { can, event } = useEventAccess();
  const { enqueueWrite, reconnectToken, forcedOffline, pendingCount } = useOfflineSync();
  const blockIfOffline = useOnlineOnlyGuard();
  const canRedraw = can('redraw_brackets');

  const [loaded, setLoaded] = useState(false);
  const [categories, setCategories] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [transferReg, setTransferReg] = useState(null);
  const [activeCatIdx, setActiveCatIdx] = useState(0);
  const [brackets, setBrackets] = useState([]);
  // "Adjust standings" popup: { bracket, calculated } or null.
  const [adjusting, setAdjusting] = useState(null);
  const [bracketData, setBracketData] = useState({});
  const [expandedIds, setExpandedIds] = useState(new Set());
  const [liveMatches, setLiveMatches] = useState([]);
  const [bracketProgress, setBracketProgress] = useState([]);
  const [randomizerOpen, setRandomizerOpen] = useState(false);
  const [addPlayerOpen, setAddPlayerOpen] = useState(false);
  const [bracketsListOpen, setBracketsListOpen] = useState(false);
  const [loadingBrackets, setLoadingBrackets] = useState(false);
  const [bracketsError, setBracketsError] = useState(null);
  // True when `brackets` is showing the last-known IndexedDB cache rather
  // than a fresh load — the live fetch failed (after retries) but there was
  // prior data to fall back to, so the panel stays usable instead of
  // blanking to a dead-end error (see loadBrackets below).
  const [bracketsStale, setBracketsStale] = useState(false);
  const [categoryMatches, setCategoryMatches] = useState([]);
  const [regenerating, setRegenerating] = useState(false);
  // null = not chosen yet: open for a drawn placement round, else closed.
  const [showTree, setShowTree] = useState(null);
  // Bracket balancing: the open Move dialog ({ team, fromBracket,
  // initialToId }), the team being dragged, the Balance preview, the
  // just-randomized notice, the change history, and the max per bracket
  // (kept per category here once changed, so saving it doesn't have to
  // reload the whole category list).
  const [moving, setMoving] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [balanceOpen, setBalanceOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [randomizedNotice, setRandomizedNotice] = useState(false);
  const [changes, setChanges] = useState([]);
  const [capacityByCat, setCapacityByCat] = useState({});
  const [gamesByCat, setGamesByCat] = useState({});
  const [capacityInput, setCapacityInput] = useState(null);
  const [savingCapacity, setSavingCapacity] = useState(false);

  const now = useNow(1000);

  // Opened from another page for one category (Registrations' draw button).
  const openCategoryId = useRef(useLocation().state?.categoryId ?? null);
  const navigate = useNavigate();

  const loadCategories = useCallback(async () => {
    const { data, source, error } = await readWithFallback({
      live: () => listCategories(eventId),
      readCache: () => getCachedCategories(eventId),
      writeCache: (cats) => cacheCategories(eventId, cats),
      retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
    });
    if (source === 'none') {
      pushToast(error?.message, 'error');
      return;
    }
    setCategories(data || []);
    if (openCategoryId.current) {
      const i = (data || []).findIndex((c) => c.id === openCategoryId.current);
      openCategoryId.current = null;
      if (i > 0) setActiveCatIdx(i);
    }
    setLoaded(true);
  }, [eventId, pushToast]);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  const loadLiveMatches = useCallback(async () => {
    // Required for offline live-match actions (pause/cancel/finish, below)
    // to actually show their effect: those enqueue an optimistic update into
    // the same `matches` cache this reads, so the reload right after one
    // needs to be able to serve from that cache instead of only ever trying
    // live.
    const { data, source, error } = await readWithFallback({
      live: () => listLiveMatchesForEvent(eventId),
      readCache: () => getCachedLiveMatchesForEvent(eventId),
      writeCache: (live) => cacheMatches(eventId, null, live),
      retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
    });
    if (source === 'none') {
      pushToast(error?.message, 'error');
      return;
    }
    setLiveMatches(data || []);
  }, [eventId, pushToast]);

  useEffect(() => {
    loadLiveMatches();
  }, [loadLiveMatches]);

  const activeCategory = categories[activeCatIdx];
  // Random partner categories: players are approved one by one, and the
  // bracket draw works on the drawn pairs (one entry per pair).
  const randomPartner = isRandomPartner(activeCategory);
  const drawEntries = useMemo(() => (randomPartner ? pairsAsEntries(registrations) : registrations), [randomPartner, registrations]);
  // Split Double Elimination: always one bracket, so the draw is who plays
  // whom in the placement round (PlacementDrawModal), not "Draw brackets".
  const placement = usesPlacementDraw(activeCategory);
  const treeOpen = showTree ?? (placement && brackets.length > 0);
  const patchActiveCategory = useCallback(
    (patch) => setCategories((prev) => prev.map((c) => (c.id === activeCategory?.id ? { ...c, ...patch } : c))),
    [activeCategory?.id]
  );

  // Which category the loaders below are allowed to write for. Every load
  // remembers the category it started for and drops its result if the
  // organizer has switched tabs since — otherwise a slow or failed response
  // for the previous tab could land on (or be left on) the new one, showing
  // one category's brackets under another's name. Declared before the
  // loaders' effects so it's updated before they start.
  const activeCatRef = useRef(null);
  useEffect(() => {
    activeCatRef.current = activeCategory?.id ?? null;
  }, [activeCategory]);

  // Switching tabs clears everything that belongs to the previous category
  // straight away, so nothing of it can stay on screen while (or if) the new
  // category's data fails to load.
  const selectCategory = (i) => {
    if (i === activeCatIdx) return;
    setActiveCatIdx(i);
    setBrackets([]);
    setBracketData({});
    setBracketProgress([]);
    setCategoryMatches([]);
    setChanges([]);
    setRegistrations([]);
    setBracketsError(null);
    setBracketsStale(false);
    setLoadingBrackets(true);
    setRandomizedNotice(false);
    setCapacityInput(null);
    setMoving(null);
    setBalanceOpen(false);
    setPreviewOpen(false);
    setDragging(null);
  };

  const loadBrackets = useCallback(async () => {
    if (!activeCategory) return;
    const catId = activeCategory.id;
    setLoadingBrackets(true);
    // Offline/forced-offline: go straight to cache, no live attempt or wait
    // — same "forced local-only" rule every other offline-capable loader on
    // this page follows (see offlineRead.js). A cache miss still falls
    // through to one bare live attempt below, same reasoning as elsewhere:
    // a read can't corrupt anything, and a permanently blank page is worse.
    if (!isOnline()) {
      const cachedFirst = await getCachedBrackets(catId).catch(() => []);
      const cachedPoolBracketsFirst = cachedFirst.filter((b) => b.kind !== 'playoff');
      if (activeCatRef.current !== catId) return;
      if (cachedPoolBracketsFirst.length > 0) {
        setBrackets(cachedPoolBracketsFirst);
        setExpandedIds(new Set(cachedPoolBracketsFirst.map((b) => b.id)));
        setBracketsError(null);
        setBracketsStale(true);
        setLoadingBrackets(false);
        return;
      }
    }
    // Transient Supabase connection-pool failures (measured during an active
    // platform incident at roughly 1-in-6 reads) clear within a couple
    // seconds — retrying silently here means the organizer never sees most
    // of them as an error at all, instead of requiring a manual Retry click
    // for something that would have worked on the very next attempt. Skipped
    // when already offline above (there's nothing to retry into).
    const RETRY_DELAYS_MS = isOnline() ? [600, 1200] : [];
    let lastError = null;
    let bkts = null;
    let regs = null;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        [bkts, regs] = await Promise.all([listBracketsForCategory(catId), listRegistrations(eventId)]);
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        if (attempt < RETRY_DELAYS_MS.length) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
      }
    }
    if (activeCatRef.current !== catId) return;
    if (!lastError) {
      // The knockout ladder (if any) lives in its own 'playoff' bracket and
      // is played out from Match List instead — see PlayoffStagesEditor /
      // MatchListPage's Playoffs panel. Only pool brackets show here.
      const poolBrackets = bkts.filter((b) => b.kind !== 'playoff');
      setBrackets(poolBrackets);
      setBracketData({});
      // All pools start expanded — the point of the accordion is to let the
      // organizer collapse the ones they don't need right now, not to hide
      // everything by default the way a brand-new category would.
      setExpandedIds(new Set(poolBrackets.map((b) => b.id)));
      setRegistrations(regs.filter((r) => r.category_id === catId && r.status === 'approved'));
      setBracketsError(null);
      setBracketsStale(false);
      cacheBrackets(catId, poolBrackets).catch(() => {});
    } else {
      // Every retry failed — fall back to the last-known data for this
      // category (same IndexedDB cache MatchListPage already relies on)
      // instead of wiping the panel to a dead end. Only when there's
      // nothing to fall back to (this category has never loaded
      // successfully on this device) does the blocking error UI show.
      const cached = await getCachedBrackets(catId).catch(() => []);
      const cachedPoolBrackets = cached.filter((b) => b.kind !== 'playoff');
      if (cachedPoolBrackets.length > 0) {
        setBrackets(cachedPoolBrackets);
        setExpandedIds(new Set(cachedPoolBrackets.map((b) => b.id)));
        setBracketsError(null);
        setBracketsStale(true);
      } else {
        setBrackets([]);
        setBracketData({});
        setBracketsError(lastError.message);
        setBracketsStale(false);
      }
    }
    if (activeCatRef.current === catId) setLoadingBrackets(false);
  }, [activeCategory, eventId]);

  useEffect(() => {
    loadBrackets();
  }, [loadBrackets]);

  const loadBracketProgress = useCallback(async () => {
    if (!activeCategory) {
      setBracketProgress([]);
      return;
    }
    // No offline dataset for this supplementary summary (same as
    // MatchListPage's equivalent) — leave the last-known progress on screen
    // rather than attempting a live call that'll just be skipped anyway.
    if (!isOnline()) return;
    const catId = activeCategory.id;
    try {
      const progress = await getBracketProgressForCategory(catId);
      if (activeCatRef.current !== catId) return;
      // This page only ever shows pool brackets (see loadBrackets above) —
      // exclude the playoff bracket here too, or its match counts silently
      // bleed into this page's "Category progress" ETA with no section to
      // explain the stray "Bracket PO" entry that appears alongside it.
      setBracketProgress(progress.filter((b) => b.kind !== 'playoff'));
    } catch (e) {
      if (activeCatRef.current === catId) pushToast(e.message, 'error');
    }
  }, [activeCategory, pushToast]);

  useEffect(() => {
    loadBracketProgress();
  }, [loadBracketProgress]);

  // Every pool's standings + recent matches load together (not lazily per
  // section) since all of them start expanded — staggering it in per
  // section would just mean each one flashes "Loading…" independently.
  const loadAllBracketDetails = useCallback(async () => {
    if (brackets.length === 0) return;
    const catId = brackets[0].category_id;
    let anyError = null;
    const entries = await Promise.all(
      brackets.map(async (b) => {
        const [{ data: teams, source: teamsSource, error: teamsErr }, { data: matches, source: matchesSource, error: matchesErr }] = await Promise.all([
          readWithFallback({
            live: () => listTeamsForBracket(b.id),
            readCache: () => getCachedTeamsForBracket(b.id),
            writeCache: (t) => cacheTeams(b.id, t),
            retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
          }),
          readWithFallback({
            live: () => listMatchesForBracket(b.id),
            readCache: () => getCachedCompletedMatchesForBracket(b.id),
            writeCache: (m) => cacheMatches(eventId, catId, m),
            retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
          }),
        ]);
        if (teamsSource === 'none') anyError = teamsErr;
        if (matchesSource === 'none') anyError = matchesErr;
        return [b.id, { teams: teams || [], matches: matches || [] }];
      })
    );
    if (activeCatRef.current !== catId) return;
    setBracketData(Object.fromEntries(entries));
    if (anyError) pushToast(anyError.message, 'error');
  }, [brackets, pushToast, eventId]);

  useEffect(() => {
    loadAllBracketDetails();
  }, [loadAllBracketDetails]);

  // All-status matches for the active category (unlike bracketData's
  // per-bracket `matches`, which listMatchesForBracket deliberately scopes
  // to completed ones only, for the "Recent matches" list) — needed to know
  // whether every team currently in a bracket already has its full
  // round-robin schedule, or whether a newly added team is still missing
  // matches against its bracket-mates.
  const loadCategoryMatches = useCallback(async () => {
    if (!activeCategory) {
      setCategoryMatches([]);
      return;
    }
    const catId = activeCategory.id;
    const { data, source, error } = await readWithFallback({
      live: () => listMatchesForCategory(catId),
      readCache: () => getCachedMatchesForCategory(catId),
      writeCache: (matches) => cacheMatches(eventId, catId, matches),
      retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
    });
    if (activeCatRef.current !== catId) return;
    if (source === 'none') {
      pushToast(error?.message, 'error');
      return;
    }
    setCategoryMatches(data || []);
  }, [activeCategory, pushToast, eventId]);

  useEffect(() => {
    loadCategoryMatches();
  }, [loadCategoryMatches]);

  // Refreshes every loader once a reconnect-triggered drain has settled
  // (not the raw online flip, which could race an in-flight drain — see
  // OfflineSyncContext's reconnectToken), so cached/offline data gets
  // replaced with whatever's now authoritative.
  useEffect(() => {
    if (!reconnectToken) return;
    loadCategories();
    loadBrackets();
    loadLiveMatches();
    loadBracketProgress();
    loadAllBracketDetails();
    loadCategoryMatches();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconnectToken]);

  const advanceUmpireResults = useUmpireResultAdvance(categories);
  useOrganizerLiveSync({
    categoryIds: categories.map((c) => c.id),
    paused: forcedOffline || pendingCount > 0,
    // Knockout results signed on umpire phones: create the next round (the
    // new match shows on the next check). Every check, so it catches up too.
    onRows: advanceUmpireResults,
    // Standings, progress and recent matches are the open category's only;
    // the court cards are event-wide. Reload just what the change touched.
    onChange: (rows, changed) => {
      const loads = [];
      if (changed.live) loads.push(loadLiveMatches());
      if (activeCategory && changed.categories.has(activeCategory.id)) {
        loads.push(loadBracketProgress(), loadAllBracketDetails(), loadCategoryMatches());
      }
      return Promise.all(loads);
    },
  });

  const loadChanges = useCallback(async () => {
    if (!activeCategory) return;
    const catId = activeCategory.id;
    try {
      const rows = await listBracketChanges(catId);
      if (activeCatRef.current === catId) setChanges(rows);
    } catch {
      // History is informational — a failed load just leaves it empty.
      if (activeCatRef.current === catId) setChanges([]);
    }
  }, [activeCategory]);

  useEffect(() => {
    if (!activeCategory) return undefined;
    let cancelled = false;
    listBracketChanges(activeCategory.id)
      .then((rows) => !cancelled && setChanges(rows))
      .catch(() => !cancelled && setChanges([]));
    return () => {
      cancelled = true;
    };
  }, [activeCategory]);

  // Per player/pair counts across this category's actual matchlist.
  const teamCounts = useMemo(() => matchCounts(categoryMatches).byTeam, [categoryMatches]);
  const isDoubleRR = /double round robin/i.test(activeCategory?.format || '');
  const activeTemplate = getCustomFormat(activeCategory?.format);

  // Custom games per team (single Round Robin, or a match-template format
  // like "RR:Custom Match 1" — both play a full round-robin schedule by
  // default and can be capped to fewer games/team): the category default,
  // kept here once changed like capacity, and each bracket's effective
  // target (its own value, else the category's; null = full).
  const isSingleRoundRobin = /round robin/i.test(activeCategory?.format || '') && !/double round robin/i.test(activeCategory?.format || '');
  const gamesPerTeamApplies = isSingleRoundRobin || Boolean(activeTemplate);
  const categoryGames = activeCategory ? (activeCategory.id in gamesByCat ? gamesByCat[activeCategory.id] : (activeCategory.games_per_team ?? null)) : null;
  const bracketGames = useCallback((b) => (gamesPerTeamApplies ? (b.games_per_team ?? categoryGames) : null), [gamesPerTeamApplies, categoryGames]);

  const capacity = activeCategory ? (activeCategory.id in capacityByCat ? capacityByCat[activeCategory.id] : (activeCategory.max_teams_per_bracket ?? null)) : null;

  // Pool brackets with their loaded teams, for the summary card, the Move
  // dialog and Balance Brackets. null until every bracket's teams loaded.
  const poolsWithTeams = useMemo(() => {
    if (brackets.length === 0 || !brackets.every((b) => bracketData[b.id]?.teams)) return null;
    return brackets.map((b) => ({ ...b, teams: bracketData[b.id].teams }));
  }, [brackets, bracketData]);

  const balance = useMemo(() => {
    if (!poolsWithTeams) return null;
    const counts = poolsWithTeams.map((b) => b.teams.length);
    const total = counts.reduce((sum, n) => sum + n, 0);
    const balanced = Math.max(...counts) - Math.min(...counts) <= 1;
    const overCapacity = capacity != null && counts.some((n) => n > capacity);
    return { total, balanced, overCapacity, ready: balanced && !overCapacity };
  }, [poolsWithTeams, capacity]);

  // null = nothing to show yet (brackets/teams still loading, or no
  // matchlist has ever been generated for this category — see the spec's
  // "no regeneration warning is necessary" case). Once a matchlist exists,
  // this flags whether every team currently in each pool bracket already
  // has its full round-robin schedule, and whether any of those matches
  // already carry a result (started/scored/completed/courted) — used to
  // pick the confirm dialog's stronger wording.
  const matchlistStatus = useMemo(() => {
    if (brackets.length === 0) return null;
    const allTeamsLoaded = brackets.every((b) => bracketData[b.id]?.teams);
    if (!allTeamsLoaded) return null;
    const poolBracketIds = new Set(brackets.map((b) => b.id));
    // Team Event: compare meetings, not each meeting's three matches.
    const poolMatches = collapseTieMatches(categoryMatches).filter((m) => poolBracketIds.has(m.bracket_id));
    if (poolMatches.length === 0) return null;
    // Single/Double Elimination build each next match from results — there
    // is no full list to compare against, so nothing is ever "missing".
    if (isKnockoutFormat(activeCategory?.format)) {
      return { needsUpdate: false, hasResults: poolMatches.some((m) => m.status !== 'scheduled' || m.score_a != null || m.score_b != null || m.court != null) };
    }

    const isDouble = /double round robin/i.test(activeCategory?.format || '');
    const template = getCustomFormat(activeCategory?.format);
    let missingCount = 0;
    let staleCount = 0;
    brackets.forEach((b) => {
      const bracketTeams = bracketData[b.id]?.teams || [];
      const teamIds = bracketTeams.map((t) => t.id);
      const inBracket = new Set(teamIds);
      const bracketMatches = poolMatches.filter((m) => m.bracket_id === b.id);
      // Regenerate never adds a match for a withdrawn team, so one missing
      // doesn't mean the list needs updating.
      const withdrawn = new Set(bracketTeams.filter((t) => t.withdrawn_at).map((t) => t.id));
      const playable = (x, y) => !withdrawn.has(x) && !withdrawn.has(y);
      const games = isDouble ? null : effectiveGames(teamIds.length, bracketGames(b));
      if (template) {
        // A match-template format: only template matches without a live match count.
        missingCount += missingTemplatePairs(template, b.letter, teamIds, bracketMatches, games).filter((m) => playable(m.a, m.b)).length;
      } else if (games != null) {
        // A custom games-per-team bracket: the same plan Regenerate runs.
        const { add, remove } = planCustomAdjust(teamIds, bracketMatches, games);
        missingCount += add.filter(([x, y]) => playable(x, y)).length + remove.length;
      } else {
        missingCount += computeMissingPairs(teamIds, bracketMatches, isDouble).filter(([x, y]) => playable(x, y)).length;
      }
      // A scheduled, unplayed match whose team moved to another bracket —
      // regenerating removes it (played matches are kept as history).
      staleCount += bracketMatches.filter(
        (m) =>
          m.status === 'scheduled' &&
          m.score_a == null &&
          m.score_b == null &&
          m.court == null &&
          (!inBracket.has(m.team_a_id) || !inBracket.has(m.team_b_id))
      ).length;
    });
    const hasResults = poolMatches.some((m) => m.status !== 'scheduled' || m.score_a != null || m.score_b != null || m.court != null);
    return { needsUpdate: missingCount > 0 || staleCount > 0, hasResults };
  }, [brackets, bracketData, categoryMatches, activeCategory, bracketGames]);

  const handleRegenerateMatchlist = async () => {
    if (blockIfLocked() || blockIfOffline()) return;
    const strongWarning =
      'This category already has matches with recorded scores. Those matches and their scores are kept exactly as they are, but the tournament structure around them may change. Please confirm before continuing.';
    const standardWarning = 'No match in this category has been played yet.';
    const ok = await confirm({
      title: `Regenerate ${activeCategory?.name} matchlist?`,
      message: `This rebuilds only this category's matchlist from the current bracket assignments: unplayed matches that no longer fit a bracket are removed, and missing matchups are added. Other categories aren't touched. ${
        matchlistStatus?.hasResults ? strongWarning : standardWarning
      }`,
      confirmLabel: 'Regenerate Matchlist',
    });
    if (!ok) return;
    setRegenerating(true);
    try {
      const result = await regenerateMatchListForCategory(activeCategory.id);
      pushToast(
        `Matchlist regenerated — ${result.added} ${result.added === 1 ? 'match' : 'matches'} added${result.removed ? `, ${result.removed} outdated removed` : ''}`,
        'success'
      );
      await Promise.all([loadAllBracketDetails(), loadBracketProgress(), loadCategoryMatches()]);
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setRegenerating(false);
    }
  };

  const toggleBracket = (id) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Matches run numCourts-at-a-time, not one after another, so the ETA
  // divides the remaining count across all courts before multiplying by
  // the per-match duration.
  const numCourts = usableCourts(event);
  const categoryProgress = useMemo(() => {
    const totalMatches = bracketProgress.reduce((sum, b) => sum + b.totalMatches, 0);
    const completed = bracketProgress.reduce((sum, b) => sum + b.completedCount, 0);
    const remaining = totalMatches - completed;
    const perMatchMinutes = activeCategory?.estimated_match_minutes || event?.match_duration_minutes || 18;
    // Team Event: each meeting left is three matches to play.
    const gamesLeft = isTeamEvent(activeCategory) ? remaining * 3 : remaining;
    const estimatedMinutes = Math.ceil(gamesLeft / numCourts) * perMatchMinutes;
    return { totalMatches, completed, remaining, estimatedMinutes };
  }, [bracketProgress, activeCategory, event, numCourts]);

  const isLocked = event?.status === 'finished';
  const blockIfLocked = () => {
    if (!isLocked) return false;
    pushToast('This event is finished and locked — brackets can no longer be edited.', 'error');
    return true;
  };

  // Opens the draw: placement round for a Split Double Elimination, else the
  // bracket randomizer.
  const openDraw = () => {
    if (blockIfLocked() || blockIfOffline()) return;
    if (placement && drawEntries.length < PLACEMENT_MIN_TEAMS) {
      pushToast(`The placement round needs at least ${PLACEMENT_MIN_TEAMS} teams. This category has ${drawEntries.length}.`, 'error');
      return;
    }
    setRandomizerOpen(true);
  };

  const handleGenerate = async (grouping) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const again = brackets.length > 0;
    try {
      if (again) {
        await deleteBracketsForCategory(activeCategory.id);
      }
      await generateBrackets(activeCategory.id, grouping);
      // Pre-fills the max per bracket with the even size and logs the draw.
      const cap = await recordBracketRandomization(activeCategory.id, again);
      setCapacityByCat((prev) => ({ ...prev, [activeCategory.id]: cap }));
      setCapacityInput(null);
      pushToast('Brackets randomized successfully', 'success');
      setRandomizerOpen(false);
      setRandomizedNotice(true);
      await Promise.all([loadBrackets(), loadLiveMatches(), loadBracketProgress(), loadCategoryMatches(), loadChanges()]);
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  // Confirm in the placement draw: saves the one bracket in draw order and
  // creates its placement matches straight away, then opens the Match List.
  // Drawing again first clears the old matches through the database function
  // that refuses once one has been started or scored.
  const handlePlacementDraw = async (order) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const categoryId = activeCategory.id;
    const again = brackets.length > 0;
    const reload = () => Promise.all([loadBrackets(), loadLiveMatches(), loadBracketProgress(), loadCategoryMatches(), loadChanges()]);
    try {
      if (again) {
        try {
          await resetCategoryMatchlist(categoryId);
        } catch (e) {
          if (e.code !== '23514') throw e;
          setRandomizerOpen(false);
          await reload();
          pushToast(PLACEMENT_LOCKED, 'error');
          return;
        }
        await deleteBracketsForCategory(categoryId);
      }
      await generateBrackets(categoryId, { A: order });
      await recordBracketRandomization(categoryId, again);
    } catch (e) {
      pushToast(e.message, 'error');
      await reload();
      return;
    }
    try {
      const { matches: created } = await generateSingleEliminationRound1(categoryId);
      pushToast(`Placement round drawn. ${created.length} matches are ready to play.`, 'success');
    } catch (e) {
      pushToast(`The draw is saved, but its matches weren't created: ${e.message} Create them here with "Preview & generate Round 1".`, 'error');
    }
    navigate(`/events/${eventId}/matchlist`, { state: { categoryId } });
  };

  // These three route through OfflineSyncContext's enqueueWrite instead of
  // calling bracketsApi directly — the same operation types (pause/resume/
  // cancel/finish) Match List already queues, so a flaky connection or
  // forced offline mode behaves identically on either page instead of
  // working on one and hard-failing on the other. enqueueWrite writes the
  // optimistic result into the same `matches` cache loadLiveMatches/
  // loadCategoryMatches read on a failed fetch, and never throws on a
  // network failure, so these handlers stay this simple regardless of
  // connectivity.
  // The server refused a write the organizer just made, usually because
  // another organizer got to that match first. Says why instead of the
  // action's success message, then shows what's really there.
  const withRejectionNotice = (handler) => async (...args) => {
    try {
      return await handler(...args);
    } catch (e) {
      if (!isPermanentRejection(e)) throw e;
      pushToast(e.message, 'error');
      await Promise.all([loadLiveMatches(), loadBracketProgress(), loadAllBracketDetails(), loadCategoryMatches()]);
      return undefined;
    }
  };

  const handleTogglePause = withRejectionNotice(async (match) => {
    if (blockIfLocked()) return;
    if (match.running_since) {
      const accumulated_seconds = liveElapsedSeconds(match, Date.now());
      await enqueueWrite({
        matchId: match.id,
        operationType: 'pause',
        payload: { accumulated_seconds },
        optimisticMatch: { ...match, accumulated_seconds, running_since: null },
      });
    } else {
      const running_since = new Date().toISOString();
      await enqueueWrite({
        matchId: match.id,
        operationType: 'resume',
        payload: {},
        optimisticMatch: { ...match, running_since },
      });
    }
    await loadLiveMatches();
  });

  const handleCancelMatch = withRejectionNotice(async (match) => {
    if (blockIfLocked()) return;
    // A match with a match_code came from a generated match list — cancel
    // resets it to scheduled so its fixture/code isn't lost. An ad-hoc
    // match (no code) has no schedule slot to preserve, so it's deleted —
    // via cancel-then-remove (two queued ops, replayed in order) rather
    // than remove alone: sync_remove_match only deletes 'scheduled' rows,
    // so an in-progress ad-hoc match needs the status reset first or the
    // remove silently no-ops server-side.
    const isFromMatchList = !!match.match_code;
    const ok = await confirm({
      title: 'Cancel this match?',
      message: isFromMatchList
        ? 'This match will be reset back to scheduled with no score recorded.'
        : 'The live match will be removed with no score recorded.',
      confirmLabel: 'Cancel match',
    });
    if (!ok) return;
    await enqueueWrite({
      matchId: match.id,
      operationType: 'cancel',
      payload: {},
      optimisticMatch: { ...match, status: 'scheduled', started_at: null, running_since: null, accumulated_seconds: 0 },
    });
    if (!isFromMatchList) {
      await enqueueWrite({ matchId: match.id, operationType: 'remove', payload: {}, optimisticDelete: true });
    }
    pushToast('Match canceled', 'success');
    await Promise.all([loadLiveMatches(), loadBracketProgress(), loadCategoryMatches()]);
  });

  const handleFinishMatch = withRejectionNotice(async (match, sA, sB) => {
    if (blockIfLocked()) return;
    const elapsedSeconds = liveElapsedSeconds(match, Date.now());
    const winner_team_id = sA > sB ? match.team_a_id : match.team_b_id;
    const duration_minutes = Math.max(1, Math.round(elapsedSeconds / 60));
    await enqueueWrite({
      matchId: match.id,
      operationType: 'finish',
      payload: { score_a: sA, score_b: sB, winner_team_id, duration_minutes },
      optimisticMatch: { ...match, status: 'completed', score_a: sA, score_b: sB, winner_team_id, duration_minutes, running_since: null, finished_at: new Date().toISOString() },
    });
    pushToast('Match recorded', 'success');
    await Promise.all([loadAllBracketDetails(), loadLiveMatches(), loadBracketProgress(), loadCategoryMatches()]);
  });

  const canMove = canRedraw && !isLocked;
  // Matches can_edit_team in schema.sql.
  const canWithdraw = (can('brackets') || can('matchlist')) && !isLocked;
  const matchlistInfo = { exists: Boolean(matchlistStatus), hasResults: Boolean(matchlistStatus?.hasResults) };

  // After any move: counts, standings, progress, matchlist status and the
  // history all reflect it immediately. The matchlist itself is never
  // regenerated here — that stays an explicit organizer action.
  const handleWithdraw = async (team) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const open = categoryMatches.filter((m) => (m.status === 'scheduled' || m.status === 'in_progress') && (m.team_a_id === team.id || m.team_b_id === team.id)).length;
    const ok = await confirm({
      title: `Withdraw ${teamLabel(team)}?`,
      message: `${open > 0 ? `${open} unfinished ${open === 1 ? 'match becomes a' : 'matches become'}` : 'Any unfinished matches become'} ${FORFEIT_POINTS}–0 ${
        open === 1 ? 'walkover' : 'walkovers'
      } for the opponent. Matches already played stay as scored, and this player can't advance to playoffs.`,
      confirmLabel: 'Withdraw player',
    });
    if (!ok) return;
    try {
      const closed = await withdrawTeam(team.id);
      pushToast(`${teamLabel(team)} withdrawn — ${closed} ${closed === 1 ? 'match' : 'matches'} forfeited`, 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    }
    await refreshAfterMove();
  };

  const handleReinstate = async (team) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const ok = await confirm({
      title: `Reinstate ${teamLabel(team)}?`,
      message: 'Matches forfeited by their withdrawal go back to scheduled. Results entered by hand stay as they are.',
      confirmLabel: 'Reinstate player',
    });
    if (!ok) return;
    try {
      await reinstateTeam(team.id);
      pushToast(`${teamLabel(team)} reinstated`, 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    }
    await refreshAfterMove();
  };

  const refreshAfterMove = async () => {
    setMoving(null);
    setBalanceOpen(false);
    await Promise.all([loadAllBracketDetails(), loadBracketProgress(), loadCategoryMatches(), loadChanges()]);
  };

  const openMove = (team, fromBracket, initialToId = null) => {
    if (blockIfLocked() || blockIfOffline()) return;
    setMoving({ team, fromBracket, initialToId });
  };

  // Category transfer (sandbagging): same permission as moving teams, but
  // works with a single bracket too, since the player leaves the category.
  const canTransfer = canRedraw && !isLocked;
  const openTransfer = (team) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const registration = registrations.find((r) => r.id === team.registration_id);
    if (!registration) {
      pushToast('This player has no approved registration in this category.', 'error');
      return;
    }
    setTransferReg(registration);
  };

  const handleDropTeam = (toBracket) => {
    const drag = dragging;
    setDragging(null);
    if (!drag) return;
    const fromBracket = brackets.find((b) => b.id === drag.fromBracketId);
    if (fromBracket) openMove(drag.team, fromBracket, toBracket.id);
  };

  const handleSaveGames = async (bracketId, games) => {
    if (blockIfLocked() || blockIfOffline()) return;
    try {
      await setGamesPerTeam(activeCategory.id, bracketId, games);
      if (bracketId == null) {
        setGamesByCat((prev) => ({ ...prev, [activeCategory.id]: games }));
        setBrackets((prev) => prev.map((b) => ({ ...b, games_per_team: null })));
      } else {
        setBrackets((prev) => prev.map((b) => (b.id === bracketId ? { ...b, games_per_team: games } : b)));
      }
      pushToast('Games per team updated', 'success');
      await Promise.all([loadBracketProgress(), loadChanges()]);
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const handleSaveCapacity = async () => {
    if (blockIfLocked() || blockIfOffline()) return;
    const raw = String(capacityInput ?? '').trim();
    const next = raw === '' ? null : Number(raw);
    if (next != null && (!Number.isInteger(next) || next < 1)) {
      pushToast('Max teams per bracket must be a whole number of at least 1 (or empty for no limit)', 'error');
      return;
    }
    setSavingCapacity(true);
    try {
      await setBracketCapacity(activeCategory.id, next);
      setCapacityByCat((prev) => ({ ...prev, [activeCategory.id]: next }));
      setCapacityInput(null);
      pushToast(next == null ? 'Bracket size limit removed' : `Max ${next} teams per bracket`, 'success');
      loadChanges();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSavingCapacity(false);
    }
  };

  const handleRedrawClick = async () => {
    if (blockIfLocked() || blockIfOffline()) return;
    // The placement draw's own first screen says what gets replaced.
    if (placement) {
      openDraw();
      return;
    }
    const ok = await confirm({
      title: `Randomize ${activeCategory?.name} again?`,
      message: `Randomizing again will replace the current bracket assignments, including any manual moves.${
        matchlistStatus
          ? ' It also erases this category\'s matchlist and every recorded match result — including any Quarterfinals/Semifinals/Championship matches already generated.'
          : ''
      }`,
      confirmLabel: 'Randomize Again',
    });
    if (!ok) return;
    setRandomizerOpen(true);
  };

  return (
    <EventWorkspaceLayout event={event}>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold text-ink-900">Brackets</h1>
            <ConnectionStatusPill />
          </div>
          <p className="text-sm text-ink-500">Draw brackets from approved players and track pool standings</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {categories.length > 0 && (
            <button
              onClick={() => setBracketsListOpen(true)}
              className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100"
            >
              <Download size={14} /> Download Brackets List
            </button>
          )}
          {canRedraw && (
            <button
              onClick={() => (blockIfLocked() || blockIfOffline() ? null : setAddPlayerOpen(true))}
              className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100"
            >
              <UserPlus size={14} /> Add Player
            </button>
          )}
        </div>
      </div>

      <OfflineQueueBanner onDiscarded={() => Promise.all([loadLiveMatches(), loadAllBracketDetails(), loadBracketProgress(), loadCategoryMatches()])} />

      {!loaded ? (
        <LoadingBlock />
      ) : categories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-ink-200 bg-white py-12 text-center text-sm text-ink-400">
          Add categories in Edit event before drawing brackets.
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {categories.map((cat, i) => (
              <button
                key={cat.id}
                onClick={() => selectCategory(i)}
                className={`shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition ${
                  i === activeCatIdx ? 'bg-ink-900 text-white shadow-sm' : 'bg-white text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>

          {isLocked && canRedraw && (
            <p className="flex items-center gap-2 rounded-2xl border border-ink-200 bg-white px-4 py-3 text-sm font-semibold text-ink-600">
              <Lock size={14} className="shrink-0 text-ink-400" /> This event is finished, so draws are locked.
            </p>
          )}

          {bracketTreeApplies(activeCategory || {}) && (
            <div className="rounded-2xl border border-ink-100 bg-white p-4 shadow-sm">
              <button
                onClick={() => setShowTree(!treeOpen)}
                className="flex w-full items-center justify-between gap-2 text-sm font-bold text-ink-800"
              >
                <span className="flex items-center gap-2">
                  <GitBranch size={15} className="text-brand-600" /> Bracket tree
                </span>
                <ChevronDown size={15} className={`text-ink-400 transition-transform duration-150 ${treeOpen ? 'rotate-180' : ''}`} />
              </button>
              {treeOpen && (
                <div className="mt-4 border-t border-ink-100 pt-4">
                  {/* Keyed: useMatchSchedule only reads `categories` on mount. */}
                  <BracketView key={activeCategory.id} event={event} categories={[activeCategory]} mode="organizer" />
                </div>
              )}
            </div>
          )}

          {liveMatches.length > 0 && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
              {liveMatches.map((m) => (
                <LiveMatchCard
                  key={m.id}
                  match={m}
                  now={now}
                  categoryName={m.category_name}
                  onTogglePause={handleTogglePause}
                  onCancel={handleCancelMatch}
                  onFinish={handleFinishMatch}
                  onPhoneChanged={() => Promise.all([loadLiveMatches(), loadCategoryMatches()])}
                />
              ))}
            </div>
          )}

          {loadingBrackets ? (
            <LoadingBlock className="py-10" />
          ) : bracketsError ? (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 p-8 text-center">
              <AlertTriangle size={22} className="mx-auto mb-2 text-rose-400" />
              <p className="text-sm font-semibold text-rose-800">Couldn't load the brackets for {activeCategory?.name}.</p>
              <p className="mt-1 text-xs text-rose-700">Check your connection and try again. ({bracketsError})</p>
              <button
                onClick={() => Promise.all([loadBrackets(), loadBracketProgress(), loadCategoryMatches(), loadChanges()])}
                className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-rose-700 active:scale-[0.97]"
              >
                <RefreshCw size={14} /> Retry
              </button>
            </div>
          ) : brackets.length === 0 && randomPartner ? (
            <>
              <PartnerSteps placement={placement} step={drawEntries.length > 0 ? 3 : registrations.length > 0 ? 2 : 1} />
              <PartnerDrawPanel
                event={event}
                category={activeCategory}
                categories={categories}
                registrations={registrations}
                canDraw={canRedraw && !isLocked}
                canAddPlayers={can('registrations') && !isLocked}
                onRegistrationsChanged={loadBrackets}
                onCategoryPatch={patchActiveCategory}
                onDrawBrackets={openDraw}
              />
            </>
          ) : brackets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-ink-200 bg-white p-8 text-center">
              <Shuffle size={22} className="mx-auto mb-2 text-ink-300" />
              <p className="text-sm font-semibold text-ink-700">
                {placement ? 'The placement round isn’t drawn yet for' : 'No brackets drawn yet for'} {activeCategory?.name}
              </p>
              {registrations.length === 0 ? (
                <>
                  <p className="mx-auto mt-1 max-w-sm text-xs text-ink-500">
                    The draw uses approved players. Nobody is approved in this category yet — approve sign-ups first, then come back here.
                  </p>
                  <Link
                    to={`/events/${eventId}/manage`}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97]"
                  >
                    Go to Registrations
                  </Link>
                </>
              ) : (
                <p className="mx-auto mt-1 max-w-sm text-xs text-ink-500">
                  {registrations.length} approved {registrations.length === 1 ? 'team is' : 'teams are'} ready.{' '}
                  {placement
                    ? 'The draw decides who plays whom in the placement round. Winners go to the Upper bracket, losers to the Lower bracket.'
                    : 'The draw splits them into brackets at random — you can still move players afterwards.'}
                </p>
              )}
              {canRedraw && !isLocked && registrations.length > 0 && (
                <button
                  onClick={openDraw}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
                >
                  <Shuffle size={14} /> {placement ? 'Draw the placement round' : 'Draw brackets'}
                </button>
              )}
            </div>
          ) : (
            <>
              {randomPartner && <PartnerSteps placement={placement} step={matchlistStatus ? 4 : 3} />}
              {bracketsStale && (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-800">
                  <span className="flex items-center gap-2">
                    <Radio size={13} className="shrink-0 animate-pulse" />
                    {forcedOffline ? 'Offline mode — showing data saved on this device.' : "Showing the last data we had — couldn't reach the server for an update."}
                  </span>
                  {!forcedOffline && (
                    <button onClick={loadBrackets} className="shrink-0 rounded-full border border-amber-300 px-3 py-1 text-[11px] font-bold hover:bg-amber-100">
                      Retry
                    </button>
                  )}
                </div>
              )}
              {randomizedNotice && (
                <div className="flex items-start justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                  <div className="flex items-start gap-2 text-sm text-emerald-800">
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                    <div>
                      <p className="font-bold">Brackets randomized successfully.</p>
                      <p className="text-xs">Review and manually adjust bracket assignments before generating the matchlist.</p>
                    </div>
                  </div>
                  <button onClick={() => setRandomizedNotice(false)} aria-label="Dismiss" className="shrink-0 rounded-full p-1 text-emerald-700 hover:bg-emerald-100">
                    <X size={14} />
                  </button>
                </div>
              )}

              <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-bold text-ink-900">{activeCategory?.name}</h2>
                    <p className="text-xs text-ink-500">
                      {balance ? `${balance.total} ${balance.total === 1 ? 'team' : 'teams'} · ` : ''}
                      {placement
                        ? `${balance ? `${Math.floor(balance.total / 2)} placement matches, then ` : ''}Upper and Lower brackets`
                        : `${brackets.length} ${brackets.length === 1 ? 'bracket' : 'brackets'}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() => setPreviewOpen(true)}
                      className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 py-1.5 text-xs font-bold text-ink-600 transition hover:bg-ink-100 active:scale-[0.97]"
                    >
                      <ListChecks size={12} /> Matchlist Preview
                    </button>
                    {balance?.ready && matchlistStatus && !matchlistStatus.needsUpdate ? (
                      // Both individually-green states collapse into one pill —
                      // two identical "you're good" badges next to each other is
                      // noise, not information.
                      <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                        <CheckCircle2 size={12} /> Ready to play
                      </span>
                    ) : (
                      <>
                        {balance &&
                          (balance.ready ? (
                            <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                              <CheckCircle2 size={12} /> Brackets Ready
                            </span>
                          ) : (
                            <span className="flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-700 ring-1 ring-amber-200">
                              <AlertTriangle size={12} /> Brackets Need Review
                            </span>
                          ))}
                        {matchlistStatus?.needsUpdate ? (
                          <span className="flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-700 ring-1 ring-amber-200">
                            <AlertTriangle size={12} /> Matchlist Needs Regeneration
                          </span>
                        ) : (
                          matchlistStatus && (
                            <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                              <CheckCircle2 size={12} /> Matchlist up to date
                            </span>
                          )
                        )}
                      </>
                    )}
                    {balance?.ready && (
                      // The obvious next step once the draw is done.
                      <Link
                        to={`/events/${eventId}/matchlist`}
                        state={{ categoryId: activeCategory?.id }}
                        className="press-scale flex items-center gap-1 rounded-full bg-brand-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-brand-700"
                      >
                        Next: Match List <ArrowRight size={12} />
                      </Link>
                    )}
                  </div>
                </div>

                {poolsWithTeams && !placement && (
                  <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {poolsWithTeams.map((b) => {
                      const n = b.teams.length;
                      const full = capacity != null && n >= capacity;
                      const over = capacity != null && n > capacity;
                      return (
                        <div key={b.id} className={`rounded-xl px-3 py-2 ring-1 ${over ? 'bg-rose-50 ring-rose-200' : 'bg-ink-50/60 ring-ink-100'}`}>
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Bracket {b.letter}</div>
                          <div className="flex items-baseline gap-1.5">
                            <span className={`font-display text-lg font-bold tabular-nums ${over ? 'text-rose-600' : 'text-ink-900'}`}>
                              {capacity != null ? `${n} / ${capacity}` : n}
                            </span>
                            <span className="text-xs text-ink-500">teams</span>
                            {over ? (
                              <span className="ml-auto rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-600">OVER</span>
                            ) : (
                              full && <span className="ml-auto rounded-full bg-ink-200 px-2 py-0.5 text-[10px] font-bold text-ink-600">FULL</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {balance && !placement && (
                  <p className={`mt-3 flex items-center gap-1.5 text-xs font-semibold ${balance.balanced ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {balance.balanced ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                    {balance.balanced ? 'Balanced' : 'Uneven bracket distribution'}
                    {balance.overCapacity && <span className="text-rose-600"> · a bracket is over the max size</span>}
                  </p>
                )}

                {matchlistStatus?.needsUpdate && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5">
                    <p className="text-xs text-amber-800">Bracket assignments were changed after the matchlist was generated.</p>
                    {canRedraw && (
                      <button
                        onClick={handleRegenerateMatchlist}
                        disabled={regenerating}
                        className="flex items-center gap-1.5 rounded-full bg-amber-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-amber-700 disabled:opacity-50"
                      >
                        <RefreshCw size={12} className={regenerating ? 'animate-spin' : ''} /> {regenerating ? 'Regenerating…' : 'Regenerate Matchlist'}
                      </button>
                    )}
                  </div>
                )}

                {!placement && (
                <MatchSettingsSection
                  key={activeCategory.id}
                  gamesPerTeamApplies={gamesPerTeamApplies}
                  poolsWithTeams={poolsWithTeams}
                  categoryGames={categoryGames}
                  canMove={canMove}
                  matchlistExists={Boolean(matchlistStatus)}
                  onSaveGames={handleSaveGames}
                  capacity={capacity}
                  capacityInput={capacityInput}
                  onCapacityInputChange={setCapacityInput}
                  savingCapacity={savingCapacity}
                  onSaveCapacity={handleSaveCapacity}
                />
                )}

                {canMove && (
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-4">
                    {/* Balancing needs two or more brackets to move teams between. */}
                    {brackets.length > 1 && (
                    <button
                      onClick={() => (blockIfLocked() || blockIfOffline() ? null : setBalanceOpen(true))}
                      disabled={!poolsWithTeams}
                      className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-1.5 text-xs font-bold text-ink-600 transition hover:bg-ink-100 disabled:opacity-50"
                    >
                      <Scale size={12} /> Balance Brackets
                    </button>
                    )}
                    {placement && placementStarted(categoryMatches) ? (
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-500">
                        <Lock size={12} className="shrink-0" /> {PLACEMENT_LOCKED}
                      </p>
                    ) : (
                      <button
                        onClick={handleRedrawClick}
                        className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-1.5 text-xs font-bold text-ink-600 transition hover:bg-ink-100"
                      >
                        <Shuffle size={12} /> {placement ? 'Draw again' : 'Randomize Again'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {bracketProgress.length > 0 && (
                <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-bold text-ink-800">
                        <Timer size={14} className="text-ink-400" /> Category progress
                      </div>
                      <p className="mt-0.5 text-xs text-ink-500">
                        {activeCategory?.name}
                        {balance ? ` · ${balance.total} ${balance.total === 1 ? 'team' : 'teams'}` : ''} · {categoryProgress.totalMatches} total{' '}
                        {isTeamEvent(activeCategory) ? (categoryProgress.totalMatches === 1 ? 'meeting' : 'meetings') : categoryProgress.totalMatches === 1 ? 'match' : 'matches'}
                        {bracketProgress.some((b) => b.expected) && ' (expected)'}
                      </p>
                    </div>
                    <div className="flex items-baseline gap-4 text-right">
                      <div>
                        <div className="font-display text-lg font-bold tabular-nums text-ink-900">
                          {categoryProgress.completed}/{categoryProgress.totalMatches}
                        </div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Completed</div>
                      </div>
                      <div>
                        <div className={`font-display text-lg font-bold tabular-nums ${categoryProgress.remaining === 0 ? 'text-emerald-600' : 'text-ink-900'}`}>
                          {categoryProgress.remaining}
                        </div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Remaining</div>
                      </div>
                    </div>
                  </div>
                  <div
                    className="mt-3 h-2 overflow-hidden rounded-full bg-ink-100"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={categoryProgress.totalMatches}
                    aria-valuenow={categoryProgress.completed}
                    aria-label={`${categoryProgress.completed} of ${categoryProgress.totalMatches} matches completed`}
                  >
                    <div
                      className="h-full rounded-full bg-brand-600 transition-[width] duration-500"
                      style={{ width: `${categoryProgress.totalMatches ? (100 * categoryProgress.completed) / categoryProgress.totalMatches : 0}%` }}
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-ink-500">
                    {categoryProgress.completed}/{categoryProgress.totalMatches} {isTeamEvent(activeCategory) ? 'meetings' : 'matches'} completed
                    {categoryProgress.remaining > 0 &&
                      ` · ~${formatDuration(categoryProgress.estimatedMinutes)} left across ${numCourts} ${numCourts === 1 ? 'court' : 'courts'}`}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {bracketProgress.map((b) => (
                      <span
                        key={b.bracket_id}
                        title={progressLabel({ total: b.totalMatches, completed: b.completedCount, remaining: b.remaining }).detail}
                        className="rounded-full bg-ink-50 px-2.5 py-1 text-[11px] font-semibold text-ink-600 ring-1 ring-ink-200"
                      >
                        Bracket {b.letter}: {b.completedCount}/{b.totalMatches}
                        {b.remaining === 0 && b.totalMatches > 0 ? ' · Complete' : ` · ${b.remaining} left`}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-3">
                {brackets.map((b) => (
                  <BracketSection
                    key={b.id}
                    bracket={b}
                    progress={bracketProgress.find((p) => p.bracket_id === b.id)}
                    expanded={expandedIds.has(b.id)}
                    onToggle={() => toggleBracket(b.id)}
                    teams={bracketData[b.id]?.teams}
                    matches={bracketData[b.id]?.matches || []}
                    tieBreakers={activeCategory?.tie_breakers}
                    teamEvent={isTeamEvent(activeCategory)}
                    onAdjust={canMove && /round robin/i.test(activeCategory?.format || '') && bracketData[b.id]?.teams ? (bracket, calculated) => setAdjusting({ bracket, calculated }) : null}
                    teamCounts={teamCounts}
                    isDouble={isDoubleRR}
                    games={bracketGames(b)}
                    template={activeTemplate}
                    knockoutLabel={isKnockoutFormat(activeCategory?.format) ? activeCategory.format : null}
                    canMove={canMove && Boolean(poolsWithTeams) && brackets.length > 1}
                    canWithdraw={canWithdraw}
                    onWithdraw={handleWithdraw}
                    onReinstate={handleReinstate}
                    onTransfer={canTransfer ? openTransfer : null}
                    onMove={openMove}
                    dragging={dragging}
                    onDragTeam={setDragging}
                    onDropTeam={handleDropTeam}
                  />
                ))}
              </div>

              {changes.length > 0 && (
                <details className="rounded-2xl border border-ink-100 bg-white px-5 py-3.5 shadow-sm">
                  <summary className="flex cursor-pointer items-center gap-2 text-sm font-bold text-ink-800">
                    <History size={14} className="text-ink-400" /> Bracket changes
                    <span className="text-xs font-semibold text-ink-400">({changes.length} most recent)</span>
                  </summary>
                  <ul className="mt-3 flex flex-col divide-y divide-ink-50">
                    {changes.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 text-xs">
                        <span className="text-ink-800">
                          {c.action === 'moved' || c.action === 'balanced' ? (
                            <>
                              <strong className="font-semibold">{c.team_label}</strong> moved from Bracket {c.from_bracket} to Bracket {c.to_bracket}
                              {c.action === 'balanced' && <span className="text-ink-400"> (Balance Brackets)</span>}
                            </>
                          ) : placement && /^randomized/.test(c.action) ? (
                            `Placement round drawn${c.action === 'randomized_again' ? ' again' : ''} — ${(c.details || '').split(' into ')[0]}`
                          ) : c.action === 'randomized' ? (
                            `Bracket randomization performed — ${c.details}`
                          ) : c.action === 'randomized_again' ? (
                            `Bracket assignments randomized again — ${c.details}`
                          ) : (
                            c.details
                          )}
                        </span>
                        <span className="text-ink-400">
                          {c.actor_email ?? 'Unknown user'} · {new Date(c.created_at).toLocaleString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      )}

      {randomizerOpen && activeCategory && placement && (
        <PlacementDrawModal
          category={activeCategory}
          entries={drawEntries}
          again={brackets.length > 0}
          allowSameClub={!!event.randomizer_allow_same_club}
          onConfirm={handlePlacementDraw}
          onClose={() => setRandomizerOpen(false)}
        />
      )}

      {randomizerOpen && activeCategory && !placement && (
        <RandomizerModal
          category={activeCategory}
          registrations={drawEntries}
          hasExistingBrackets={brackets.length > 0}
          allowSameClub={!!event.randomizer_allow_same_club}
          onConfirm={handleGenerate}
          onClose={() => setRandomizerOpen(false)}
        />
      )}

      {adjusting && activeCategory && (
        <AdjustStandingsModal
          bracket={adjusting.bracket}
          category={activeCategory}
          calculated={adjusting.calculated}
          onClose={() => setAdjusting(null)}
          onSaved={(updated) => {
            setBrackets((prev) => prev.map((b) => (b.id === updated.id ? { ...b, ...updated } : b)));
            setAdjusting(null);
          }}
        />
      )}

      {moving && poolsWithTeams && (
        <MoveTeamModal
          categoryId={activeCategory.id}
          team={moving.team}
          fromBracket={moving.fromBracket}
          brackets={poolsWithTeams}
          capacity={capacity}
          checkSameClub={!event.randomizer_allow_same_club}
          matchlist={matchlistInfo}
          initialToId={moving.initialToId}
          onMoved={refreshAfterMove}
          onClose={() => setMoving(null)}
        />
      )}

      {transferReg && (
        <TransferPlayerModal
          registrations={registrations}
          categories={categories}
          initialRegistration={transferReg}
          onClose={() => setTransferReg(null)}
          onDone={() => {
            const movedId = transferReg.id;
            setTransferReg(null);
            setRegistrations((prev) => prev.filter((r) => r.id !== movedId));
            refreshAfterMove();
          }}
        />
      )}

      {previewOpen && activeCategory && <MatchlistPreviewModal category={activeCategory} onClose={() => setPreviewOpen(false)} />}

      {bracketsListOpen && (
        <Suspense fallback={null}>
          <DownloadBracketsListModal event={event} categories={categories} activeCategoryId={activeCategory?.id} onClose={() => setBracketsListOpen(false)} />
        </Suspense>
      )}

      {balanceOpen && poolsWithTeams && (
        <BalanceBracketsModal
          categoryId={activeCategory.id}
          brackets={poolsWithTeams}
          capacity={capacity}
          matchlist={matchlistInfo}
          onApplied={refreshAfterMove}
          onClose={() => setBalanceOpen(false)}
        />
      )}

      {addPlayerOpen && (
        <AddPlayerToBracketModal
          eventId={eventId}
          categories={categories}
          // The added player may belong to a different category than the
          // active tab — refresh everything this page shows rather than
          // just the active category's own data, so switching to their
          // category (or already being on it) reflects the new team
          // immediately either way.
          onAdded={() => Promise.all([loadBrackets(), loadAllBracketDetails(), loadBracketProgress(), loadCategoryMatches()])}
          onClose={() => setAddPlayerOpen(false)}
        />
      )}
    </EventWorkspaceLayout>
  );
}
