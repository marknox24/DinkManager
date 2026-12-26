import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { AlertTriangle, Clock, Crown, Radio, Shuffle, Timer, Trophy } from 'lucide-react';
import {
  loadPublicEventBundle,
} from '../../../data/eventsApi';
import {
  computeBracketProgress,
  getPreviewLiveSnapshot,
  listBracketsForCategory,
  listLiveMatchesForEvent,
  listMatchesForCategory,
  listTeamsForCategory,
} from '../../../data/bracketsApi';
import { isOnline } from '../../../lib/connectivity';
import {
  cacheBrackets,
  cacheCategories,
  cacheEvent,
  cacheMatches,
  cacheTeams,
  getCachedBrackets,
  getCachedCategories,
  getCachedEvent,
  getCachedLiveMatchesForEvent,
  getCachedMatchesForCategory,
  getCachedTeamsForBracket,
} from '../../../hooks/useOfflineCache';
import AutoCarousel from '../../../components/organizer/AutoCarousel';
import SponsorBox from '../../../components/organizer/SponsorBox';
import SponsorMarquee from '../../../components/organizer/SponsorMarquee';
import { usePagedItems } from '../../../hooks/usePagedItems';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { formatDuration } from '../../../utils/format';
import { isKnockoutFormat } from '../../../utils/formats';
import { usableCourts } from '../../../utils/courts';
import { matchResultLabel, sideLabel, teamLabel } from '../../../utils/match';
import { applyManualOrder, hasManualOrder, rankWithWithdrawn } from '../../../utils/standings';
import { matchLevelLabel } from '../../../data/playoffApi';
import { categoryLadder } from '../../../utils/playoffLadder';
import { bracketTreeApplies, buildBracketTreesForCategory, treeHasRealMatch } from '../../../utils/bracketTree';
import BracketTreeSlides, { SIDE_MS } from '../../../components/brackets/BracketTreeSlides';
import { PartnerReveal, usePartnerDraw } from '../../../components/brackets/PartnerRevealView';
import { revealDurationMs } from '../../../utils/partnerDraw';
import { podiumFromStandings, podiumFromTree } from '../../../utils/podium';
import PodiumBar from '../../../components/brackets/PodiumBar';
import { collapseTieMatches, slotLabel, tieScores } from '../../../utils/teamTies';

// Live data (brackets/teams/matches/live courts) polls this often. The
// event/category/sponsors barely change during a tournament, so they're
// only re-fetched every STATIC_REFRESH_MS, or sooner while the event/
// category hasn't resolved yet (draft not published, category deleted) —
// see poll() below.
// Was a flat 10s on every viewer — a crowd of phones all polling in
// lockstep. 15s + jitter spreads the same crowd's requests out instead
// of bunching them at the same instant every interval.
const REFRESH_MS = 15000;
// Event/category/sponsor data rarely changes mid-event; 15 min (was 5) per
// screen keeps a room full of TVs and phones off the database.
const STATIC_REFRESH_MS = 15 * 60 * 1000;
// While the event hasn't resolved yet (draft, not public, or a blip) retry
// calmly instead of on every 10s live tick.
const UNRESOLVED_RETRY_MS = 30 * 1000;
const SLIDE_MS = 7000;
// Both the bracket grid (2x2) and the court row (4 across) are sized so 4
// per page is exactly what fits a screen without wrapping into extra rows —
// beyond that, auto-advance every 10s rather than force a scroll nobody at
// the venue can actually perform.
const PAGE_SIZE = 4;
const PAGE_MS = 10000;
// A category's bracket trees (Single Elimination / playoff ladder) rotate
// one at a time rather than sharing the grid — a tree is tall and needs the
// full card to stay legible from a TV at a distance.
const TREE_MS = 20000;

// Two layouts. On a big screen (the venue TV/monitor, >= 1024px) the page is
// a fixed, unscrollable display that pages through brackets and courts on
// its own. On anything smaller (a phone or tablet in someone's hand) it's a
// normal scrolling page instead: nothing rotates away while it's being read,
// every bracket is listed in full, courts sit in a swipeable strip, Next
// Match / Recent Winner sit side by side above the standings rather than
// pinned below them, and sponsors are left off phones entirely.
const WIDE_QUERY = '(min-width: 1024px)';

// "Jasper Susada & Zeth Mansing" → "Jasper" — same trim BracketTreeView
// uses for a compact box, applied here to the court strip's live matchup so
// a chip stays one line regardless of how long real names run.
function briefTeamName(team, isTeamEvent = false) {
  const label = teamLabel(team);
  if (!label) return label;
  // "Team Rivera" → "Rivera": the first word of a team name is often "Team".
  if (isTeamEvent) return label.replace(/^team\s+/i, '') || label;
  return label.split('&')[0].trim().split(' ')[0] || label;
}

// Single Elimination's compact court strip: one line per court instead of
// the full-size card grid, so courts cost a row of chips, not a third of
// the screen, leaving the bracket tree the height it needs.
const hasLiveScore = (m) => Boolean(m?.umpire_stage) && typeof m.live_score?.a === 'number' && typeof m.live_score?.b === 'number';

function CourtChip({ court, match }) {
  return (
    <div
      className={`flex min-w-0 shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 ${
        match ? 'bg-emerald-50 ring-1 ring-emerald-200' : 'bg-ink-50/70 ring-1 ring-ink-100'
      }`}
    >
      <span className={`shrink-0 text-[10px] 2xl:text-sm font-extrabold ${match ? 'text-emerald-700' : 'text-ink-400'}`}>C{court}</span>
      {match ? (
        <>
          <Radio size={8} className="shrink-0 animate-pulse text-emerald-500 motion-reduce:animate-none" />
          <span className="min-w-0 truncate text-[10px] 2xl:text-sm font-semibold text-ink-800">
            {match.tie_slot && <span className="text-ink-400">{slotLabel(match.tie_slot)} · </span>}
            {briefTeamName(match.team_a, Boolean(match.tie_slot))} v {briefTeamName(match.team_b, Boolean(match.tie_slot))}
          </span>
          {hasLiveScore(match) && (
            <span className="shrink-0 text-[10px] 2xl:text-sm font-black tabular-nums text-emerald-700">
              {match.live_score.a}–{match.live_score.b}
            </span>
          )}
        </>
      ) : (
        <span className="text-[10px] 2xl:text-sm text-ink-300">Open</span>
      )}
    </div>
  );
}

