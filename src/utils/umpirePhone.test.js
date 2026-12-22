import { test } from 'node:test';
import assert from 'node:assert/strict';
import { umpireBracketsToAdvance, isOfflineError, liveScoreLabel, liveSnapshot, medicalMinutesFor, mergeHelpRequests, phoneSignal, onDeckKey, onDeckTitle, snapshotKey, submitOutcome, unseenOnDeck, winnerSigners, resultHeadline } from './umpirePhone.js';
import { replay } from './liveScoring.js';

const setup = {
  type: 'doubles',
  target: 11,
  winBy: 2,
  teams: { A: { name: 'Ana / Ben', players: ['Ana', 'Ben'] }, B: { name: 'Cy / Di', players: ['Cy', ''] } },
  firstServer: 'A',
  startRight: { A: 0, B: 0 },
};

test('liveSnapshot carries the score, call and server', () => {
  const s = replay(setup, [{ winner: 'A' }, { winner: 'A' }]);
  const snap = liveSnapshot(s, 42);
  assert.deepEqual(snap, { a: 2, b: 0, call: s.call, serving: 'A', server: 2, over: false, target: 11, seq: 42 });
});

test('snapshotKey ignores seq and events that do not change the score', () => {
  const s1 = replay(setup, [{ winner: 'A' }]);
  const s2 = replay(setup, [{ winner: 'A' }, { type: 'timeout', team: 'B' }]);
  assert.equal(snapshotKey(liveSnapshot(s1, 1)), snapshotKey(liveSnapshot(s2, 2)));
  const s3 = replay(setup, [{ winner: 'A' }, { winner: 'B' }]);
  assert.notEqual(snapshotKey(liveSnapshot(s1, 1)), snapshotKey(liveSnapshot(s3, 3)));
});

test('liveScoreLabel', () => {
  assert.equal(liveScoreLabel({ a: 7, b: 4, server: 2 }), '7–4 · S2');
  assert.equal(liveScoreLabel({ a: 7, b: 4, server: 2 }, { doubles: false }), '7–4');
  assert.equal(liveScoreLabel({ a: 11, b: 4, server: 1, over: true }), '11–4');
  assert.equal(liveScoreLabel(null), null);
  assert.equal(liveScoreLabel({ a: '7' }), null);
});

test('winnerSigners skips blank names and singles has one signer', () => {
  assert.deepEqual(winnerSigners(setup, 'A'), ['Ana', 'Ben']);
  assert.deepEqual(winnerSigners(setup, 'B'), ['Cy']);
  assert.deepEqual(winnerSigners({ ...setup, type: 'singles' }, 'A'), ['Ana']);
  assert.deepEqual(winnerSigners(setup, 'C'), []);
});

test('submitOutcome', () => {
  assert.equal(submitOutcome({ ok: true }), 'done');
  assert.equal(submitOutcome({ ok: true, replay: true }), 'done');
  assert.equal(submitOutcome({ ok: false, error: 'signed_out' }), 'signout');
  assert.equal(submitOutcome({ ok: false, closed: true, error: 'x' }), 'closed');
  assert.equal(submitOutcome({ ok: false, error: 'The signature is missing' }), 'invalid');
});

test('newUmpireResults: only fresh, unseen, phone-finished results', async () => {
  const { newUmpireResults } = await import('./umpirePhone.js');
  const since = Date.parse('2026-12-10T10:00:00Z');
  const rows = [
    { id: 'a', status: 'completed', finished_by: 'umpire', finished_at: '2026-12-10T10:05:00Z' },
    { id: 'b', status: 'completed', finished_by: 'umpire', finished_at: '2026-12-10T09:00:00Z' },
    { id: 'c', status: 'completed', finished_by: null, finished_at: '2026-12-10T10:05:00Z' },
    { id: 'd', status: 'in_progress', finished_by: null },
    { id: 'e', status: 'completed', finished_by: 'umpire', finished_at: '2026-12-10T10:06:00Z' },
  ];
  assert.deepEqual(newUmpireResults(rows, new Set(['e']), since).map((m) => m.id), ['a']);
});

