import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickPageBreaks } from './pdfBreaks.js';

const rows = (count, height, from = 0) =>
  Array.from({ length: count }, (_, i) => ({ top: from + i * height, bottom: from + (i + 1) * height }));

test('short content is one page', () => {
  assert.deepEqual(pickPageBreaks(500, 1000, rows(5, 100)), [0, 500]);
});

test('never cuts through a row', () => {
  const blocks = rows(30, 70); // 2100 tall, page 1000: 1000 falls inside row 14 (980-1050)
  const breaks = pickPageBreaks(2100, 1000, blocks);
  for (const y of breaks.slice(1, -1)) {
    assert.ok(!blocks.some((b) => b.top < y && y < b.bottom), `cut at ${y} splits a row`);
  }
  assert.deepEqual(breaks, [0, 980, 1960, 2100]);
});

test('each page stays within the page height', () => {
  const breaks = pickPageBreaks(5000, 1000, rows(71, 70));
  for (let i = 1; i < breaks.length; i += 1) assert.ok(breaks[i] - breaks[i - 1] <= 1000);
});

test('a cut that lands in a gap is kept', () => {
  assert.deepEqual(pickPageBreaks(1500, 1000, rows(10, 100)), [0, 1000, 1500]);
});

test('an element taller than a page does not block the export', () => {
  assert.deepEqual(pickPageBreaks(2500, 1000, [{ top: 0, bottom: 2500 }]), [0, 1000, 2000, 2500]);
});

test('falls back to a hard cut when the only safe point leaves the page mostly empty', () => {
  // One 900-tall box starting at 100: the only safe point under 1000 is 100.
  assert.deepEqual(pickPageBreaks(1600, 1000, [{ top: 100, bottom: 1000.5 }]), [0, 1000, 1600]);
});

test('nested blocks: the outer box and its text both stay whole', () => {
  const blocks = [...rows(13, 70), { top: 950, bottom: 1060 }, { top: 980, bottom: 1010 }];
  const breaks = pickPageBreaks(1200, 1000, blocks);
  assert.equal(breaks[1], 950);
});
