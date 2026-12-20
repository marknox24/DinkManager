import test from 'node:test';
import assert from 'node:assert/strict';
import { rankTeams, rankWithWithdrawn, isTiedAtCut, USA_TIE_BREAKERS, WIN_OVER_OTHER_TIE_BREAKERS, cleanTieBreakers, presetFor } from './standings.js';

const team = (name, wins, losses, points_for, points_against) => ({ name, wins, losses, points_for, points_against });

test('fewer losses ranks above more losses when wins are equal, even with a worse diff', () => {
  // The reported bug: 2W-1L with +23 diff must not outrank 2W-0L.
  const ranked = rankTeams([team('2W-1L +23', 2, 1, 50, 27), team('2W-0L +5', 2, 0, 25, 20)]);
  assert.equal(ranked[0].name, '2W-0L +5');
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[1].name, '2W-1L +23');
  assert.equal(ranked[1].rank, 2);
});

test('wins still outrank losses and diff', () => {
  const ranked = rankTeams([team('2W-0L', 2, 0, 40, 10), team('3W-1L', 3, 1, 30, 29)]);
  assert.equal(ranked[0].name, '3W-1L');
});

test('diff only breaks the tie once wins and losses both match', () => {
  const ranked = rankTeams([team('A', 2, 1, 30, 20), team('B', 2, 1, 40, 25)]);
  assert.equal(ranked[0].name, 'B'); // same wins/losses, B has the bigger diff
});

test('points_for is the final tiebreak when wins, losses, and diff all match', () => {
  const ranked = rankTeams([team('A', 2, 0, 30, 20), team('B', 2, 0, 35, 25)]); // both +10 diff
  assert.equal(ranked[0].name, 'B');
});

test('isTiedAtCut requires matching losses, not just wins/diff/points_for', () => {
  // Same wins, diff, and points_for, but different losses — not a real tie.
  const ranked = rankTeams([team('A', 2, 0, 30, 10), team('B', 2, 1, 30, 10)]);
  assert.equal(isTiedAtCut(ranked, 1), false);
});

test('isTiedAtCut is true for a genuine tie on every field', () => {
  const ranked = rankTeams([team('A', 2, 1, 30, 20), team('B', 2, 1, 30, 20)]);
  assert.equal(isTiedAtCut(ranked, 1), true);
});

test('rankWithWithdrawn: withdrawn teams go last with no rank, whatever their record', () => {
  const ranked = rankWithWithdrawn([team('A', 1, 2, 20, 30), { ...team('Left', 3, 0, 33, 10), withdrawn_at: '2026-11-01T00:00:00Z' }, team('B', 2, 1, 30, 20)]);
  assert.deepEqual(
    ranked.map((t) => [t.name, t.rank]),
    [
      ['B', 1],
      ['A', 2],
      ['Left', null],
    ]
  );
});

test('rankWithWithdrawn: with nobody withdrawn it matches rankTeams exactly', () => {
  const teams = [team('A', 1, 2, 20, 30), team('B', 2, 1, 30, 20), team('C', 2, 1, 35, 20)];
  assert.deepEqual(rankWithWithdrawn(teams), rankTeams(teams));
});

// ---- Configurable tie-breakers -------------------------------------------
const T = (id, wins, losses, pf, pa) => ({ id, name: id, wins, losses, points_for: pf, points_against: pa });
const M = (a, b, sa, sb) => ({ team_a_id: a, team_b_id: b, score_a: sa, score_b: sb, winner_team_id: sa > sb ? a : b, status: 'completed' });

test('the rulebook example: 11-8, 11-4 then 11-9, 2-11, 11-6 is +8 overall', () => {
  // Game scores summed per match: +3 +7, then +2 -9 +5.
  const diff = 3 + 7 + (2 - 9 + 5);
  assert.equal(diff, 8);
  const [a] = rankTeams([T('A', 2, 0, 11 + 11 + 11 + 2 + 11, 8 + 4 + 9 + 11 + 6)]);
  assert.equal(a.diff, 8);
});

test('head-to-head beats a bigger point differential when the organizer puts it first', () => {
  const teams = [T('A', 2, 1, 40, 30), T('B', 2, 1, 33, 30)];
  const matches = [M('B', 'A', 11, 9)];
  assert.equal(rankTeams(teams, { matches }).map((t) => t.id)[0], 'A'); // standard: A's +10 wins
  assert.equal(rankTeams(teams, { matches, order: USA_TIE_BREAKERS }).map((t) => t.id)[0], 'B'); // B beat A
});

test('three-way head-to-head counts only the games among the tied teams', () => {
  // A beat B, B beat C, C beat A: one win each → next tie-breaker (point diff).
  const teams = [T('A', 2, 1, 30, 25), T('B', 2, 1, 30, 20), T('C', 2, 1, 30, 29)];
  const matches = [M('A', 'B', 11, 5), M('B', 'C', 11, 9), M('C', 'A', 11, 10)];
  const ranked = rankTeams(teams, { matches, order: USA_TIE_BREAKERS });
  assert.deepEqual(
    ranked.map((t) => t.id),
    ['B', 'A', 'C']
  );
  assert.equal(ranked.some((t) => t.tiedWithNext), false);
});

