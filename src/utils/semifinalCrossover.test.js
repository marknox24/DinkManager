import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryLadder, isValidSemifinalPairs, semifinalEntrants, semifinalPairs, withSemifinalSetup } from './playoffLadder.js';
import { buildBracketTreesForCategory } from './bracketTree.js';

const fourPools = (over = {}) => {
  const c = {
    id: 'c1',
    format: 'Round Robin',
    playoff_enabled: true,
    playoff_pool_count: 4,
    playoff_pool_pairs: [['A', 'C'], ['B', 'D']],
    playoff_advance_per_pool: 2,
    playoff_third_place: false,
    ...over,
  };
  return { ...c, ladder: categoryLadder(c) };
};
const ppl3 = (over = {}) => {
  const c = { id: 'c2', format: 'Round Robin', playoff_enabled: true, playoff_preset: 'ppl_rr', playoff_pool_count: 3, playoff_pool_pairs: [], playoff_advance_per_pool: 2, playoff_third_place: false, ...over };
  return { ...c, ladder: categoryLadder(c) };
};
const labels = (node) => [node.teamA?.label, node.teamB?.label];

test('the semifinal crossover applies only when the semifinals follow an earlier round', () => {
  assert.deepEqual(semifinalEntrants(fourPools(), fourPools().ladder), ['QF1', 'QF2', 'QF3', 'QF4']);
  assert.deepEqual(semifinalEntrants(ppl3(), ppl3().ladder), ['S1', 'QF2', 'S2', 'QF1']);
  const semisFirst = fourPools({ playoff_pool_count: 2, playoff_pool_pairs: [['A', 'B']] });
  assert.equal(semifinalEntrants(semisFirst, semisFirst.ladder), null);
});

test('saved pairs are used when they fit, bracket order otherwise', () => {
  const saved = [['QF1', 'QF3'], ['QF2', 'QF4']];
  assert.deepEqual(semifinalPairs(fourPools({ playoff_semifinal_pairs: saved }), fourPools().ladder), saved);
  assert.deepEqual(semifinalPairs(fourPools(), fourPools().ladder), [['QF1', 'QF2'], ['QF3', 'QF4']]);
  // Stale (e.g. saved for another ladder) falls back.
  assert.deepEqual(semifinalPairs(fourPools({ playoff_semifinal_pairs: [['S1', 'QF2'], ['S2', 'QF1']] }), fourPools().ladder), [['QF1', 'QF2'], ['QF3', 'QF4']]);
  assert.equal(isValidSemifinalPairs([['QF1', 'QF1'], ['QF2', 'QF4']], ['QF1', 'QF2', 'QF3', 'QF4']), false);
  // A choice made when generating overrides the saved one for that generation.
  assert.deepEqual(withSemifinalSetup(fourPools(), { seeding: 'crossover', pairs: saved }).playoff_semifinal_pairs, saved);
});

test('the bracket tree follows a changed crossover and keeps its lines joined', () => {
  const [tree] = buildBracketTreesForCategory(fourPools({ playoff_semifinal_pairs: [['QF1', 'QF3'], ['QF2', 'QF4']] }), [], []).trees;
  assert.deepEqual(tree.rounds[0].matches.map((m) => m.matchCode), ['QF1', 'QF3', 'QF2', 'QF4']);
  assert.deepEqual(tree.rounds[1].matches.map(labels), [
    ['Winner of QF1', 'Winner of QF3'],
    ['Winner of QF2', 'Winner of QF4'],
  ]);

  // PPL 3 groups: Seed 1 v Seed 2 puts both waiting seeds in one semifinal.
  const [ppl] = buildBracketTreesForCategory(ppl3({ playoff_semifinal_pairs: [['S1', 'S2'], ['QF2', 'QF1']] }), [], []).trees;
  assert.deepEqual(ppl.rounds[0].matches.map((m) => (m.isBye ? `bye ${m.teamA.label}` : m.matchCode)), ['bye Seed 1', 'bye Seed 2', 'QF2', 'QF1']);
  assert.deepEqual(ppl.rounds[1].matches.map(labels), [
    ['Seed 1', 'Seed 2'],
    ['Winner of QF2', 'Winner of QF1'],
  ]);
});

test('once drawn, the tree shows who actually met, even if changed on the day', () => {
  const m = (code, stage, a, b, winner) => ({ match_code: code, playoff_stage: stage, bracket_letter: 'PO', team_a_id: a, team_b_id: b, winner_team_id: winner, status: winner ? 'completed' : 'scheduled' });
  const matches = [
    m('QF1', 'quarterfinal', 'a', 'b', 'a'),
    m('QF2', 'quarterfinal', 'c', 'd', 'c'),
    m('QF3', 'quarterfinal', 'e', 'f', 'e'),
    m('QF4', 'quarterfinal', 'g', 'h', 'g'),
    m('SF1', 'semifinal', 'a', 'g', null), // QF1 v QF4, though bracket order was saved
    m('SF2', 'semifinal', 'c', 'e', null),
  ];
  const [tree] = buildBracketTreesForCategory(fourPools(), matches, []).trees;
  assert.deepEqual(tree.rounds[0].matches.map((n) => n.matchCode), ['QF1', 'QF4', 'QF2', 'QF3']);
});
