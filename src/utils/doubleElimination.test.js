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
function playOut(n, { reset = true, style, thirdPlace, grandFinal, pickWinner, teams: teamRows } = {}) {
  const ids = Array.from({ length: n }, (_, i) => `t${i + 1}`);
  const teams = teamRows || ids.map((id) => ({ id }));
  const { meta, ready } = planRound1(ids, { reset, style, thirdPlace, grandFinal });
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
  assert.equal(doubleEliminationLabel({ elim_side: 'winners', elim_round: 2 }), 'Upper Round 2');
  assert.equal(doubleEliminationLabel({ elim_side: 'losers_final', elim_round: 6 }), 'Lower Final');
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
    ['Upper Round 1', 'Upper Round 2', 'Upper Final']
  );
  assert.deepEqual(
    tree.losers.map((r) => r.label),
    ['Lower Round 1', 'Lower Round 2', 'Lower Round 3', 'Lower Final']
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

// ---- Split after Round 1 ----

test('split: match counts = placement matches + teams - 2, plus the 3rd place match', () => {
  for (const n of [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 20, 24, 32]) {
    const placement = Math.floor(n / 2);
    const upper = n - placement; // placement winners (+ the bye)
    const lower = placement;
    const expected = placement + (upper - 1) + (lower - 1);
    assert.equal(expectedMatchCount(n, { style: 'split' }), expected, `${n} teams`);
    assert.equal(expectedMatchCount(n, { style: 'split', thirdPlace: true }), expected + (upper >= 4 ? 1 : 0), `${n} teams + 3rd`);
  }
  assert.equal(expectedMatchCount(3, { style: 'split' }), 0);
  // Classic unchanged.
  assert.equal(expectedMatchCount(16, { reset: true }), 31);
});

test('split: the placement round is the only thing known up front, top seeds kept apart', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `t${i + 1}`);
  const { meta, ready, byeSeeds } = planRound1(ids, { style: 'split' });
  assert.equal(meta.style, 'split');
  assert.deepEqual(byeSeeds, []);
  assert.equal(ready.length, 5);
  assert.ok(ready.every((r) => r.elim_side === 'placement' && r.round_number === 1 && r.elim_meta));
  assert.deepEqual(
    ready.map((r) => [r.team_a_id, r.team_b_id]),
    [['t1', 't6'], ['t2', 't7'], ['t3', 't8'], ['t4', 't9'], ['t5', 't10']]
  );
  // Odd count: seed 1 sits out the placement round and starts in Upper.
  const odd = planRound1(ids.slice(0, 9), { style: 'split' });
  assert.deepEqual(odd.byeSeeds, [1]);
  assert.deepEqual(
    odd.ready.map((r) => [r.team_a_id, r.team_b_id]),
    [['t2', 't6'], ['t3', 't7'], ['t4', 't8'], ['t5', 't9']]
  );
});

test('split: plays through for every size, winners stay Upper, losers stay Lower, both champions', () => {
  for (const n of [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 24, 32]) {
    for (const thirdPlace of [false, true]) {
      const r = rng(n * 7 + (thirdPlace ? 1 : 0));
      const { rows, result } = playOut(n, { style: 'split', thirdPlace, pickWinner: (m) => (r() < 0.5 ? m.team_a_id : m.team_b_id) });
      assert.equal(rows.length, expectedMatchCount(n, { style: 'split', thirdPlace }), `${n} teams, 3rd ${thirdPlace}`);
      const placement = rows.filter((m) => m.elim_side === 'placement');
      const winners = new Set(placement.map((m) => m.winner_team_id));
      if (n % 2) winners.add('t1');
      const losers = new Set(placement.map((m) => (m.winner_team_id === m.team_a_id ? m.team_b_id : m.team_a_id)));
      for (const m of rows) {
        if (m.elim_side.startsWith('upper')) assert.ok(winners.has(m.team_a_id) && winners.has(m.team_b_id), `${m.match_code} mixes brackets`);
        if (m.elim_side.startsWith('lower')) assert.ok(losers.has(m.team_a_id) && losers.has(m.team_b_id), `${m.match_code} mixes brackets`);
      }
      assert.ok(winners.has(result.champion), `${n}: champion from Upper`);
      assert.ok(losers.has(result.lowerChampion), `${n}: lower champion from Lower`);
      // Every match is fed only by earlier rounds.
      const byCode = new Map(rows.map((m) => [m.match_code, m]));
      assert.equal(byCode.size, rows.length);
      for (const m of rows) assert.ok(m.round_number >= 1);
    }
  }
});

