import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PPL_PRESET,
  THIRD_PLACE_MATRIX,
  THIRD_PLACE_OPTIONS,
  applyManualOrder,
  pplFeeders,
  pplFirstStage,
  pplRoundOf16,
  pplSlotLabel,
  rankAcrossGroups,
  tieMatters,
} from './pplPreset.js';
import { deriveLadderFromPlan, usesPointsSeeding } from './playoffLadder.js';
import { rankTeams } from './standings.js';

const kinds = (ladder) => ladder.levels.map((l) => l.kind);
const team = (id, wins, losses, pf, pa) => ({ id, player1_name: id, wins, losses, points_for: pf, points_against: pa });

// The organizer's 6-group standings sheet (5 teams a group), as W, L, PF, PA.
const SHEET = {
  A: [team('Team 4', 4, 0, 44, 21), team('Team 5', 3, 1, 38, 33), team('Team 3', 2, 2, 36, 27), team('Team 2', 1, 3, 21, 38), team('Team 1', 0, 4, 24, 44)],
  B: [team('Team 10', 4, 0, 44, 21), team('Team 9', 3, 1, 39, 30), team('Team 8', 1, 3, 30, 36), team('Team 6', 1, 3, 25, 36), team('Team 7', 1, 3, 24, 39)],
  C: [team('Team 15', 4, 0, 44, 32), team('Team 13', 2, 2, 36, 26), team('Team 14', 2, 2, 38, 32), team('Team 11', 2, 2, 34, 36), team('Team 12', 0, 4, 18, 44)],
  D: [team('Team 19', 4, 0, 44, 20), team('Team 20', 3, 1, 34, 26), team('Team 18', 1, 3, 30, 36), team('Team 16', 1, 3, 28, 36), team('Team 17', 1, 3, 24, 42)],
  E: [team('Team 25', 4, 0, 44, 32), team('Team 23', 3, 1, 41, 21), team('Team 24', 2, 2, 38, 32), team('Team 22', 1, 3, 21, 41), team('Team 21', 0, 4, 26, 44)],
  F: [team('Team 30', 3, 1, 34, 26), team('Team 29', 3, 1, 34, 30), team('Team 27', 2, 2, 32, 34), team('Team 26', 1, 3, 30, 34), team('Team 28', 1, 3, 30, 36)],
};
const ranked = (sheet) => new Map(Object.entries(sheet).map(([letter, teams]) => [letter, rankTeams(teams)]));

test('the PPL ladder: 3 groups open at the quarterfinals, 6 at the Round of 16', () => {
  const plan = (poolCount, third) => ({ playoff_preset: PPL_PRESET, playoff_pool_count: poolCount, playoff_third_place: third, playoff_pool_pairs: [] });
  assert.deepEqual(kinds(deriveLadderFromPlan(plan(3, false))), ['quarterfinal', 'semifinal', 'final']);
  assert.deepEqual(kinds(deriveLadderFromPlan(plan(3, true))), ['quarterfinal', 'semifinal', 'third_place', 'final']);
  assert.deepEqual(kinds(deriveLadderFromPlan(plan(6, false))), ['round_of_16', 'quarterfinal', 'semifinal', 'final']);
  assert.deepEqual(deriveLadderFromPlan(plan(3, false)).levels.map((l) => l.matchCount), [2, 2, 1]);
  assert.deepEqual(deriveLadderFromPlan(plan(6, true)).levels.map((l) => l.matchCount), [8, 4, 2, 1, 1]);
  assert.equal(deriveLadderFromPlan(plan(4, false)).valid, false);
  // Its semifinals are fixed by the layout, never points-seeded.
  assert.equal(usesPointsSeeding({ ...plan(6, false), playoff_semifinal_seeding: 'points' }, deriveLadderFromPlan(plan(6, false))), false);
});

test('the 3rd-place table covers every 4-of-6 combination with legal opponents', () => {
  const keys = Object.keys(THIRD_PLACE_MATRIX);
  assert.equal(keys.length, 15);
  const all = [];
  const letters = 'ABCDEF';
  for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) for (let c = b + 1; c < 6; c++) for (let d = c + 1; d < 6; d++) all.push(letters[a] + letters[b] + letters[c] + letters[d]);
  assert.deepEqual(keys.sort(), all.sort());
  for (const [key, row] of Object.entries(THIRD_PLACE_MATRIX)) {
    assert.deepEqual(Object.values(row).sort().join(''), key, `${key} uses each advancing group once`);
    for (const [winner, third] of Object.entries(row)) {
      assert.notEqual(winner, third, `${key}: 1${winner} never meets its own group's 3rd place`);
      assert.ok(THIRD_PLACE_OPTIONS[winner].includes(third), `${key}: 1${winner} v 3${third} is allowed`);
    }
  }
});

