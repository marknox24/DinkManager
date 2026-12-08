import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimetable, eventIsOver } from './timetable.js';

const MIN = 60000;
const NOW = new Date(2026, 9, 10, 9, 0, 0).getTime();
const event = { num_courts: 2, match_duration_minutes: 20, start_date: '2026-10-10', end_date: '2026-10-10', daily_start_time: null };
const cats = [
  { id: 'c1', name: 'Men A', order_index: 0 },
  { id: 'c2', name: 'Women A', order_index: 1 },
];
const team = (id) => ({ id, player1_name: id, player2_name: null });
let n = 0;
const match = (over) => {
  n += 1;
  return {
    id: `m${n}`,
    category_id: 'c1',
    bracket_letter: 'A',
    match_code: `A${n}`,
    round_number: 1,
    status: 'scheduled',
    team_a_id: `a${n}`,
    team_b_id: `b${n}`,
    team_a: team(`a${n}`),
    team_b: team(`b${n}`),
    created_at: `2026-10-01T00:00:${String(n).padStart(2, '0')}Z`,
    ...over,
  };
};
const run = (matches, over = {}) => buildTimetable({ event, categories: cats, matches, now: NOW, ...over });
const byId = (t, id) => t.rows.find((r) => r.id === id);

test('fills courts in order and shares them across categories', () => {
  n = 0;
  const ms = [match({}), match({}), match({}), match({ category_id: 'c2' })];
  const t = run(ms);
  assert.equal(byId(t, 'm1').startMs, NOW);
  assert.equal(byId(t, 'm2').startMs, NOW);
  assert.equal(byId(t, 'm3').startMs, NOW + 20 * MIN);
  assert.equal(byId(t, 'm4').startMs, NOW + 20 * MIN); // category 2 queues behind category 1
  assert.equal(byId(t, 'm1').status, 'next');
  assert.equal(byId(t, 'm2').status, 'next');
  assert.equal(byId(t, 'm3').status, 'scheduled');
});

test('a live match mid-play holds its court and shifts the queue', () => {
  n = 0;
  const live = match({ status: 'in_progress', court: 1, accumulated_seconds: 10 * 60, running_since: new Date(NOW).toISOString(), started_at: new Date(NOW - 10 * MIN).toISOString() });
  const t = run([live, match({}), match({})]);
  assert.equal(byId(t, 'm1').status, 'live');
  assert.equal(byId(t, 'm1').endMs, NOW + 10 * MIN);
  assert.equal(byId(t, 'm2').startMs, NOW); // court 2 is free
  assert.equal(byId(t, 'm3').startMs, NOW + 10 * MIN); // court 1 frees in 10 min
});

test('an overrunning live match gets the floor, not zero', () => {
  n = 0;
  const live = match({ status: 'in_progress', court: 1, accumulated_seconds: 40 * 60, running_since: new Date(NOW).toISOString() });
  const t = run([live]);
  assert.equal(byId(t, 'm1').runningLong, true);
  assert.equal(byId(t, 'm1').endMs, NOW + 5 * MIN);
});

test('a paused match still occupies its court', () => {
  n = 0;
  const live = match({ status: 'in_progress', court: 1, accumulated_seconds: 5 * 60, running_since: null });
  const t = run([live, match({}), match({}), match({})]);
  assert.equal(byId(t, 'm1').paused, true);
  assert.equal(byId(t, 'm3').startMs, NOW + 15 * MIN);
  assert.equal(byId(t, 'm4').startMs, NOW + 20 * MIN);
});

test('a team cannot start before its previous match ends', () => {
  n = 0;
  const a = match({ team_a_id: 'x', team_b_id: 'y' });
  const b = match({ team_a_id: 'x', team_b_id: 'z' });
  const t = run([a, b]);
  assert.equal(byId(t, 'm2').startMs, NOW + 20 * MIN);
});