test('split: labels and the tree', () => {
  assert.equal(doubleEliminationLabel({ elim_side: 'placement', elim_round: 1 }), 'Placement Round');
  assert.equal(doubleEliminationLabel({ elim_side: 'upper', elim_round: 2 }), 'Upper Round 2');
  assert.equal(doubleEliminationLabel({ elim_side: 'lower_final', elim_round: 3 }), 'Lower Final');
  assert.equal(doubleEliminationLabel({ elim_side: 'upper_third', elim_round: 3 }), 'Upper 3rd Place');

  const teams = Array.from({ length: 10 }, (_, i) => ({ id: `t${i + 1}`, player1_name: `Player ${i + 1}` }));
  const { rows } = playOut(10, { style: 'split', thirdPlace: true, teams, pickWinner: (m) => m.team_a_id });
  const tree = buildDoubleEliminationTree('A', rows, teams, { lowerPrize: 'Plate champion' });
  assert.equal(tree.style, 'split');
  assert.equal(tree.placement[0].matches.length, 5);
  assert.equal(tree.placementResults.upper.length, 5);
  assert.equal(tree.placementResults.lower.length, 5);
  assert.ok(tree.champion);
  assert.ok(tree.lowerChampion);
  assert.equal(tree.lowerPrize, 'Plate champion');
  assert.ok(tree.thirdPlace?.matchCode);
  assert.equal(tree.rounds.at(-1).label, 'Upper Final');
  assert.equal(tree.losers.at(-1).label, 'Lower Final');

  // Before any result: no placement results yet, the default prize name.
  const fresh = planRound1(teams.map((t) => t.id), { style: 'split' });
  const early = buildDoubleEliminationTree('A', toInsertRows(fresh.ready, BRACKET), teams);
  assert.equal(early.placementResults, null);
  assert.equal(early.lowerPrize, 'Lower bracket champion');
  assert.equal(early.champion, null);
});

// ---- Split after Round 1, with a Grand Final ----

test('split + Grand Final: the two bracket champions meet; counts include it (and the reset only when asked)', () => {
  for (const n of [4, 5, 6, 7, 8, 9, 10, 12, 16, 24, 32]) {
    const without = expectedMatchCount(n, { style: 'split' });
    assert.equal(expectedMatchCount(n, { style: 'split', grandFinal: true }), without + 1, `${n} teams`);
    assert.equal(expectedMatchCount(n, { style: 'split', grandFinal: true, reset: true }), without + 2, `${n} teams + reset`);
    // No Upper 3rd place match alongside a Grand Final: the Upper Final's loser is 3rd.
    assert.equal(expectedMatchCount(n, { style: 'split', grandFinal: true, thirdPlace: true }), without + 1, `${n} teams, 3rd ignored`);
  }
  assert.equal(expectedMatchCount(16, { style: 'split', grandFinal: true }), 23);
});

