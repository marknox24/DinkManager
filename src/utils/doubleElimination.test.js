import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDoubleEliminationTree,
  buildStructure,
  doubleEliminationLabel,
  expectedMatchCount,
  isDoubleElimination,
  planDoubleEliminationRound1,
  planRound1,
  resolveBracket,
  seedOrder,
  toInsertRows,
} from './doubleElimination.js';

const BRACKET = { id: 'b1', letter: 'A' };

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// Plays a whole bracket: inserts whatever is ready, finishes one open match
// with `pickWinner`, repeats. Mirrors advanceKnockoutBracket's loop.
function playOut(n, { reset = true, pickWinner, teams: teamRows } = {}) {
  const ids = Array.from({ length: n }, (_, i) => `t${i + 1}`);
  const teams = teamRows || ids.map((id) => ({ id }));
  const { meta, ready } = planRound1(ids, { reset });
  const rows = [];
  let created = 0;
  const insert = (list) => {
    for (const r of toInsertRows(list, BRACKET)) {
      assert.ok(!rows.some((x) => x.match_code === r.match_code), `duplicate code ${r.match_code}`);
      rows.push({ ...r, id: `m${++created}`, result_type: r.result_type ?? 'played' });
    }
  };
  insert(ready);
  for (let guard = 0; guard < 1000; guard++) {
    const more = resolveBracket(meta, rows, teams).ready;
    if (more.length) {
      insert(more);
      continue;
    }
    const open = rows.filter((r) => r.status === 'scheduled');
    if (!open.length) break;
    // No team may ever have two open matches at once.
    const busy = new Map();
    for (const r of open) for (const t of [r.team_a_id, r.team_b_id]) busy.set(t, (busy.get(t) || 0) + 1);
    for (const [t, c] of busy) assert.equal(c, 1, `${t} is in ${c} open matches`);
    const m = open[0];
    m.status = 'completed';
    m.winner_team_id = pickWinner(m);
    m.score_a = m.winner_team_id === m.team_a_id ? 11 : 5;
    m.score_b = m.winner_team_id === m.team_a_id ? 5 : 11;
  }
  return { meta, rows, result: resolveBracket(meta, rows, teams) };
}

test('isDoubleElimination', () => {
  assert.equal(isDoubleElimination('Double Elimination'), true);
  assert.equal(isDoubleElimination('Single Elimination'), false);
  assert.equal(isDoubleElimination(null), false);
});

test('seedOrder: classic placement, 16 matches the reference bracket', () => {
  assert.deepEqual(seedOrder(4), [1, 4, 2, 3]);
  assert.deepEqual(seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.deepEqual(seedOrder(16), [1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11]);
  const s32 = seedOrder(32);
  assert.equal(s32.length, 32);
  assert.deepEqual([...s32].sort((a, b) => a - b), Array.from({ length: 32 }, (_, i) => i + 1));
  for (let i = 0; i < 32; i += 2) assert.equal(s32[i] + s32[i + 1], 33);
});

test('16 teams: 30 matches with a reset, codes 1..15 for winners R1/R2 and losers R1 like the reference', () => {
  const s = buildStructure(16, { reset: true });
  const real = s.nodes.filter((n) => n.real);
  assert.equal(real.length, 31);
  const code = (id) => s.byId.get(id).codeNumber;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => code(`W1-${i}`)), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(code('W2-0'), 9);
  assert.equal(code('L1-0'), 13);
  assert.equal(code('GF'), 30);
  assert.equal(code('GF2'), 31);
  // Losers round 2 takes winners round 2's losers in reverse.
  assert.deepEqual(s.byId.get('L2-0').a, { loser: 'W2-3' });
  assert.deepEqual(s.byId.get('L2-3').a, { loser: 'W2-0' });
  // Losers round 4 takes winners round 3's losers straight.
  assert.deepEqual(s.byId.get('L4-0').a, { loser: 'W3-0' });
  assert.equal(s.byId.get('L6-0').side, 'losers_final');
  assert.deepEqual(s.byId.get('L6-0').a, { loser: 'W4-0' });
});

test('byes go to the top seeds for 10, 12 and 14 teams', () => {
  for (const [n, byes] of [
    [10, [1, 2, 3, 4, 5, 6]],
    [12, [1, 2, 3, 4]],
    [14, [1, 2]],
  ]) {
    const ids = Array.from({ length: n }, (_, i) => `t${i + 1}`);
    const { ready, byeSeeds } = planRound1(ids);
    assert.deepEqual(byeSeeds, byes);
    const round1 = ready.filter((r) => r.round_number === 1);
    const playing = new Set(round1.flatMap((r) => [r.team_a_id, r.team_b_id]));
    for (const s of byes) assert.equal(playing.has(`t${s}`), false, `seed ${s} should have a bye`);
    assert.equal(round1.length, n - 8);
    assert.ok(round1.every((r) => r.elim_side === 'winners' && r.elim_meta));
    // Two bye seeds that meet next are paired straight away (10 teams: 4 v 5 and 3 v 6).
    for (const r of ready.filter((x) => x.round_number !== 1)) assert.equal(r.round_number, 2);
  }
});