test('finished matches with real durations make estimates shorter', () => {
  n = 0;
  const done = [1, 2, 3].map(() => match({ status: 'completed', duration_minutes: 10, finished_at: new Date(NOW - MIN).toISOString() }));
  const t = run([...done, match({}), match({}), match({})]);
  assert.equal(byId(t, 'm6').startMs, NOW + 10 * MIN);
});

test('unplayed knockout stages are projected after pool play', () => {
  n = 0;
  const playoffCats = [{ id: 'c1', name: 'Men A', order_index: 0, playoff_enabled: true, ladder: { valid: true, levels: [{ kind: 'semifinal', matchCount: 2 }, { kind: 'final', matchCount: 1 }] } }];
  const t = buildTimetable({ event, categories: playoffCats, matches: [match({}), match({})], now: NOW });
  const projected = t.rows.filter((r) => r.projected);
  assert.equal(projected.length, 3);
  assert.equal(projected[0].playoff_stage, 'semifinal');
  assert.equal(projected[0].startMs, NOW + 20 * MIN); // waits for pool matches
  assert.equal(projected[2].playoff_stage, 'final');
  assert.equal(projected[2].startMs, NOW + 40 * MIN);
});

test('planned start time anchors a not-yet-started day', () => {
  n = 0;
  const t = run([match({})], { event: { ...event, daily_start_time: '10:30:00' } });
  assert.equal(byId(t, 'm1').startMs, new Date(2026, 9, 10, 10, 30).getTime());
  assert.equal(t.summary.behindMinutes, 0);
});

test('without a planned start, estimates anchor to now and no delay is shown', () => {
  n = 0;
  const t = run([match({})]);
  assert.equal(byId(t, 'm1').startMs, NOW);
  assert.equal(t.summary.behindMinutes, null);
});

test('running late past the planned start reports a delay', () => {
  n = 0;
  const t = run([match({}), match({}), match({})], { event: { ...event, daily_start_time: '08:30:00' } });
  assert.equal(byId(t, 'm1').delayMinutes, 30);
  assert.equal(byId(t, 'm1').delayed, true);
  assert.equal(t.summary.behindMinutes, 30);
});

test('canceled matches are ignored', () => {
  n = 0;
  const t = run([match({ status: 'canceled' }), match({})]);
  assert.equal(t.rows.length, 1);
});

test('a match left in progress from an earlier day does not create a phantom delay', () => {
  n = 0;
  const stale = match({ status: 'in_progress', court: 1, accumulated_seconds: 60, running_since: null, started_at: new Date(NOW - 20 * 60 * MIN).toISOString() });
  const t = run([stale, match({}), match({})]);
  assert.equal(t.summary.behindMinutes, null);
});

const semisAndFinal = { valid: true, levels: [{ kind: 'semifinal', matchCount: 2 }, { kind: 'final', matchCount: 1 }] };
const playoffCat = { id: 'c1', name: 'Men A', order_index: 0, playoff_enabled: true, ladder: semisAndFinal };

test('a projected stage is never "up next" — only a match with real teams is', () => {
  n = 0;
  const t = buildTimetable({ event: { ...event, num_courts: 4 }, categories: [playoffCat], matches: [match({})], now: NOW });
  assert.equal(t.rows.filter((r) => r.status === 'next').length, 1);
  assert.ok(t.rows.filter((r) => r.projected).every((r) => r.status === 'scheduled' && !r.isNext));
  assert.ok(t.courts.every((c) => !c.next?.projected));
});

test('with only projected stages left, nothing is up next and the delay reads as unknown', () => {
  n = 0;
  const done = match({ status: 'completed', started_at: new Date(NOW - 20 * MIN).toISOString(), finished_at: new Date(NOW - MIN).toISOString() });
  const t = buildTimetable({ event, categories: [playoffCat], matches: [done], now: NOW });
  assert.equal(t.rows.filter((r) => r.status === 'next').length, 0);
  assert.equal(t.summary.behindMinutes, null);
  assert.equal(t.summary.remainingCount, 3);
});

