import test from 'node:test';
import assert from 'node:assert/strict';
import { bracketSetOf, bracketSets, categoryCourts, compareForPlay, playOrderSummary, poolLetters } from './bracketSets.js';

const EIGHT = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const sets = (size, letters) => bracketSets({ brackets_at_once: size }, letters).map((s) => s.letters.join(''));

test('pools split into sets of the chosen size, any number of brackets', () => {
  assert.deepEqual(sets(3, EIGHT), ['ABC', 'DEF', 'GH']);
  assert.deepEqual(sets(3, ['A', 'B']), ['AB']);
  assert.deepEqual(sets(2, ['A', 'B', 'C', 'D', 'E']), ['AB', 'CD', 'E']);
  assert.deepEqual(sets(1, ['A', 'B', 'C']), ['A', 'B', 'C']);
  assert.deepEqual(sets(null, EIGHT), ['ABCDEFGH']);
});

test('pool letters skip the playoff bracket and sort past Z', () => {
  assert.deepEqual(poolLetters([{ bracket_letter: 'B' }, { bracket_letter: 'PO' }, { bracket_letter: 'AA' }, { letter: 'A' }, 'B']), ['A', 'B', 'AA']);
});

test('playoff matches come after every set; sets off keep the old order', () => {
  const cat = { brackets_at_once: 3 };
  assert.equal(bracketSetOf(cat, 'D', EIGHT), 1);
  assert.equal(bracketSetOf(cat, 'PO', EIGHT), 3);
  assert.equal(bracketSetOf({}, 'H', EIGHT), 0);
  assert.equal(bracketSetOf({}, 'PO', EIGHT), 1);

  const m = (letter, round, code) => ({ bracket_letter: letter, round_number: round, match_code: code });
  const rows = [m('D', 1, 'D1'), m('A', 2, 'A3'), m('A', 1, 'A1'), m('B', 1, 'B1'), m('PO', 4, 'SF1')];
  const order = (cat) => [...rows].sort(compareForPlay(cat, EIGHT)).map((r) => r.match_code);
  assert.deepEqual(order({ brackets_at_once: 3 }), ['A1', 'B1', 'A3', 'D1', 'SF1']);
  assert.deepEqual(order({}), ['A1', 'B1', 'D1', 'A3', 'SF1']);
});

test("a category's courts drop ones the event no longer has", () => {
  const event = { num_courts: 4 };
  assert.deepEqual(categoryCourts({ court_numbers: [3, 1, 2] }, event), [1, 2, 3]);
  assert.deepEqual(categoryCourts({ court_numbers: [2, 6] }, event), [2]);
  assert.deepEqual(categoryCourts({ court_numbers: [7] }, event), [1, 2, 3, 4]);
  assert.deepEqual(categoryCourts({}, { num_courts: 6, entitlement_courts: 2 }), [1, 2]);
});

test('the summary names the sets, courts and start time', () => {
  const event = { num_courts: 6 };
  assert.equal(
    playOrderSummary({ brackets_at_once: 3, court_numbers: [1, 2, 3], start_time: '08:00:00' }, event, EIGHT),
    'Set 1: A, B, C → Set 2: D, E, F → Set 3: G, H · Courts 1–3 · from 8:00 AM'
  );
  assert.equal(playOrderSummary({}, event, EIGHT), null);
  assert.equal(playOrderSummary({ court_numbers: [2, 4] }, event, EIGHT), 'Courts 2, 4');
});
