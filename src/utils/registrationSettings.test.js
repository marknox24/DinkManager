import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_UPLOAD_BYTES, assertUploadSize, formatBytes, uploadTooLargeMessage } from './uploadLimits.js';
import { DEFAULT_SHIRT_SIZES, offeredShirtSizes, shirtSizeLine, tallyShirtSizes } from './shirtSizes.js';

test('upload limit allows up to 2 MB and explains anything bigger', () => {
  assert.equal(uploadTooLargeMessage({ size: MAX_UPLOAD_BYTES, type: 'image/jpeg' }), null);
  const msg = uploadTooLargeMessage({ size: 3.4 * 1024 * 1024, type: 'image/jpeg' });
  assert.match(msg, /3\.4 MB/);
  assert.match(msg, /limit is 2 MB/);
  assert.match(uploadTooLargeMessage({ size: 5 * 1024 * 1024, type: 'application/pdf' }), /This file/);
  assert.throws(() => assertUploadSize({ size: MAX_UPLOAD_BYTES + 1, type: 'image/png' }), /2 MB/);
  assert.equal(formatBytes(512 * 1024), '512 KB');
});

test('offered sizes keep the standard order and fall back to the defaults', () => {
  assert.deepEqual(offeredShirtSizes({}), DEFAULT_SHIRT_SIZES);
  assert.deepEqual(offeredShirtSizes({ shirt_sizes: ['XL', 'S', 'M'] }), ['S', 'M', 'XL']);
});

test('tally counts every player, skips denied and refunded entries, and counts missing sizes', () => {
  const tally = tallyShirtSizes([
    { status: 'approved', player2_name: 'B', player1_shirt_size: 'M', player2_shirt_size: 'L' },
    { status: 'pending', player1_shirt_size: 'M' },
    { status: 'denied', player1_shirt_size: 'XL' },
    { status: 'approved', player2_name: 'D', player1_shirt_size: 'S', player2_shirt_size: null },
  ]);
  assert.deepEqual(tally.sizes, [
    { size: 'S', count: 1 },
    { size: 'M', count: 2 },
    { size: 'L', count: 1 },
  ]);
  assert.equal(tally.total, 4);
  assert.equal(tally.missing, 1);
});

test('size line shows both players on a doubles entry', () => {
  assert.equal(shirtSizeLine({ player2_name: 'B', player1_shirt_size: 'M', player2_shirt_size: 'L' }), 'M · L');
  assert.equal(shirtSizeLine({ player1_shirt_size: 'S' }), 'S');
  assert.equal(shirtSizeLine({}), '');
});
