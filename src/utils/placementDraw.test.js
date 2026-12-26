import test from 'node:test';
import assert from 'node:assert/strict';
import { drawPlacement, placementMatches, placementStarted, usesPlacementDraw } from './placementDraw.js';
import { planDoubleEliminationRound1 } from './doubleElimination.js';

const entries = (n, club = () => null) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, player_name: `P${i + 1}`, club_name: club(i) }));

test('only Split Double Elimination uses the placement draw', () => {
  assert.equal(usesPlacementDraw({ format: 'Double Elimination', elim_style: 'split' }), true);
  assert.equal(usesPlacementDraw({ format: 'Double Elimination', elim_style: 'classic' }), false);
  assert.equal(usesPlacementDraw({ format: 'Round Robin', elim_style: 'split' }), false);
  assert.equal(usesPlacementDraw(undefined), false);
});

test('the announced matches are exactly the ones created', () => {
  for (const n of [4, 5, 7, 10, 16, 23]) {
    const order = drawPlacement(entries(n));
    const { matches, bye } = placementMatches(order);
    // What Confirm saves: one bracket with the teams in draw order.
    const teams = order.map((e) => ({ id: e.id, bracket_id: 'b' }));
    for (const opts of [{ grandFinal: true, reset: true }, { thirdPlace: true }]) {
      const { rows, byes } = planDoubleEliminationRound1([{ id: 'b', letter: 'A' }], teams, { style: 'split', ...opts });
      assert.deepEqual(matches.map((m) => [m.a.id, m.b.id]), rows.map((r) => [r.team_a_id, r.team_b_id]));
      assert.equal(bye?.id ?? null, byes[0]?.team.id ?? null);
    }
    assert.equal(matches.length, Math.floor(n / 2));
    assert.equal(Boolean(bye), n % 2 === 1);
    const seen = [...matches.flatMap((m) => [m.a.id, m.b.id]), ...(bye ? [bye.id] : [])];
    assert.equal(new Set(seen).size, n);
  }
});

test('clubmates are kept apart when the clubs allow it', () => {
  for (let run = 0; run < 60; run++) {
    const { matches } = placementMatches(drawPlacement(entries(16, (i) => `Club ${i % 4}`)));
    assert.ok(matches.every((m) => m.a.club_name !== m.b.club_name));
    const half = placementMatches(drawPlacement(entries(8, (i) => (i < 4 ? 'Blue' : 'red ')))).matches;
    assert.ok(half.every((m) => m.a.club_name !== m.b.club_name));
  }
});

test('one big club still draws everyone', () => {
  const { matches, bye } = placementMatches(drawPlacement(entries(9, () => 'Same')));
  assert.equal(matches.length, 4);
  assert.ok(bye);
});

test('drawing again is locked once a match is started or scored', () => {
  assert.equal(placementStarted([]), false);
  assert.equal(placementStarted([{ status: 'scheduled', started_at: null, score_a: null, score_b: null }]), false);
  assert.equal(placementStarted([{ status: 'in_progress' }]), true);
  assert.equal(placementStarted([{ status: 'scheduled' }, { status: 'completed', score_a: 11, score_b: 5 }]), true);
});
