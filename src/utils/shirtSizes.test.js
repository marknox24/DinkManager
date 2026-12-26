import test from 'node:test';
import assert from 'node:assert/strict';
import { shirtItems, tallyShirtSizes } from './shirtSizes.js';

test('one shirt per player, with its claim', () => {
  assert.deepEqual(shirtItems({ player_name: 'Ana', player1_shirt_size: 'M' }), [{ key: 'player1', name: 'Ana', size: 'M', claimedAt: null }]);
  const pair = shirtItems({ player_name: 'Ana', player2_name: 'Bea', player2_shirt_size: 'L', shirts_claimed: { player2: 'T' } });
  assert.deepEqual(pair.map((s) => [s.key, s.size, s.claimedAt]), [['player1', null, null], ['player2', 'L', 'T']]);
});

test('a team has one shirt per rostered player, keyed by name', () => {
  const items = shirtItems({ player_name: 'Team R', roster: [{ name: 'Ana  Niño', shirt: 'S' }, { name: 'Ben' }, { name: ' ' }], shirts_claimed: { 'ana niño': 'T' } });
  assert.deepEqual(items.map((s) => [s.key, s.size, s.claimedAt]), [['ana niño', 'S', 'T'], ['ben', null, null]]);
  assert.deepEqual(shirtItems({ player_name: 'Team R', roster: [] }, { team: true }), []);
});

test('the tally counts claimed shirts, leaving out denied entries', () => {
  const rows = [
    { status: 'approved', player_name: 'A', player1_shirt_size: 'M', shirts_claimed: { player1: 'T' } },
    { status: 'denied', player_name: 'B', player1_shirt_size: 'M', shirts_claimed: { player1: 'T' } },
    { status: 'approved', player_name: 'C' },
  ];
  const t = tallyShirtSizes(rows);
  assert.deepEqual([t.total, t.missing, t.claimed], [1, 1, 1]);
});
