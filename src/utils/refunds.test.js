import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRefundAmount, refundLine, refundSummary, statusPath } from './refunds.js';

test('refund summary counts only refunded registrations', () => {
  const regs = [
    { category_id: 'a', status: 'refunded', refund_amount: '500.00' },
    { category_id: 'a', status: 'approved', refund_amount: null },
    { category_id: 'b', status: 'refunded', refund_amount: 250.5 },
    { category_id: 'b', status: 'refunded', refund_amount: null },
  ];
  assert.deepEqual(refundSummary(regs), { count: 3, total: 750.5 });
  assert.deepEqual(refundSummary(regs, 'a'), { count: 1, total: 500 });
  assert.deepEqual(refundSummary([]), { count: 0, total: 0 });
});

test('refund amount: blank is not recorded, bad input is rejected', () => {
  assert.equal(parseRefundAmount(''), null);
  assert.equal(parseRefundAmount(' 1,500.50 '), 1500.5);
  assert.equal(parseRefundAmount('500'), 500);
  assert.equal(parseRefundAmount('-5'), undefined);
  assert.equal(parseRefundAmount('5.555'), undefined);
  assert.equal(parseRefundAmount('abc'), undefined);
});

test('refund line skips missing parts', () => {
  assert.equal(refundLine({ refund_note: 'GCash ref 1' }, 'PHP'), 'GCash ref 1');
  assert.equal(refundLine({}, 'PHP'), '');
  assert.ok(refundLine({ refund_amount: 500 }, 'PHP').includes('500'));
});

test('status link sits under the event link', () => {
  assert.equal(statusPath('/e/summer-open', 'abc'), '/e/summer-open/status/abc');
  assert.equal(statusPath('/t/tok123', 'abc'), '/t/tok123/status/abc');
});
