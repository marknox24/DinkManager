import { test } from 'node:test';
import assert from 'node:assert/strict';
import { umpireBracketsToAdvance, isOfflineError, liveScoreLabel, liveSnapshot, medicalMinutesFor, mergeHelpRequests, phoneSignal, onDeckKey, resultHeadline, onDeckTitle, snapshotKey, submitOutcome, unseenOnDeck, winnerSigners } from './umpirePhone.js';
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
  // Not set up on the server: nothing to turn on, even on an iPhone.
  assert.equal(alertsState({ ...base, ios: true, serverReady: false }), 'unavailable');
});

test('deviceLabel names the phone and browser', async () => {
  const { deviceLabel } = await import('./umpirePhone.js');
  const android = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const samsung = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36';
  const ipadOs = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const edge = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0';
  assert.equal(deviceLabel(android), 'Android · Chrome');
  assert.equal(deviceLabel(iphone, { standalone: true }), 'iPhone · Home Screen app');
  assert.equal(deviceLabel(iphone), 'iPhone · Safari');
  assert.equal(deviceLabel(samsung), 'Android · Samsung Internet');
  assert.equal(deviceLabel(ipadOs, { maxTouchPoints: 5 }), 'iPad · Safari');
  assert.equal(deviceLabel(ipadOs), 'Mac · Safari');
  assert.equal(deviceLabel(edge), 'Windows · Edge');
  assert.equal(deviceLabel(''), 'Device · Browser');
});

test('matchGoneNotice explains why a notified match is gone', async () => {
  const { matchGoneNotice } = await import('./umpirePhone.js');
  assert.match(matchGoneNotice('reassigned'), /another umpire/);
  assert.match(matchGoneNotice('completed'), /already finished/);
  assert.match(matchGoneNotice('cancelled'), /took that match back/);
  assert.match(matchGoneNotice('unknown'), /isn't on this phone/);
});

test('showNewMatchScreen: only before the match is opened or scored', async () => {
  const { showNewMatchScreen } = await import('./umpirePhone.js');
  const m = { id: 'm1', umpire_stage: 'sent', alert: null };
  assert.equal(showNewMatchScreen(null), false);
  assert.equal(showNewMatchScreen(m, { openedIds: new Set() }), true);
  assert.equal(showNewMatchScreen(m, { openedIds: new Set(['m1']) }), false);
  assert.equal(showNewMatchScreen(m, { openedIds: new Set(), hasScore: true }), false);
  assert.equal(showNewMatchScreen({ ...m, umpire_stage: 'scoring' }, { openedIds: new Set() }), false);
  // Opened on another phone of the same umpire.
  assert.equal(showNewMatchScreen({ ...m, alert: { opened_at: '2026-12-15T01:00:00Z' } }, { openedIds: new Set() }), false);
  // Remembered per alert: the same match sent again later is new.
  const sentAgain = { ...m, alert: { id: 'al2' } };
  assert.equal(showNewMatchScreen(sentAgain, { openedIds: new Set(['a:al1']) }), true);
  assert.equal(showNewMatchScreen(sentAgain, { openedIds: new Set(['a:al2']) }), false);
  // Acknowledged but not opened yet: still the new-match screen.
  assert.equal(showNewMatchScreen({ ...m, alert: { acknowledged_at: '2026-12-15T01:00:00Z' } }, { openedIds: new Set() }), true);
});

test('addOpened keeps the newest matches, no repeats', async () => {
  const { addOpened, OPENED_KEEP } = await import('./umpirePhone.js');
  assert.deepEqual(addOpened(null, 'a'), ['a']);
  assert.deepEqual(addOpened(['a', 'b'], 'b'), ['b', 'a']);
  const many = Array.from({ length: OPENED_KEEP }, (_, i) => `m${i}`);
  const next = addOpened(many, 'new');
  assert.equal(next.length, OPENED_KEEP);
  assert.equal(next[0], 'new');
  assert.equal(next.includes(`m${OPENED_KEEP - 1}`), false);
});

test('alertStatusLine for the court card', async () => {
  const { alertStatusLine } = await import('./umpirePhone.js');
  const t = (iso) => iso.slice(11, 16);
  const base = { delivered_count: 2, last_result: 'sent', reminding: true, acknowledged_at: null, opened_at: null, stopped_at: null };
  assert.deepEqual(alertStatusLine(null, 0), { tone: 'muted', text: 'Sent · no alert device' });
  assert.deepEqual(alertStatusLine(base, 1, { formatTime: t }), { tone: 'warn', text: 'Alerted 2× · not seen' });
  assert.deepEqual(alertStatusLine({ ...base, reminding: false }, 1), { tone: 'warn', text: 'Alerted 2× · not seen · reminders over' });
  assert.deepEqual(alertStatusLine({ ...base, reminding: false, stopped_at: 'x' }, 1), { tone: 'warn', text: 'Alerted 2× · not seen · reminders stopped' });
  assert.deepEqual(alertStatusLine({ ...base, acknowledged_at: '2026-12-15T10:42:00Z', ack_via: 'screen' }, 1, { formatTime: t }), { tone: 'ok', text: 'Seen 10:42' });
  assert.deepEqual(alertStatusLine({ ...base, acknowledged_at: '2026-12-15T10:42:00Z', ack_via: 'button' }, 1, { formatTime: t }), { tone: 'ok', text: 'Acknowledged 10:42' });
  assert.deepEqual(alertStatusLine({ ...base, acknowledged_at: '2026-12-15T10:42:00Z', opened_at: '2026-12-15T10:43:00Z' }, 1, { formatTime: t }), { tone: 'ok', text: 'Opened 10:43' });
  assert.deepEqual(alertStatusLine({ ...base, delivered_count: 0, last_result: 'no_devices' }, 0), { tone: 'muted', text: 'Not seen · no alert device' });
  assert.deepEqual(alertStatusLine({ ...base, delivered_count: 0, last_result: 'failed' }, 1), { tone: 'warn', text: 'Alert not delivered · not seen' });
  assert.deepEqual(alertStatusLine({ ...base, delivered_count: 0, last_result: 'sending' }, 1), { tone: 'muted', text: 'Alerting…' });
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