test('alertsState', async () => {
  const { alertsState } = await import('./umpirePhone.js');
  const base = { ios: false, standalone: false, pushSupported: true, permission: 'default', subscribed: false };
  assert.equal(alertsState(base), 'off');
  assert.equal(alertsState({ ...base, ios: true }), 'home-screen');
  assert.equal(alertsState({ ...base, ios: true, standalone: true }), 'off');
  assert.equal(alertsState({ ...base, pushSupported: false }), 'unsupported');
  assert.equal(alertsState({ ...base, permission: 'denied' }), 'blocked');
  assert.equal(alertsState({ ...base, permission: 'granted', subscribed: true }), 'on');
  assert.equal(alertsState({ ...base, permission: 'granted', subscribed: false }), 'off');
});

test('base64UrlToBytes', async () => {
  const { base64UrlToBytes } = await import('./umpirePhone.js');
  assert.deepEqual([...base64UrlToBytes('AQID_-8')], [1, 2, 3, 255, 239]);
});

test('umpireRulesFor picks pool or knockout and cleans values', async () => {
  const { umpireRulesFor, cleanUmpireRules, umpireRulesLabel } = await import('./umpirePhone.js');
  const s = { pool: { target: 11, timeouts: 2 }, knockout: { target: 15, timeouts: 1 } };
  // Saved before the winning-point choice existed: stays win by 2.
  assert.deepEqual(umpireRulesFor(s, 'pool'), { target: 11, timeouts: 2, winBy: 2, fromOrganizer: true });
  assert.deepEqual(umpireRulesFor(s, 'playoff'), { target: 15, timeouts: 1, winBy: 2, fromOrganizer: true });
  assert.deepEqual(umpireRulesFor({ pool: { target: 11, timeouts: 0, winBy: 1 } }, 'pool'), { target: 11, timeouts: 0, winBy: 1, fromOrganizer: true });
  assert.deepEqual(umpireRulesFor(null, 'playoff'), { target: 11, timeouts: 0, winBy: 1, fromOrganizer: false });
  assert.deepEqual(umpireRulesFor({ pool: { target: 11 } }, 'playoff'), { target: 11, timeouts: 0, winBy: 1, fromOrganizer: false });
  assert.deepEqual(cleanUmpireRules({ target: 99, timeouts: 0, winBy: 2 }), { target: 11, timeouts: 0, winBy: 2 });
  assert.equal(umpireRulesLabel({ target: 15, timeouts: 1, winBy: 2 }), 'Game to 15 · slide 2 · 1 timeout per team');
  assert.equal(umpireRulesLabel({ target: 11, timeouts: 0, winBy: 1 }), 'Game to 11 · sudden death · no timeouts');
});

test('formatClock', async () => {
  const { formatClock } = await import('./umpirePhone.js');
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(75), '1:15');
  assert.equal(formatClock(3725), '1:02:05');
  assert.equal(formatClock(-5), '0:00');
});

test('awayTimer counts up and flags overtime', async () => {
  const { awayTimer } = await import('./umpirePhone.js');
  const since = '2026-12-10T10:00:00.000Z';
  const t0 = Date.parse(since);
  assert.equal(awayTimer(null, t0), null);
  assert.deepEqual(awayTimer({ since, reason: 'cr', planned_minutes: 5 }, t0 + 120000), { elapsed: 120, planned: 300, over: false, overBy: 0 });
  assert.deepEqual(awayTimer({ since, reason: 'cr', planned_minutes: 5 }, t0 + 360000), { elapsed: 360, planned: 300, over: true, overBy: 60 });
  // device clock 30 s behind the server
  assert.equal(awayTimer({ since, reason: 'brb' }, t0, 30000).elapsed, 30);
});

