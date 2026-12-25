import { compareMatchCode, liveElapsedSeconds } from './match.js';
import { usableCourts } from './courts.js';
import { bracketCourtMap, bracketSetOf, categoryCourts, courtPerBracket, poolLetters, setsEnabled } from './bracketSets.js';

// Estimated tournament timetable — a pure projection of the matches that
// already exist (no stored schedule, no I/O). Every poll re-runs it against
// the current rows, so a match starting/finishing/pausing or a court-count
// change shifts the estimates on the next recompute.
//
// Courts are shared across categories: live matches pin their court until
// they're expected to end, then the remaining queue (category order → set
// → round → bracket → match code) is assigned greedily to the earliest-free
// court among the category's courts (all of them unless it picked some).
// With one court per bracket, a pool's matches only ever use that pool's
// court (playoff matches still use any of the category's courts).
// A category playing its pools in sets (bracketSets.js) also never leaves a
// court idle waiting for resting players while one of its later matches is
// ready. Umpire capacity is not modelled.

const MIN = 60000;
const DEFAULT_MATCH_MINUTES = 18;
// A live match that has run past its expected length is assumed to need a
// few more minutes rather than ending this instant.
const OVERRUN_FLOOR_MINUTES = 5;
const MIN_SAMPLES = 3;
export const DELAYED_THRESHOLD_MINUTES = 5;

function nominalMinutes(category, event) {
  return category?.estimated_match_minutes || event?.match_duration_minutes || DEFAULT_MATCH_MINUTES;
}

// Average real duration of a category's finished matches once there are
// enough of them — makes estimates self-correct when play runs long/short.
function learnedMinutes(matches) {
  const samples = matches.filter((m) => m.status === 'completed' && m.duration_minutes > 0).map((m) => m.duration_minutes);
  if (samples.length < MIN_SAMPLES) return null;
  return samples.reduce((a, b) => a + b, 0) / samples.length;
}