export default function PreviewDisplayPage() {
  const { eventId, categoryId } = useParams();
  const isWide = useMediaQuery(WIDE_QUERY);
  const [event, setEvent] = useState(null);
  const [category, setCategory] = useState(null);
  const [brackets, setBrackets] = useState([]);
  const [teams, setTeams] = useState([]);
  const [matches, setMatches] = useState([]);
  const [liveMatches, setLiveMatches] = useState([]);
  const [sponsors, setSponsors] = useState([]);
  // Random partner categories: the partner draw (polled; see usePartnerDraw).
  const { pairs: partnerPairs } = usePartnerDraw(eventId, categoryId);
  // 'loading' (first attempt still in flight) | 'ok' (event + category
  // resolved at least once) | 'not_public' (a signed-out visitor on a draft
  // event — the RLS policies in schema.sql hide it) | 'missing' (the
  // category isn't on this event) | 'error' (never resolved, e.g. offline).
  const [pageState, setPageState] = useState('loading');
  // A later poll failing doesn't downgrade pageState once we have good data
  // — it just flags `stale` so the last-known screen keeps showing instead
  // of blanking, with a small "Reconnecting…" pill.
  const [stale, setStale] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);

  const resolvedRef = useRef(false); // event + category currently valid
  const lastStaticRef = useRef(0); // Date.now() of the last static fetch
  const inFlightRef = useRef(false); // guards against overlapping polls
  const failuresRef = useRef(0); // consecutive failed live loads, drives poll backoff
  const skipTicksRef = useRef(0);
  const loadErrorRef = useRef(null);
  const lastCacheWriteRef = useRef(0); // Date.now() of the last IndexedDB write

  // Event/category/sponsors — rarely change mid-tournament, so this isn't
  // part of the fast poll (see poll() below for the cadence it actually
  // runs on).
  // The same IndexedDB cache the organizer pages fill — so a preview opened
  // in Offline mode (or on a dropped connection) still shows the event,
  // courts and current matches instead of a blank screen.
  const loadStaticFromCache = useCallback(async () => {
    const [ev, cats] = await Promise.all([getCachedEvent(eventId).catch(() => null), getCachedCategories(eventId).catch(() => [])]);
    const cat = cats.find((c) => c.id === categoryId) || null;
    if (!ev || !cat) return false;
    setEvent(ev);
    setCategory(cat);
    setPageState('ok');
    setStale(true);
    return true;
  }, [eventId, categoryId]);

  const loadStatic = useCallback(async () => {
    if (!isOnline() && (await loadStaticFromCache())) return true;
    try {
      const { event: ev, categories: cats, sponsors: sponsorsData } = await loadPublicEventBundle({ id: eventId }, ['sponsors']);
      const cat = cats.find((c) => c.id === categoryId) || null;
      cacheEvent(ev).catch(() => {});
      cacheCategories(eventId, cats).catch(() => {});
      setEvent(ev);
      setCategory(cat);
      setSponsors(sponsorsData);
      if (!cat) {
        setPageState('missing');
        return false;
      }
      setPageState('ok');
      setStale(false);
      return true;
    } catch (e) {
      // A signed-out visitor on a draft event: events_select_public_or_owner
      // (schema.sql) hides the row entirely, so .single() reports "0 rows".
      if (e?.code === 'PGRST116') {
        setPageState('not_public');
      } else if (await loadStaticFromCache()) {
        return true;
      } else {
        // Only fall back to the full error screen if we've never had good
        // data — a transient blip once the display is already showing
        // something just marks it stale instead of blanking it.
        setPageState((prev) => (prev === 'ok' ? prev : 'error'));
        setStale(true);
      }
      return false;
    }
  }, [eventId, categoryId, loadStaticFromCache]);

  // Brackets/teams/matches/live courts — the actual poll cadence.
  const loadLiveFromCache = useCallback(async () => {
    const bkts = await getCachedBrackets(categoryId);
    const teamLists = await Promise.all(bkts.map((b) => getCachedTeamsForBracket(b.id)));
    const [mts, live] = await Promise.all([getCachedMatchesForCategory(categoryId), getCachedLiveMatchesForEvent(eventId)]);
    setBrackets(bkts);
    setTeams(teamLists.flat());
    setMatches(mts);
    setLiveMatches(live);
    setLastUpdated(new Date());
  }, [eventId, categoryId]);

  // Fire-and-forget: keeps what this screen last showed available offline
  // (live matches are merged in by cacheMatches, teams per bracket).
  // At most once every 60s: this screen's own offline fallback (loadLiveFromCache,
  // used when THIS device goes offline) only needs minute-granularity data, and
  // IndexedDB writes every 10-15s from every open phone add up — disk IO is
  // exactly what the small database is short on.
  const CACHE_WRITE_THROTTLE_MS = 60000;
  const saveLiveToCache = useCallback(
    (bkts, tms, mts, live) => {
      const now = Date.now();
      if (now - lastCacheWriteRef.current < CACHE_WRITE_THROTTLE_MS) return;
      lastCacheWriteRef.current = now;
      cacheBrackets(categoryId, bkts).catch(() => {});
      bkts.forEach((b) =>
        cacheTeams(
          b.id,
          tms.filter((t) => t.bracket_id === b.id)
        ).catch(() => {})
      );
      cacheMatches(eventId, categoryId, mts).catch(() => {});
      cacheMatches(eventId, null, live).catch(() => {});
    },
    [eventId, categoryId]
  );

  const loadLive = useCallback(async () => {
    // Offline / forced Offline mode: read the local cache — no network
    // attempt — so the courts keep showing the matches currently in play
    // (including ones started or finished offline on this device).
    if (!isOnline()) {
      try {
        await loadLiveFromCache();
        setStale(true);
      } catch {
        setStale(true);
      }
      return;
    }
    // One round trip via the snapshot function. Only a genuinely missing
    // function (null: the migration isn't deployed yet) justifies the old
    // 4-query path.
    // A thrown error is usually the database being overloaded; falling back
    // to four heavier queries then makes the overload worse, so it is
    // rethrown into the cache fallback below and the poll backs off instead.
    const snapshot = await getPreviewLiveSnapshot(eventId, categoryId).catch((e) => {
      loadErrorRef.current = e;
      return undefined;
    });
    try {
      if (snapshot === undefined) throw loadErrorRef.current;
      if (snapshot) {
        setBrackets(snapshot.brackets);
        setTeams(snapshot.teams);
        setMatches(snapshot.matches);
        setLiveMatches(snapshot.live);
        saveLiveToCache(snapshot.brackets, snapshot.teams, snapshot.matches, snapshot.live);
      } else {
        const bkts = await listBracketsForCategory(categoryId);
        const [tms, mts, live] = await Promise.all([
          listTeamsForCategory(categoryId, bkts),
          listMatchesForCategory(categoryId),
          listLiveMatchesForEvent(eventId),
        ]);
        setBrackets(bkts);
        setTeams(tms);
        setMatches(mts);
        setLiveMatches(live);
        saveLiveToCache(bkts, tms, mts, live);
      }
      setLastUpdated(new Date());
      setStale(false);
      failuresRef.current = 0;
    } catch {
      failuresRef.current += 1;
      // Both live paths failed — show what this device last saw rather
      // than leaving the courts empty.
      try {
        await loadLiveFromCache();
      } catch {
        // Nothing cached either; keep whatever is on screen.
      }
      setStale(true);
    }
  }, [eventId, categoryId, loadLiveFromCache, saveLiveToCache]);

  const poll = useCallback(async () => {
    if (inFlightRef.current) return;
    // Exponential backoff while loads keep failing: skip 1, 3, 7 ticks
    // (capped at 7, ~80s between attempts) so a struggling database isn't
    // hit every 10s by every open screen.
    if (failuresRef.current > 0) {
      const skip = Math.min(2 ** failuresRef.current - 1, 7);
      if (skipTicksRef.current < skip) {
        skipTicksRef.current += 1;
        return;
      }
      skipTicksRef.current = 0;
    }
    inFlightRef.current = true;
    try {
      const now = Date.now();
      // Re-check event/category on the (slow) static interval, or every
      // UNRESOLVED_RETRY_MS while they haven't resolved yet (so a draft that
      // gets published shows up within about half a minute).
      const sinceStatic = now - lastStaticRef.current;
      if (resolvedRef.current ? sinceStatic >= STATIC_REFRESH_MS : sinceStatic >= UNRESOLVED_RETRY_MS) {
        resolvedRef.current = await loadStatic();
        lastStaticRef.current = now;
      }
      if (resolvedRef.current) await loadLive();
    } finally {
      inFlightRef.current = false;
    }
  }, [loadStatic, loadLive]);

  useEffect(() => {
    let intervalId = null;
    const stop = () => {
      clearInterval(intervalId);
      intervalId = null;
    };

    const start = () => {
      if (intervalId == null) {
        // ±20% jitter so a room full of phones that all loaded the screen
        // together don't keep polling in lockstep on every tick after.
        intervalId = setInterval(poll, Math.round(REFRESH_MS * (0.8 + Math.random() * 0.4)));
      }
    };
    // Stagger the very first poll too (0-3s) — otherwise everyone who
    // opened the link at the same moment (e.g. from one announcement) still
    // hits the database in the same instant before jitter ever kicks in.
    const firstPollTimer = setTimeout(poll, Math.random() * 3000);
    start();

    // A phone or TV that isn't the front tab (browser minimized, kiosk
    // switched away) has no reason to keep hitting the database — pause
    // while hidden, and refresh at once when it comes back into view.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop();
      } else {
        poll();
        start();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearTimeout(firstPollTimer);
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [poll]);

  const bracketProgress = useMemo(() => computeBracketProgress(category, brackets, teams, matches), [category, brackets, teams, matches]);

  const standingsByBracket = useMemo(() => {
    // The knockout bracket (if any) has no meaningful W/L ranking for a
    // single-elimination match — only pool brackets get a standings card.
    return brackets
      .filter((b) => b.kind !== 'playoff')
      .map((b) => ({
        bracket: b,
        // Follows the organizer's "Adjust standings" order when one is saved.
        ranked: applyManualOrder(
          rankWithWithdrawn(
            teams.filter((t) => t.bracket_id === b.id),
            { matches: matches.filter((m) => m.bracket_id === b.id), order: category?.tie_breakers }
          ),
          b
        ),
      }))
      .sort((a, b) => a.bracket.letter.localeCompare(b.bracket.letter));
  }, [brackets, teams, matches, category?.tie_breakers]);

  const {
    page: bracketsPage,
    pageIndex: bracketPageIndex,
    totalPages: bracketTotalPages,
  } = usePagedItems(standingsByBracket, isWide ? PAGE_SIZE : Infinity, PAGE_MS);

  // Single Elimination / playoff-ladder categories only (utils/bracketTree.js)
  // — reuses the matches/category this page already has, same inputs the
  // public Bracket View tab and organizer Brackets page use. buildBracketTreesForCategory
  // expects each team tagged with `bracket_letter` the way listTeamsForEvent
  // (used by useMatchSchedule) attaches it — this page's own team fetches
  // (the preview_live_snapshot RPC and its listTeamsForCategory fallback)
  // return raw team rows with only bracket_id, so it's attached here from
  // the brackets this page already has, or a bye recipient never appears.
  // A tree replaces the standings on a TV (see isSingleElim below), so a
  // placeholder-only ladder is held back: pool standings stay on screen
  // through pool play, and the tree takes over at the first real knockout match.
  const categoryTrees = useMemo(() => {
    if (!category || !bracketTreeApplies(category)) return [];
    const withLadder = { ...category, ladder: categoryLadder(category) };
    const letterByBracketId = new Map(brackets.map((b) => [b.id, b.letter]));
    const teamsWithLetter = teams.map((t) => ({ ...t, bracket_letter: t.bracket_letter ?? letterByBracketId.get(t.bracket_id) }));
    return buildBracketTreesForCategory(withLadder, matches, teamsWithLetter).trees.filter(treeHasRealMatch);
  }, [category, matches, teams, brackets]);
  const { page: treesPage, pageIndex: treePageIndex, totalPages: treeTotalPages } = usePagedItems(
    categoryTrees,
    1,
    // Several Double Elimination brackets: each stays for both of its sides.
    categoryTrees.some((t) => t.kind === 'double') ? 2 * SIDE_MS : TREE_MS
  );
  // Single Elimination (or a playoff ladder) gets its own, much more
  // compact layout — see isSingleElim below — so the bracket tree can be
  // the primary content, full height, with no other cards competing for
  // space. Round Robin / pool-only categories (no tree) are unaffected.
  const isSingleElim = categoryTrees.length > 0;

  // Awarding: Champion / 1st / 2nd runner-up once a bracket is decided (see
  // utils/podium.js). Knockout formats read the trees — with a playoff
  // ladder only its tree counts, the pools before it aren't final. Round
  // Robin reads each finished bracket's standings.
  const podiums = useMemo(() => {
    if (!category) return [];
    if (bracketTreeApplies(category)) {
      const playoffs = categoryTrees.find((t) => t.key === 'PO');
      return (playoffs ? [playoffs] : categoryTrees).map(podiumFromTree).filter(Boolean);
    }
    return standingsByBracket
      .map(({ bracket, ranked }) =>
        podiumFromStandings({
          key: bracket.id,
          title: `Bracket ${bracket.letter}`,
          ranked: ranked.map((t) => ({ ...t, label: teamLabel(t) })),
          matches: matches.filter((m) => m.bracket_id === bracket.id),
        })
      )
      .filter(Boolean);
  }, [category, categoryTrees, standingsByBracket, matches]);

  // A knockout meeting's Mixed is only played at 1-1, so it isn't "next" before then.
  const nextMatches = useMemo(() => {
    const tieNow = tieScores(matches);
    const waits = (m) => m.tie_slot === 'mixed' && m.playoff_stage && !(tieNow.get(m.tie_id)?.a === 1 && tieNow.get(m.tie_id)?.b === 1);
    return matches.filter((m) => m.status === 'scheduled' && !waits(m)).slice(0, 3);
  }, [matches]);

  const recentWinners = useMemo(
    () =>
      // Team Event: the meetings won, not each of their matches.
      collapseTieMatches(matches)
        .filter((m) => m.status === 'completed' && m.winner_team_id)
        .sort((a, b) => new Date(b.finished_at || b.created_at).getTime() - new Date(a.finished_at || a.created_at).getTime())
        .slice(0, 3),
    [matches]
  );

  // Gold/Silver each get their own dedicated box directly below Recent
  // Winners (see SponsorBox) — one logo visible at a time, sliding
  // horizontally, rather than buried in the scrolling credits strip
  // everything else still uses.
  const goldSponsors = useMemo(() => sponsors.filter((s) => s.tier === 'gold'), [sponsors]);
  const silverSponsors = useMemo(() => sponsors.filter((s) => s.tier === 'silver'), [sponsors]);
  // One combined box: every silver sponsor slides first, then every gold one.
  const featuredSponsors = useMemo(() => [...silverSponsors, ...goldSponsors], [silverSponsors, goldSponsors]);
  const otherSponsors = useMemo(() => sponsors.filter((s) => s.tier !== 'gold' && s.tier !== 'silver'), [sponsors]);

  const numCourts = usableCourts(event);
  const courtsInPlay = liveMatches.length;
  const courtNumbers = useMemo(() => Array.from({ length: numCourts }, (_, i) => i + 1), [numCourts]);
  const { page: courtsPage, pageIndex: courtPageIndex, totalPages: courtTotalPages } = usePagedItems(courtNumbers, PAGE_SIZE, PAGE_MS);
  // Phones: every court in one swipeable strip, the ones in play first.
  const courtsByActivity = useMemo(() => {
    const live = new Set(liveMatches.map((m) => m.court));
    return [...courtNumbers].sort((a, b) => Number(live.has(b)) - Number(live.has(a)) || a - b);
  }, [courtNumbers, liveMatches]);
  const visibleCourts = isWide ? courtsPage : courtsByActivity;

  // Matches run courts-at-a-time, not one after another, so the ETA divides
  // the category's remaining matches across all courts before multiplying
  // by the per-match duration. Scoped to the selected category only.
  const progress = useMemo(() => {
    const totalMatches = bracketProgress.reduce((sum, b) => sum + b.totalMatches, 0);
    const completed = bracketProgress.reduce((sum, b) => sum + b.completedCount, 0);
    const remaining = totalMatches - completed;
    const perMatchMinutes = category?.estimated_match_minutes || event?.match_duration_minutes || 18;
    const estimatedMinutes = Math.ceil(remaining / Math.max(1, numCourts)) * perMatchMinutes;
    return { totalMatches, completed, remaining, estimatedMinutes };
  }, [bracketProgress, category, event, numCourts]);

  if (pageState === 'loading') {
    return <div className="flex h-screen items-center justify-center bg-[#f0f1f4] text-sm font-medium text-ink-400">Loading preview…</div>;
  }
  if (pageState === 'not_public') {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 bg-[#f0f1f4] px-6 text-center">
        <AlertTriangle size={28} className="mb-1 text-amber-500" />
        <div className="text-sm font-bold text-ink-800">This event isn't public yet</div>
        <p className="max-w-xs text-xs text-ink-500">The organizer needs to publish it before the live screen can be shown.</p>
      </div>
    );
  }
  if (pageState === 'missing') {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 bg-[#f0f1f4] px-6 text-center">
        <AlertTriangle size={28} className="mb-1 text-amber-500" />
        <div className="text-sm font-bold text-ink-800">This category no longer exists</div>
      </div>
    );
  }
  if (pageState === 'error') {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 bg-[#f0f1f4] px-6 text-center">
        <AlertTriangle size={28} className="mb-1 text-amber-500" />
        <div className="text-sm font-bold text-ink-800">Couldn't reach the server, retrying…</div>
      </div>
    );
  }

  const courtCard = (c) => {
    const m = liveMatches.find((lm) => lm.court === c);
    return (
      <div
        key={c}
        className={`rounded-2xl px-3 py-2.5 transition-colors ${
          isWide ? '' : 'w-[9.5rem] shrink-0 snap-start'
        } ${m ? 'bg-emerald-50 ring-1 ring-emerald-200' : 'bg-ink-50/70 ring-1 ring-ink-100'}`}
      >
        <div className="flex items-center justify-between">
          <span className={`text-[10px] font-extrabold tracking-wide ${m ? 'text-emerald-700' : 'text-ink-400'}`}>COURT {c}</span>
          {m && <Radio size={10} className="animate-pulse text-emerald-500 motion-reduce:animate-none" />}
        </div>
        {m ? (
          <div className="mt-1">
            <div className="truncate text-[9px] font-bold uppercase tracking-wide text-emerald-600">
              {m.category_name}: {matchLevelLabel(m)}
              {m.tie_slot ? ` · ${slotLabel(m.tie_slot)}` : ''}
            </div>
            {hasLiveScore(m) ? (
              // Live point score from the umpire's phone (as fresh as the
              // snapshot, ~10-15 s).
              <div className="mt-0.5 text-[11px] font-bold leading-snug text-ink-900">
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate">{sideLabel(m, 'a')}</span>
                  <span className="text-base font-black tabular-nums text-emerald-700">{m.live_score.a}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate">{sideLabel(m, 'b')}</span>
                  <span className="text-base font-black tabular-nums text-emerald-700">{m.live_score.b}</span>
                </div>
              </div>
            ) : (
              <div className="mt-0.5 text-[11px] font-bold leading-snug text-ink-900">
                <div className="truncate">{sideLabel(m, 'a')}</div>
                <div className="text-[9px] font-semibold uppercase tracking-wide text-emerald-500">vs</div>
                <div className="truncate">{sideLabel(m, 'b')}</div>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-2 text-[11px] text-ink-300">No match</div>
        )}
      </div>
    );
  };

  // The partner screen takes over until matches exist, and always while a
  // reveal is playing (so the room sees it even mid-event).
  const partnerRevealPlaying =
    partnerPairs.length > 0 && Date.now() < new Date(partnerPairs[0].drawnAt).getTime() + revealDurationMs(partnerPairs.length);
  const showPartnerScreen = Boolean(category?.random_partner) && (partnerRevealPlaying || matches.length === 0);
  const cardClass = 'rounded-3xl border border-white/60 bg-white/95 shadow-[0_8px_30px_rgb(0,0,0,0.05)] lg:bg-white/80 lg:backdrop-blur-xl';

  return (
    // Big screen: h-screen (100vh), not h-dvh — dvh is a newer CSS unit that
    // some Smart TV / kiosk browsers don't support, and when it's ignored
    // this container gets no height at all, so it grows with content instead
    // of clamping to the screen — the whole point of the TV layout needing
    // zero scrolling on a display nobody can scroll. Smaller screens scroll
    // normally (see WIDE_QUERY).
    <div
      className={`flex min-h-screen w-full flex-col bg-gradient-to-br from-[#f5f5f7] to-[#e7e8ec] p-3 sm:p-5 lg:h-screen lg:overflow-hidden print:hidden ${
        isWide && isSingleElim ? 'lg:p-4' : 'lg:p-6'
      }`}
    >
      {/* Only reachable by the organizer (signed in as owner/staff) — a
          signed-out visitor on the same draft gets pageState 'not_public'
          above instead. Warns them the public can't see this yet. */}
      {event && !event.is_published && (
        <div className="mb-2 flex shrink-0 items-center gap-2 rounded-xl bg-amber-100 px-3.5 py-2 text-xs font-semibold text-amber-800">
          <AlertTriangle size={13} className="shrink-0" /> Draft — the public sees a blank screen until you publish this event.
        </div>
      )}
      {/* Top frame: event, time left, and the courts. Single Elimination on
          a wide/TV screen gets one compact merged bar instead of two
          stacked sections — the bracket tree needs that height far more
          than the event header does. */}
      {isWide && isSingleElim ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-3xl border border-white/60 bg-white/95 px-4 py-2.5 shadow-[0_8px_30px_rgb(0,0,0,0.06)] lg:bg-white/70 lg:backdrop-blur-xl">
          <div className="min-w-0 shrink-0">
            <div className="truncate font-display text-base 2xl:text-2xl font-extrabold tracking-tight text-ink-900">{event?.name}</div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-500 2xl:text-base">
              <span className="truncate">{category?.name}</span>
              {stale ? (
                <span className="flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">
                  <Radio size={9} className="animate-pulse" /> Reconnecting…
                </span>
              ) : (
                lastUpdated && (
                  <span className="shrink-0 text-[10px] font-medium text-ink-500 2xl:text-sm">
                    {courtsInPlay}/{numCourts} courts in play
                  </span>
                )
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-1.5">
            {courtNumbers.map((c) => (
              <CourtChip key={c} court={c} match={liveMatches.find((lm) => lm.court === c)} />
            ))}
          </div>
          {progress.totalMatches > 0 && (
            <div className="shrink-0 text-right leading-tight">
              <div className="flex items-center justify-end gap-1.5 text-sm font-extrabold text-ink-900 2xl:text-xl">
                <Timer size={15} className="text-brand-500" />
                {progress.remaining > 0 ? `~${formatDuration(progress.estimatedMinutes)}` : 'Done'}
              </div>
              <div className="text-[10px] font-semibold text-ink-500 2xl:text-sm">
                {progress.remaining > 0 ? `${progress.remaining} left` : 'All played'}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="shrink-0 rounded-3xl border border-white/60 bg-white/95 shadow-[0_8px_30px_rgb(0,0,0,0.06)] lg:bg-white/70 lg:backdrop-blur-xl">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-6 sm:py-4">
            <div className="min-w-0">
              <div className="truncate font-display text-base font-extrabold tracking-tight text-ink-900 sm:text-xl">{event?.name}</div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-500 sm:text-sm">
                <span className="truncate">{category?.name}</span>
                {stale ? (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-700">
                    <Radio size={9} className="animate-pulse" /> Reconnecting…
                  </span>
                ) : (
                  lastUpdated && (
                    <span className="shrink-0 text-[10px] font-medium text-ink-300">
                      Updated {lastUpdated.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                  )
                )}
              </div>
            </div>
            {progress.totalMatches > 0 && (
              <div className="shrink-0 text-right leading-tight">
                <div className="flex items-center justify-end gap-1.5 text-sm font-extrabold text-ink-900 sm:text-lg">
                  <Timer size={16} className="text-brand-500" />
                  {progress.remaining > 0 ? `~${formatDuration(progress.estimatedMinutes)}` : 'Done'}
                </div>
                <div className="text-[10px] font-semibold text-ink-400">
                  {progress.remaining > 0 ? `${progress.remaining} matches left` : 'All matches played'}
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-ink-100/70 py-3.5 sm:px-6">
            <div className="mb-2 flex items-center justify-between px-4 text-[10px] font-bold uppercase tracking-wide text-ink-400 sm:px-0">
              <span>Courts</span>
              <span>
                {courtsInPlay}/{numCourts} in play
              </span>
            </div>
            {isWide ? (
              <div className="grid grid-cols-4 gap-2">{visibleCourts.map(courtCard)}</div>
            ) : (
              // Swipeable strip; the side padding lets the first/last card
              // line up with the frame's edge while still scrolling edge to edge.
              <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto scroll-px-4 px-4 pb-1 [scrollbar-width:none] sm:scroll-px-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
                {visibleCourts.map(courtCard)}
              </div>
            )}
            {isWide && courtTotalPages > 1 && (
              <div className="mt-2 flex justify-center gap-1.5">
                {Array.from({ length: courtTotalPages }, (_, i) => (
                  <span key={i} className={`h-1.5 rounded-full transition-all duration-500 ${i === courtPageIndex ? 'w-4 bg-brand-500' : 'w-1.5 bg-ink-200'}`} />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showPartnerScreen ? (
        <div className={`mt-3 flex min-h-0 flex-1 flex-col overflow-hidden sm:mt-4 ${cardClass}`}>
          <div className="flex shrink-0 items-center justify-between border-b border-ink-100/70 px-4 py-3 sm:px-6">
            <span className="flex items-center gap-2 font-display text-base font-extrabold text-ink-900 sm:text-lg">
              <Shuffle size={18} className="text-brand-600" /> Partners · {category?.name}
            </span>
            <span className="text-xs font-semibold text-ink-400">
              {partnerPairs.length > 0 ? `${partnerPairs.length} pairs · brackets next` : 'Random partner'}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            {partnerPairs.length > 0 ? (
              <PartnerReveal pairs={partnerPairs} variant="tv" category={category} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 py-10 text-center">
                <Shuffle size={36} className="animate-pulse-soft text-brand-500" />
                <p className="font-display text-2xl font-extrabold text-ink-900 sm:text-4xl">Partner draw coming up</p>
                <p className="max-w-md text-sm text-ink-500 sm:text-base">
                  Everyone signed up alone. Partners will be revealed here, one pair at a time.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : isWide && isSingleElim ? (
        // Single Elimination, wide/TV only: the bracket tree is the only
        // thing that matters here, so it gets the entire remaining height
        // to itself — no standings/next-match/recent-winner/sponsor strip
        // competing with it (that secondary strip is deliberately not shown
        // for this format; the bottom sponsor ticker below is unaffected).
        <div className="mt-2 flex min-h-0 flex-1 flex-col">
          {podiums.length > 0 && (
            <div className={`mb-2 shrink-0 p-2 ${cardClass}`}>
              <PodiumBar podiums={podiums} />
            </div>
          )}
          {treesPage.map((tree) => (
            <div key={tree.key} className={`flex min-h-0 flex-1 flex-col overflow-hidden ${cardClass}`}>
              {/* Double Elimination names what's on show itself; the bracket
                  letter only matters when there are several. */}
              {(tree.kind !== 'double' || treeTotalPages > 1) && (
                <div className="flex shrink-0 items-center justify-between border-b border-ink-100/70 px-4 py-2">
                  <span className="font-display text-sm font-extrabold text-ink-900">{tree.title}</span>
                </div>
              )}
              <div className={`flex min-h-0 flex-1 justify-center ${tree.kind === 'double' ? 'items-stretch p-4' : 'items-center p-2 sm:p-3'}`}>
                <BracketTreeSlides tree={tree} fullNames={isWide} autoRotate={isWide} liveMatches={liveMatches} />
              </div>
            </div>
          ))}
          {treeTotalPages > 1 && (
            <div className="mt-2 flex shrink-0 justify-center gap-1.5">
              {Array.from({ length: treeTotalPages }, (_, i) => (
                <span key={i} className={`h-1.5 rounded-full transition-all duration-500 ${i === treePageIndex ? 'w-4 bg-brand-500' : 'w-1.5 bg-ink-200'}`} />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3 sm:mt-4 sm:gap-4 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-4">
        <div className="flex flex-col lg:col-span-3 lg:min-h-0">
          {podiums.length > 0 && (
            <div className={`mb-3 shrink-0 p-2 sm:mb-4 sm:p-2.5 ${cardClass}`}>
              <PodiumBar podiums={podiums} compact={!isWide} />
            </div>
          )}
          {standingsByBracket.length === 0 ? (
            <div className="rounded-3xl border border-white/60 bg-white/95 p-10 text-center text-sm text-ink-400 shadow-sm lg:bg-white/70 lg:backdrop-blur-xl">
              No brackets drawn yet for this category.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:min-h-0 lg:flex-1 lg:auto-rows-min lg:overflow-y-auto xl:grid-cols-2">
              {/* A knockout's W–L table ranks teams by record, not by how far
                  they got (a Lower bracket winner would sit above the runner-up),
                  so phones get the tree alone — as the TV already does. Before
                  Round 1 exists there's no tree yet, so the team list stays. */}
              {!(isKnockoutFormat(category?.format) && categoryTrees.length > 0) && bracketsPage.map(({ bracket, ranked }) => (
                <div key={bracket.id} className={`flex flex-col overflow-hidden lg:min-h-0 ${cardClass}`}>
                  <div className="flex shrink-0 items-center justify-between border-b border-ink-100/70 px-4 py-3 sm:px-5 sm:py-3.5">
                    <span className="font-display text-base font-extrabold text-ink-900">Bracket {bracket.letter}</span>
                    <span className="text-[11px] font-semibold text-ink-400">{ranked.length} teams</span>
                  </div>
                  {hasManualOrder(bracket) && (
                    <div className="shrink-0 border-b border-brand-100 bg-brand-50/60 px-4 py-1.5 text-[11px] leading-snug text-brand-800 sm:px-5">
                      <span className="font-bold">Order set by the organizer</span>
                      {bracket.manual_order_note && <span className="text-ink-600"> · {bracket.manual_order_note}</span>}
                    </div>
                  )}
                  <div className="lg:overflow-y-auto">
                    <table className="w-full table-fixed text-sm sm:table-auto">
                      <thead>
                        <tr className="text-[10px] font-bold uppercase tracking-wide text-ink-400">
                          <th className="w-12 py-2 pl-3 pr-1 text-center sm:w-auto sm:px-4">#</th>
                          <th className="px-2 py-2 text-left">Team</th>
                          {/* Phones: one compact record column instead of W and L. */}
                          <th className="w-14 px-1 py-2 text-center sm:hidden">W–L</th>
                          <th className="hidden px-2 py-2 text-center sm:table-cell">W</th>
                          <th className="hidden px-2 py-2 text-center sm:table-cell">L</th>
                          <th className="w-14 py-2 pl-1 pr-3 text-center sm:w-auto sm:px-4">Diff</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-ink-50">
                        {ranked.map((t) => (
                          <tr key={t.id} className={t.rank === 1 ? 'bg-amber-50/70' : ''}>
                            <td className="py-2.5 pl-3 pr-1 text-center sm:px-4">
                              <span
                                className={`inline-flex h-6 min-w-6 items-center justify-center gap-0.5 rounded-full px-1.5 text-xs font-extrabold ${
                                  t.rank === 1 ? 'bg-amber-400 text-amber-950' : 'bg-ink-100 text-ink-600'
                                }`}
                              >
                                {t.rank === 1 && <Crown size={11} />}
                                {t.rank ?? '—'}
                              </span>
                            </td>
                            <td className="px-2 py-2.5 font-semibold text-ink-800">
                              <div className="break-words leading-snug">{teamLabel(t)}</div>
                              {t.withdrawn_at && <div className="text-[10px] font-bold text-rose-600">Withdrawn</div>}
                              {t.club_name && <div className="truncate text-[10px] font-normal text-ink-400">{t.club_name}</div>}
                            </td>
                            <td className="px-1 py-2.5 text-center font-mono text-[13px] font-semibold tabular-nums text-ink-800 sm:hidden">
                              {t.wins}–{t.losses}
                            </td>
                            <td className="hidden px-2 py-2.5 text-center font-mono sm:table-cell">{t.wins}</td>
                            <td className="hidden px-2 py-2.5 text-center font-mono sm:table-cell">{t.losses}</td>
                            <td
                              className={`py-2.5 pl-1 pr-3 text-center font-mono font-bold tabular-nums sm:px-4 ${t.diff >= 0 ? 'text-brand-600' : 'text-rose-600'}`}
                            >
                              {t.diff >= 0 ? `+${t.diff}` : t.diff}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
              {treesPage.map((tree) => (
                <div key={tree.key} className={`flex flex-col overflow-hidden xl:col-span-2 ${cardClass}`}>
                  <div className="flex shrink-0 items-center justify-between border-b border-ink-100/70 px-4 py-3 sm:px-5 sm:py-3.5">
                    <span className="font-display text-base font-extrabold text-ink-900">{tree.title}</span>
                  </div>
                  <div className="p-3 sm:p-4">
                    <BracketTreeSlides tree={tree} fullNames={isWide} autoRotate={isWide} liveMatches={liveMatches} />
                  </div>
                </div>
              ))}
            </div>
          )}
          {standingsByBracket.length === 0 &&
            treesPage.map((tree) => (
              <div key={tree.key} className={`flex flex-col overflow-hidden ${cardClass}`}>
                <div className="flex shrink-0 items-center justify-between border-b border-ink-100/70 px-4 py-3 sm:px-5 sm:py-3.5">
                  <span className="font-display text-base font-extrabold text-ink-900">{tree.title}</span>
                </div>
                <div className="p-3 sm:p-4">
                  <BracketTreeSlides tree={tree} fullNames={isWide} autoRotate={isWide} liveMatches={liveMatches} />
                </div>
              </div>
            ))}
          {treeTotalPages > 1 && (
            <div className="mt-2 flex shrink-0 justify-center gap-1.5">
              {Array.from({ length: treeTotalPages }, (_, i) => (
                <span key={i} className={`h-1.5 rounded-full transition-all duration-500 ${i === treePageIndex ? 'w-4 bg-brand-500' : 'w-1.5 bg-ink-200'}`} />
              ))}
            </div>
          )}
          {isWide && bracketTotalPages > 1 && (
            <div className="mt-3 flex shrink-0 justify-center gap-1.5">
              {Array.from({ length: bracketTotalPages }, (_, i) => (
                <span key={i} className={`h-1.5 rounded-full transition-all duration-500 ${i === bracketPageIndex ? 'w-4 bg-brand-500' : 'w-1.5 bg-ink-200'}`} />
              ))}
            </div>
          )}
        </div>

        {/* Phones: Next Match and Recent Winner side by side ABOVE the
            standings (order-first), compact. Big screen: the right column. */}
        <div className="order-first grid grid-cols-2 gap-3 sm:gap-4 lg:order-none lg:flex lg:min-h-0 lg:flex-col lg:overflow-y-auto">
          <div className={`min-w-0 p-3.5 sm:p-5 lg:shrink-0 ${cardClass}`}>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-ink-800 sm:mb-3 sm:gap-2 sm:text-sm">
              <Clock size={14} className="shrink-0 text-brand-500" /> Next {isWide ? 'Matches' : 'Match'}
            </div>
            <AutoCarousel
              items={nextMatches}
              intervalMs={SLIDE_MS}
              emptyMessage="No upcoming matches"
              renderItem={(m) => (
                <div className="flex flex-col items-center gap-1 py-1 text-center sm:gap-1.5">
                  <span className="max-w-full truncate rounded-full bg-violet-50 px-2 py-0.5 text-[9px] font-bold text-violet-700 sm:px-2.5 sm:py-1 sm:text-[10px]">
                    {isWide ? `${category?.name}: ` : ''}
                    {matchLevelLabel(m)}
                    {m.tie_slot ? ` · ${slotLabel(m.tie_slot)}` : ''}
                  </span>
                  <div className="text-[13px] font-bold leading-snug text-ink-900 sm:text-sm">{sideLabel(m, 'a')}</div>
                  <div className="text-[10px] font-black uppercase tracking-widest text-brand-400">vs</div>
                  <div className="text-[13px] font-bold leading-snug text-ink-900 sm:text-sm">{sideLabel(m, 'b')}</div>
                </div>
              )}
            />
          </div>

          <div className={`min-w-0 p-3.5 sm:p-5 lg:shrink-0 ${cardClass}`}>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-ink-800 sm:mb-3 sm:gap-2 sm:text-sm">
              <Trophy size={14} className="shrink-0 text-amber-500" /> Recent {isWide ? 'Winners' : 'Winner'}
            </div>
            <AutoCarousel
              items={recentWinners}
              intervalMs={SLIDE_MS}
              emptyMessage="No results yet"
              renderItem={(m) => {
                const winnerIsA = m.winner_team_id === m.team_a_id;
                const winner = winnerIsA ? m.team_a : m.team_b;
                const loser = winnerIsA ? m.team_b : m.team_a;
                return (
                  <div className="flex flex-col items-center gap-1 py-1 text-center">
                    <span className="max-w-full truncate rounded-full bg-amber-50 px-2 py-0.5 text-[9px] font-bold text-amber-700 sm:px-2.5 sm:py-1 sm:text-[10px]">
                      {isWide ? `${category?.name}: ` : ''}
                      {matchLevelLabel(m)}
                    </span>
                    <Trophy size={18} className="hidden text-amber-400 sm:block" />
                    <div className="text-[13px] font-extrabold leading-snug text-ink-900 sm:text-sm">{teamLabel(winner)}</div>
                    <div className="font-mono text-sm font-bold tabular-nums text-brand-600">{m.tie_matches ? (winnerIsA ? `${m.wins_a}–${m.wins_b}` : `${m.wins_b}–${m.wins_a}`) : matchResultLabel(m)}</div>
                    <div className="text-[10px] leading-snug text-ink-400 sm:text-[11px]">def. {teamLabel(loser)}</div>
                  </div>
                );
              }}
            />
          </div>

          {featuredSponsors.length > 0 && (
            // Hidden on phones.
            <div className="col-span-2 hidden shrink-0 md:block">
              <SponsorBox sponsors={featuredSponsors} />
            </div>
          )}
        </div>
      </div>
      )}

      <div className="mt-3 hidden shrink-0 sm:mt-4 md:block">
        <SponsorMarquee sponsors={otherSponsors} />
      </div>
    </div>
  );
}