test('head-to-head point differential separates teams level on record and overall diff', () => {
  const teams = [T('A', 1, 1, 20, 20), T('B', 1, 1, 20, 20), T('X', 2, 0, 22, 10), T('Y', 0, 2, 10, 22)];
  const matches = [M('A', 'B', 11, 9), M('B', 'A', 11, 2)];
  const ranked = rankTeams(teams, { matches, order: ['h2h_point_diff'] });
  assert.deepEqual(
    ranked.map((t) => t.id),
    ['X', 'B', 'A', 'Y']
  );
});

test('point differential against the next-best team (tied for 2nd → games vs 1st)', () => {
  const teams = [T('Top', 3, 0, 33, 10), T('A', 2, 1, 30, 25), T('B', 2, 1, 30, 25), T('Low', 0, 3, 5, 33)];
  const matches = [M('Top', 'A', 11, 2), M('Top', 'B', 11, 9)];
  const ranked = rankTeams(teams, { matches, order: ['next_best_point_diff'] });
  assert.deepEqual(
    ranked.map((t) => t.id),
    ['Top', 'B', 'A', 'Low']
  );
});

test('still level after every tie-breaker → flagged as tied', () => {
  const ranked = rankTeams([T('A', 1, 1, 20, 20), T('B', 1, 1, 20, 20)], { matches: [], order: USA_TIE_BREAKERS });
  assert.equal(ranked[0].tiedWithNext, true);
  assert.equal(isTiedAtCut(ranked, 1), true);
});

test('tie-breaker settings are cleaned and named', () => {
  assert.deepEqual(cleanTieBreakers(null), ['losses', 'point_diff', 'points_for']);
  assert.deepEqual(cleanTieBreakers(['points_for', 'bogus', 'points_for']), ['points_for']);
  assert.equal(presetFor(null), 'default');
  assert.equal(presetFor(USA_TIE_BREAKERS), 'usa');
  assert.equal(presetFor(['points_for']), 'custom');
});

// ---- Win over the other (head-to-head with the come-back rule) ----
const WOO = { order: WIN_OVER_OTHER_TIE_BREAKERS };
const ids = (ranked) => ranked.map((t) => t.id);

test('win over the other — example 1: B beat A and C, A beat C → B, A, C (point diff ignored)', () => {
  const teams = [T('A', 3, 2, 50, 45), T('B', 3, 2, 50, 49), T('C', 3, 2, 60, 40)];
  const matches = [M('A', 'B', 7, 11), M('A', 'C', 11, 9), M('B', 'C', 11, 8)];
  const ranked = rankTeams(teams, { matches, ...WOO });
  assert.deepEqual(ids(ranked), ['B', 'A', 'C']);
  assert.equal(ranked.some((t) => t.tiedWithNext), false);
});

test('win over the other — example 2: a circle goes to point differential', () => {
  // B beat A, A beat C, C beat B: one win each among them.
  const teams = [T('A', 3, 2, 50, 45), T('B', 3, 2, 50, 40), T('C', 3, 2, 50, 48)];
  const matches = [M('A', 'B', 7, 11), M('A', 'C', 11, 9), M('B', 'C', 8, 11)];
  assert.deepEqual(ids(rankTeams(teams, { matches, ...WOO })), ['B', 'A', 'C']); // +10, +5, +2
});

test('win over the other — two tied: their match decides, even with a worse point differential', () => {
  const teams = [T('A', 2, 1, 40, 20), T('B', 2, 1, 33, 30)];
  assert.deepEqual(ids(rankTeams(teams, { matches: [M('B', 'A', 11, 9)], ...WOO })), ['B', 'A']);
});

test('win over the other — a circle split by point diff leaves a pair: their own match decides', () => {
  // A beat B, B beat C, C beat A. Point diff: A +10, B and C both +3 → B beat C.
  const teams = [T('A', 3, 2, 50, 40), T('C', 3, 2, 50, 47), T('B', 3, 2, 50, 47)];
  const matches = [M('A', 'B', 11, 9), M('B', 'C', 11, 6), M('C', 'A', 11, 5)];
  assert.deepEqual(ids(rankTeams(teams, { matches, ...WOO })), ['A', 'B', 'C']);
  // Without the come-back rule (plain head-to-head, then point diff, then points) B and C stay tied.
  const plain = rankTeams(teams, { matches, order: ['head_to_head', 'point_diff', 'points_for'] });
  assert.equal(plain[1].tiedWithNext, true);
});