test('a real match behind a projected stage on the same court still gets "up next"', () => {
  n = 0;
  const categories = [playoffCat, cats[1]];
  const matches = [match({ status: 'completed', finished_at: new Date(NOW - MIN).toISOString() }), match({ category_id: 'c2', bracket_letter: 'B' })];
  const t = buildTimetable({ event: { ...event, num_courts: 1 }, categories, matches, now: NOW });
  assert.equal(byId(t, matches[1].id).status, 'next');
  assert.equal(t.courts[0].next.id, matches[1].id);
});

test('a projected stage waits for a live match of an earlier round to finish', () => {
  n = 0;
  const liveMatch = match({ status: 'in_progress', court: 1, started_at: new Date(NOW - 5 * MIN).toISOString(), running_since: new Date(NOW - 5 * MIN).toISOString() });
  const t = buildTimetable({ event: { ...event, num_courts: 3 }, categories: [playoffCat], matches: [liveMatch], now: NOW });
  const liveEnd = byId(t, liveMatch.id).endMs;
  assert.ok(liveEnd > NOW);
  const semi = t.rows.find((r) => r.projected && r.playoff_stage === 'semifinal');
  assert.equal(semi.startMs, liveEnd); // not "Starting now" on the free court alongside it
});

test('stages nobody generated are not projected once the event is over', () => {
  n = 0;
  const pastEvent = { ...event, start_date: '2026-10-08', end_date: '2026-10-09' };
  const done = match({ status: 'completed', finished_at: '2026-10-09T10:00:00Z' });
  const t = buildTimetable({ event: pastEvent, categories: [playoffCat], matches: [done], now: NOW });
  assert.equal(t.rows.filter((r) => r.projected).length, 0);
  assert.equal(t.summary.remainingCount, 0);
});

test('stages are still projected on the event\'s last day', () => {
  n = 0;
  const t = buildTimetable({ event, categories: [playoffCat], matches: [match({})], now: NOW });
  assert.equal(t.rows.filter((r) => r.projected).length, 3);
});

test('eventIsOver only flips after the last day, and never without dates', () => {
  assert.equal(eventIsOver({ start_date: '2026-10-09', end_date: '2026-10-10' }, NOW), false);
  assert.equal(eventIsOver({ start_date: '2026-10-08', end_date: '2026-10-09' }, NOW), true);
  assert.equal(eventIsOver({ start_date: '2026-10-09', end_date: null }, NOW), true);
  assert.equal(eventIsOver({ start_date: '2026-10-11', end_date: null }, NOW), false);
  assert.equal(eventIsOver({}, NOW), false);
  assert.equal(eventIsOver(null, NOW), false);
});

// A category assigned to a specific tournament day (categories.scheduled_date)
// can't be scheduled before that day begins, even if courts are idle earlier.
const multiDayEvent = { num_courts: 2, match_duration_minutes: 20, start_date: '2026-10-10', end_date: '2026-10-11', daily_start_time: null };
const day2CatMatch = (over) => match({ category_id: 'c2', bracket_letter: 'B', match_code: `B${n}`, team_a_id: `x${n}`, team_b_id: `y${n}`, team_a: team(`x${n}`), team_b: team(`y${n}`), ...over });

test('a category assigned to day 2 does not start on day 1, even with free courts', () => {
  n = 0;
  const day2Cats = [cats[0], { ...cats[1], scheduled_date: '2026-10-11' }];
  const t = buildTimetable({ event: multiDayEvent, categories: day2Cats, matches: [day2CatMatch({})], now: NOW });
  const row = t.rows[0];
  assert.equal(row.startMs, new Date(2026, 9, 11).getTime());
});

