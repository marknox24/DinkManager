import test from 'node:test';
import assert from 'node:assert/strict';
import { boardLayout, fitScale, tvName } from './tvFit.js';

test('placement cards always fit a TV, whatever the count', () => {
  for (const [width, height] of [[1860, 900], [1300, 600], [980, 560]]) {
    for (let count = 2; count <= 32; count++) {
      const { cols, font } = boardLayout({ count, width, height, lines: 5 });
      const rows = Math.ceil(count / cols);
      if (font > 11) assert.ok(rows * font * 5 * 1.35 + 16 * (rows - 1) <= height + 1, `${count} on ${width}x${height}`);
      assert.ok(cols >= 1 && cols <= count);
    }
  }
});

test('text stays readable for 10 matches on a 1080p screen', () => {
  assert.ok(boardLayout({ count: 10, width: 1860, height: 880, lines: 7 }).font >= 20);
});

test('a bracket scales to fit both ways', () => {
  assert.equal(fitScale({ width: 1800, height: 900, contentHeight: 1800, minWidth: 900 }), 0.5);
  assert.equal(fitScale({ width: 1000, height: 900, contentHeight: 450, minWidth: 1000 }), 1);
  assert.equal(fitScale({ width: 5000, height: 5000, contentHeight: 100, minWidth: 100 }), 1.7);
  assert.equal(fitScale({ width: 0, height: 900, contentHeight: 100, minWidth: 100 }), 1);
});

test('long pairs keep both players on one line', () => {
  assert.equal(tvName('Jun Cruz & Lea Lim'), 'Jun Cruz & Lea Lim');
  assert.equal(tvName('Maria Cristina Villanueva & Alexandra Cruz'), 'Maria\u00A0V. & Alexandra\u00A0C.');
  assert.equal(tvName('Bartholomew & Maria Cristina Delos Santos'), 'Bartholomew & Maria\u00A0S.');
  assert.equal(tvName(null), null);
});