test('win over the other — 4 tied: one beat all three, the other three are a circle → point diff for them', () => {
  const teams = [T('Y', 3, 3, 50, 50), T('Z', 3, 3, 50, 44), T('W', 3, 3, 50, 47), T('X', 3, 3, 50, 52)];
  const matches = [M('X', 'Y', 11, 2), M('X', 'Z', 11, 2), M('X', 'W', 11, 2), M('Y', 'Z', 11, 9), M('Z', 'W', 11, 9), M('W', 'Y', 11, 9)];
  assert.deepEqual(ids(rankTeams(teams, { matches, ...WOO })), ['X', 'Z', 'W', 'Y']); // X; then +6, +3, 0
});

test('win over the other — 4 tied splitting 2 + 2: each pair is decided by its own match', () => {
  // Among the four: A 2 wins (B, C), B 2 (C, D), C 1 (D), D 1 (A).
  const teams = [T('A', 3, 3, 40, 45), T('B', 3, 3, 60, 40), T('C', 3, 3, 40, 50), T('D', 3, 3, 50, 40)];
  const matches = [M('A', 'B', 11, 9), M('A', 'C', 11, 9), M('D', 'A', 11, 9), M('B', 'C', 11, 9), M('B', 'D', 11, 9), M('C', 'D', 11, 9)];
  assert.deepEqual(ids(rankTeams(teams, { matches, ...WOO })), ['A', 'B', 'C', 'D']);
});

test('win over the other — a pair with no winner between them falls to points scored, then tied', () => {
  const noWinner = { team_a_id: 'A', team_b_id: 'B', score_a: null, score_b: null, winner_team_id: null, status: 'completed' };
  assert.deepEqual(ids(rankTeams([T('A', 2, 1, 30, 25), T('B', 2, 1, 33, 28)], { matches: [noWinner], ...WOO })), ['B', 'A']);
  const level = rankTeams([T('A', 2, 1, 30, 25), T('B', 2, 1, 30, 25)], { matches: [noWinner], ...WOO });
  assert.equal(level[0].tiedWithNext, true);
});

test('win over the other — preset is recognised and the step can be used in any custom order', () => {
  assert.equal(presetFor(WIN_OVER_OTHER_TIE_BREAKERS), 'win_over_other');
  assert.deepEqual(cleanTieBreakers(['point_diff', 'win_over_other']), ['point_diff', 'win_over_other']);
  // Placed after point diff it only acts on teams level on point diff (no come-back above it).
  const teams = [T('A', 2, 1, 40, 30), T('B', 2, 1, 33, 30)];
  assert.deepEqual(ids(rankTeams(teams, { matches: [M('B', 'A', 11, 9)], order: ['point_diff', 'win_over_other'] })), ['A', 'B']);
});

// ---- Adjust standings ----
import { applyManualOrder, manualOrderStale, calculatedOrderIds, hasManualOrder } from './standings.js';

test('adjust standings: the saved order wins and is never reported as tied', () => {
  const calc = rankTeams([T('A', 3, 0, 33, 10), T('B', 2, 1, 30, 25), T('C', 2, 1, 30, 25), T('D', 0, 3, 5, 33)]);
  assert.equal(calc[1].tiedWithNext, true);
  const out = applyManualOrder(calc, { manual_order: ['A', 'C', 'B', 'D'] });
  assert.deepEqual(ids(out), ['A', 'C', 'B', 'D']);
  assert.deepEqual(out.map((t) => t.rank), [1, 2, 3, 4]);
  assert.equal(out.some((t) => t.tiedWithNext), false);
  assert.equal(out[1].calculatedRank, 3);
  assert.equal(isTiedAtCut(out, 2), false); // qualification no longer blocked
});

test('adjust standings: a team added later keeps its calculated place after the listed ones; withdrawn stay last', () => {
  const calc = rankWithWithdrawn([T('A', 3, 0, 33, 10), { ...T('W', 3, 0, 40, 1), withdrawn_at: 'x' }, T('B', 2, 1, 30, 25), T('New', 1, 0, 11, 2)]);
  const out = applyManualOrder(calc, { manual_order: ['B', 'A'] });
  assert.deepEqual(ids(out), ['B', 'A', 'New', 'W']);
  assert.deepEqual(out.map((t) => t.rank), [1, 2, 3, null]);
});

test('adjust standings: no saved order leaves the ranking untouched; stale check follows the results', () => {
  const calc = rankTeams([T('A', 2, 0, 22, 10), T('B', 1, 1, 15, 15), T('C', 0, 2, 10, 22)]);
  assert.equal(applyManualOrder(calc, { manual_order: null }), calc);
  assert.equal(hasManualOrder({ manual_order: [] }), false);
  const bracket = { manual_order: ['B', 'A', 'C'], manual_order_base: calculatedOrderIds(calc) };
  assert.equal(manualOrderStale(calc, bracket), false);
  const changed = rankTeams([T('A', 1, 1, 15, 15), T('B', 2, 0, 22, 10), T('C', 0, 2, 10, 22)]);
  assert.equal(manualOrderStale(changed, bracket), true);
});
