import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowLeftRight, ChevronDown, FileText, Flag, LayoutGrid, Lock, ListOrdered, Pencil, Printer, Radio, RefreshCw, Sparkles, Timer, Trash2, Trophy } from 'lucide-react';
import { getUmpireWorkload, listCategories, listUmpires } from '../../../data/eventsApi';
import {
  generateRoundRobinMatchList,
  generateSingleEliminationRound1,
  getBracketProgressForCategory,
  listBracketsForCategory,
  listLiveMatchesForEvent,
  listMatchesForCategory,
  listTeamRostersForCategory,
  setMatchLineup,
  regenerateMatchListForCategory,
  resetCategoryMatchlist,
  sendMatchToUmpire,
} from '../../../data/bracketsApi';
import { listUmpirePhones } from '../../../data/umpirePhoneApi';
import { useUmpireBreaks } from '../../../hooks/useUmpireBreaks';
import { useUmpireResultAdvance } from '../../../hooks/useUmpireResultAdvance';
import { newUmpireResults } from '../../../utils/umpirePhone';
import UmpireResultsBell, { SignatureModal } from '../../../components/organizer/UmpireResultsBell';
import { UmpireStatusStrip } from '../../../components/organizer/UmpireBreakBits';
import { PLAYOFF_STAGES, deriveLadderFromPlan, generateStageMatches, getPlayoffStatus, matchLevelLabel, savePlan } from '../../../data/playoffApi';
import { hasFirstRoundMatchmaking, isPplPlan, semifinalSetupSummary } from '../../../utils/playoffLadder';
import { getCustomFormat } from '../../../data/customFormats';
import { useToast } from '../../../context/ToastContext';
import { useConfirm } from '../../../context/ConfirmContext';
import { useEventAccess } from '../../../context/EventAccessContext';
import { useOfflineSync } from '../../../context/OfflineSyncContext';
import { isOnline } from '../../../lib/connectivity';
import { useOnlineOnlyGuard } from '../../../hooks/useConnectivity';
import { readWithFallback } from '../../../lib/offlineRead';
import EventWorkspaceLayout from '../../../components/organizer/EventWorkspaceLayout';
import ConnectionStatusPill from '../../../components/organizer/ConnectionStatusPill';
import OfflineQueueBanner from '../../../components/organizer/OfflineQueueBanner';
import LiveMatchCard from '../../../components/organizer/LiveMatchCard';
import LiveMatchesStrip from '../../../components/organizer/LiveMatchesStrip';
import TransferBadge from '../../../components/organizer/TransferBadge';
import ForfeitModal from '../../../components/organizer/ForfeitModal';
import LogScoreModal from '../../../components/organizer/LogScoreModal';
import MatchLiveScorer from '../../../components/scoring/MatchLiveScorer';
import StartMatchModal from '../../../components/organizer/StartMatchModal';
import PlayoffCrossoverConfirmModal from '../../../components/organizer/PlayoffCrossoverConfirmModal';
import SemifinalSetupModal from '../../../components/organizer/SemifinalSetupModal';
import FirstRoundSetupModal from '../../../components/organizer/FirstRoundSetupModal';
import PplSeedingModal from '../../../components/organizer/PplSeedingModal';
import MatchlistPreviewModal from '../../../components/organizer/MatchlistPreviewModal';
import RegenerateMatchlistModal from '../../../components/organizer/RegenerateMatchlistModal';
import CourtPlanModal from '../../../components/organizer/CourtPlanModal';
import RoundRobinScoreSheets from '../../../components/organizer/RoundRobinScoreSheets';
import BlankScoreSheets from '../../../components/organizer/BlankScoreSheets';
import {
  cacheCategories,
  cacheUmpires,
  cacheBrackets,
  cacheMatches,
  getCachedCategories,
  getCachedUmpires,
  getCachedBrackets,
  getCachedMatchesForCategory,
  getCachedLiveMatchesForEvent,
  getCachedUmpireWorkload,
} from '../../../hooks/useOfflineCache';

// Lazy: both pull in jspdf/html-to-image via utils/pdf.js's
// downloadGroupedNodesAsPdf — deferred until the organizer actually opens a
// print-preview modal. (RoundRobinScoreSheets/BlankScoreSheets above are the
// plain printable markup, no pdf lib, so they stay eager.)
const RoundRobinSheetsModal = lazy(() => import('../../../components/organizer/RoundRobinSheetsModal'));
const BlankScoreSheetsModal = lazy(() => import('../../../components/organizer/BlankScoreSheetsModal'));
import { useNow } from '../../../hooks/useNow';
import { useOrganizerLiveSync } from '../../../hooks/useOrganizerLiveSync';
import { isPermanentRejection } from '../../../lib/syncQueue';
import { usableCourts } from '../../../utils/courts';
import { bracketCourtMap, bracketSetOf, bracketSets, categoryCourts, compareForPlay, courtPerBracket, courtsLabel, lettersLabel, playOrderSummary, poolLetters } from '../../../utils/bracketSets';
import { formatDuration } from '../../../utils/format';
import { usesPlacementDraw } from '../../../utils/placementDraw';
import { isDoubleElimination, isKnockoutFormat } from '../../../utils/formats';
import { isLowerSide } from '../../../utils/doubleElimination';
import { clearBlockedReason, forfeitResult, hasDependentMatch } from '../../../utils/forfeit';
import { workloadFromMatches } from '../../../utils/umpireRotation';
import { liveElapsedSeconds, matchResultLabel, resultTag, teamLabel } from '../../../utils/match';
import { LoadingBlock } from '../../../components/ui/LoadingScreen';
import { isTeamEvent } from '../../../utils/teamRoster';
import { slotLabel, tieCodeOf, tieScores } from '../../../utils/teamTies';

// Match-template formats ("RR:Custom Match 1") are generated through the same
// pool-schedule path as Round Robin, just from a fixed template.
function isRoundRobinFormat(format) {
  return /round robin/i.test(format || '') || getCustomFormat(format) !== null;
}

function involvesTransfer(m) {
  return Boolean(m.transfer_id || m.team_a?.transferred_in_at || m.team_b?.transferred_in_at);
}

// Single and Double Elimination: Round 1 is generated, every later match is
// added as results come in (see advanceKnockoutBracket in bracketsApi.js).
function isSingleElimFormat(format) {
  return isKnockoutFormat(format);
}

