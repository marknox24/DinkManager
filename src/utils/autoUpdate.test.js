import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markAutoUpdateTried, shouldAutoUpdate } from './autoUpdate.js';

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
  };
}

const broken = {
  getItem() {
    throw new Error('blocked');
  },
  setItem() {
    throw new Error('blocked');
  },
};

test('tries a new build once, then not again', () => {
  const s = memoryStorage();
  assert.equal(shouldAutoUpdate('2026-12-19T06:00:00Z', s), true);
  assert.equal(markAutoUpdateTried('2026-12-19T06:00:00Z', s), true);
  assert.equal(shouldAutoUpdate('2026-12-19T06:00:00Z', s), false);
});

test('a later deploy gets its own try', () => {
  const s = memoryStorage();
  markAutoUpdateTried('2026-12-19T06:00:00Z', s);
  assert.equal(shouldAutoUpdate('2026-12-20T02:00:00Z', s), true);
});

test('no build id or no storage means no automatic reload', () => {
  assert.equal(shouldAutoUpdate('', memoryStorage()), false);
  assert.equal(shouldAutoUpdate(undefined, memoryStorage()), false);
  assert.equal(shouldAutoUpdate('2026-12-19T06:00:00Z', broken), false);
  assert.equal(markAutoUpdateTried('2026-12-19T06:00:00Z', broken), false);
});
