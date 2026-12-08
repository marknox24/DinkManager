import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetBanner } from './scoreSheets.js';

test('sheet banners: by round normally, by court and bracket with one court per bracket', () => {
  const m = (round, group) => ({ round_number: round, ...(group ? { sheet_group: group } : {}) });
  assert.equal(sheetBanner(m(1)), 'Round 1');
  assert.equal(sheetBanner(m(1), m(1)), null);
  assert.equal(sheetBanner(m(2), m(1)), 'Round 2');
  assert.equal(sheetBanner(m(1, 'Court 1 · Bracket A')), 'Court 1 · Bracket A · Round 1');
  assert.equal(sheetBanner(m(1, 'Court 1 · Bracket A'), m(1, 'Court 1 · Bracket A')), null);
  assert.equal(sheetBanner(m(1, 'Court 1 · Bracket D'), m(3, 'Court 1 · Bracket A')), 'Court 1 · Bracket D · Round 1');
});
