// Double Round Robin: every pair (a doubles team is one "team") meets every
// other pair twice, sides swapped the second time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arePoolsReady, computeMissingPairs, expectedRoundRobin, planRoundRobin } from './scheduling.js';
import { rankTeams } from './standings.js';

const ids = (n, p = 'T') => Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
const key = (a, b) => [a, b].sort().join('|');

function checkDouble(rows, teamIds) {
  const meetings = new Map();
  for (const r of rows) {
    const k = key(r.team_a_id, r.team_b_id);
    if (!meetings.has(k)) meetings.set(k, []);
    meetings.get(k).push(r);
  }
  const n = teamIds.length;
  assert.equal(meetings.size, (n * (n - 1)) / 2, 'every pairing appears');
  for (const [k, ms] of meetings) {
    assert.equal(ms.length, 2, `${k} meets twice`);
    assert.equal(ms[0].team_a_id, ms[1].team_b_id, `${k} swaps sides the second time`);
    assert.ok(ms[0].round_number < ms[1].round_number, `${k} second meeting comes later`);
  }
  const seen = new Set();
  for (const r of rows) {
    for (const t of [r.team_a_id, r.team_b_id]) {
      const slot = `${r.bracket_id}|${r.round_number}|${t}`;
      assert.ok(!seen.has(slot), `${t} plays once in round ${r.round_number}`);
      seen.add(slot);
    }
  }
  for (const t of teamIds) {
    assert.equal(rows.filter((r) => r.team_a_id === t || r.team_b_id === t).length, 2 * (n - 1), `${t} plays ${2 * (n - 1)}`);
  }
}

test('4 pairs: 12 matches, 6 rounds, each pairing twice with sides swapped', () => {
  const teams = ids(4);
  const rows = planRoundRobin([{ id: 'A', letter: 'A' }], { A: teams }, true);
  assert.equal(rows.length, 12);
  assert.equal(Math.max(...rows.map((r) => r.round_number)), 6);
  checkDouble(rows, teams);
  assert.deepEqual(
    rows.map((r) => r.match_code),
    Array.from({ length: 12 }, (_, i) => `A${i + 1}`)
  );
});

test('odd pool (5 pairs): 20 matches over 10 rounds, one pair resting each round', () => {
  const teams = ids(5);
  const rows = planRoundRobin([{ id: 'A', letter: 'A' }], { A: teams }, true);
  assert.equal(rows.length, 20);
  assert.equal(Math.max(...rows.map((r) => r.round_number)), 10);
  checkDouble(rows, teams);
});

test('two pools stay separate and are coded per pool', () => {
  const a = ids(4, 'A');
  const b = ids(3, 'B');
  const rows = planRoundRobin(
    [
      { id: 'A', letter: 'A' },
      { id: 'B', letter: 'B' },
    ],
    { A: a, B: b },
    true
  );
  checkDouble(
    rows.filter((r) => r.bracket_id === 'A'),
    a
  );
  checkDouble(
    rows.filter((r) => r.bracket_id === 'B'),
    b
  );
  assert.ok(rows.filter((r) => r.bracket_id === 'B').every((r) => r.match_code.startsWith('B')));
  assert.equal(rows.length, expectedRoundRobin(4, true).total + expectedRoundRobin(3, true).total);
});

test('a custom match order is played twice, reversed the second time', () => {
  const teams = ids(4);
  const seq = [
    [1, 2],
    [3, 4],
    [1, 3],
    [2, 4],
    [1, 4],
    [2, 3],
  ];
  const rows = planRoundRobin([{ id: 'A', letter: 'A' }], { A: teams }, true, {}, { A: seq });
  checkDouble(rows, teams);
  assert.deepEqual(
    rows.slice(0, 2).map((r) => [r.team_a_id, r.team_b_id]),
    [
      ['T1', 'T2'],
      ['T3', 'T4'],
    ]
  );
  assert.deepEqual(
    rows.slice(6, 8).map((r) => [r.team_a_id, r.team_b_id]),
    [
      ['T2', 'T1'],
      ['T4', 'T3'],
    ]
  );
});

