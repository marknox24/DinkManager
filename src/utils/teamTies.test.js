import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collapseTieMatches, expandTieRows, splitTieCode, tieMatchCode, tieScores } from './teamTies.js';
import { compareMatchCode } from './match.js';

test('tie codes', () => {
  assert.deepEqual(splitTieCode('A3-2'), { tieCode: 'A3', index: 2 });
  assert.equal(splitTieCode('A3'), null);
  assert.equal(splitTieCode('SF-1'), null);
  assert.deepEqual(splitTieCode('SF1-3'), { tieCode: 'SF1', index: 3 });
  assert.equal(tieMatchCode('B12', 'womens'), 'B12-1');
  assert.equal(tieMatchCode('B12', 'mixed'), 'B12-3');
});

test('tie match codes sort A2 before A10, and 1-2-3 inside a tie', () => {
  const codes = ['A10-1', 'A2-3', 'A2-1', 'A10-2', 'A2-2', 'A1-1'];
  assert.deepEqual([...codes].sort(compareMatchCode), ['A1-1', 'A2-1', 'A2-2', 'A2-3', 'A10-1', 'A10-2']);
  // Ordinary codes still sort the old way.
  assert.deepEqual(['A10', 'A2', 'A1'].sort(compareMatchCode), ['A1', 'A2', 'A10']);
});

test('expandTieRows: 6 pairings -> 6 ties, 18 matches in W, M, X order', () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    bracket_id: 'b1',
    team_a_id: `t${i}`,
    team_b_id: `u${i}`,
    match_code: `A${i + 1}`,
    round_number: Math.floor(i / 2) + 1,
    status: 'scheduled',
  }));
  const { ties, matches } = expandTieRows(rows);
  assert.equal(ties.length, 6);
  assert.equal(matches.length, 18);
  assert.deepEqual(
    matches.slice(0, 3).map((m) => [m.match_code, m.tie_slot, m.tie_key]),
    [
      ['A1-1', 'womens', 'b1:A1'],
      ['A1-2', 'mens', 'b1:A1'],
      ['A1-3', 'mixed', 'b1:A1'],
    ]
  );
  assert.equal(ties[2].round_number, 2);
  assert.equal(ties[0].best_of, 1);
  assert.equal(expandTieRows(rows, { bestOf: 3 }).ties[0].best_of, 3);
});

const sub = (slot, i, extra = {}) => ({
  id: `m${i}`,
  tie_id: 'T1',
  tie_slot: slot,
  team_a_id: 'A',
  team_b_id: 'B',
  match_code: `A1-${i}`,
  round_number: 1,
  status: 'scheduled',
  score_a: null,
  score_b: null,
  winner_team_id: null,
  ...extra,
});

test('collapseTieMatches: undecided, decided, best of 3 with Mixed canceled', () => {
  const plain = { id: 'x', team_a_id: 'C', team_b_id: 'D', status: 'scheduled' };
  const two = [
    sub('womens', 1, { status: 'completed', score_a: 11, score_b: 5, winner_team_id: 'A' }),
    sub('mens', 2, { status: 'completed', score_a: 7, score_b: 11, winner_team_id: 'B' }),
    sub('mixed', 3),
  ];
  const [tie, other] = collapseTieMatches([...two, plain]);
  assert.equal(other, plain);
  assert.equal(tie.id, 'T1');
  assert.equal(tie.match_code, 'A1');
  assert.equal(tie.status, 'in_progress');
  assert.equal(tie.winner_team_id, null);
  assert.deepEqual([tie.wins_a, tie.wins_b, tie.score_a, tie.score_b], [1, 1, 18, 16]);

  const done = collapseTieMatches([...two.slice(0, 2), sub('mixed', 3, { status: 'completed', score_a: 2, score_b: 11, winner_team_id: 'B' })])[0];
  assert.equal(done.status, 'completed');
  assert.equal(done.winner_team_id, 'B');

  const bo3 = collapseTieMatches([
    sub('womens', 1, { status: 'completed', score_a: 11, score_b: 5, winner_team_id: 'A' }),
    sub('mens', 2, { status: 'completed', score_a: 11, score_b: 9, winner_team_id: 'A' }),
    sub('mixed', 3, { status: 'canceled' }),
  ])[0];
  assert.equal(bo3.status, 'completed');
  assert.equal(bo3.winner_team_id, 'A');

  assert.deepEqual(collapseTieMatches([plain]), [plain]);
});

test('tieScores counts match wins per tie', () => {
  const s = tieScores([
    sub('womens', 1, { status: 'completed', winner_team_id: 'A' }),
    sub('mens', 2, { status: 'completed', winner_team_id: 'A' }),
    sub('mixed', 3),
  ]).get('T1');
  assert.deepEqual([s.a, s.b, s.matches.length], [2, 0, 3]);
});

test('tieCodeOf and matchCodeSuffix read knockout codes (F-1, 3RD-3)', async () => {
  const { tieCodeOf, matchCodeSuffix } = await import('./teamTies.js');
  assert.equal(tieCodeOf('F-1'), 'F');
  assert.equal(tieCodeOf('3RD-3'), '3RD');
  assert.equal(tieCodeOf('SF2-2'), 'SF2');
  assert.equal(tieCodeOf('A10-1'), 'A10');
  assert.equal(matchCodeSuffix({ match_code: 'F-2', tie_slot: 'mens' }), ' — F · Men’s');
  assert.equal(matchCodeSuffix({ match_code: 'A3' }), ' — A3');
  assert.equal(matchCodeSuffix({}), '');
});

test('collapseTieMatches: a decided meeting ends when its last match did', () => {
  const sub = (code, over) => ({ id: code, tie_id: 't1', match_code: code, team_a_id: 'A', team_b_id: 'B', ...over });
  const [row] = collapseTieMatches([
    sub('F-1', { status: 'completed', winner_team_id: 'B', score_a: 5, score_b: 11, finished_at: '2026-12-25T10:20:00Z' }),
    sub('F-2', { status: 'completed', winner_team_id: 'B', score_a: 9, score_b: 11, finished_at: '2026-12-25T10:45:00Z' }),
    sub('F-3', { status: 'canceled' }),
  ]);
  assert.equal(row.match_code, 'F');
  assert.equal(row.winner_team_id, 'B');
  assert.equal(row.finished_at, '2026-12-25T10:45:00Z');
  assert.deepEqual([row.wins_a, row.wins_b], [0, 2]);
});