test('a category assigned to day 1 is unaffected by another category\'s day 2 assignment', () => {
  n = 0;
  const day2Cats = [cats[0], { ...cats[1], scheduled_date: '2026-10-11' }];
  const t = buildTimetable({ event: multiDayEvent, categories: day2Cats, matches: [match({}), day2CatMatch({})], now: NOW });
  const day1Row = t.rows.find((r) => r.categoryId === 'c1');
  assert.equal(day1Row.startMs, NOW); // not pushed out by the day-2 item queued after it
});

test('a day floor respects the daily start time, not just midnight', () => {
  n = 0;
  const withStartTime = { ...multiDayEvent, daily_start_time: '09:30:00' };
  const day2Cats = [{ ...cats[1], scheduled_date: '2026-10-11' }];
  const t = buildTimetable({ event: withStartTime, categories: day2Cats, matches: [day2CatMatch({})], now: NOW });
  assert.equal(t.rows[0].startMs, new Date(2026, 9, 11, 9, 30).getTime());
});

test('a category with no day assignment schedules continuously like before', () => {
  n = 0;
  const day2Cats = [cats[0], { ...cats[1], scheduled_date: null }];
  const singleCourtEvent = { ...multiDayEvent, num_courts: 1 };
  const t = buildTimetable({ event: singleCourtEvent, categories: day2Cats, matches: [match({}), day2CatMatch({})], now: NOW });
  const unassignedRow = t.rows.find((r) => r.categoryId === 'c2');
  assert.equal(unassignedRow.startMs, NOW + 20 * MIN); // queues right behind c1 on the one shared court, no day gap
});

// ---- Play order: sets, courts per category, start time per category ------
import { planRoundRobin } from './scheduling.js';

// 8 pools of 4 teams, round robin, as the Match List would generate it.
function eightPools(categoryId) {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const brackets = letters.map((letter) => ({ id: `${categoryId}-${letter}`, letter }));
  const teams = Object.fromEntries(brackets.map((b) => [b.id, [1, 2, 3, 4].map((i) => `${b.id}-t${i}`)]));
  return planRoundRobin(brackets, teams, false).map((r, i) => ({
    id: `${categoryId}-m${i}`,
    category_id: categoryId,
    bracket_letter: r.match_code.replace(/\d+$/, ''),
    match_code: r.match_code,
    round_number: r.round_number,
    status: 'scheduled',
    team_a_id: r.team_a_id,
    team_b_id: r.team_b_id,
    created_at: '2026-10-01T00:00:00Z',
  }));
}
const DAY_8AM = new Date(2026, 9, 10, 8, 0, 0).getTime();
const EARLY = new Date(2026, 9, 10, 6, 0, 0).getTime();

test('brackets in sets: A–C play first on the 3 courts, then D–F, then G–H, with no idle court', () => {
  const cat = { id: 's1', name: 'Sets', order_index: 0, brackets_at_once: 3, court_numbers: [1, 2, 3], start_time: '08:00' };
  const ms = eightPools('s1');
  const t = buildTimetable({ event: { ...event, num_courts: 6 }, categories: [cat], matches: ms, now: EARLY });
  const rows = t.rows.filter((r) => !r.projected);
  const of = (letters) => rows.filter((r) => letters.includes(r.bracketLetter));
  const first = (list) => Math.min(...list.map((r) => r.startMs));
  const last = (list) => Math.max(...list.map((r) => r.endMs));

  assert.equal(first(rows), DAY_8AM);
  assert.ok(rows.every((r) => [1, 2, 3].includes(r.court)), 'only courts 1–3');
  // Set 1 finishes before Set 3 starts; Set 2 starts once Set 1 is winding down.
  assert.ok(last(of(['A', 'B', 'C'])) <= first(of(['G', 'H'])));
  assert.ok(first(of(['D', 'E', 'F'])) >= first(of(['A', 'B', 'C'])) + 40 * MIN);
  // Rolling: each court is busy from 8:00 to its last match with no gaps.
  for (const court of [1, 2, 3]) {
    const onCourt = rows.filter((r) => r.court === court).sort((a, b) => a.startMs - b.startMs);
    assert.equal(onCourt[0].startMs, DAY_8AM);
    onCourt.forEach((r, i) => i > 0 && assert.equal(r.startMs, onCourt[i - 1].endMs, `court ${court} gap before ${r.matchCode}`));
  }
  // 48 matches on 3 courts at 20 minutes = 16 slots.
  assert.equal(last(rows), DAY_8AM + 16 * 20 * MIN);
});