test("the organizer's 6-group sheet: thirds from A, C, E and F advance into the Round of 16 from the notes", () => {
  const stage = pplFirstStage(6, ranked(SHEET));
  assert.deepEqual(stage.advancing.sort(), ['A', 'C', 'E', 'F']);
  assert.deepEqual(stage.candidates.slice(0, 4).map((t) => t.id).sort(), ['Team 14', 'Team 24', 'Team 27', 'Team 3']);
  const byLabel = new Map(stage.seedEntries.map((e) => [e.seedLabel, e.source.id]));
  const names = stage.fixtures.map(([a, b]) => [byLabel.get(a), byLabel.get(b)]);
  assert.deepEqual(names, [
    ['Team 5', 'Team 9'], // R16-1 2A v 2B
    ['Team 25', 'Team 20'], // R16-2 1E v 2D
    ['Team 30', 'Team 23'], // R16-3 1F v 2E
    ['Team 13', 'Team 29'], // R16-4 2C v 2F
    ['Team 4', 'Team 14'], // R16-5 1A v 3C
    ['Team 10', 'Team 3'], // R16-6 1B v 3A
    ['Team 15', 'Team 27'], // R16-7 1C v 3F
    ['Team 19', 'Team 24'], // R16-8 1D v 3E
  ]);
  assert.equal(stage.seedEntries.length, 16);
});

test('a tie between 3rd-place teams only blocks when it straddles the 4th/5th cut', () => {
  // Team 14 and Team 24 are level on wins, point differential and points
  // scored, but both advance, so nothing needs settling.
  const thirds = ['A', 'B', 'C', 'D', 'E', 'F'].map((l) => rankTeams(SHEET[l]).find((t) => t.rank === 3));
  const rankedThirds = rankAcrossGroups(thirds);
  assert.equal(rankedThirds[1].group, rankedThirds[2].group);
  assert.equal(tieMatters(rankedThirds, 6), false);

  // Make 3B level with 3F (the 4th-best third): now it must be settled.
  const sheet = { ...SHEET, B: [SHEET.B[0], SHEET.B[1], team('Team 8', 2, 2, 32, 34), SHEET.B[3], SHEET.B[4]] };
  assert.throws(() => pplFirstStage(6, ranked(sheet)), /coin toss/);
  // The organizer's coin toss decides it.
  const order = ['Team 3', 'Team 14', 'Team 24', 'Team 8', 'Team 27', 'Team 18'];
  assert.deepEqual(pplFirstStage(6, ranked(sheet), order).advancing.sort(), ['A', 'B', 'C', 'E']);
});

test('3 groups: seeds by wins then point differential; QF1 is 3 v 5, QF2 is 4 v 6', () => {
  const sheet = {
    A: [team('A1', 4, 0, 44, 20), team('A2', 2, 2, 40, 30), team('A3', 0, 4, 10, 44)],
    B: [team('B1', 3, 1, 40, 30), team('B2', 2, 2, 36, 34), team('B3', 0, 4, 10, 44)],
    C: [team('C1', 4, 0, 44, 30), team('C2', 3, 1, 38, 30), team('C3', 0, 4, 10, 44)],
  };
  const stage = pplFirstStage(3, ranked(sheet));
  // A1 and C1 both 4 wins: A1's +24 beats C1's +14. A2 (+10) beats B2 (+2).
  assert.deepEqual(stage.candidates.map((t) => t.id), ['A1', 'C1', 'B1', 'C2', 'A2', 'B2']);
  assert.deepEqual(stage.fixtures, [['S3', 'S5'], ['S4', 'S6']]);
  assert.deepEqual(stage.seedEntries.map((e) => `${e.seedLabel}:${e.source.id}`), ['S1:A1', 'S2:C1', 'S3:B1', 'S4:C2', 'S5:A2', 'S6:B2']);

  // The organizer can rearrange the seeds however they need.
  const manual = ['C1', 'A1', 'B2', 'C2', 'A2', 'B1'];
  assert.deepEqual(pplFirstStage(3, ranked(sheet), manual).seedEntries.map((e) => e.source.id), manual);
});

test('3 groups: a full tie anywhere in the six seeds needs the organizer', () => {
  const sheet = {
    A: [team('A1', 3, 1, 40, 30), team('A2', 2, 2, 36, 34)],
    B: [team('B1', 3, 1, 40, 30), team('B2', 1, 3, 30, 40)],
    C: [team('C1', 4, 0, 44, 30), team('C2', 0, 4, 20, 44)],
  };
  assert.throws(() => pplFirstStage(3, ranked(sheet)), /coin toss/);
  assert.throws(() => applyManualOrder(sheet.A, 3, ['A1']), /no longer matches/);
});

