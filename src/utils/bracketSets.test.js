import test from 'node:test';
import assert from 'node:assert/strict';
import { bracketCourtMap, bracketCourtOf, bracketSetOf, bracketSets, categoryCourts, compareForPlay, planCourtsAcrossCategories, playOrderSummary, poolLetters, setsEnabled } from './bracketSets.js';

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

test('one court per bracket: auto-assign in turn, manual picks kept, stale picks fall back', () => {
  const event = { num_courts: 3 };
  const five = ['A', 'B', 'C', 'D', 'E'];
  const courts = (cat, ev = event) => Object.fromEntries(bracketCourtMap(cat, ev, five));
  assert.deepEqual(courts({ bracket_courts: {} }), { A: 1, B: 2, C: 3, D: 1, E: 2 });
  // A manual pick wins; the rest fill the least-used courts.
  assert.deepEqual(courts({ bracket_courts: { A: 3 } }), { A: 3, B: 1, C: 2, D: 1, E: 2 });
  // A pick for a court the category no longer has is ignored.
  assert.deepEqual(courts({ bracket_courts: { A: 9 } }), { A: 1, B: 2, C: 3, D: 1, E: 2 });
  // Only the category's own courts are used.
  assert.deepEqual(courts({ bracket_courts: {}, court_numbers: [2, 3] }), { A: 2, B: 3, C: 2, D: 3, E: 2 });
  assert.equal(bracketCourtOf({ bracket_courts: {} }, event, 'D', five), 1);
  assert.equal(bracketCourtOf({}, event, 'D', five), null);
});

test('one court per bracket: a court finishes one bracket, then plays the next', () => {
  const event = { num_courts: 3 };
  const five = ['A', 'B', 'C', 'D', 'E'];
  const cat = { bracket_courts: {}, brackets_at_once: 1 };
  assert.deepEqual(
    bracketSets(cat, five, event).map((s) => s.letters.join('')),
    ['ABC', 'DE']
  );
  assert.equal(bracketSetOf(cat, 'D', five, event), 1);
  assert.equal(bracketSetOf(cat, 'PO', five, event), 2);
  assert.equal(setsEnabled(cat), false);
  const m = (letter, round, code) => ({ bracket_letter: letter, round_number: round, match_code: code });
  const rows = [m('D', 1, 'D1'), m('A', 2, 'A3'), m('A', 1, 'A1'), m('E', 1, 'E1')];
  assert.deepEqual(
    [...rows].sort(compareForPlay(cat, five, event)).map((r) => r.match_code),
    ['A1', 'A3', 'D1', 'E1']
  );
  assert.equal(playOrderSummary(cat, event, five), 'One court per bracket: A→1, B→2, C→3, D→1, E→2');
});

test('court plan across categories: blocks sized by bracket count', () => {
  const six = [1, 2, 3, 4, 5, 6];
  assert.deepEqual(
    planCourtsAcrossCategories(
      [
        { id: 'men', letters: ['A', 'B', 'C'] },
        { id: 'women', letters: ['A', 'B', 'C'] },
      ],
      six
    ),
    { men: { A: 1, B: 2, C: 3 }, women: { A: 4, B: 5, C: 6 } }
  );
  // 5 + 2 brackets on 4 courts: 3 courts and 1 court.
  assert.deepEqual(
    planCourtsAcrossCategories(
      [
        { id: 'men', letters: ['A', 'B', 'C', 'D', 'E'] },
        { id: 'women', letters: ['A', 'B'] },
      ],
      [1, 2, 3, 4]
    ),
    { men: { A: 1, B: 2, C: 3, D: 1, E: 2 }, women: { A: 4, B: 4 } }
  );
  // More courts than brackets: spare courts stay free.
  assert.deepEqual(planCourtsAcrossCategories([{ id: 'x', letters: ['A', 'B'] }], six), { x: { A: 1, B: 2 } });
  // Fewer courts than categories: brackets take the next court in turn.
  assert.deepEqual(
    planCourtsAcrossCategories(
      [
        { id: 'a', letters: ['A'] },
        { id: 'b', letters: ['A'] },
        { id: 'c', letters: ['A'] },
      ],
      [1, 2]
    ),
    { a: { A: 1 }, b: { A: 2 }, c: { A: 1 } }
  );
});
