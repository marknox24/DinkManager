import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverThumbPath, thumbSize } from './coverThumb.js';

test('coverThumbPath puts the small copy in a thumbs folder as webp', () => {
  assert.equal(coverThumbPath('ev-1/1797-poster.jpg'), 'ev-1/thumbs/1797-poster.webp');
  assert.equal(coverThumbPath('ev-1/1797-logo.png'), 'ev-1/thumbs/1797-logo.webp');
  assert.equal(coverThumbPath('ev-1/noext'), 'ev-1/thumbs/noext.webp');
  assert.equal(coverThumbPath('ev-1/my.poster.v2.jpeg'), 'ev-1/thumbs/my.poster.v2.webp');
});

test('coverThumbPath ignores empty, rootless and nested paths', () => {
  assert.equal(coverThumbPath(null), null);
  assert.equal(coverThumbPath(''), null);
  assert.equal(coverThumbPath('poster.jpg'), null);
  assert.equal(coverThumbPath('ev-1/'), null);
  assert.equal(coverThumbPath('ev-1/thumbs/a.webp'), null);
  assert.equal(coverThumbPath('ev-1/sub/a.jpg'), null);
});

test('thumbSize bounds the width and keeps the shape', () => {
  assert.deepEqual(thumbSize(1920, 1080), { width: 720, height: 405 });
  assert.deepEqual(thumbSize(1080, 1920), { width: 720, height: 1280 });
  assert.deepEqual(thumbSize(500, 300), { width: 500, height: 300 });
  assert.equal(thumbSize(0, 100), null);
});