test('later stages take their teams from the layout, not bracket order', () => {
  assert.deepEqual(pplFeeders('semifinal', 3), [
    [{ seed: 'S1' }, { winnerOf: 'QF2' }],
    [{ seed: 'S2' }, { winnerOf: 'QF1' }],
  ]);
  assert.deepEqual(pplFeeders('quarterfinal', 6), [
    [{ winnerOf: 'R16-1' }, { winnerOf: 'R16-6' }],
    [{ winnerOf: 'R16-5' }, { winnerOf: 'R16-7' }],
    [{ winnerOf: 'R16-2' }, { winnerOf: 'R16-8' }],
    [{ winnerOf: 'R16-3' }, { winnerOf: 'R16-4' }],
  ]);
  assert.deepEqual(pplFeeders('semifinal', 6), [
    [{ winnerOf: 'QF1' }, { winnerOf: 'QF2' }],
    [{ winnerOf: 'QF3' }, { winnerOf: 'QF4' }],
  ]);
  assert.deepEqual(pplFeeders('final', 3), [[{ winnerOf: 'SF1' }, { winnerOf: 'SF2' }]]);
  assert.equal(pplFeeders('quarterfinal', 3), null);
  assert.equal(pplFeeders('round_of_16', 6), null);
});

test('slot names read the way the notes write them', () => {
  assert.equal(pplSlotLabel('A1'), '1A');
  assert.equal(pplSlotLabel('C3'), '3C');
  assert.equal(pplSlotLabel('S4'), 'Seed 4');
  assert.deepEqual(pplRoundOf16()[4], ['A1', { thirdFrom: 'CDE' }]);
  assert.equal(pplSlotLabel(pplRoundOf16()[4][1]), '3rd C/D/E');
});

test('the bracket tree shows the PPL layouts before anything is drawn', async () => {
  const { buildBracketTreesForCategory } = await import('./bracketTree.js');
  const { categoryLadder } = await import('./playoffLadder.js');
  const category = (poolCount) => {
    const c = { id: 'c1', format: 'Round Robin', playoff_enabled: true, playoff_preset: PPL_PRESET, playoff_pool_count: poolCount, playoff_pool_pairs: [], playoff_advance_per_pool: 2, playoff_third_place: true };
    return { ...c, ladder: categoryLadder(c) };
  };
  const labels = (node) => [node.teamA?.label, node.teamB?.label];

  const [three] = buildBracketTreesForCategory(category(3), [], []).trees;
  assert.deepEqual(three.rounds.map((r) => r.matches.length), [4, 2, 1]);
  assert.deepEqual(three.rounds[0].matches.map((m) => (m.isBye ? `bye ${m.teamA.label}` : labels(m).join(' v '))), ['bye Seed 1', 'Seed 4 v Seed 6', 'bye Seed 2', 'Seed 3 v Seed 5']);
  assert.deepEqual(three.rounds[1].matches.map(labels), [['Seed 1', 'Winner of QF2'], ['Seed 2', 'Winner of QF1']]);
  assert.deepEqual(labels(three.thirdPlace), ['Loser of SF1', 'Loser of SF2']);

  // Once drawn, the waiting seeds are shown by name.
  const teams = [{ bracket_letter: 'PO', seed_label: 'S1', player1_name: 'ana cruz' }];
  const [named] = buildBracketTreesForCategory(category(3), [], teams).trees;
  assert.equal(named.rounds[0].matches[0].teamA.label, 'Ana Cruz');
  assert.equal(named.rounds[1].matches[0].teamA.label, 'Ana Cruz');

  const [six] = buildBracketTreesForCategory(category(6), [], []).trees;
  assert.deepEqual(six.rounds.map((r) => r.matches.length), [8, 4, 2, 1]);
  assert.deepEqual(six.rounds[0].matches.map((m) => m.matchCode), ['R16-1', 'R16-6', 'R16-5', 'R16-7', 'R16-2', 'R16-8', 'R16-3', 'R16-4']);
  assert.deepEqual(labels(six.rounds[0].matches[1]), ['1B', '3rd A/C/D']);
  assert.deepEqual(six.rounds[1].matches.map(labels), [
    ['Winner of R16-1', 'Winner of R16-6'],
    ['Winner of R16-5', 'Winner of R16-7'],
    ['Winner of R16-2', 'Winner of R16-8'],
    ['Winner of R16-3', 'Winner of R16-4'],
  ]);
});