test('simulated tournaments: every count 2..64, both grand final options', () => {
  for (let n = 2; n <= 64; n++) {
    for (const reset of [true, false]) {
      for (const seed of [1, 2]) {
        const rand = rng(n * 31 + seed + (reset ? 7 : 0));
        const { rows, result } = playOut(n, { reset, pickWinner: (m) => (rand() < 0.5 ? m.team_a_id : m.team_b_id) });
        const losses = new Map();
        for (const r of rows) {
          assert.equal(r.status, 'completed');
          const loser = r.winner_team_id === r.team_a_id ? r.team_b_id : r.team_a_id;
          losses.set(loser, (losses.get(loser) || 0) + 1);
        }
        assert.ok(result.champion, `n=${n}: no champion`);
        for (let i = 1; i <= n; i++) {
          const id = `t${i}`;
          const l = losses.get(id) || 0;
          if (id === result.champion) assert.ok(l <= (reset ? 1 : 1), `n=${n}: champion lost ${l}`);
          else if (reset) assert.equal(l, 2, `n=${n} reset: ${id} lost ${l}`);
          else assert.ok(l === 2 || l === 1, `n=${n}: ${id} lost ${l}`);
        }
        const resetPlayed = rows.some((r) => r.elim_side === 'grand_final_reset');
        assert.equal(rows.length, expectedMatchCount(n, { reset: resetPlayed }), `n=${n} reset=${reset}`);
        if (!reset) assert.equal(resetPlayed, false);
        // A team's matches always come in rising round_number order.
        const byTeam = new Map();
        for (const r of rows.sort((x, y) => Number(x.id.slice(1)) - Number(y.id.slice(1)))) {
          for (const t of [r.team_a_id, r.team_b_id]) {
            if (byTeam.has(t)) assert.ok(r.round_number > byTeam.get(t), `n=${n}: ${t} round order`);
            byTeam.set(t, r.round_number);
          }
        }
      }
    }
  }
});

test('reset match only when the losers-bracket champion wins the Grand Final', () => {
  const top = (m) => (Number(m.team_a_id.slice(1)) < Number(m.team_b_id.slice(1)) ? m.team_a_id : m.team_b_id);
  // Better seed always wins: seed 1 wins the winners bracket and the final, no reset.
  let { rows, result } = playOut(8, { reset: true, pickWinner: top });
  assert.equal(result.champion, 't1');
  assert.equal(rows.some((r) => r.elim_side === 'grand_final_reset'), false);
  assert.equal(rows.length, 14);
  // Losers champion wins Grand Final 1, then loses the reset.
  ({ rows, result } = playOut(8, {
    reset: true,
    pickWinner: (m) => (m.elim_side === 'grand_final' ? m.team_b_id : top(m)),
  }));
  assert.equal(rows.some((r) => r.elim_side === 'grand_final_reset'), true);
  assert.equal(rows.length, 15);
  assert.equal(result.champion, 't1');
  // Same Grand Final result with one-match finals: the losers champion is champion.
  ({ rows, result } = playOut(8, {
    reset: false,
    pickWinner: (m) => (m.elim_side === 'grand_final' ? m.team_b_id : top(m)),
  }));
  assert.equal(rows.length, 14);
  assert.equal(result.champion, 't2');
});

test('a team that withdraws after Round 1 is walked over in each later match, and is out after two', () => {
  const ids = Array.from({ length: 8 }, (_, i) => `t${i + 1}`);
  // Seed 3 wins Round 1 (3 v 6), then withdraws.
  const teams = ids.map((id) => ({ id, withdrawn_at: id === 't3' ? '2026-01-01' : null }));
  const top = (m) => (Number(m.team_a_id.slice(1)) < Number(m.team_b_id.slice(1)) ? m.team_a_id : m.team_b_id);
  const { rows, result } = playOut(8, { reset: true, teams, pickWinner: top });
  const t3 = rows.filter((r) => r.team_a_id === 't3' || r.team_b_id === 't3');
  assert.equal(t3.length, 3);
  assert.equal(t3[0].winner_team_id, 't3');
  for (const r of t3.slice(1)) {
    assert.equal(r.result_type, 'forfeit');
    assert.notEqual(r.winner_team_id, 't3');
    assert.equal(r.auto_forfeit_team_id, 't3');
  }
  assert.equal(result.champion, 't1');
});

