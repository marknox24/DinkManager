import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE_SEQUENCES, autoSequence, checkSequence, isValidSequence, sequenceFor, sequenceRounds } from './matchSequence.js';
import { planRoundRobin } from './scheduling.js';

test('the sample 5- and 6-team sequences are complete round robins with no repeats', () => {
  assert.equal(isValidSequence(SAMPLE_SEQUENCES[5], 5), true);
  assert.equal(isValidSequence(SAMPLE_SEQUENCES[6], 6), true);
});

test('the automatic order is a complete round robin too', () => {
  for (let n = 3; n <= 12; n++) assert.equal(isValidSequence(autoSequence(n), n), true, `n=${n}`);
});

test('a repeated matchup is caught, along with the pair it pushed out', () => {
  const seq = SAMPLE_SEQUENCES[5].map((p) => [...p]);
  seq[9] = [1, 2]; // 2v5 replaced by a second 1v2
  const c = checkSequence(seq, 5);
  assert.deepEqual(c.repeats, [9]);
  assert.deepEqual(c.missing, [[2, 5]]);
  assert.equal(c.ok, false);
});

test('invalid rows: same team twice, or a team the pool does not have', () => {
  const c = checkSequence([[1, 1], [2, 6]], 5);
  assert.deepEqual(c.invalid, [0, 1]);
});

test('back-to-back games are flagged as a warning only', () => {
  const c = checkSequence(SAMPLE_SEQUENCES[5], 5);
  assert.equal(c.ok, true);
  assert.deepEqual(c.backToBack, []); // the sample never has a team play twice in a row
  const c2 = checkSequence([[1, 2], [1, 3], [2, 3]], 3);
  assert.equal(c2.ok, true);
  assert.deepEqual(c2.backToBack.map((b) => b.team), [1, 3]);
});

test('saved sequences are only used when complete', () => {
  assert.equal(sequenceFor({ 5: SAMPLE_SEQUENCES[5] }, 5), SAMPLE_SEQUENCES[5]);
  assert.equal(sequenceFor({ 5: SAMPLE_SEQUENCES[5].slice(1) }, 5), null);
  assert.equal(sequenceFor(null, 5), null);
});

test('rounds are chunks of floor(n/2) matches', () => {
  assert.deepEqual(sequenceRounds(SAMPLE_SEQUENCES[6], 6)[1], [[1, 3], [2, 5], [4, 6]]);
  assert.equal(sequenceRounds(SAMPLE_SEQUENCES[5], 5).length, 5);
});

test('generating with a custom order follows it exactly, coded A1, A2…', () => {
  const ids = ['t1', 't2', 't3', 't4', 't5'];
  const rows = planRoundRobin([{ id: 'A', letter: 'A' }], { A: ids }, false, {}, { A: SAMPLE_SEQUENCES[5] });
  assert.deepEqual(
    rows.map((r) => [r.match_code, r.team_a_id, r.team_b_id]),
    SAMPLE_SEQUENCES[5].map(([a, b], i) => [`A${i + 1}`, `t${a}`, `t${b}`])
  );
});

test('two brackets with a custom order still interleave round by round', () => {
  const rows = planRoundRobin(
    [
      { id: 'A', letter: 'A' },
      { id: 'B', letter: 'B' },
    ],
    { A: ['a1', 'a2', 'a3', 'a4', 'a5'], B: ['b1', 'b2', 'b3', 'b4', 'b5'] },
    false,
    {},
    { A: SAMPLE_SEQUENCES[5], B: SAMPLE_SEQUENCES[5] }
  );
  assert.deepEqual(
    rows.slice(0, 4).map((r) => r.match_code),
    ['A1', 'A2', 'B1', 'B2']
  );
});

test('a custom order is ignored for a pool of a different size', () => {
  const ids = ['t1', 't2', 't3', 't4'];
  const auto = planRoundRobin([{ id: 'A', letter: 'A' }], { A: ids }, false, {});
  const withSeq = planRoundRobin([{ id: 'A', letter: 'A' }], { A: ids }, false, {}, { A: null });
  assert.deepEqual(withSeq, auto);
});
