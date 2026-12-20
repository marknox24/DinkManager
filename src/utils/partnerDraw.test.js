import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  drawPartners,
  findPartner,
  pairRating,
  pairsAsEntries,
  pairsFromRegistrations,
  ratingBands,
  revealDurationMs,
  revealState,
  REVEAL_LEAD_MS,
  REVEAL_STEP_MS,
  swapPlayers,
} from './partnerDraw.js';

const player = (i, rating = null, club = null) => ({ id: `p${String(i).padStart(3, '0')}`, player_name: `Player ${i}`, player_rating: rating, club_name: club });

test('every player is paired exactly once', () => {
  for (let n = 2; n <= 40; n += 2) {
    const players = Array.from({ length: n }, (_, i) => player(i, 2.5 + (i % 7) * 0.25));
    for (const balance of [false, true]) {
      const pairs = drawPartners(players, { balance });
      assert.equal(pairs.length, n / 2);
      const ids = pairs.flatMap((p) => [p.a.id, p.b.id]);
      assert.equal(new Set(ids).size, n);
      assert.ok(pairs.every((p) => p.a.id !== p.b.id));
    }
  }
});

test('an odd count is refused', () => {
  assert.throws(() => drawPartners([player(1), player(2), player(3)]), /even number/);
});

test('balanced pairs keep the average ratings close together', () => {
  for (let run = 0; run < 1000; run++) {
    const n = 2 * (2 + Math.floor(Math.random() * 15));
    const players = Array.from({ length: n }, (_, i) => player(i, Math.round((2 + Math.random() * 3) * 4) / 4));
    const avgs = drawPartners(players, { balance: true }).map(pairRating);
    const spread = Math.max(...avgs) - Math.min(...avgs);
    const ratings = players.map((p) => p.player_rating);
    // Never wider than half of the field's own range.
    assert.ok(spread <= (Math.max(...ratings) - Math.min(...ratings)) / 2 + 1e-9, `spread ${spread}`);
  }
});

test('balanced mode pairs the strongest with the weakest', () => {
  const players = [player(1, 5), player(2, 4), player(3, 3), player(4, 2)];
  const pairs = drawPartners(players, { balance: true });
  const partnerOf = (id) => pairs.map((p) => (p.a.id === id ? p.b.id : p.b.id === id ? p.a.id : null)).find(Boolean);
  assert.equal(partnerOf('p001'), 'p004');
  assert.equal(partnerOf('p002'), 'p003');
});

test('unrated players count as the middle rating', () => {
  const players = [player(1, 5), player(2, null), player(3, 3), player(4, null)];
  const pairs = drawPartners(players, { balance: true });
  assert.equal(pairs.length, 2);
  assert.equal(new Set(pairs.flatMap((p) => [p.a.id, p.b.id])).size, 4);
});

test('clubmates are separated when a swap can fix it', () => {
  for (let run = 0; run < 200; run++) {
    const players = [player(1, 4, 'Alpha'), player(2, 4, 'Alpha'), player(3, 3, 'Beta'), player(4, 3, 'Beta'), player(5, 3.5, 'Gamma'), player(6, 3.5, 'Gamma')];
    const pairs = drawPartners(players, { avoidSameClub: true });
    for (const p of pairs) assert.notEqual(p.a.club_name, p.b.club_name);
  }
});

test('swapPlayers swaps two players between pairs', () => {
  const pairs = [
    { a: player(1), b: player(2) },
    { a: player(3), b: player(4) },
  ];
  const out = swapPlayers(pairs, 'p002', 'p003');
  assert.deepEqual(out.map((p) => [p.a.id, p.b.id]), [
    ['p001', 'p003'],
    ['p002', 'p004'],
  ]);
  assert.deepEqual(pairs[0].b.id, 'p002');
});

test('saved pairs come back in reveal order, lower id as player 1', () => {
  const regs = [
    { ...player(4), partner_registration_id: 'p001', partner_order: 2 },
    { ...player(1), partner_registration_id: 'p004', partner_order: 2 },
    { ...player(2), partner_registration_id: 'p003', partner_order: 1 },
    { ...player(3), partner_registration_id: 'p002', partner_order: 1 },
    { ...player(5) },
  ];
  const pairs = pairsFromRegistrations(regs);
  assert.deepEqual(pairs.map((p) => [p.order, p.a.id, p.b.id]), [
    [1, 'p002', 'p003'],
    [2, 'p001', 'p004'],
  ]);
  const entries = pairsAsEntries(regs);
  assert.deepEqual(entries.map((e) => [e.id, e.player_name, e.player2_name, e.registration2_id]), [
    ['p002', 'Player 2', 'Player 3', 'p003'],
    ['p001', 'Player 1', 'Player 4', 'p004'],
  ]);
});

test('reveal timing', () => {
  const t0 = Date.parse('2026-12-20T10:00:00Z');
  const at = new Date(t0).toISOString();
  assert.deepEqual(revealState(5, null, t0), { shown: 0, current: null, done: false, started: false });
  assert.deepEqual(revealState(5, at, t0 - 1000), { shown: 0, current: null, done: false, started: false });
  assert.deepEqual(revealState(5, at, t0 + 100), { shown: 0, current: null, done: false, started: true });
  assert.deepEqual(revealState(5, at, t0 + REVEAL_LEAD_MS), { shown: 1, current: 0, done: false, started: true });
  assert.deepEqual(revealState(5, at, t0 + REVEAL_LEAD_MS + REVEAL_STEP_MS * 2 + 10), { shown: 3, current: 2, done: false, started: true });
  assert.deepEqual(revealState(5, at, t0 + revealDurationMs(5)), { shown: 5, current: null, done: true, started: true });
});

test('find my partner and rating bands', () => {
  const pairs = [{ a: player(1, 3.25), b: player(12, 4) }];
  const hits = findPartner(pairs, 'player 12');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].partner.id, 'p001');
  assert.deepEqual(findPartner(pairs, 'p'), []);
  const bands = ratingBands([player(1, 3.25), player(2, 3.75), player(3, null), player(4, 3.4)]);
  assert.deepEqual(bands.map(([k, v]) => [k, v.length]), [
    ['3.5', 1],
    ['3.0', 2],
    ['Unrated', 1],
  ]);
});
