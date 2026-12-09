import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkScores, cleanScore } from './scoreEntry.js';

test('score boxes keep digits only, up to two', () => {
  assert.equal(cleanScore('11'), '11');
  assert.equal(cleanScore('1a1'), '11');
  assert.equal(cleanScore('115'), '11');
  assert.equal(cleanScore('-3'), '3');
  assert.equal(cleanScore(undefined), '');
});

test('scores need both sides and a winner', () => {
  assert.equal(checkScores('', '7').error, 'Enter a score for both sides.');
  assert.equal(checkScores('9', '9').error, 'The scores are tied. A match needs a winner.');
  assert.deepEqual(checkScores('11', '7'), { sA: 11, sB: 7, error: null });
  assert.deepEqual(checkScores('0', '11'), { sA: 0, sB: 11, error: null });
});