test('breakTotals sums closed and open breaks per umpire', async () => {
  const { breakTotals } = await import('./umpirePhone.js');
  const now = Date.parse('2026-12-10T12:00:00Z');
  const rows = [
    { umpire_id: 'a', started_at: '2026-12-10T10:00:00Z', ended_at: '2026-12-10T10:05:00Z' },
    { umpire_id: 'a', started_at: '2026-12-10T11:58:00Z', ended_at: null },
    { umpire_id: 'b', started_at: '2026-12-10T11:00:00Z', ended_at: '2026-12-10T11:30:00Z' },
  ];
  const t = breakTotals(rows, now);
  assert.deepEqual(t.get('a'), { count: 2, seconds: 420 });
  assert.deepEqual(t.get('b'), { count: 1, seconds: 1800 });
});

test('help request labels and medical countdown', async () => {
  const { requestTitle, medicalLeft, unseenRequests } = await import('./umpirePhone.js');
  assert.equal(requestTitle({ kind: 'assist', court: 3, topic: 'dispute' }), 'Court 3 · Score dispute');
  assert.equal(requestTitle({ kind: 'medical', court: 2, team_name: 'Cruz / Lim' }), 'Court 2 · Medical timeout · Cruz / Lim');
  assert.equal(requestTitle({ kind: 'assist', court: null, topic: 'x' }), 'Not on a court · Help');
  const created_at = '2026-12-10T10:00:00Z';
  const t0 = Date.parse(created_at);
  assert.equal(medicalLeft({ created_at, minutes: 15 }, t0 + 60000), 840);
  assert.equal(medicalLeft({ created_at, minutes: 15 }, t0 + 16 * 60000), -60);
  const seen = new Set(['a']);
  assert.deepEqual(unseenRequests([{ id: 'a' }, { id: 'b' }, { id: 'c', resolved_at: 'x' }], seen).map((r) => r.id), ['b']);
});

test('the live score carries the game target so the server can line up the next umpire at 9 of 11', () => {
  const state = { score: { A: 9, B: 4 }, call: '9-4-1', servingTeam: 'A', serverNumber: 1, gameOver: false };
  assert.equal(liveSnapshot(state, 5, 15).target, 15);
  assert.equal(liveSnapshot(state, 5).target, 11);
});

test('medical timeout length: 5, 10 or 15 minutes, 15 when unset or odd', () => {
  assert.equal(medicalMinutesFor({ medical_minutes: 10 }), 10);
  assert.equal(medicalMinutesFor({ medical_minutes: 7 }), 15);
  assert.equal(medicalMinutesFor(null), 15);
});

test('line-up alerts: titles, and a new status or umpire alerts again', () => {
  const d = { id: 'x', court: 2, status: 'waiting', umpire_id: 'u1', umpire_name: 'Ana' };
  assert.equal(onDeckTitle(d), 'Court 2 · Next umpire: Ana');
  assert.equal(onDeckTitle({ ...d, status: 'no_umpire', umpire_name: null }), 'Court 2 · No free umpire yet');
  assert.equal(onDeckTitle({ ...d, status: 'sent' }), 'Court 2 · Next match sent to Ana');
  const seen = new Set([onDeckKey(d)]);
  assert.equal(unseenOnDeck([d], seen).length, 0);
  assert.equal(unseenOnDeck([{ ...d, status: 'sent' }], seen).length, 1);
  assert.equal(unseenOnDeck([{ ...d, umpire_id: 'u2' }], seen).length, 1);
  assert.equal(unseenOnDeck([{ ...d, status: 'cancelled' }], new Set()).length, 0);
});

test('a lost connection is told apart from the server saying no', () => {
  assert.equal(isOfflineError({ name: 'TypeError', message: 'Failed to fetch' }), true);
  assert.equal(isOfflineError({ name: 'AbortError', message: 'signal timed out' }), true);
  assert.equal(isOfflineError({ message: 'TypeError: Load failed', code: '' }), true);
  assert.equal(isOfflineError({ message: 'not authorized', code: 'P0001' }), false);
  assert.equal(isOfflineError(null), false);
});