test('games-per-team targets never apply to Double Round Robin', () => {
  const teams = ids(6);
  const rows = planRoundRobin([{ id: 'A', letter: 'A' }], { A: teams }, true, { A: 3 });
  assert.equal(rows.length, 30);
  assert.deepEqual(expectedRoundRobin(6, true, 3), { total: 30, perTeam: 10, perTeamMax: 10 });
});

test('a pair added after the list exists gets both meetings with everyone, nobody else gets extras', () => {
  const teams = ids(4);
  const existing = planRoundRobin([{ id: 'A', letter: 'A' }], { A: teams }, true);
  assert.deepEqual(computeMissingPairs(teams, existing, true), []);

  const missing = computeMissingPairs([...teams, 'T5'], existing, true);
  assert.equal(missing.length, 8);
  for (const t of teams) {
    const vs = missing.filter(([x, y]) => (x === t && y === 'T5') || (x === 'T5' && y === t));
    assert.equal(vs.length, 2);
    assert.notEqual(vs[0][0], vs[1][0], 'one home, one away');
  }
});

test('a pairing with only one meeting so far is owed the reverse one', () => {
  const missing = computeMissingPairs(['T1', 'T2'], [{ team_a_id: 'T1', team_b_id: 'T2' }], true);
  assert.deepEqual(missing, [['T2', 'T1']]);
});

test('pools are ready only once both meetings are played', () => {
  const teams = ids(3).map((id) => ({ id, bracket_id: 'A' }));
  const rows = planRoundRobin([{ id: 'A', letter: 'A' }], { A: teams.map((t) => t.id) }, true);
  const firstHalf = rows.map((r, i) => ({ ...r, status: i < 3 ? 'completed' : 'scheduled' }));
  assert.equal(arePoolsReady(['A'], teams, firstHalf).ok, false);
  const all = rows.map((r) => ({ ...r, status: 'completed' }));
  assert.equal(arePoolsReady(['A'], teams, all).ok, true);
});

test('three pairs level at 4-2 with every series split 1-1 are separated by point differential', () => {
  // The same pool scored in the local end-to-end check (Bracket A).
  const m = (a, b, sa, sb) => ({ team_a_id: a, team_b_id: b, score_a: sa, score_b: sb, winner_team_id: sa > sb ? a : b, status: 'completed' });
  const matches = [
    m('P6', 'P4', 11, 7),
    m('P2', 'P8', 11, 9),
    m('P6', 'P8', 11, 5),
    m('P4', 'P2', 5, 11),
    m('P6', 'P2', 9, 11),
    m('P8', 'P4', 11, 9),
    m('P4', 'P6', 3, 11),
    m('P8', 'P2', 11, 4),
    m('P8', 'P6', 12, 10),
    m('P2', 'P4', 11, 6),
    m('P2', 'P6', 6, 11),
    m('P4', 'P8', 8, 11),
  ];
  const tally = (id) => {
    let wins = 0;
    let pf = 0;
    let pa = 0;
    for (const x of matches) {
      if (x.team_a_id === id || x.team_b_id === id) {
        const mine = x.team_a_id === id ? x.score_a : x.score_b;
        const theirs = x.team_a_id === id ? x.score_b : x.score_a;
        pf += mine;
        pa += theirs;
        if (x.winner_team_id === id) wins += 1;
      }
    }
    return { id, wins, losses: 6 - wins, points_for: pf, points_against: pa };
  };
  const ranked = rankTeams(['P2', 'P8', 'P6', 'P4'].map(tally), { matches });
  assert.deepEqual(
    ranked.map((t) => [t.id, t.wins, t.diff]),
    [
      ['P6', 4, 19],
      ['P8', 4, 6],
      ['P2', 4, 3],
      ['P4', 0, -28],
    ]
  );
  assert.equal(ranked[1].tiedWithNext, false, 'the cut between 2nd and 3rd is decided');
});