export default function MatchListPage() {
  const { eventId } = useParams();
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const { can, event } = useEventAccess();
  const { enqueueWrite, reconnectToken, forcedOffline, pendingCount } = useOfflineSync();
  const blockIfOffline = useOnlineOnlyGuard();
  const now = useNow(1000);

  const [loaded, setLoaded] = useState(false);
  const [categories, setCategories] = useState([]);
  const [umpires, setUmpires] = useState([]);
  const [activeCatIdx, setActiveCatIdx] = useState(0);
  // Opened from the Brackets page for one category.
  const openCategoryId = useRef(useLocation().state?.categoryId ?? null);
  const [brackets, setBrackets] = useState([]);
  const [matches, setMatches] = useState([]);
  const [liveMatches, setLiveMatches] = useState([]);
  const [scoringLiveMatch, setScoringLiveMatch] = useState(null);
  // Umpire phones: who has a link (Start match offers "Send to phone"), and
  // the results that came back from phones (bell list, kept on this device).
  const [phoneUmpireIds, setPhoneUmpireIds] = useState(() => new Set());
  const resultsKey = `dm:umpire-results:${eventId}`;
  const [umpireResults, setUmpireResults] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(`dm:umpire-results:${eventId}`) || '[]');
    } catch {
      return [];
    }
  });
  const [viewingResult, setViewingResult] = useState(null);
  const openedAt = useRef(Date.now() - 60000);
  // Every phone result already announced here. Not capped like the bell list
  // (20), or results that drop off the list would be announced again.
  const announcedIds = useRef(null);
  const liveMatchesRef = useRef([]);
  // Games officiated per umpire, for the Start match list; null if unknown.
  const [umpireWorkload, setUmpireWorkload] = useState(null);
  const [bracketProgress, setBracketProgress] = useState([]);
  const [playoffStatus, setPlayoffStatus] = useState([]);
  const [loadingMatches, setLoadingMatches] = useState(false);
  const [generating, setGenerating] = useState(false);
  // Generate always goes through the Matchlist Preview first.
  const [generatePreviewOpen, setGeneratePreviewOpen] = useState(false);
  // True when the preview was opened from "Set match order" (order panel first).
  const [orderFocus, setOrderFocus] = useState(false);
  const [regenerateOpen, setRegenerateOpen] = useState(false);
  const [courtPlanOpen, setCourtPlanOpen] = useState(false);
  const [generatingStage, setGeneratingStage] = useState(null);
  const [confirmingLevel, setConfirmingLevel] = useState(null);
  const [semifinalLevel, setSemifinalLevel] = useState(null); // the Semifinals level whose setup popup is open
  const [pplLevel, setPplLevel] = useState(null); // a PPL 3 brackets RR first stage whose seeding popup is open
  const [semifinalSettings, setSemifinalSettings] = useState(null); // what was confirmed there, carried through the crossover step
  const [firstRoundLevel, setFirstRoundLevel] = useState(null); // the first knockout round whose matchmaking popup is open
  const [loggingMatch, setLoggingMatch] = useState(null);
  const [forfeitingMatch, setForfeitingMatch] = useState(null);
  const [startingMatch, setStartingMatch] = useState(null);
  const [sheetsPreviewOpen, setSheetsPreviewOpen] = useState(false);
  // { template: 'v1' | 'v2', matches } while printing, or null.
  const [printingSheets, setPrintingSheets] = useState(null);
  const [blankPreviewOpen, setBlankPreviewOpen] = useState(false);
  // { count, template } while blank sheets are printing, else null.
  const [printingBlank, setPrintingBlank] = useState(null);
  // Rounds where every match is completed default to collapsed so the page
  // stays scannable as a tournament progresses; { [roundNumber]: boolean }
  // overrides that default once the organizer manually opens/closes one.
  const [roundOverrides, setRoundOverrides] = useState({});
  const [transferredOnly, setTransferredOnly] = useState(false);

  const loadCategoriesAndUmpires = useCallback(async () => {
    const [{ data: cats, source: catSource, error: catErr }, { data: ump }] = await Promise.all([
      readWithFallback({
        live: () => listCategories(eventId),
        readCache: () => getCachedCategories(eventId),
        writeCache: (data) => cacheCategories(eventId, data),
      }),
      readWithFallback({
        live: () => listUmpires(eventId),
        readCache: () => getCachedUmpires(eventId),
        writeCache: (data) => cacheUmpires(eventId, data),
      }),
    ]);
    if (catSource === 'none') {
      pushToast(catErr?.message || "Couldn't load categories", 'error');
      return;
    }
    setCategories(cats || []);
    if (openCategoryId.current) {
      const i = (cats || []).findIndex((c) => c.id === openCategoryId.current);
      openCategoryId.current = null;
      if (i > 0) setActiveCatIdx(i);
    }
    setUmpires(ump || []);
    setLoaded(true);
  }, [eventId, pushToast]);

  useEffect(() => {
    loadCategoriesAndUmpires();
  }, [loadCategoriesAndUmpires]);

  // Event-wide, independent of the active category tab, so a match started
  // from any category stays pinned above the tabs even after switching.
  const loadLiveMatches = useCallback(async () => {
    const { data, source, error } = await readWithFallback({
      live: () => listLiveMatchesForEvent(eventId),
      readCache: () => getCachedLiveMatchesForEvent(eventId),
      writeCache: (live) => cacheMatches(eventId, null, live),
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

  // Event-wide like live matches. Offline it's counted from this device's
  // cached matches, which include the results it saved while offline.
  const loadUmpireWorkload = useCallback(async () => {
    const { data, source } = await readWithFallback({
      live: () => getUmpireWorkload(eventId),
      readCache: () => getCachedUmpireWorkload(eventId),
    });
    setUmpireWorkload(source === 'none' ? null : data || []);
  }, [eventId]);

  useEffect(() => {
    loadUmpireWorkload();
  }, [loadUmpireWorkload]);

  const activeCategory = categories[activeCatIdx];

  const reloadCategoryData = useCallback(async ({ silent = false } = {}) => {
    if (!activeCategory) return;
    if (!silent) setLoadingMatches(true);
    try {
      const [{ data: bkts, source, error }, { data: mts }] = await Promise.all([
        readWithFallback({
          live: () => listBracketsForCategory(activeCategory.id),
          readCache: () => getCachedBrackets(activeCategory.id),
          writeCache: (data) => cacheBrackets(activeCategory.id, data),
        }),
        readWithFallback({
          live: () => listMatchesForCategory(activeCategory.id),
          readCache: () => getCachedMatchesForCategory(activeCategory.id),
          writeCache: (data) => cacheMatches(eventId, activeCategory.id, data),
        }),
      ]);
      if (source === 'none') {
        pushToast(error?.message, 'error');
        return;
      }
      setBrackets(bkts || []);
      setMatches(mts || []);
    } finally {
      setLoadingMatches(false);
    }
  }, [activeCategory, pushToast, eventId]);

  useEffect(() => {
    reloadCategoryData();
    setRoundOverrides({});
  }, [reloadCategoryData]);

  // Team Event: each team's players, for picking who plays at Start match.
  const teamEvent = isTeamEvent(activeCategory);
  // Matches won so far in each tie ("2–1"), from its three matches.
  const tieScoreMap = useMemo(() => tieScores(matches), [matches]);
  const [rosters, setRosters] = useState(null);
  useEffect(() => {
    if (!teamEvent || !activeCategory) return undefined;
    let alive = true;
    listTeamRostersForCategory(activeCategory.id)
      .then((r) => alive && setRosters(r))
      .catch(() => alive && setRosters(null));
    return () => {
      alive = false;
    };
  }, [teamEvent, activeCategory, brackets]);

  // Refreshes every loader once a reconnect-triggered drain has actually
  // settled (not on the raw online flip, which could race an in-flight
  // drain — see OfflineSyncContext's reconnectToken) so pages that were
  // showing cached/offline data pick up whatever's now authoritative.
  useEffect(() => {
    if (!reconnectToken) return;
    loadCategoriesAndUmpires();
    loadLiveMatches();
    loadUmpireWorkload();
    reloadCategoryData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconnectToken]);

  // Not part of this pass's offline dataset (see the offline-sync plan's
  // scope) — a stale/blank progress summary while offline is a harmless,
  // expected degradation, so failures here are silent rather than an error
  // toast, which would otherwise fire alongside every successful queued
  // match action just because this supplementary summary couldn't refresh.
  const loadBracketProgress = useCallback(async () => {
    if (!activeCategory) {
      setBracketProgress([]);
      return;
    }
    if (!isOnline()) return;
    try {
      const progress = await getBracketProgressForCategory(activeCategory.id);
      setBracketProgress(progress);
    } catch (e) {
      // Offline: leave the last-known progress on screen rather than
      // erroring. Online: this is a real failure worth surfacing — silently
      // swallowing it here would hide a genuine bug behind what looks like
      // an ordinary "not generated yet" state.
      if (isOnline()) pushToast(e.message, 'error');
    }
  }, [activeCategory, pushToast]);

  useEffect(() => {
    loadBracketProgress();
  }, [loadBracketProgress]);

  // Same offline-scope rationale as loadBracketProgress above.
  const loadPlayoffStatus = useCallback(async () => {
    if (!activeCategory?.playoff_enabled) {
      setPlayoffStatus([]);
      return;
    }
    if (!isOnline()) return;
    try {
      const status = await getPlayoffStatus(activeCategory.id);
      setPlayoffStatus(status);
    } catch (e) {
      if (isOnline()) pushToast(e.message, 'error');
    }
  }, [activeCategory, pushToast]);

  useEffect(() => {
    loadPlayoffStatus();
  }, [loadPlayoffStatus]);

  useEffect(() => {
    listUmpirePhones(eventId)
      .then((m) => setPhoneUmpireIds(new Set(m.keys())))
      .catch(() => {});
  }, [eventId, umpires]);

  useEffect(() => {
    liveMatchesRef.current = liveMatches;
  }, [liveMatches]);

  const saveUmpireResults = useCallback(
    (update) =>
      setUmpireResults((prev) => {
        const next = update(prev).slice(0, 20);
        try {
          localStorage.setItem(resultsKey, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      }),
    [resultsKey]
  );

  const advanceUmpireResults = useUmpireResultAdvance(categories);

  // A result an umpire's phone just submitted: tell the organizer and keep
  // it in the bell list (the knockout next round: advanceUmpireResults).
  const announceUmpireResults = useCallback(
    (rows) => {
      if (!announcedIds.current) announcedIds.current = new Set(umpireResults.map((r) => r.id));
      const fresh = newUmpireResults(rows, announcedIds.current, openedAt.current);
      if (fresh.length === 0) return;
      fresh.forEach((m) => announcedIds.current.add(m.id));
      const entries = fresh.map((m) => {
        const live = liveMatchesRef.current.find((x) => x.id === m.id);
        const a = live ? teamLabel(live.team_a) : 'Team A';
        const b = live ? teamLabel(live.team_b) : 'Team B';
        const aWon = m.score_a > m.score_b;
        return {
          id: m.id,
          title: `${aWon ? a : b} beat ${aWon ? b : a} ${Math.max(m.score_a, m.score_b)}–${Math.min(m.score_a, m.score_b)}`,
          detail: `${m.court ? `Court ${m.court}` : 'Court —'}${live?.category_name ? ` · ${live.category_name}` : ''}${m.umpire_name ? ` · ${m.umpire_name}` : ''} · signed`,
          at: m.finished_at,
          read: false,
        };
      });
      saveUmpireResults((prev) => [...entries.reverse(), ...prev]);
      entries.forEach((e) => pushToast(`📱 ${e.detail.split(' · ')[0]}: ${e.title} · signed`, 'success', 6000));
    },
    [umpireResults, saveUmpireResults, pushToast]
  );

  // Silent: a background update shouldn't flash the list while someone reads it.
  useOrganizerLiveSync({
    categoryIds: categories.map((c) => c.id),
    paused: forcedOffline || pendingCount > 0,
    // Knockout results signed on umpire phones: create the next round (the
    // new match shows on the next check). Every check, so it catches up too.
    onRows: advanceUmpireResults,
    // The rows cover every match in the event, so the umpire counts come
    // from them rather than another query per organizer per change. The
    // court cards are event-wide; the list, progress and playoff status are
    // only the open category's, so a result in another category (most of
    // them, with many courts running) doesn't reload those.
    onChange: (rows, changed) => {
      setUmpireWorkload(workloadFromMatches(rows, umpires));
      announceUmpireResults(rows);
      const loads = [];
      if (changed.live) loads.push(loadLiveMatches());
      if (activeCategory && changed.categories.has(activeCategory.id)) {
        loads.push(reloadCategoryData({ silent: true }), loadBracketProgress(), loadPlayoffStatus());
      }
      return Promise.all(loads);
    },
  });

  // A match can only go live if a court is free — capped by the event's
  // configured court count (Settings page) and its plan, minus courts
  // already in use.
  const numCourts = usableCourts(event);
  // The courts this category plays on (all unless it picked some — see
  // CategoryPlayOrderFields), and its pools in letter order.
  const categoryCourtList = useMemo(() => (activeCategory ? categoryCourts(activeCategory, event) : []), [activeCategory, event]);
  const courtsForCategory = Math.max(1, categoryCourtList.length || numCourts);
  const letters = useMemo(() => poolLetters(brackets), [brackets]);
  // Sets: brackets_at_once, or with one court per bracket the "turns" when
  // brackets outnumber courts (A, B, C first, then D, E after them).
  const perBracket = courtPerBracket(activeCategory);
  const playSets = useMemo(() => (activeCategory ? bracketSets(activeCategory, letters, event) : []), [activeCategory, letters, event]);
  const setsOn = playSets.length > 1;
  const bracketCourts = useMemo(() => (activeCategory ? bracketCourtMap(activeCategory, event, letters) : new Map()), [activeCategory, event, letters]);
  // With one court per bracket: each court in use and its brackets in play
  // order (A then D on Court 1), for the court tabs and court-by-court sheets.
  const courtGroups = useMemo(() => {
    if (!perBracket) return [];
    const byCourt = new Map();
    for (const set of playSets) {
      for (const l of set.letters) {
        const court = bracketCourts.get(l);
        if (!byCourt.has(court)) byCourt.set(court, []);
        byCourt.get(court).push(l);
      }
    }
    return [...byCourt.entries()].sort((a, b) => a[0] - b[0]).map(([court, ls]) => ({ court, letters: ls }));
  }, [perBracket, playSets, bracketCourts]);
  // The court tab picked for this category (back to All on another category).
  const [courtTabState, setCourtTabState] = useState({ categoryId: null, court: null });
  const activeCourt = courtGroups.find((g) => courtTabState.categoryId === activeCategory?.id && g.court === courtTabState.court) || null;
  const playOrder = activeCategory ? playOrderSummary(activeCategory, event, letters) : null;
  // Matches in the order they're played: by set when the brackets play in
  // sets, otherwise exactly as loaded (round → bracket → code).
  const orderedMatches = useMemo(
    () => (setsOn ? [...matches].sort(compareForPlay(activeCategory, letters, event)) : matches),
    [matches, setsOn, activeCategory, letters, event]
  );
  // Each court's next match (the first scheduled one in playing order), so
  // every court's starting point is marked in the list.
  const nextIds = useMemo(() => {
    const ids = new Set();
    for (const g of courtGroups) {
      const next = orderedMatches.find((m) => !m.playoff_stage && g.letters.includes(m.bracket_letter) && m.status === 'scheduled');
      if (next) ids.add(next.id);
    }
    return ids;
  }, [courtGroups, orderedMatches]);

  // Matches run several courts at a time, not one after another, so the ETA
  // divides the remaining count across the category's courts before
  // multiplying by the per-match duration.
  const categoryProgress = useMemo(() => {
    const totalMatches = bracketProgress.reduce((sum, b) => sum + b.totalMatches, 0);
    const completed = bracketProgress.reduce((sum, b) => sum + b.completedCount, 0);
    const remaining = totalMatches - completed;
    const perMatchMinutes = activeCategory?.estimated_match_minutes || event?.match_duration_minutes || 18;
    // Team Event: progress counts meetings, but time goes by the games still
    // to play in them (three per meeting; a "Not needed" one is skipped).
    const gamesLeft = teamEvent
      ? matches.filter((m) => m.tie_id && m.status !== 'completed' && m.status !== 'canceled').length
      : remaining;
    const estimatedMinutes = Math.ceil(gamesLeft / courtsForCategory) * perMatchMinutes;
    return { totalMatches, completed, remaining, estimatedMinutes };
  }, [bracketProgress, activeCategory, event, courtsForCategory, teamEvent, matches]);

  // Matches a category transfer added, or that involve a transferred player:
  // the ones without a pre-printed score sheet.
  const transferMatchCount = useMemo(() => matches.filter(involvesTransfer).length, [matches]);
  const showTransferredOnly = transferredOnly && transferMatchCount > 0;

  // Round cards; with sets on, one per set and round ("Set 1 (A–C) ·
  // Round 1"), in play order. Keys stay plain round numbers otherwise, so
  // remembered open/closed states carry over.
  const rounds = useMemo(() => {
    const grouped = new Map();
    const sets = setsOn ? playSets : [];
    (showTransferredOnly ? orderedMatches.filter(involvesTransfer) : orderedMatches)
      .filter((m) => !activeCourt || (!m.playoff_stage && activeCourt.letters.includes(m.bracket_letter)))
      .forEach((m) => {
      const r = m.round_number || 1;
      const set = setsOn ? bracketSetOf(activeCategory, m.bracket_letter, letters, event) : 0;
      // Double Elimination plays a winners and a losers round at the same
      // time (same round_number): each gets its own card, winners first.
      // The split style's Upper 3rd place match shares the Upper Final's
      // round; it gets its own card between the Upper and Lower ones.
      const side = isLowerSide(m.elim_side) ? 1 : m.elim_side === 'upper_third' ? 0.5 : 0;
      const key = setsOn ? `${set}:${r}` : m.elim_side ? `${r}:${side === 1 ? 'L' : side ? 'T' : 'W'}` : r;
      if (!grouped.has(key)) grouped.set(key, { key, set, round: r, side, setLetters: sets[set]?.letters ?? null, matches: [] });
      grouped.get(key).matches.push(m);
    });
    return [...grouped.values()].sort((a, b) => a.set - b.set || a.round - b.round || a.side - b.side);
  }, [orderedMatches, showTransferredOnly, setsOn, playSets, activeCategory, letters, event, activeCourt]);

  // Score sheets are Round Robin pool play only (see RoundRobinScoreSheet.jsx)
  // — never the knockout/playoff stage — and `matches` already carries both,
  // so this is the one filter every sheet consumer (preview, print) shares.
  // `orderedMatches` is already in the exact order this page displays (set,
  // round, bracket, match code — see compareForPlay), so no re-sort.
  const poolMatches = useMemo(() => orderedMatches.filter((m) => !m.playoff_stage), [orderedMatches]);
  // Score sheets with one court per bracket: stacked court by court (Court 1:
  // Bracket A, then D …), each with its court filled in, so every court's
  // umpire can take their own stack in playing order.
  const sheetMatches = useMemo(() => {
    if (!perBracket) return poolMatches;
    return poolMatches
      .map((m) => {
        const court = bracketCourts.get(m.bracket_letter);
        return court ? { ...m, planned_court: court, sheet_group: `Court ${court} · Bracket ${m.bracket_letter}` } : m;
      })
      .sort((a, b) => (a.planned_court || 0) - (b.planned_court || 0));
  }, [perBracket, poolMatches, bracketCourts]);
  const canPrintSheets = !!activeCategory && isRoundRobinFormat(activeCategory.format) && poolMatches.length > 0;

  // The category's own courts first, so Start match suggests one of them.
  const availableCourts = useMemo(() => {
    const occupied = new Set(liveMatches.map((m) => m.court).filter(Boolean));
    const own = new Set(categoryCourtList);
    return Array.from({ length: numCourts }, (_, i) => i + 1)
      .filter((c) => !occupied.has(c))
      .sort((a, b) => Number(own.has(b)) - Number(own.has(a)) || a - b);
  }, [numCourts, liveMatches, categoryCourtList]);

  // Umpire breaks (BRB / CR / Break …) change on their phones; an umpire on
  // a break can't be picked (see useUmpireBreaks).
  const { awayById } = useUmpireBreaks(eventId);

  // An umpire already officiating a live match can't be double-booked onto
  // another, and one on a break can't be given a match.
  const availableUmpires = useMemo(() => {
    const occupied = new Set(liveMatches.map((m) => m.umpire_name).filter(Boolean));
    return umpires.filter((u) => !occupied.has(u.name) && !awayById.has(u.id));
  }, [umpires, liveMatches, awayById]);

  const isLocked = event?.status === 'finished';
  const blockIfLocked = () => {
    if (!isLocked) return false;
    pushToast('This event is finished and locked — matches can no longer be edited.', 'error');
    return true;
  };

  // Regenerate (Match List): Update keeps played matches; Start over deletes
  // the whole list and rebuilds it, only while nothing has been played.
  const hasPlayedMatches = matches.some((m) => m.started_at || m.score_a != null || m.score_b != null || m.status === 'in_progress');
  const reloadAfterRegenerate = () => Promise.all([reloadCategoryData(), loadLiveMatches(), loadBracketProgress(), loadPlayoffStatus()]);

  // Custom match order: plain round robin only (fixed-sequence formats keep
  // theirs). Before generating it's picked in the preview; after, the list
  // can be rebuilt with a new order only while nothing has been played.
  const canSetMatchOrder = Boolean(activeCategory) && can('matchlist') && /round robin/i.test(activeCategory.format || '') && !getCustomFormat(activeCategory.format);
  const customOrderSizes = Object.keys(activeCategory?.match_sequences || {})
    .map(Number)
    .sort((a, b) => a - b);
  const matchOrderSummary = customOrderSizes.length ? `Custom (${customOrderSizes.map((n) => `${n}-team`).join(', ')})` : 'Automatic';
  const rememberOrder = (sequences) => {
    const clean = sequences && Object.keys(sequences).length ? sequences : null;
    setCategories((prev) => prev.map((c) => (c.id === activeCategory.id ? { ...c, match_sequences: clean } : c)));
  };
  const openMatchOrder = () => {
    if (blockIfLocked()) return;
    setOrderFocus(true);
    setGeneratePreviewOpen(true);
  };
  const closeGeneratePreview = () => {
    setGeneratePreviewOpen(false);
    setOrderFocus(false);
  };

  const handleRebuildWithOrder = async ({ sequences }) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const ok = await confirm({
      title: `Rebuild ${activeCategory.name} with this order?`,
      message: `This deletes all ${matches.length} ${matches.length === 1 ? 'match' : 'matches'} in this category and builds them again in the new order, with new match codes. Score sheets already printed for this category won't match the new list.`,
      confirmLabel: 'Delete and rebuild',
    });
    if (!ok) return;
    setGenerating(true);
    try {
      await resetCategoryMatchlist(activeCategory.id);
    } catch (e) {
      pushToast(e.message, 'error');
      setGenerating(false);
      return;
    }
    try {
      await generateRoundRobinMatchList(activeCategory.id, { sequences });
      rememberOrder(sequences);
      pushToast('Match list rebuilt with the new order', 'success');
      closeGeneratePreview();
    } catch (e) {
      pushToast(`The old match list was deleted, but building the new one failed: ${e.message} Use Preview & generate to try again.`, 'error');
      closeGeneratePreview();
    } finally {
      setGenerating(false);
    }
    await reloadAfterRegenerate();
  };

  const openRegenerate = () => {
    if (blockIfLocked() || blockIfOffline()) return;
    setRegenerateOpen(true);
  };

  const handleUpdateMatchlist = async () => {
    if (blockIfOffline()) return;
    try {
      const result = await regenerateMatchListForCategory(activeCategory.id);
      pushToast(
        result.added || result.removed
          ? `Match list updated — ${
              result.meetings
                ? `${result.meetings} ${result.meetings === 1 ? 'meeting' : 'meetings'} added (${result.added} matches)`
                : `${result.added} ${result.added === 1 ? 'match' : 'matches'} added`
            }${result.removed ? `, ${result.removed} outdated removed` : ''}`
          : 'Match list is already up to date',
        'success'
      );
      setRegenerateOpen(false);
      await reloadAfterRegenerate();
    } catch (e) {
      // Nothing to add or remove is good news here, not an error.
      if (/^No changes are needed/.test(e.message)) {
        pushToast('Match list is already up to date — nothing to add or remove.', 'success');
        setRegenerateOpen(false);
        return;
      }
      pushToast(e.message, 'error');
    }
  };

  const handleStartOver = async () => {
    if (blockIfOffline()) return;
    const ok = await confirm({
      title: `Start ${activeCategory.name} over?`,
      message: `This deletes all ${matches.length} ${matches.length === 1 ? 'match' : 'matches'} in this category and builds the match list again from the current brackets. Score sheets already printed for this category won't match the new list.`,
      confirmLabel: 'Delete and rebuild',
    });
    if (!ok) return;
    try {
      await resetCategoryMatchlist(activeCategory.id);
    } catch (e) {
      pushToast(e.message, 'error');
      return;
    }
    try {
      if (isRoundRobinFormat(activeCategory.format)) await generateRoundRobinMatchList(activeCategory.id);
      else if (isSingleElimFormat(activeCategory.format)) await generateSingleEliminationRound1(activeCategory.id);
      pushToast('Match list rebuilt from the start', 'success');
    } catch (e) {
      pushToast(`The old match list was deleted, but building the new one failed: ${e.message} Use Preview & generate to try again.`, 'error');
    }
    setRegenerateOpen(false);
    await reloadAfterRegenerate();
  };

  // `options.sequences`: the custom match order picked in the popup (round robin).
  const handleGenerate = async (options = {}) => {
    if (blockIfLocked() || blockIfOffline()) return;
    setGenerating(true);
    try {
      if (isRoundRobinFormat(activeCategory.format)) {
        await generateRoundRobinMatchList(activeCategory.id, { sequences: options.sequences });
        if (options.sequences !== undefined) rememberOrder(options.sequences);
        pushToast('Match list generated', 'success');
      } else if (isSingleElimFormat(activeCategory.format)) {
        const { byes } = await generateSingleEliminationRound1(activeCategory.id);
        pushToast(
          byes.length > 0 ? `Round 1 generated — ${byes.map((b) => b.name).join(', ')} received a bye` : 'Round 1 generated',
          'success'
        );
      }
      closeGeneratePreview();
      await reloadCategoryData();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setGenerating(false);
    }
  };

  // Every level after the first is standard bracket order and generates
  // straight away; only the first knockout stage — fed by pool letters that
  // weren't necessarily known when the playoff plan was set up in Event
  // Details — gets a confirm dialog first (see PlayoffCrossoverConfirmModal).
  // A single-pool plan has no crossover to confirm (nothing to pair the
  // lone pool with), so it skips straight to generating. A points-seeded
  // semifinal confirms its seeds instead, and that's where ties get settled.
  const handleGenerateStageClick = (level) => {
    const isFirstStage = playoffStatus[0]?.kind === level.kind;
    // PPL 3 brackets RR: its first stage needs the cross-group ranking
    // checked (and changed by hand if needed), its semifinals ask who meets
    // (the semifinal crossover); the other stages follow its layout.
    if (isPplPlan(activeCategory)) {
      if (isFirstStage) setPplLevel(level);
      else if (level.kind === 'semifinal') setSemifinalLevel(level); // pick who meets
      else handleGenerateStage(level.kind);
      return;
    }
    // Always ask for the semifinal setup, so it can't be forgotten on the day.
    if (level.kind === 'semifinal') {
      setSemifinalLevel(level);
      return;
    }
    // Round of 32 / 16 / Quarterfinals opening the knockout: choose crossover,
    // points differential (1 v N) or manual matchups.
    if (isFirstStage && hasFirstRoundMatchmaking(activeCategory, deriveLadderFromPlan(activeCategory))) {
      setFirstRoundLevel(level);
      return;
    }
    if (isFirstStage && activeCategory.playoff_pool_count !== 1) {
      setConfirmingLevel(level);
      return;
    }
    handleGenerateStage(level.kind);
  };

  // Resolves true once the stage is generated; false when it was blocked or
  // refused (the reason is already toasted), so a popup can stay open.
  const handleGenerateStage = async (kind, options = {}) => {
    if (blockIfLocked() || blockIfOffline()) return false;
    setGeneratingStage(kind);
    try {
      await generateStageMatches(activeCategory.id, kind, options);
      pushToast(`${PLAYOFF_STAGES[kind].label} generated`, 'success');
      await Promise.all([reloadCategoryData(), loadPlayoffStatus(), loadBracketProgress()]);
      return true;
    } catch (e) {
      pushToast(e.message, 'error');
      // Usually another organizer generating it first: show what they made.
      await Promise.all([reloadCategoryData({ silent: true }), loadPlayoffStatus()]);
      return false;
    } finally {
      setGeneratingStage(null);
    }
  };

  // The semifinal popup was confirmed. Points seeding generates straight
  // away; the crossover of a semifinals-first knockout still needs its pool
  // pairing confirmed in the next step (which then carries these settings).
  // If generating fails, the popup stays open with the organizer's choices
  // (including a coin-toss order) so they can simply try again.
  const handleConfirmSemifinal = async ({ settings, seedOrder }) => {
    const isFirstStage = playoffStatus[0]?.kind === semifinalLevel.kind;
    setSemifinalSettings(settings);
    if (settings.seeding !== 'points' && isFirstStage && activeCategory.playoff_pool_count !== 1) {
      setConfirmingLevel(semifinalLevel);
      setSemifinalLevel(null);
      return true;
    }
    const generated = await handleGenerateStage(semifinalLevel.kind, { seedOrder, semifinal: settings });
    if (generated) setSemifinalLevel(null);
    return generated;
  };

  // The first-round popup was confirmed. Crossover with several pools still
  // confirms the pool pairing next; everything else generates now.
  const handleConfirmFirstRound = async (firstRound) => {
    if (firstRound.mode === 'crossover' && activeCategory.playoff_pool_count !== 1) {
      setConfirmingLevel(firstRoundLevel);
      setFirstRoundLevel(null);
      return true;
    }
    const generated = await handleGenerateStage(firstRoundLevel.kind, firstRound.mode === 'crossover' ? {} : { firstRound });
    if (generated) setFirstRoundLevel(null);
    return generated;
  };

  const handleConfirmCrossover = async ({ playoff_pool_pairs, playoff_advance_per_pool }) => {
    if (blockIfOffline()) return;
    await savePlan(activeCategory.id, { playoff_pool_pairs, playoff_advance_per_pool });
    setCategories((prev) => prev.map((c) => (c.id === activeCategory.id ? { ...c, playoff_pool_pairs, playoff_advance_per_pool } : c)));
    await handleGenerateStage(confirmingLevel.kind, confirmingLevel.kind === 'semifinal' ? { semifinal: semifinalSettings } : {});
    setConfirmingLevel(null);
  };

  // Every handler below enqueues through OfflineSyncContext instead of
  // calling bracketsApi directly: enqueueWrite writes an optimistic version
  // of the match into the offline cache first (so the reload right after —
  // which falls back to that same cache when offline — reflects the change
  // immediately), then queues the write, flushing it right away when
  // online. It never throws on a network failure, so these handlers behave
  // identically whether the write actually reached the server or is
  // sitting in the queue for later — the ConnectionStatusPill/
  // OfflineQueueBanner communicate which of those happened, not a toast.
  // The server refused a write the organizer just made, usually because
  // another organizer got to that match or court first. Says why instead of
  // the action's success message, then shows what's really there.
  const withRejectionNotice = (handler) => async (...args) => {
    try {
      return await handler(...args);
    } catch (e) {
      if (!isPermanentRejection(e)) throw e;
      pushToast(e.message, 'error');
      setStartingMatch(null);
      setLoggingMatch(null);
      setForfeitingMatch(null);
      await Promise.all([reloadCategoryData({ silent: true }), loadLiveMatches(), loadUmpireWorkload(), loadBracketProgress(), loadPlayoffStatus()]);
      return undefined;
    }
  };

  const handleConfirmStart = withRejectionNotice(async (match, { court, umpire_name, umpire_id, toPhone, lineup_a, lineup_b }) => {
    if (blockIfLocked()) return;
    // Team Event: save who plays before the match goes live, so the scorer
    // and the umpire's phone show their names.
    // Offline, the match still starts; only the names wait (the scorer shows
    // "Player 1 / Player 2").
    if (match.tie_slot && (lineup_a || lineup_b)) {
      if (isOnline()) {
        await setMatchLineup(match.id, lineup_a, lineup_b);
        match = { ...match, lineup_a, lineup_b };
      } else {
        pushToast('Offline: the match starts, but the players’ names aren’t saved.', 'info');
      }
    }
    if (toPhone) {
      if (blockIfOffline()) return;
      await sendMatchToUmpire(match.id, { court, umpire_id });
      // The server alerts the umpire's phone itself (and reminds them until
      // they answer), even if no organizer screen stays open.
      pushToast(`Sent to ${umpire_name}'s phone`, 'success');
      setStartingMatch(null);
      await Promise.all([reloadCategoryData(), loadLiveMatches()]);
      return;
    }
    const now = new Date().toISOString();
    await enqueueWrite({
      matchId: match.id,
      operationType: 'start',
      payload: { court, umpire_name },
      optimisticMatch: { ...match, status: 'in_progress', started_at: now, running_since: now, accumulated_seconds: 0, court, umpire_name, category_id: activeCategory?.id },
    });
    pushToast('Match started', 'success');
    setStartingMatch(null);
    await Promise.all([reloadCategoryData(), loadLiveMatches()]);
  });

  const handleLogScore = withRejectionNotice(async (match, sA, sB, umpireName) => {
    if (blockIfLocked()) return;
    const winner_team_id = sA > sB ? match.team_a_id : match.team_b_id;
    await enqueueWrite({
      matchId: match.id,
      operationType: 'log_score',
      payload: { score_a: sA, score_b: sB, winner_team_id, umpire_name: umpireName },
      optimisticMatch: {
        ...match,
        status: 'completed',
        result_type: 'played',
        auto_forfeit_team_id: null,
        score_a: sA,
        score_b: sB,
        winner_team_id,
        umpire_name: umpireName,
        finished_at: new Date().toISOString(),
        category_id: activeCategory?.id,
      },
    });
    pushToast('Match recorded', 'success');
    setLoggingMatch(null);
    await Promise.all([reloadCategoryData(), loadUmpireWorkload(), loadBracketProgress(), loadPlayoffStatus()]);
  });

  // Queued like every other match write, so it works offline too.
  const handleClearResult = withRejectionNotice(async (match) => {
    if (blockIfLocked()) return;
    const ok = await confirm({
      title: 'Clear this result?',
      confirmLabel: 'Clear result',
      message: 'The match goes back to Scheduled as if it was never played, and both teams\' standings are updated.',
    });
    if (!ok) return;
    await enqueueWrite({
      matchId: match.id,
      operationType: 'clear_result',
      payload: {},
      optimisticMatch: {
        ...match,
        status: 'scheduled',
        result_type: 'played',
        auto_forfeit_team_id: null,
        score_a: null,
        score_b: null,
        winner_team_id: null,
        finished_at: null,
        duration_minutes: null,
        court: null,
        umpire_name: null,
        started_at: null,
        running_since: null,
        accumulated_seconds: 0,
        category_id: activeCategory?.id,
      },
    });
    pushToast('Result cleared. The match is back to Scheduled.', 'success');
    setLoggingMatch(null);
    await Promise.all([reloadCategoryData(), loadUmpireWorkload(), loadBracketProgress(), loadPlayoffStatus()]);
  });

  // Goes through the same queued write as Log score, so it works offline.
  // Same reloads as handleFinishLive, since this can close a live match too.
  const handleForfeit = withRejectionNotice(async (match, winnerTeamId) => {
    if (blockIfLocked()) return;
    const result = forfeitResult(match.team_a_id, winnerTeamId);
    await enqueueWrite({
      matchId: match.id,
      operationType: 'log_score',
      payload: result,
      optimisticMatch: {
        ...match,
        ...result,
        status: 'completed',
        auto_forfeit_team_id: null,
        running_since: null,
        finished_at: new Date().toISOString(),
        category_id: activeCategory?.id,
      },
    });
    pushToast('Forfeit recorded', 'success');
    setForfeitingMatch(null);
    await Promise.all([reloadCategoryData(), loadLiveMatches(), loadUmpireWorkload(), loadBracketProgress(), loadPlayoffStatus()]);
  });

  const handleRemove = withRejectionNotice(async (match) => {
    if (blockIfLocked()) return;
    const ok = await confirm({
      title: `Remove match ${match.match_code || ''}?`,
      message: 'This scheduled match will be deleted.',
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    await enqueueWrite({ matchId: match.id, operationType: 'remove', payload: {}, optimisticDelete: true });
    await reloadCategoryData();
  });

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

  const handleCancelLive = withRejectionNotice(async (match) => {
    if (blockIfLocked()) return;
    const ok = await confirm({
      title: 'Cancel this match?',
      message: 'This match will be reset back to scheduled with no score recorded.',
      confirmLabel: 'Cancel match',
    });
    if (!ok) return;
    await enqueueWrite({
      matchId: match.id,
      operationType: 'cancel',
      payload: {},
      optimisticMatch: { ...match, status: 'scheduled', started_at: null, running_since: null, accumulated_seconds: 0 },
    });
    pushToast('Match canceled', 'success');
    await Promise.all([reloadCategoryData(), loadLiveMatches()]);
  });

  const handleFinishLive = withRejectionNotice(async (match, sA, sB) => {
    if (blockIfLocked()) return;
    const elapsedSeconds = liveElapsedSeconds(match, Date.now());
    const winner_team_id = sA > sB ? match.team_a_id : match.team_b_id;
    const duration_minutes = Math.max(1, Math.round(elapsedSeconds / 60));
    await enqueueWrite({
      matchId: match.id,
      operationType: 'finish',
      payload: { score_a: sA, score_b: sB, winner_team_id, duration_minutes },
      optimisticMatch: {
        ...match,
        status: 'completed',
        score_a: sA,
        score_b: sB,
        winner_team_id,
        duration_minutes,
        running_since: null,
        finished_at: new Date().toISOString(),
      },
    });
    pushToast('Match recorded', 'success');
    await Promise.all([reloadCategoryData(), loadLiveMatches(), loadUmpireWorkload(), loadBracketProgress(), loadPlayoffStatus()]);
    // Tells the live scorer the result was taken, so it can drop its rally log
    // (a locked event or a rejected write returns undefined instead).
    return true;
  });

  const forfeitIsLocked = (m) =>
    Boolean(resultTag(m.result_type)) && (Boolean(m.playoff_stage) || isSingleElimFormat(activeCategory?.format)) && hasDependentMatch(m, matches);

  const formatSupported = activeCategory && (isRoundRobinFormat(activeCategory.format) || isSingleElimFormat(activeCategory.format));

  return (
    <EventWorkspaceLayout event={event}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold text-ink-900">Match List</h1>
            <ConnectionStatusPill />
          </div>
          <p className="text-sm text-ink-500">Auto-generate the match schedule for round robin, single and double elimination categories — and any playoff levels set up after pool play</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <UmpireResultsBell
            results={umpireResults}
            onOpen={setViewingResult}
            onMarkRead={() => saveUmpireResults((prev) => prev.map((r) => ({ ...r, read: true })))}
          />
          {can('matchlist') && categories.some((c) => isRoundRobinFormat(c.format)) && (
            <button
              onClick={() => (blockIfLocked() ? null : setCourtPlanOpen(true))}
              title="Give the brackets of several categories their own courts"
              className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100 active:scale-[0.97]"
            >
              <LayoutGrid size={14} /> Court plan
            </button>
          )}
          {formatSupported && matches.length > 0 && (can('matchlist') || can('brackets')) && (
            <button
              onClick={openRegenerate}
              title="Update or rebuild this category's match list"
              className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100 active:scale-[0.97]"
            >
              <RefreshCw size={14} /> Regenerate
            </button>
          )}
          {canPrintSheets && (
            <button
              onClick={() => setSheetsPreviewOpen(true)}
              title="Preview, print, or download Round Robin score sheets for this category"
              className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100"
            >
              <Printer size={14} /> Score Sheets
            </button>
          )}
          {activeCategory?.playoff_enabled && (
            <button
              onClick={() => setBlankPreviewOpen(true)}
              title="Download a blank score sheet template for Quarterfinals, Semifinals, and Finals"
              className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100"
            >
              <FileText size={14} /> Blank Template
            </button>
          )}
        </div>
      </div>

      <OfflineQueueBanner onDiscarded={() => Promise.all([reloadCategoryData(), loadLiveMatches(), loadBracketProgress(), loadPlayoffStatus()])} />

      <UmpireStatusStrip umpires={umpires} liveMatches={liveMatches} awayById={awayById} now={now} />

      {liveMatches.length > 0 && (
        <LiveMatchesStrip
          matches={liveMatches}
          renderCard={(m) => (
            <LiveMatchCard
              match={m}
              now={now}
              categoryName={m.category_name}
              onTogglePause={handleTogglePause}
              onCancel={handleCancelLive}
              onFinish={handleFinishLive}
              onForfeit={setForfeitingMatch}
              onScoreLive={setScoringLiveMatch}
              onPhoneChanged={() => Promise.all([reloadCategoryData({ silent: true }), loadLiveMatches(), loadUmpireWorkload()])}
            />
          )}
        />
      )}

      {!loaded ? (
        <LoadingBlock />
      ) : categories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-ink-200 bg-white py-12 text-center text-sm text-ink-400">
          Add categories in Edit event before generating a match list.
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {categories.map((cat, i) => (
              <button
                key={cat.id}
                onClick={() => setActiveCatIdx(i)}
                className={`shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition ${
                  i === activeCatIdx ? 'bg-ink-900 text-white shadow-sm' : 'bg-white text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>

          {brackets.length > 0 && isRoundRobinFormat(activeCategory?.format) && (
            <div className="-mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-500">
              <span className="font-bold text-ink-700">Play order:</span>
              <span>{playOrder || 'All brackets round by round, on all courts'}</span>
              {can('matchlist') && (
                <button type="button" onClick={() => setGeneratePreviewOpen(true)} className="font-bold text-brand-600 hover:underline">
                  {playOrder ? 'Change' : 'Set start time, courts or sets'}
                </button>
              )}
            </div>
          )}

          {brackets.length > 0 && canSetMatchOrder && (
            <div className="-mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-500">
              <span className="font-bold text-ink-700">Match order:</span>
              <span>{matchOrderSummary}</span>
              {hasPlayedMatches ? (
                <span className="text-ink-400">· locked once matches are played</span>
              ) : (
                <button type="button" onClick={openMatchOrder} className="inline-flex items-center gap-1 font-bold text-brand-600 hover:underline">
                  <ListOrdered size={12} /> {customOrderSizes.length ? 'Change match order' : 'Set match order manually'}
                </button>
              )}
            </div>
          )}

          {bracketProgress.length > 0 && (
            <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-ink-800">
                  <Timer size={14} className="text-ink-400" /> Category progress
                </div>
                <div className="text-xs font-semibold text-ink-600">
                  {categoryProgress.completed}/{categoryProgress.totalMatches} {teamEvent ? 'meetings' : 'matches'} played · {categoryProgress.remaining} remaining
                  {categoryProgress.remaining > 0 &&
                    ` · ~${formatDuration(categoryProgress.estimatedMinutes)} left across ${courtsForCategory} ${courtsForCategory === 1 ? 'court' : 'courts'}`}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {bracketProgress.map((b) => (
                  <span key={b.bracket_id} className="rounded-full bg-ink-50 px-2.5 py-1 text-[11px] font-semibold text-ink-600 ring-1 ring-ink-200">
                    {b.kind === 'playoff' && !isKnockoutFormat(activeCategory?.format) ? 'Playoffs' : `Bracket ${b.letter}`}: {b.completedCount}/{b.totalMatches} ·{' '}
                    {b.remaining} left
                  </span>
                ))}
              </div>
            </div>
          )}

          {!isKnockoutFormat(activeCategory?.format) && playoffStatus.length > 0 && (
            <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
              <div className="mb-3 flex items-center gap-2 text-sm font-bold text-ink-800">
                <Trophy size={14} className="text-amber-500" /> Playoffs
              </div>
              <div className="flex flex-col divide-y divide-ink-50">
                {playoffStatus.map((level, i) => {
                  const canGenerateThisLevel = i === 0 ? can('redraw_brackets') : can('brackets') || can('matchlist');
                  return (
                    <div key={level.kind} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-ink-400">Level {i + 2}</span>
                        <span className="text-sm font-semibold text-ink-800">{level.label}</span>
                        {level.kind === 'semifinal' && level.status !== 'generated' && level.status !== 'complete' && (
                          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700" title="Set in Event Details › Categories › Playoffs. You'll be asked to confirm it when you generate.">
                            Set up: {semifinalSetupSummary(activeCategory, deriveLadderFromPlan(activeCategory))}
                          </span>
                        )}
                        {(level.status === 'generated' || level.status === 'complete') && (
                          <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-bold text-ink-500">
                            {level.completedCount}/{level.matchCount} played
                          </span>
                        )}
                      </div>
                      {level.status === 'locked' ? (
                        <span className="flex items-center gap-1 text-xs font-semibold text-ink-400">
                          <Lock size={12} /> {level.blockedReason}
                        </span>
                      ) : level.status === 'ready' ? (
                        canGenerateThisLevel ? (
                          <button
                            onClick={() => handleGenerateStageClick(level)}
                            disabled={generatingStage === level.kind}
                            className="rounded-full bg-brand-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-brand-700 disabled:opacity-50"
                          >
                            {generatingStage === level.kind ? 'Generating…' : `Generate ${level.label}`}
                          </button>
                        ) : (
                          <span className="text-xs font-semibold text-ink-400">Waiting on the organizer to generate this</span>
                        )
                      ) : (
                        <span className="text-xs font-bold text-brand-600">{level.status === 'complete' ? 'Complete' : 'Generated'}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {loadingMatches ? (
            <LoadingBlock className="py-10" />
          ) : brackets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-ink-200 bg-white p-8 text-center">
              <ListOrdered size={22} className="mx-auto mb-2 text-ink-300" />
              <p className="text-sm font-semibold text-ink-700">
                {usesPlacementDraw(activeCategory) ? 'The placement round isn’t drawn yet for' : 'No brackets drawn yet for'} {activeCategory?.name}
              </p>
              <p className="mt-1 text-xs text-ink-500">
                {usesPlacementDraw(activeCategory)
                  ? 'Draw it on the Brackets page. Its matches are created for you and show up here.'
                  : 'Draw brackets first, then come back to generate the match list.'}
              </p>
              <Link
                to={`/events/${eventId}/brackets`}
                state={{ categoryId: activeCategory?.id }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700"
              >
                Go to Brackets
              </Link>
            </div>
          ) : matches.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-ink-200 bg-white p-8 text-center">
              <Sparkles size={22} className="mx-auto mb-2 text-ink-300" />
              {formatSupported ? (
                <>
                  <p className="text-sm font-semibold text-ink-700">
                    Generate the {getCustomFormat(activeCategory.format) ? `"${activeCategory.format}" match list` : isRoundRobinFormat(activeCategory.format) ? 'full match list' : 'Round 1 pairings'} for{' '}
                    {activeCategory.name}
                  </p>
                  <p className="mt-1 text-xs text-ink-400">
                    {getCustomFormat(activeCategory.format)
                      ? 'Every bracket plays the same fixed sequence; Team 1, Team 2… are the teams in the order they appear in each bracket. Codes are per bracket (A1, A2, B1, B2, ...).'
                      : isRoundRobinFormat(activeCategory.format)
                      ? perBracket && letters.length > 0
                        ? `Matches are coded per bracket (A1, A2, B1, ...) and each bracket plays on its own court: ${letters
                            .map((l) => `${l} on Court ${bracketCourts.get(l)}`)
                            .join(', ')}.`
                        : setsOn
                        ? `Matches are coded per bracket (A1, A2, B1, ...) and played in sets: ${playSets
                            .map((x) => x.letters.join(', '))
                            .join(', then ')}.`
                        : 'Matches are coded per bracket (A1, B1, A2, ...) and alternate across brackets round by round.'
                      : isDoubleElimination(activeCategory.format)
                        ? activeCategory.elim_style === 'split'
                          ? activeCategory.elim_split_grand_final === false
                            ? `Round 1 places every team: seed 1 plays the first seed of the bottom half (1 v 5 with 8 teams), and so on. Winners go to the Upper bracket for the title, losers to the Lower bracket for ${activeCategory.elim_lower_prize || 'its own prize'}. Every next match is added here as results come in.`
                            : `Round 1 places every team: seed 1 plays the first seed of the bottom half (1 v 5 with 8 teams), and so on. Winners go to the Upper bracket, losers to the Lower bracket, and the two champions meet in the Grand Final. Every next match is added here as results come in.`
                          : 'Seeded by draw order: top seeds meet as late as possible, and byes go to the top seeds. Every next match, in the Upper and the Lower bracket, is added here as results come in. Everyone is out after two losses.'
                        : 'Later rounds are played from the Brackets page once Round 1 results are in.'}
                  </p>
                  <button
                    onClick={() => (blockIfLocked() ? null : setGeneratePreviewOpen(true))}
                    disabled={generating}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
                  >
                    <Sparkles size={14} /> {generating ? 'Generating…' : isRoundRobinFormat(activeCategory.format) ? 'Preview & generate match list' : 'Preview & generate Round 1'}
                  </button>
                  {canSetMatchOrder && (
                    <button
                      onClick={openMatchOrder}
                      disabled={generating}
                      className="ml-2 mt-4 inline-flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-5 py-2.5 text-sm font-bold text-ink-700 transition hover:border-brand-300 hover:text-brand-700 active:scale-[0.97] disabled:opacity-50"
                    >
                      <ListOrdered size={14} /> Set match order
                    </button>
                  )}
                </>
              ) : (
                <p className="text-sm text-ink-500">
                  Automatic match list generation isn't available for the "{activeCategory.format}" format yet — use Start Match / Log Score on
                  the <Link to={`/events/${eventId}/brackets`} className="font-semibold text-brand-600">Brackets page</Link>.
                </p>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {courtGroups.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div role="tablist" aria-label="Courts" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                    {[null, ...courtGroups].map((g) => {
                      const on = (g?.court ?? null) === (activeCourt?.court ?? null);
                      const courtMatches = g ? poolMatches.filter((m) => g.letters.includes(m.bracket_letter)) : poolMatches;
                      const done = courtMatches.filter((m) => m.status === 'completed').length;
                      const live = g && liveMatches.some((m) => m.court === g.court);
                      return (
                        <button
                          key={g?.court ?? 'all'}
                          type="button"
                          role="tab"
                          aria-selected={on}
                          onClick={() => setCourtTabState({ categoryId: activeCategory.id, court: g?.court ?? null })}
                          className={`shrink-0 rounded-2xl px-4 py-2 text-left ring-1 transition-[background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] ${
                            on ? 'bg-ink-900 text-white ring-ink-900' : 'bg-white text-ink-700 ring-ink-200 hover:ring-ink-300'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 text-sm font-bold">
                            {g ? `Court ${g.court}` : 'All courts'}
                            {live && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-label="match live" />}
                          </span>
                          <span className={`block text-[11px] font-semibold ${on ? 'text-white/70' : 'text-ink-400'}`}>
                            {g ? `Bracket ${g.letters.join(' → ')}` : `${courtGroups.length} courts`} · {done}/{courtMatches.length}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {activeCourt &&
                    (() => {
                      const onCourt = liveMatches.find((m) => m.court === activeCourt.court);
                      const next = orderedMatches.find((m) => !m.playoff_stage && activeCourt.letters.includes(m.bracket_letter) && m.status === 'scheduled');
                      return (
                        <p className="px-1 text-xs text-ink-500">
                          <span className="font-bold text-ink-700">Court {activeCourt.court}</span> plays Bracket {activeCourt.letters.join(', then Bracket ')}.
                          {onCourt ? ` Now playing: ${onCourt.match_code || 'a match'}.` : ''}
                          {next ? ` Next up: ${next.match_code}.` : ' All its matches are done.'}
                        </p>
                      );
                    })()}
                </div>
              )}
              {transferMatchCount > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTransferredOnly((v) => !v)}
                    aria-pressed={showTransferredOnly}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold ring-1 transition active:scale-[0.97] ${
                      showTransferredOnly ? 'bg-amber-500 text-white ring-amber-500' : 'bg-amber-50 text-amber-700 ring-amber-200 hover:bg-amber-100'
                    }`}
                  >
                    <ArrowLeftRight size={13} /> Transferred players only ({transferMatchCount})
                  </button>
                  <Link to={`/events/${eventId}/transfers`} className="text-xs font-semibold text-amber-700 hover:underline">
                    Score sheets to prepare
                  </Link>
                </div>
              )}
              {rounds.map(({ key: roundKey, set, round: roundNumber, setLetters, matches: roundMatches }, index) => {
                // A Team Event match marked "Not needed" counts as done.
                const completedCount = roundMatches.filter((m) => m.status === 'completed' || (m.tie_id && m.status === 'canceled')).length;
                const allCompleted = completedCount === roundMatches.length;
                const isOpen = roundOverrides[roundKey] ?? !allCompleted;
                const levelLabel = matchLevelLabel(roundMatches[0] || { round_number: roundNumber });
                const isPoolRound = !roundMatches[0]?.playoff_stage;
                // On a court tab, only that court's bracket of the set.
                const shownLetters = activeCourt && setLetters ? setLetters.filter((l) => activeCourt.letters.includes(l)) : setLetters;
                const roundLabel =
                  setsOn && isPoolRound && setLetters
                    ? perBracket
                      ? `${shownLetters.length === 1 ? 'Bracket' : 'Brackets'} ${lettersLabel(shownLetters)} · ${levelLabel}`
                      : `Set ${set + 1} (${lettersLabel(setLetters)}) · ${levelLabel}`
                    : levelLabel;
                const startsSet = setsOn && isPoolRound && setLetters && rounds[index - 1]?.set !== set;
                return (
                  <div key={roundKey} className="flex flex-col gap-2">
                    {startsSet && (
                      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 px-1 text-xs font-bold uppercase tracking-wide text-ink-500">
                        {perBracket ? (
                          <>
                            {shownLetters.length === 1 ? 'Bracket' : 'Brackets'} {shownLetters.join(', ')}
                            <span className="font-normal normal-case text-ink-400">
                              {activeCourt
                                ? `on Court ${activeCourt.court}${set > 0 ? ', after the bracket before it' : ', plays first'}`
                                : `${shownLetters.map((l) => `${l} on Court ${bracketCourts.get(l)}`).join(', ')}${set > 0 ? ', after the bracket before them on each court' : ''}`}
                            </span>
                          </>
                        ) : (
                          <>
                            Set {set + 1} · Brackets {setLetters.join(', ')}
                            <span className="font-normal normal-case text-ink-400">
                              {categoryCourtList.length < numCourts ? `on ${courtsLabel(categoryCourtList)}` : 'on all courts'}
                              {set > 0 ? ', as courts free up' : ''}
                            </span>
                          </>
                        )}
                      </p>
                    )}
                  <div className="overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-sm">
                    <button
                      type="button"
                      onClick={() => setRoundOverrides((prev) => ({ ...prev, [roundKey]: !isOpen }))}
                      className="flex w-full items-center justify-between gap-3 border-b border-ink-100 bg-ink-50/70 px-5 py-3 text-left"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-ink-800">{roundLabel}</span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-ink-500 ring-1 ring-ink-200">
                          {completedCount}/{roundMatches.length} played
                        </span>
                      </div>
                      <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {isOpen && (
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[580px] text-sm">
                          <thead>
                            <tr className="border-b border-ink-100 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                              <th className="px-4 py-2.5 text-left">Match</th>
                              <th className="px-4 py-2.5 text-left">Teams</th>
                              <th className="px-4 py-2.5 text-center">Result</th>
                              <th className="px-4 py-2.5 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {roundMatches.map((m, mi) => {
                              const winnerIsA = m.status === 'completed' && m.winner_team_id === m.team_a_id;
                              const winnerIsB = m.status === 'completed' && m.winner_team_id === m.team_b_id;
                              // Team Event: a header row opens each tie, then its
                              // three matches (Women's, Men's, Mixed) follow.
                              const startsTie = Boolean(m.tie_id) && roundMatches[mi - 1]?.tie_id !== m.tie_id;
                              const notNeeded = Boolean(m.tie_id) && m.status === 'canceled';
                              // Knockout meetings are best of 3: Mixed is played
                              // only when Women's and Men's end 1–1.
                              const tieNow = m.tie_id ? tieScoreMap.get(m.tie_id) : null;
                              const waitsForDecider =
                                m.tie_slot === 'mixed' && Boolean(m.playoff_stage) && m.status === 'scheduled' && !(tieNow?.a === 1 && tieNow?.b === 1);
                              return (
                                <Fragment key={m.id}>
                                {startsTie && <TieHeaderRow match={m} score={tieNow} />}
                                <tr
                                  className={`border-b border-ink-50 ${m.transfer_id ? 'bg-amber-50/50' : nextIds.has(m.id) ? 'bg-brand-50/40' : ''} ${notNeeded ? 'opacity-55' : ''}`}
                                >
                                  <td className={`px-4 py-2.5 align-middle font-mono text-xs font-bold text-ink-400 ${m.tie_id ? 'pl-7' : ''}`}>
                                    {m.tie_slot ? (
                                      <span className="font-sans text-[12px] font-bold text-ink-700">{slotLabel(m.tie_slot)}</span>
                                    ) : (
                                      m.match_code
                                    )}
                                    {perBracket && !m.playoff_stage && bracketCourts.get(m.bracket_letter) && (
                                      <span className="mt-1 block w-fit whitespace-nowrap rounded-full bg-emerald-50 px-1.5 py-px font-sans text-[9px] font-bold uppercase tracking-wide text-emerald-700">
                                        Ct {bracketCourts.get(m.bracket_letter)}
                                      </span>
                                    )}
                                    {nextIds.has(m.id) && (
                                      <span className="mt-1 block w-fit whitespace-nowrap rounded-full bg-brand-600 px-1.5 py-px font-sans text-[9px] font-bold uppercase tracking-wide text-white">
                                        Up next
                                      </span>
                                    )}
                                    {m.transfer_id && (
                                      <span
                                        title="Added by a category transfer: prepare a score sheet by hand"
                                        className="mt-1 block w-fit rounded-full bg-amber-100 px-1.5 py-px font-sans text-[9px] font-bold uppercase tracking-wide text-amber-700"
                                      >
                                        New
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-4 py-2.5 align-middle">
                                    <div className="flex flex-col gap-0.5">
                                      <div className={`flex items-center gap-1 text-[13px] ${winnerIsA ? 'font-bold text-brand-700' : 'font-medium text-ink-700'}`}>
                                        {winnerIsA && <Trophy size={11} className="shrink-0 text-brand-500" />}
                                        <TeamCell match={m} side="a" />
                                        {m.team_a?.transferred_in_at && <TransferBadge className="ml-1" />}
                                      </div>
                                      <div className="text-[10px] font-semibold uppercase tracking-wide text-ink-300">vs</div>
                                      <div className={`flex items-center gap-1 text-[13px] ${winnerIsB ? 'font-bold text-brand-700' : 'font-medium text-ink-700'}`}>
                                        {winnerIsB && <Trophy size={11} className="shrink-0 text-brand-500" />}
                                        <TeamCell match={m} side="b" />
                                        {m.team_b?.transferred_in_at && <TransferBadge className="ml-1" />}
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-4 py-2.5 text-center align-middle">
                                    {m.status === 'completed' ? (
                                      <div className="flex items-center justify-center gap-1.5">
                                        <span className="font-mono text-sm font-bold text-ink-900">
                                          {matchResultLabel(m)}
                                        </span>
                                        {!forfeitIsLocked(m) && (
                                        <button
                                          onClick={() => setLoggingMatch(m)}
                                          title="Edit score"
                                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink-400 transition hover:bg-ink-100 hover:text-ink-600"
                                        >
                                          <Pencil size={11} />
                                        </button>
                                        )}
                                      </div>
                                    ) : m.status === 'in_progress' ? (
                                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-3 py-1 text-[11px] font-bold text-brand-600">
                                        <Radio size={10} className="animate-pulse" /> LIVE
                                      </span>
                                    ) : notNeeded ? (
                                      <span className="inline-block rounded-full bg-ink-100 px-3 py-1 text-[11px] font-bold text-ink-500" title="This team already won 2 of 3">
                                        Not needed
                                      </span>
                                    ) : waitsForDecider ? (
                                      <span className="inline-block whitespace-nowrap rounded-full bg-amber-50 px-3 py-1 text-[11px] font-bold text-amber-700 ring-1 ring-amber-200" title="Played only if Women’s and Men’s end 1–1">
                                        Only if 1–1
                                      </span>
                                    ) : (
                                      <span className="inline-block rounded-full bg-ink-100 px-3 py-1 text-[11px] font-bold text-ink-500">
                                        Scheduled
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-4 py-2.5 align-middle">
                                    {m.status === 'scheduled' && !waitsForDecider && (
                                      <div className="flex items-center justify-end gap-1.5">
                                        <button
                                          onClick={() => setStartingMatch(m)}
                                          disabled={availableCourts.length === 0 || availableUmpires.length === 0}
                                          title={
                                            availableCourts.length === 0
                                              ? 'All courts are in use'
                                              : availableUmpires.length === 0
                                                ? 'No umpires available'
                                                : undefined
                                          }
                                          className="shrink-0 whitespace-nowrap rounded-full bg-brand-600 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
                                        >
                                          Start
                                        </button>
                                        <button
                                          onClick={() => setLoggingMatch(m)}
                                          disabled={umpires.length === 0}
                                          title={umpires.length === 0 ? 'Add an umpire first' : undefined}
                                          className="shrink-0 whitespace-nowrap rounded-full border border-ink-200 px-2.5 py-1.5 text-[11px] font-bold text-ink-600 transition hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-40"
                                        >
                                          Log score
                                        </button>
                                        <button
                                          onClick={() => setForfeitingMatch(m)}
                                          title="Record forfeit"
                                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-500 transition hover:bg-ink-200"
                                        >
                                          <Flag size={13} />
                                        </button>
                                        {/* Removing a playoff fixture would silently break the next
                                            stage's generation (it only checks readiness, it can't
                                            repair a missing match), so that action isn't offered here. */}
                                        {!m.playoff_stage && !m.tie_id && (
                                          <button
                                            onClick={() => handleRemove(m)}
                                            title="Remove match"
                                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-500 transition hover:bg-ink-200"
                                          >
                                            <Trash2 size={13} />
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                                </Fragment>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {forfeitingMatch && (
        <ForfeitModal match={forfeitingMatch} categoryName={activeCategory?.name ?? forfeitingMatch.category_name} onSave={handleForfeit} onClose={() => setForfeitingMatch(null)} />
      )}
      {scoringLiveMatch && (
        <MatchLiveScorer
          match={scoringLiveMatch}
          categoryName={scoringLiveMatch.category_name}
          onFinish={handleFinishLive}
          onClose={() => setScoringLiveMatch(null)}
        />
      )}
      {loggingMatch && (
        <LogScoreModal
          match={loggingMatch}
          categoryName={activeCategory?.name}
          umpires={umpires}
          workload={umpireWorkload}
          onSave={handleLogScore}
          onClear={handleClearResult}
          clearLockReason={
            loggingMatch.status === 'completed'
              ? clearBlockedReason(loggingMatch, matches, Boolean(loggingMatch.playoff_stage) || isSingleElimFormat(activeCategory?.format))
              : null
          }
          onClose={() => setLoggingMatch(null)}
        />
      )}
      {viewingResult && <SignatureModal result={viewingResult} onClose={() => setViewingResult(null)} />}
      {startingMatch && (
        <StartMatchModal
          match={startingMatch}
          categoryName={activeCategory?.name}
          availableCourts={availableCourts}
          suggestedCourts={categoryCourtList.length < numCourts ? categoryCourtList : null}
          bracketCourt={bracketCourts.get(startingMatch.bracket_letter) ?? null}
          availableUmpires={availableUmpires}
          awayUmpires={umpires.filter((u) => awayById.has(u.id)).map((u) => ({ ...u, away: awayById.get(u.id) }))}
          workload={umpireWorkload}
          phoneUmpireIds={phoneUmpireIds}
          rosters={teamEvent ? rosters : null}
          onStart={handleConfirmStart}
          onClose={() => setStartingMatch(null)}
        />
      )}
      {pplLevel && (
        <PplSeedingModal
          level={pplLevel}
          category={activeCategory}
          onConfirm={async ({ seedOrder }) => {
            const generated = await handleGenerateStage(pplLevel.kind, { seedOrder });
            if (generated) setPplLevel(null);
            return generated;
          }}
          onClose={() => setPplLevel(null)}
        />
      )}
      {semifinalLevel && (
        <SemifinalSetupModal
          level={semifinalLevel}
          category={activeCategory}
          opensKnockout={playoffStatus[0]?.kind === semifinalLevel.kind}
          onConfirm={handleConfirmSemifinal}
          onClose={() => setSemifinalLevel(null)}
        />
      )}
      {firstRoundLevel && (
        <FirstRoundSetupModal
          level={firstRoundLevel}
          category={activeCategory}
          nextLevel={playoffStatus[playoffStatus.findIndex((l) => l.kind === firstRoundLevel.kind) + 1] || null}
          onConfirm={handleConfirmFirstRound}
          onClose={() => setFirstRoundLevel(null)}
        />
      )}
      {confirmingLevel && (
        <PlayoffCrossoverConfirmModal
          level={confirmingLevel}
          poolLetters={brackets.filter((b) => b.kind === 'pool').map((b) => b.letter).sort()}
          plan={activeCategory}
          onConfirm={handleConfirmCrossover}
          onClose={() => setConfirmingLevel(null)}
        />
      )}

      {courtPlanOpen && (
        <CourtPlanModal
          event={event}
          categories={categories.filter((c) => isRoundRobinFormat(c.format))}
          onSaved={(updated) => setCategories((prev) => prev.map((c) => updated.find((u) => u.id === c.id) || c))}
          onClose={() => setCourtPlanOpen(false)}
        />
      )}

      {regenerateOpen && activeCategory && (
        <RegenerateMatchlistModal
          categoryName={activeCategory.name}
          canUpdate={isRoundRobinFormat(activeCategory.format)}
          hasPlayed={hasPlayedMatches}
          onUpdate={handleUpdateMatchlist}
          onStartOver={handleStartOver}
          onClose={() => setRegenerateOpen(false)}
        />
      )}

      {generatePreviewOpen && activeCategory && (
        <MatchlistPreviewModal
          category={activeCategory}
          event={event}
          onCategoryChange={(patch) => setCategories((prev) => prev.map((c) => (c.id === activeCategory.id ? { ...c, ...patch } : c)))}
          generating={generating}
          onGenerate={handleGenerate}
          focusOrder={orderFocus}
          onRebuild={orderFocus && matches.length > 0 && !hasPlayedMatches ? handleRebuildWithOrder : undefined}
          onClose={closeGeneratePreview}
        />
      )}

      {sheetsPreviewOpen && (
        <Suspense fallback={null}>
          <RoundRobinSheetsModal
            eventName={event?.name}
            category={activeCategory}
            matches={sheetMatches}
            onPrint={(template, picked) => setPrintingSheets({ template, matches: picked })}
            onClose={() => setSheetsPreviewOpen(false)}
          />
        </Suspense>
      )}

      {printingSheets && (
        <RoundRobinScoreSheets
          eventName={event?.name}
          category={activeCategory}
          matches={printingSheets.matches}
          template={printingSheets.template}
          onDone={() => setPrintingSheets(null)}
        />
      )}

      {blankPreviewOpen && (
        <Suspense fallback={null}>
          <BlankScoreSheetsModal
            eventName={event?.name}
            category={activeCategory}
            onPrint={(count, template) => setPrintingBlank({ count, template })}
            onClose={() => setBlankPreviewOpen(false)}
          />
        </Suspense>
      )}

      {printingBlank && (
        <BlankScoreSheets
          eventName={event?.name}
          category={activeCategory}
          count={printingBlank.count}
          template={printingBlank.template}
          onDone={() => setPrintingBlank(null)}
        />
      )}
    </EventWorkspaceLayout>
  );
}

// Team Event: the row that opens a tie on the Match List, "A1 · Team Rivera
// vs Team Santos" with the matches won so far, and who won once it's over.
function TieHeaderRow({ match, score }) {
  const code = tieCodeOf(match.match_code);
  const a = score?.a ?? 0;
  const b = score?.b ?? 0;
  const subs = score?.matches || [];
  const open = subs.filter((x) => x.status !== 'completed' && x.status !== 'canceled').length;
  const done = subs.length > 0 && open === 0 && a !== b;
  const winner = done ? (a > b ? match.team_a?.player1_name : match.team_b?.player1_name) : null;
  return (
    <tr className="border-b border-ink-100 bg-ink-50/70">
      <td colSpan={4} className="px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-xs font-bold text-ink-500">{code}</span>
          <span className="text-[13px] font-bold text-ink-900">
            {match.team_a?.player1_name} <span className="font-semibold text-ink-400">vs</span> {match.team_b?.player1_name}
          </span>
          <span className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ring-1 ${done ? 'bg-brand-50 text-brand-700 ring-brand-200' : 'bg-white text-ink-600 ring-ink-200'}`}>
            {a}–{b}
          </span>
          {match.playoff_stage && <span className="text-[11px] font-semibold text-ink-400">Best of 3</span>}
          {winner && (
            <span className="flex items-center gap-1 text-[11px] font-bold text-brand-700">
              <Trophy size={11} /> {winner} wins
            </span>
          )}
        </div>
      </td>
    </tr>
  );
}

// A team's name in a Match List row; for a Team Event match, who plays it
// goes on a smaller line underneath, so long names still fit on a phone.
function TeamCell({ match, side }) {
  const team = side === 'b' ? match.team_b : match.team_a;
  const lineup = (side === 'b' ? match.lineup_b : match.lineup_a) || [];
  if (!match.tie_slot || lineup.length === 0) return <span className="truncate">{teamLabel(team)}</span>;
  return (
    <span className="min-w-0">
      <span className="block truncate">{teamLabel(team)}</span>
      <span className="block truncate text-[11px] font-medium text-ink-500">{lineup.join(' / ')}</span>
    </span>
  );
}
