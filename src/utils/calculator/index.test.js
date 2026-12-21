import test from 'node:test';
import assert from 'node:assert/strict';
import { runCalculator, createEmptyBracket, validateBracket, DEFAULT_SETTINGS } from './index.js';
import { roundRobinShape, singleEliminationShape, groupKnockoutShape, multiPoolRoundRobinShape, doubleEliminationShape } from './bracketMath.js';

const settings = (overrides = {}) => ({ ...DEFAULT_SETTINGS, date: '2026-06-01', courtCount: 6, ...overrides });

const bracketA = () => ({ id: 'A', name: 'Beginner RR', format: 'Round Robin', teamCount: 6, doubleRoundRobin: false, thirdPlace: false, matchDurationMinutes: null });
const bracketB = () => ({ id: 'B', name: 'Advanced Single Elim', format: 'Single Elimination', teamCount: 10, thirdPlace: true, matchDurationMinutes: null });
const bracketC = () => ({ id: 'C', name: 'Mixed Groups', format: 'Round Robin + Playoffs', groupSizes: [4, 4, 4, 4], advancePerGroup: 2, thirdPlace: false, matchDurationMinutes: null });

test('three concurrent brackets: grand total equals the sum of each bracket\'s independently-verified total — no double counting across brackets', () => {
  const result = runCalculator({ brackets: [bracketA(), bracketB(), bracketC()], settings: settings() });
  const expectedA = roundRobinShape(6).totalMatches;
  const expectedB = singleEliminationShape(10, { thirdPlace: true }).totalMatches;
  const expectedC = groupKnockoutShape({ groupSizes: [4, 4, 4, 4], advancePerGroup: 2, thirdPlace: false }).totalMatches;
  assert.equal(expectedA, 15);
  assert.equal(expectedB, 10);
  assert.equal(expectedC, 31);
  assert.equal(result.summary.totalMatches, expectedA + expectedB + expectedC);
});

test('total teams sums every bracket, including group-stage brackets by their actual group sizes', () => {
  const result = runCalculator({ brackets: [bracketA(), bracketB(), bracketC()], settings: settings() });
  assert.equal(result.summary.totalTeams, 6 + 10 + 16);
});

test('no bracket-level validation warnings for a fully valid 3-bracket configuration', () => {
  const result = runCalculator({ brackets: [bracketA(), bracketB(), bracketC()], settings: settings() });
  assert.deepEqual(
    result.warnings.filter((w) => w.type === 'bracket_invalid'),
    []
  );
});

test('a single invalid bracket is excluded with a clear warning, without breaking the other brackets\' schedule', () => {
  const broken = { id: 'X', name: 'Broken', format: 'Round Robin', teamCount: 0 };
  const result = runCalculator({ brackets: [bracketA(), broken], settings: settings() });
  const expectedA = roundRobinShape(6).totalMatches;
  assert.equal(result.summary.totalMatches, expectedA);
  assert.equal(result.warnings.filter((w) => w.type === 'bracket_invalid').length, 1);
});

test('an empty bracket list produces a clean, feasible, zero-match result instead of throwing', () => {
  const result = runCalculator({ brackets: [], settings: settings() });
  assert.equal(result.summary.totalMatches, 0);
  assert.equal(result.summary.feasible, true);
});

test('a positive delay buffer widens the projected finish into a range; zero collapses it to a single point', () => {
  const withBuffer = runCalculator({ brackets: [bracketA()], settings: settings({ delayBufferMinutes: 30 }) });
  const withoutBuffer = runCalculator({ brackets: [bracketA()], settings: settings({ delayBufferMinutes: 0 }) });
  const [lo, hi] = withBuffer.summary.projectedFinishRange;
  assert.equal(hi - lo, 30 * 60000);
  assert.equal(withoutBuffer.summary.projectedFinishRange[0], withoutBuffer.summary.projectedFinishRange[1]);
});

test('createEmptyBracket returns a valid, uniquely-identified default bracket every call', () => {
  const b1 = createEmptyBracket();
  const b2 = createEmptyBracket();
  assert.notEqual(b1.id, b2.id);
  assert.equal(validateBracket(b1).valid, true);
});

test('validateBracket flags a blank name', () => {
  const { valid, errors } = validateBracket({ ...createEmptyBracket(), name: '  ' });
  assert.equal(valid, false);
  assert.ok(errors.name);
});

test('validateBracket flags a group-stage bracket with no groups configured', () => {
  const { valid, errors } = validateBracket({ ...createEmptyBracket(), format: 'Round Robin + Playoffs', groupSizes: [] });
  assert.equal(valid, false);
  assert.ok(errors.groupSizes);
});

test('a split round robin (Novice Men: 20 teams as 4 brackets of 5) totals teams and matches with no knockout', () => {
  const novice = {
    id: 'N',
    name: 'Novice Men',
    format: 'Round Robin',
    splitIntoBrackets: true,
    groupSizes: [5, 5, 5, 5],
    doubleRoundRobin: false,
    thirdPlace: false,
    matchDurationMinutes: null,
  };
  const result = runCalculator({ brackets: [novice], settings: settings() });
  const expected = multiPoolRoundRobinShape({ groupSizes: [5, 5, 5, 5] });
  assert.equal(result.summary.totalTeams, 20);
  assert.equal(result.summary.totalMatches, expected.totalMatches); // 40
  assert.deepEqual(
    result.warnings.filter((w) => w.type === 'bracket_invalid'),
    []
  );
});