test('help calls made with no signal show as queued; ending one offline hides it', () => {
  const server = [{ id: 's1', kind: 'assist', topic: 'rules', created_at: '2026-12-10T01:00:00Z' }];
  const queue = [
    { op: 'open', lid: 'local-1', kind: 'medical', team: 'B', team_name: 'Cruz / Lim', minutes: 10, started_at: Date.parse('2026-12-10T01:05:00Z'), closed: false },
    { op: 'open', lid: 'local-2', kind: 'assist', topic: 'dispute', started_at: 1, closed: true },
    { op: 'close', id: 's1' },
  ];
  const rows = mergeHelpRequests(server, queue);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { id: rows[0].id, queued: rows[0].queued, minutes: rows[0].minutes, created_at: rows[0].created_at },
    { id: 'local-1', queued: true, minutes: 10, created_at: '2026-12-10T01:05:00.000Z' }
  );
  assert.equal(mergeHelpRequests(server, []).length, 1);
});

test('a scoring phone counts as quiet after 75 s without checking in', () => {
  const seen = '2026-12-10T01:00:00Z';
  const at = (s) => Date.parse(seen) + s * 1000;
  assert.deepEqual(phoneSignal(seen, at(74)), { quiet: false, seconds: 74 });
  assert.deepEqual(phoneSignal(seen, at(100)), { quiet: true, seconds: 100 });
  assert.equal(phoneSignal(seen, at(60), 20000).quiet, true); // server clock 20 s ahead
  assert.equal(phoneSignal(null, at(500)).quiet, false);
});

test('phone results move their knockout bracket on once, catching up on old ones', () => {
  const ko = new Set(['cat-ko']);
  const rows = [
    { id: 'm1', status: 'completed', finished_by: 'umpire', bracket_id: 'b1', bracket: { category_id: 'cat-ko' } },
    { id: 'm2', status: 'completed', finished_by: 'umpire', bracket_id: 'b1', bracket: { category_id: 'cat-ko' } },
    { id: 'm3', status: 'completed', finished_by: 'umpire', bracket_id: 'b2', bracket: { category_id: 'cat-rr' } },
    { id: 'm4', status: 'completed', finished_by: null, bracket_id: 'b3', bracket: { category_id: 'cat-ko' } },
    { id: 'm5', status: 'in_progress', finished_by: null, bracket_id: 'b4', bracket: { category_id: 'cat-ko' } },
  ];
  assert.deepEqual(umpireBracketsToAdvance(rows, new Set(), ko), { matchIds: ['m1', 'm2'], bracketIds: ['b1'] });
  assert.deepEqual(umpireBracketsToAdvance(rows, new Set(['m1', 'm2']), ko), { matchIds: [], bracketIds: [] });
});

test('resultHeadline: winner first, short names, either side', () => {
  const teams = { A: { name: 'Gina Sy & Hugo Ong', players: ['Gina Sy', 'Hugo Ong'] }, B: { name: 'Maria Santos & Jose Reyes', players: ['Maria Santos', 'Jose Reyes'] } };
  assert.deepEqual(resultHeadline({ payload: { scoreA: 1, scoreB: 11 }, teams }), { winner: 'Maria & Jose', score: '11–1', text: 'Maria & Jose won 11–1' });
  assert.equal(resultHeadline({ payload: { scoreA: 11, scoreB: 9 }, teams }).text, 'Gina & Hugo won 11–9');
  assert.equal(resultHeadline({ payload: { scoreA: 11, scoreB: 0 }, teams: { A: { name: 'Solo', players: [] } } }).text, 'Solo won 11–0');
  assert.equal(resultHeadline({ payload: { scoreA: 3, scoreB: 11 } }).text, '11–3');
});