function localDayStart(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function parseYmd(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

const clockMs = (time) => {
  const [hh, mm] = time.split(':').map(Number);
  return (hh * 60 + (mm || 0)) * MIN;
};

// The earliest a category can start. A category assigned to a tournament
// day: that day at its own start time, else the event's daily start time,
// else midnight. A category with its own start time but no day: that time
// on the event's current day (today, or the first day before it starts).
// Neither: no floor at all (null), the original single-day behavior.
function categoryFloorMs(category, event, nowMs) {
  const time = category?.start_time || event?.daily_start_time;
  if (category?.scheduled_date) {
    const day = parseYmd(category.scheduled_date);
    return time ? day + clockMs(time) : day;
  }
  if (!category?.start_time) return null;
  const first = event?.start_date ? parseYmd(event.start_date) : 0;
  return Math.max(localDayStart(nowMs), first) + clockMs(category.start_time);
}

// True once the event's last day is behind us. An event with no dates is
// never over.
export function eventIsOver(event, nowMs) {
  const last = event?.end_date || event?.start_date;
  return Boolean(last) && localDayStart(nowMs) > parseYmd(last);
}

// The planned first-match time for "today" (or the first event day when the
// event hasn't started yet). Null when no daily start time is set or the
// event's dates have passed.
export function plannedStartMs(event, nowMs) {
  const time = event?.daily_start_time;
  if (!time || eventIsOver(event, nowMs)) return null;
  const today = localDayStart(nowMs);
  const first = event.start_date ? parseYmd(event.start_date) : today;
  const day = Math.max(today, first);
  return day + clockMs(time);
}

function queueOrder(a, b) {
  return (
    a.categoryOrder - b.categoryOrder ||
    a.setIndex - b.setIndex ||
    a.roundNumber - b.roundNumber ||
    (a.bracketLetter || '').localeCompare(b.bracketLetter || '') ||
    compareMatchCode(a.matchCode, b.matchCode) ||
    (a.createdAt || '').localeCompare(b.createdAt || '')
  );
}

function recordRoundEnd(roundEnds, item, endMs) {
  const ends = roundEnds.get(item.categoryId) || new Map();
  ends.set(item.roundNumber, Math.max(ends.get(item.roundNumber) || 0, endMs));
  roundEnds.set(item.categoryId, ends);
}

// The earliest-free court among an item's courts.
function earliestCourt(courtFree, slots) {
  let slot = slots[0];
  for (const i of slots) if (courtFree[i] < courtFree[slot]) slot = i;
  return slot;
}

// When the item could start on `slot`: once the court, both teams and the
// category's floor allow it — and, for a projected knockout stage, once
// every earlier round of its category has finished (stage matches within a
// round run in parallel).
function readyAt(item, courtFreeAt, teamFree, roundEnds) {
  let start = courtFreeAt;
  if (item.teamAId) start = Math.max(start, teamFree.get(item.teamAId) || 0);
  if (item.teamBId) start = Math.max(start, teamFree.get(item.teamBId) || 0);
  if (item.dayFloorMs != null) start = Math.max(start, item.dayFloorMs);
  if (item.projected) {
    const ends = roundEnds.get(item.categoryId) || new Map();
    for (const [round, endMs] of ends) if (round < item.roundNumber) start = Math.max(start, endMs);
  }
  return start;
}

// A category playing in sets keeps its courts busy: if the next match in
// line would leave the court idle while its players rest, the first later
// real match of the same category that's ready to go takes the court
// instead — even one from the next set. A team never jumps ahead of its own
// earlier match. Returns that match's index in `queue`, or 0.
function rollingPick(queue, slot, courtFree, teamFree, roundEnds) {
  const head = queue[0];
  if (!head.rolling || head.projected) return 0;
  const free = courtFree[slot];
  if (readyAt(head, free, teamFree, roundEnds) <= free) return 0;
  const waiting = new Set([head.teamAId, head.teamBId]);
  for (let j = 1; j < queue.length; j++) {
    const item = queue[j];
    if (item.categoryId === head.categoryId) {
      const clear = !waiting.has(item.teamAId) && !waiting.has(item.teamBId);
      if (clear && !item.projected && item.courtSlots === head.courtSlots && readyAt(item, free, teamFree, roundEnds) <= free) return j;
    }
    waiting.add(item.teamAId);
    waiting.add(item.teamBId);
  }
  return 0;
}

// Greedy in-order assignment. `items` are already sorted; `courtFree` seeds
// each court's free-at time (mutated); `teamFree` maps team id → ms;
// `roundEnds` (categoryId → Map(round → latest end)) can be seeded with
// matches already on court. Returns Map(key → { startMs, endMs, court }).
function simulate(items, courtFree, teamFree, minutesFor, roundEnds = new Map()) {
  const placed = new Map();
  const queue = [...items];
  while (queue.length) {
    const slot = earliestCourt(courtFree, queue[0].courtSlots);
    const [item] = queue.splice(rollingPick(queue, slot, courtFree, teamFree, roundEnds), 1);
    const start = readyAt(item, courtFree[slot], teamFree, roundEnds);
    const end = start + minutesFor(item) * MIN;
    courtFree[slot] = end;
    if (item.teamAId) teamFree.set(item.teamAId, end);
    if (item.teamBId) teamFree.set(item.teamBId, end);
    recordRoundEnd(roundEnds, item, end);
    placed.set(item.key, { startMs: start, endMs: end, court: slot + 1 });
  }
  return placed;
}

// categories: rows from `categories`, each optionally carrying `ladder`
// (the result of categoryLadder(category), computed by the caller so this
// file stays free of Supabase imports).
// matches: every match in the event with `bracket_letter`, `category_id`,
// `team_a`/`team_b`.
export function buildTimetable({ event, categories, matches, now = Date.now() }) {
  const courtCount = Math.max(1, usableCourts(event));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const todayStart = localDayStart(now);

  const matchesByCategory = new Map();
  for (const m of matches) {
    if (m.status === 'canceled' || !categoryById.has(m.category_id)) continue;
    if (!matchesByCategory.has(m.category_id)) matchesByCategory.set(m.category_id, []);
    matchesByCategory.get(m.category_id).push(m);
  }

  const perMatch = new Map();
  const nominal = new Map();
  const dayFloorByCategory = new Map();
  const courtSlotsByCategory = new Map();
  for (const c of categories) {
    nominal.set(c.id, nominalMinutes(c, event));
    perMatch.set(c.id, learnedMinutes(matchesByCategory.get(c.id) || []) ?? nominal.get(c.id));
    dayFloorByCategory.set(c.id, categoryFloorMs(c, event, now));
    courtSlotsByCategory.set(
      c.id,
      categoryCourts(c, { ...event, num_courts: courtCount, entitlement_courts: null }).map((n) => n - 1)
    );
  }

  const items = [];
  for (const c of categories) {
    const catMatches = matchesByCategory.get(c.id) || [];
    const letters = poolLetters(catMatches);
    const courtEvent = { ...event, num_courts: courtCount, entitlement_courts: null };
    const shared = {
      courtSlots: courtSlotsByCategory.get(c.id),
      rolling: setsEnabled(c) || courtPerBracket(c),
    };
    // One court per bracket: each pool's matches on its own court. One
    // array per court, shared by every pool on it (rollingPick compares
    // courtSlots by identity to keep a court's queue together).
    const slotsByCourt = new Map();
    const bracketCourts = bracketCourtMap(c, courtEvent, letters);
    const slotsFor = (letter) => {
      const court = bracketCourts.get(letter);
      if (court == null) return shared.courtSlots;
      if (!slotsByCourt.has(court)) slotsByCourt.set(court, [court - 1]);
      return slotsByCourt.get(court);
    };
    let maxRound = 0;
    for (const m of catMatches) {
      maxRound = Math.max(maxRound, m.round_number || 0);
      items.push({
        key: m.id,
        id: m.id,
        projected: false,
        match: m,
        status: m.status,
        categoryId: c.id,
        categoryName: c.name,
        categoryOrder: c.order_index ?? 0,
        setIndex: bracketSetOf(c, m.bracket_letter, letters, courtEvent),
        roundNumber: m.round_number || 0,
        bracketLetter: m.bracket_letter,
        matchCode: m.match_code,
        playoffStage: m.playoff_stage || null,
        dayFloorMs: dayFloorByCategory.get(c.id),
        createdAt: m.created_at,
        teamAId: m.team_a_id,
        teamBId: m.team_b_id,
        teamA: m.team_a || null,
        teamB: m.team_b || null,
        ...shared,
        courtSlots: slotsFor(m.bracket_letter),
      });
    }
    // Knockout stages that haven't been generated yet are projected after
    // the category's real matches, so the tail of the day isn't invisible.
    // Not once the event is over, though: a stage nobody generated by then
    // is never going to be played, and would sit in the schedule forever.
    const ladder = c.ladder;
    if (catMatches.length > 0 && c.playoff_enabled && ladder?.valid && !eventIsOver(event, now)) {
      const present = new Set(catMatches.map((m) => m.playoff_stage).filter(Boolean));
      let round = maxRound;
      ladder.levels.forEach((level, levelIndex) => {
        if (present.has(level.kind)) return;
        round += 1;
        for (let n = 1; n <= level.matchCount; n++) {
          items.push({
            key: `proj-${c.id}-${level.kind}-${n}`,
            id: null,
            projected: true,
            match: null,
            status: 'scheduled',
            categoryId: c.id,
            categoryName: c.name,
            categoryOrder: c.order_index ?? 0,
            setIndex: bracketSetOf(c, 'PO', letters, courtEvent),
            roundNumber: round,
            bracketLetter: 'PO',
            matchCode: `${levelIndex}-${String(n).padStart(2, '0')}`,
            playoffStage: level.kind,
            stageIndex: n,
            stageMatchCount: level.matchCount,
            dayFloorMs: dayFloorByCategory.get(c.id),
            createdAt: '',
            teamAId: null,
            teamBId: null,
            teamA: null,
            teamB: null,
            ...shared,
          });
        }
      });
    }
  }
  items.sort(queueOrder);

  const finishedMs = (m) => new Date(m.finished_at || m.started_at || m.created_at).getTime();
  const completed = items.filter((i) => i.status === 'completed');
  const live = items.filter((i) => i.status === 'in_progress');
  const queued = items.filter((i) => i.status === 'scheduled');

  // ---- Baseline: what the day looked like at its planned pace ----------
  const planned = plannedStartMs(event, now);
  // Only today's play counts toward the baseline — a match left "in
  // progress" from an earlier day would otherwise drag the anchor back by
  // hours and report a huge phantom delay.
  const startedToday = (i) => i.match?.started_at && new Date(i.match.started_at).getTime() >= todayStart;
  const todaysItems = items.filter((i) => (i.status === 'completed' ? finishedMs(i.match) >= todayStart : !i.match?.started_at || startedToday(i)));
  const startedTimes = todaysItems.filter(startedToday).map((i) => new Date(i.match.started_at).getTime());
  // No event-wide start time: the earliest category start time set for today.
  const todaysFloors = categories
    .filter((c) => c.start_time)
    .map((c) => dayFloorByCategory.get(c.id))
    .filter((f) => f != null && localDayStart(f) === todayStart);
  const baseAnchor = planned ?? (todaysFloors.length ? Math.min(...todaysFloors) : startedTimes.length ? Math.min(...startedTimes) : null);
  const baseline = baseAnchor == null ? null : simulate(todaysItems, new Array(courtCount).fill(baseAnchor), new Map(), (i) => nominal.get(i.categoryId));

  // ---- Live estimate ------------------------------------------------------
  const anchor = planned != null ? Math.max(now, planned) : now;
  const courtFree = new Array(courtCount).fill(anchor);
  const teamFree = new Map();
  const liveRoundEnds = new Map();
  const rowsByKey = new Map();

  for (const i of live) {
    const m = i.match;
    const minutes = perMatch.get(i.categoryId);
    const remaining = minutes - liveElapsedSeconds(m, now) / 60;
    const floor = Math.min(OVERRUN_FLOOR_MINUTES, minutes);
    const endMs = now + Math.max(remaining, floor) * MIN;
    const slot = m.court >= 1 && m.court <= courtCount ? m.court - 1 : courtFree.indexOf(Math.min(...courtFree));
    courtFree[slot] = Math.max(courtFree[slot], endMs);
    if (i.teamAId) teamFree.set(i.teamAId, endMs);
    if (i.teamBId) teamFree.set(i.teamBId, endMs);
    recordRoundEnd(liveRoundEnds, i, endMs);
    const startMs = m.started_at ? new Date(m.started_at).getTime() : now - liveElapsedSeconds(m, now) * 1000;
    rowsByKey.set(i.key, {
      status: 'live',
      paused: !m.running_since,
      runningLong: remaining <= 0,
      court: m.court ?? null,
      courtEstimated: false,
      startMs,
      endMs,
    });
  }

  const placed = simulate(queued, courtFree, teamFree, (i) => perMatch.get(i.categoryId), liveRoundEnds);
  const nextForCourt = new Set();
  for (const i of queued) {
    const p = placed.get(i.key);
    // "Up next" means real teams should head to that court, so a stage with
    // no teams yet never takes the label — the next real match on the court does.
    if (!i.projected && !nextForCourt.has(p.court)) {
      nextForCourt.add(p.court);
      rowsByKey.set(i.key, { status: 'next', court: p.court, courtEstimated: true, startMs: p.startMs, endMs: p.endMs, isNext: true });
    } else {
      rowsByKey.set(i.key, { status: 'scheduled', court: p.court, courtEstimated: true, startMs: p.startMs, endMs: p.endMs });
    }
  }
  for (const i of completed) {
    const m = i.match;
    rowsByKey.set(i.key, {
      status: 'completed',
      court: m.court ?? null,
      courtEstimated: false,
      startMs: m.started_at ? new Date(m.started_at).getTime() : null,
      endMs: m.finished_at ? new Date(m.finished_at).getTime() : null,
    });
  }

  const rows = items.map((i) => {
    const r = rowsByKey.get(i.key);
    const base = baseline?.get(i.key);
    const delayMinutes = r.status !== 'completed' && base && r.startMs != null ? Math.round((r.startMs - base.startMs) / MIN) : null;
    return {
      key: i.key,
      id: i.id,
      projected: i.projected,
      categoryId: i.categoryId,
      categoryName: i.categoryName,
      bracketLetter: i.bracketLetter,
      matchCode: i.matchCode,
      round_number: i.roundNumber,
      playoff_stage: i.playoffStage,
      stageIndex: i.stageIndex ?? null,
      stageMatchCount: i.stageMatchCount ?? null,
      teamA: i.teamA,
      teamB: i.teamB,
      // Team Event: which of the meeting's three matches, and who played it.
      tieSlot: i.match?.tie_slot ?? null,
      lineupA: i.match?.lineup_a ?? null,
      lineupB: i.match?.lineup_b ?? null,
      scoreA: i.match?.score_a ?? null,
      scoreB: i.match?.score_b ?? null,
      winnerTeamId: i.match?.winner_team_id ?? null,
      resultType: i.match?.result_type ?? 'played',
      // Point score from the umpire's phone while it's being played.
      liveScore: i.match?.umpire_stage && typeof i.match?.live_score?.a === 'number' ? i.match.live_score : null,
      paused: false,
      runningLong: false,
      isNext: false,
      ...r,
      delayMinutes,
      delayed: delayMinutes != null && delayMinutes >= DELAYED_THRESHOLD_MINUTES,
    };
  });

  const upcoming = rows.filter((r) => r.status === 'next' || r.status === 'scheduled' || r.status === 'live');
  upcoming.sort((a, b) => a.startMs - b.startMs);
  const nextUp = upcoming.find((r) => r.status === 'next') || upcoming.find((r) => r.status === 'live');
  const courts = Array.from({ length: courtCount }, (_, idx) => ({
    court: idx + 1,
    live: rows.find((r) => r.status === 'live' && r.court === idx + 1) || null,
    next: rows.find((r) => r.status === 'next' && r.court === idx + 1) || null,
  }));
  const remainingRows = rows.filter((r) => r.status !== 'completed');

  return {
    rows,
    courts,
    summary: {
      anchorMs: anchor,
      hasPlannedStart: planned != null,
      plannedStartMs: planned,
      behindMinutes: nextUp?.delayMinutes ?? null,
      liveCount: live.length,
      remainingCount: remainingRows.length,
      completedCount: completed.length,
      estimatedFinishMs: remainingRows.length ? Math.max(...remainingRows.map((r) => r.endMs)) : null,
    },
  };
}