test('without sets the pools stay interleaved round by round (unchanged)', () => {
  const cat = { id: 's1', name: 'Sets', order_index: 0, court_numbers: [1, 2, 3] };
  const t = buildTimetable({ event: { ...event, num_courts: 3 }, categories: [cat], matches: eightPools('s1'), now: DAY_8AM });
  const firstSix = [...t.rows].sort((a, b) => a.startMs - b.startMs || a.court - b.court).slice(0, 6);
  assert.deepEqual(
    firstSix.map((r) => r.matchCode),
    ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']
  );
  const h1 = t.rows.find((r) => r.matchCode === 'H1');
  assert.equal(h1.startMs, DAY_8AM + 80 * MIN); // 15th of the 16 round-1 matches: every pool plays round 1 first
});

test('categories on their own courts run side by side', () => {
  const men = { id: 'men', name: 'Men', order_index: 0, court_numbers: [1, 2, 3], brackets_at_once: 3 };
  const women = { id: 'women', name: 'Women', order_index: 1, court_numbers: [4, 5, 6] };
  const t = buildTimetable({ event: { ...event, num_courts: 6 }, categories: [men, women], matches: [...eightPools('men'), ...eightPools('women')], now: DAY_8AM });
  const menRows = t.rows.filter((r) => r.categoryId === 'men' && !r.projected);
  const womenRows = t.rows.filter((r) => r.categoryId === 'women' && !r.projected);
  assert.ok(menRows.every((r) => r.court <= 3));
  assert.ok(womenRows.every((r) => r.court >= 4));
  assert.equal(Math.min(...womenRows.map((r) => r.startMs)), DAY_8AM);
  assert.equal(t.courts.filter((c) => c.next).length, 6);
});

test("a category's own start time holds its first match", () => {
  const cat = { ...cats[0], start_time: '13:00:00' };
  n = 0;
  const t = buildTimetable({ event, categories: [cat, cats[1]], matches: [match({}), match({ category_id: 'c2' })], now: DAY_8AM });
  assert.equal(byId(t, 'm1').startMs, new Date(2026, 9, 10, 13, 0, 0).getTime());
  assert.equal(byId(t, 'm2').startMs, DAY_8AM);
  // The baseline anchors to it too: no phantom delay.
  assert.equal(byId(t, 'm1').delayMinutes, 0);
});

test('one court per bracket: each bracket plays only on its court, the next bracket follows', () => {
  n = 0;
  const cat = [{ id: 'c1', name: 'Men A', order_index: 0, bracket_courts: {} }];
  const ev = { ...event, num_courts: 2 };
  // Brackets A, B, C on 2 courts: A→1, B→2, C→1 (after A).
  const ms = [
    match({ bracket_letter: 'A', match_code: 'A1' }),
    match({ bracket_letter: 'B', match_code: 'B1' }),
    match({ bracket_letter: 'C', match_code: 'C1' }),
    match({ bracket_letter: 'A', match_code: 'A2', round_number: 2 }),
    match({ bracket_letter: 'B', match_code: 'B2', round_number: 2 }),
  ];
  const t = buildTimetable({ event: ev, categories: cat, matches: ms, now: NOW });
  const row = (code) => t.rows.find((r) => r.matchCode === code);
  assert.equal(row('A1').court, 1);
  assert.equal(row('A2').court, 1);
  assert.equal(row('B1').court, 2);
  assert.equal(row('B2').court, 2);
  assert.equal(row('C1').court, 1);
  assert.ok(row('C1').startMs >= row('A2').endMs, 'C starts on Court 1 only after A is done');
});