test('a split round robin alongside other formats sums independently — no double counting across brackets', () => {
  const novice = { id: 'N', name: 'Novice Men', format: 'Round Robin', splitIntoBrackets: true, groupSizes: [5, 5, 5, 5], doubleRoundRobin: false, thirdPlace: false, matchDurationMinutes: null };
  const result = runCalculator({ brackets: [bracketA(), novice], settings: settings() });
  const expectedA = roundRobinShape(6).totalMatches;
  const expectedN = multiPoolRoundRobinShape({ groupSizes: [5, 5, 5, 5] }).totalMatches;
  assert.equal(result.summary.totalMatches, expectedA + expectedN);
  assert.equal(result.summary.totalTeams, 6 + 20);
});

test('validateBracket flags a split round robin with no brackets configured, same rule as the group-stage format', () => {
  const { valid, errors } = validateBracket({ ...createEmptyBracket(), format: 'Round Robin', splitIntoBrackets: true, groupSizes: [] });
  assert.equal(valid, false);
  assert.ok(errors.groupSizes);
});

test('validateBracket does not require advancePerGroup for a split round robin (there is no knockout)', () => {
  const { valid, errors } = validateBracket({
    ...createEmptyBracket(),
    format: 'Round Robin',
    splitIntoBrackets: true,
    groupSizes: [5, 5],
    advancePerGroup: null,
  });
  assert.equal(valid, true);
  assert.equal(errors.advancePerGroup, undefined);
});

test('each category gets its own start, finish and duration on the shared courts', () => {
  const result = runCalculator({ brackets: [bracketA(), bracketB(), bracketC()], settings: settings() });
  const timings = result.brackets.map((b) => b.timing);
  assert.ok(timings.every(Boolean));
  for (const t of timings) {
    assert.ok(t.startMs >= result.summary.startAtMs);
    assert.ok(t.finishMs > t.startMs);
    assert.equal(t.durationMinutes, Math.round((t.finishMs - t.startMs) / 60000));
  }
  // The latest category finish is the tournament finish.
  assert.equal(Math.max(...timings.map((t) => t.finishMs)), result.summary.finishMs);
  // Byes (10-team single elimination has some) aren't counted as matches.
  assert.equal(result.brackets[1].timing.matchCount, result.brackets[1].items.filter((it) => !it.isBye).length);
});

test('a category with no real matches has no timing', () => {
  const broken = { id: 'X', name: 'Broken', format: 'Round Robin', teamCount: 0 };
  const result = runCalculator({ brackets: [bracketA(), broken], settings: settings() });
  assert.ok(result.brackets[0].timing);
  assert.equal(result.brackets[1].timing, null);
});

test('one after another: each category starts once the one before it has finished', () => {
  const result = runCalculator({ brackets: [bracketA(), bracketB(), bracketC()], settings: settings({ categoryOrder: 'sequential' }) });
  const t = result.brackets.map((b) => b.timing);
  assert.equal(t[0].startMs, result.summary.startAtMs);
  assert.ok(t[1].startMs >= t[0].finishMs);
  assert.ok(t[2].startMs >= t[1].finishMs);
  assert.equal(t[2].finishMs, result.summary.finishMs);
});

test('all at the same time: categories overlap on the shared courts', () => {
  const result = runCalculator({ brackets: [bracketA(), bracketB(), bracketC()], settings: settings({ categoryOrder: 'parallel' }) });
  const t = result.brackets.map((b) => b.timing);
  assert.ok(t[1].startMs < t[0].finishMs);
});

test('double elimination in a full schedule: counts, teams, and no match starts before the ones it depends on end', () => {
  const de = { id: 'D', name: 'Open DE', format: 'Double Elimination', teamCount: 10, grandFinalReset: true, matchDurationMinutes: null };
  const result = runCalculator({ brackets: [bracketA(), de], settings: settings() });
  assert.equal(result.summary.totalMatches, roundRobinShape(6).totalMatches + doubleEliminationShape(10, { reset: true }).totalMatches);
  assert.equal(result.summary.totalTeams, 6 + 10);
  assert.deepEqual(result.warnings.filter((w) => w.type === 'bracket_invalid'), []);
  const items = result.items.filter((it) => it.bracketId === 'D');
  const byNumber = new Map(items.map((it) => [it.matchNumber, it]));
  const placed = (it) => result.schedule.placedByKey.get(it.key);
  for (const it of items) {
    for (const l of [it.teamALabel, it.teamBLabel]) {
      const m = /Match (\d+)$/.exec(l);
      if (m) assert.ok(placed(byNumber.get(Number(m[1]))).endMs <= placed(it).startMs, `${it.matchLabel} waits for ${l}`);
    }
  }
  assert.ok(result.brackets.find((b) => b.bracketId === 'D').timing.matchCount === 19);
});

test('validateBracket treats Double Elimination like the other knockout formats', () => {
  assert.equal(validateBracket({ ...createEmptyBracket({ format: 'Double Elimination' }), teamCount: 8 }).valid, true);
  assert.equal(validateBracket({ ...createEmptyBracket({ format: 'Double Elimination' }), teamCount: 1 }).valid, false);
});