test('a double forfeit sends nobody on: both teams lose their next match by walkover', () => {
  const ids = Array.from({ length: 4 }, (_, i) => `t${i + 1}`);
  const { meta, ready } = planRound1(ids);
  const rows = toInsertRows(ready, BRACKET).map((r, i) => ({ ...r, id: `m${i}` }));
  // A1 is seed 1 v seed 4: both no-shows.
  Object.assign(rows[0], { status: 'completed', result_type: 'double_forfeit', score_a: 0, score_b: 0, winner_team_id: null });
  Object.assign(rows[1], { status: 'completed', result_type: 'played', winner_team_id: 't2' });
  const { ready: next } = resolveBracket(meta, rows, ids.map((id) => ({ id })));
  const w2 = next.find((r) => r.elim_side === 'winners_final');
  const l1 = next.find((r) => r.elim_side === 'losers');
  assert.equal(w2.status, 'completed');
  assert.equal(w2.winner_team_id, 't2');
  assert.equal(l1.status, 'completed');
  assert.equal(l1.winner_team_id, 't3');
});

test('generation plans every bracket with seeds and byes', () => {
  const brackets = [
    { id: 'b1', letter: 'A' },
    { id: 'b2', letter: 'B' },
  ];
  const teams = [
    ...Array.from({ length: 6 }, (_, i) => ({ id: `a${i + 1}`, bracket_id: 'b1' })),
    ...Array.from({ length: 4 }, (_, i) => ({ id: `b${i + 1}`, bracket_id: 'b2' })),
  ];
  const { rows, byes } = planDoubleEliminationRound1(brackets, teams, { reset: true });
  assert.deepEqual(
    rows.map((r) => r.match_code),
    ['A1', 'A2', 'B1', 'B2']
  );
  assert.deepEqual(
    byes.map((b) => `${b.bracket.letter}${b.seed}`),
    ['A1', 'A2']
  );
  // 6 teams, 8 spots: 4 v 5 and 3 v 6 play.
  assert.deepEqual(
    rows.filter((r) => r.bracket_id === 'b1').map((r) => [r.team_a_id, r.team_b_id]),
    [
      ['a4', 'a5'],
      ['a3', 'a6'],
    ]
  );
});

test('labels', () => {
  assert.equal(doubleEliminationLabel({ elim_side: 'winners', elim_round: 2 }), 'Winners Round 2');
  assert.equal(doubleEliminationLabel({ elim_side: 'losers_final', elim_round: 6 }), 'Losers Final');
  assert.equal(doubleEliminationLabel({ elim_side: 'grand_final_reset', elim_round: 2 }), 'Grand Final 2');
  assert.equal(doubleEliminationLabel({ round_number: 3 }), null);
});

test('tree: placeholders name the match they come from, byes show their team', () => {
  const teams = Array.from({ length: 6 }, (_, i) => ({ id: `t${i + 1}`, player1_name: `Player ${i + 1}` }));
  const { ready } = planRound1(teams.map((t) => t.id));
  const rows = toInsertRows(ready, BRACKET).map((r, i) => ({ ...r, id: `m${i}` }));
  const tree = buildDoubleEliminationTree('A', rows, teams);
  assert.equal(tree.kind, 'double');
  assert.deepEqual(
    tree.rounds.map((r) => r.label),
    ['Winners Round 1', 'Winners Round 2', 'Winners Final']
  );
  assert.deepEqual(
    tree.losers.map((r) => r.label),
    ['Losers Round 1', 'Losers Round 2', 'Losers Round 3', 'Losers Final']
  );
  const r1 = tree.rounds[0].matches;
  assert.equal(r1[0].isBareBye, true);
  assert.equal(r1[0].teamA.label, 'Player 1');
  const w2first = tree.rounds[1].matches[0];
  assert.equal(w2first.teamA.label, 'Player 1');
  assert.equal(w2first.teamB.label, 'Winner of A1');
  // Losers round 1 here is all byes: nobody drops from a bye.
  assert.ok(tree.losers[0].matches.every((m) => m.isBareBye || m.isEmpty));
  assert.equal(tree.finals.length, 2);
  assert.equal(tree.champion, null);
});

test('rows inserted together always share the same keys (walkover next to a normal match)', async () => {
  const { uniformMatchRows } = await import('./forfeit.js');
  const rows = uniformMatchRows([
    { bracket_id: 'b', team_a_id: 'x', team_b_id: 'y', status: 'scheduled', match_code: 'A25' },
    { bracket_id: 'b', team_a_id: 'p', team_b_id: 'q', status: 'completed', result_type: 'forfeit', score_a: 11, score_b: 0, winner_team_id: 'p', auto_forfeit_team_id: 'q', match_code: 'A26' },
  ]);
  assert.deepEqual(Object.keys(rows[0]).sort(), Object.keys(rows[1]).sort());
  assert.equal(rows[0].result_type, 'played');
  assert.equal(rows[0].winner_team_id, null);
  assert.equal(rows[1].result_type, 'forfeit');
});