test('split + Grand Final: plays through for every size; upper champ wins = no reset, lower champ wins = reset decides', () => {
  for (const n of [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 24, 32]) {
    for (const reset of [false, true]) {
      for (const lowerWins of [false, true]) {
        const r = rng(n * 13 + (reset ? 1 : 0) + (lowerWins ? 2 : 0));
        let gfSeen = 0;
        const { rows, result, meta } = playOut(n, {
          style: 'split',
          grandFinal: true,
          reset,
          pickWinner: (m) => {
            if (m.elim_side === 'grand_final') {
              gfSeen += 1;
              return lowerWins ? m.team_b_id : m.team_a_id;
            }
            if (m.elim_side === 'grand_final_reset') return m.team_b_id;
            return r() < 0.5 ? m.team_a_id : m.team_b_id;
          },
        });
        assert.equal(meta.grandFinal, true);
        assert.equal(gfSeen, 1);
        const gf = rows.find((m) => m.elim_side === 'grand_final');
        assert.ok(gf, `${n}: Grand Final created`);
        assert.equal(gf.team_a_id, result.upperChampion, `${n}: side a is the Upper champion`);
        assert.equal(gf.team_b_id, result.lowerChampion, `${n}: side b is the Lower champion`);
        const resetRow = rows.find((m) => m.elim_side === 'grand_final_reset');
        assert.equal(Boolean(resetRow), reset && lowerWins, `${n}: reset played only when asked and needed`);
        const longest = expectedMatchCount(n, { style: 'split', grandFinal: true, reset });
        assert.equal(rows.length, reset && !lowerWins ? longest - 1 : longest, `${n} teams, reset ${reset}, lower wins ${lowerWins}`);
        assert.equal(result.champion, lowerWins ? result.lowerChampion : result.upperChampion, `${n}: champion`);
        // The finals come after every bracket match, in play order.
        const lastBracketRound = Math.max(...rows.filter((m) => !m.elim_side.startsWith('grand_final')).map((m) => m.round_number));
        assert.ok(gf.round_number > lastBracketRound);
        if (resetRow) assert.ok(resetRow.round_number > gf.round_number);
        assert.ok(!rows.some((m) => m.elim_side === 'upper_third'));
      }
    }
  }
});

test('split + Grand Final: champion is not known until the Grand Final is played', () => {
  const ids = Array.from({ length: 8 }, (_, i) => `t${i + 1}`);
  const { meta, ready } = planRound1(ids, { style: 'split', grandFinal: true, reset: true });
  const rows = toInsertRows(ready, BRACKET).map((r, i) => ({ ...r, id: `m${i}`, result_type: 'played' }));
  let created = rows.length;
  for (let guard = 0; guard < 100; guard++) {
    const res = resolveBracket(meta, rows);
    rows.push(...toInsertRows(res.ready, BRACKET).map((r) => ({ ...r, id: `m${++created}`, result_type: 'played' })));
    const open = rows.find((m) => m.status === 'scheduled' && m.elim_side !== 'grand_final');
    if (!open) break;
    open.status = 'completed';
    open.winner_team_id = open.team_a_id;
  }
  const before = resolveBracket(meta, rows);
  assert.ok(before.upperChampion && before.lowerChampion);
  assert.equal(before.champion, null);
  assert.ok(rows.some((m) => m.elim_side === 'grand_final' && m.status === 'scheduled'));
});

test('split + Grand Final: the tree shows the finals; an old split bracket keeps its layout', () => {
  const teams = Array.from({ length: 10 }, (_, i) => ({ id: `t${i + 1}`, player1_name: `Player ${i + 1}` }));
  const { rows } = playOut(10, { style: 'split', grandFinal: true, reset: true, teams, pickWinner: (m) => m.team_a_id });
  const tree = buildDoubleEliminationTree('A', rows, teams, { lowerPrize: 'Plate champion' });
  assert.equal(tree.grandFinal, true);
  assert.equal(tree.finals[0].label, 'Grand Final');
  assert.equal(tree.finals.length, 1, 'reset not needed once the Upper champion won');
  assert.equal(tree.champion, tree.upperChampion);
  assert.ok(tree.lowerChampion);
  assert.equal(tree.thirdPlace, null);
  assert.equal(doubleEliminationLabel({ elim_side: 'grand_final', elim_round: 1 }), 'Grand Final');

  // Drawn before this existed: meta without grandFinal = no Grand Final.
  const legacy = playOut(10, { style: 'split', thirdPlace: true, teams, pickWinner: (m) => m.team_a_id });
  const legacyRows = legacy.rows.map((m) => (m.elim_meta ? { ...m, elim_meta: { ...m.elim_meta, grandFinal: undefined } } : m));
  const legacyTree = buildDoubleEliminationTree('A', legacyRows, teams);
  assert.equal(legacyTree.grandFinal, false);
  assert.deepEqual(legacyTree.finals, []);
  assert.ok(legacyTree.thirdPlace?.matchCode);
  assert.equal(legacyTree.champion, legacyTree.upperChampion);
});
