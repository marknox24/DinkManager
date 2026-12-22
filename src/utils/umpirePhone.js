// Pure helpers for the umpire phone (src/pages/umpire/UmpirePhonePage.jsx).

// The small live score the phone sends to the server (matches.live_score)
// for the organizer's court card and the TV screen. `seq` only ever goes up
// (the server ignores an update older than the one it has), so a time in ms
// works even across a reload.
export function liveSnapshot(state, seq, target) {
  return {
    a: state.score.A,
    b: state.score.B,
    call: state.call,
    serving: state.servingTeam,
    server: state.serverNumber,
    over: Boolean(state.gameOver),
    // Game point minus 2 (9 of 11) lines up the next umpire on the server.
    target: target || 11,
    seq,
  };
}

// What changes the live score others see; anything else (a stack, a
// timeout) doesn't need a push.
export function snapshotKey(snap) {
  return snap ? `${snap.a}|${snap.b}|${snap.serving}|${snap.server}|${snap.over}` : '';
}

// "7–4 · S2" for court cards and the TV. null when there's nothing yet.
export function liveScoreLabel(live, { doubles = true } = {}) {
  if (!live || typeof live.a !== 'number' || typeof live.b !== 'number') return null;
  return `${live.a}–${live.b}${doubles && !live.over && live.server ? ` · S${live.server}` : ''}`;
}

// The names the winning team can sign as (one or two players).
export function winnerSigners(setup, winner) {
  const team = setup?.teams?.[winner];
  if (!team) return [];
  const names = (team.players || []).map((p) => (p || '').trim()).filter(Boolean);
  const count = setup.type === 'singles' ? 1 : 2;
  return names.slice(0, count);
}

// "11–1 · Maria & Jose won": the bigger score first and the winner's first
// names, so the umpire reads the result the way they'd say it out loud.
export function resultHeadline(entry) {
  const a = Number(entry?.payload?.scoreA) || 0;
  const b = Number(entry?.payload?.scoreB) || 0;
  const t = entry?.teams?.[a >= b ? 'A' : 'B'] || {};
  const players = (t.players || []).map((p) => String(p || '').trim().split(/\s+/)[0]).filter(Boolean);
  const winner = players.length ? players.join(' & ') : (t.name || '').trim();
  const score = `${Math.max(a, b)}–${Math.min(a, b)}`;
  return { winner, score, text: winner ? `${winner} won ${score}` : score };
}

// A result waiting to reach the server, kept in localStorage so a phone that
// lost wifi at the end of a game keeps retrying (and a reload doesn't lose
// the signature).
export function pendingKey(token) {
  return `dm:umpire-pending:${token}`;
}

export function sessionKey(token) {
  return `dm:umpire-session:${token}`;
}

// The last thing the server told this phone (its match, break, calls), so a
// reload or restart with no signal reopens the scorer instead of
// "Connecting…". The score itself is in useLiveScore's own storage.
export function infoKey(token) {
  return `dm:umpire-info:${token}`;
}

// Help calls / medical timeouts made with no signal, sent when it's back.
export function helpQueueKey(token) {
  return `dm:umpire-help-queue:${token}`;
}

// A failed call that never reached the server (no signal, timed out) — as
// opposed to the server saying no, which has an error code.
export function isOfflineError(e) {
  if (!e) return false;
  if (e.name === 'AbortError' || e.name === 'TimeoutError' || e.name === 'TypeError') return true;
  return !e.code && /fetch|network|load failed|abort|timed? ?out|offline/i.test(String(e.message || ''));
}

// The calls the phone shows: the server's, minus any it has ended offline,
// plus the ones still waiting to be sent (marked queued). Queue items:
//   { op: 'open', lid, kind, topic, team, team_name, note, minutes, started_at, closed }
//   { op: 'close', id }
export function mergeHelpRequests(serverRows, queue) {
  const closing = new Set((queue || []).filter((q) => q.op === 'close').map((q) => q.id));
  const local = (queue || [])
    .filter((q) => q.op === 'open' && !q.closed)
    .map((q) => ({
      id: q.lid,
      kind: q.kind,
      topic: q.topic ?? null,
      team: q.team ?? null,
      team_name: q.team_name ?? null,
      note: q.note ?? null,
      minutes: q.minutes ?? null,
      created_at: new Date(q.started_at).toISOString(),
      queued: true,
    }));
  return [...local, ...(serverRows || []).filter((r) => !closing.has(r.id))];
}

// Organizer side: has a scoring phone gone quiet? A scoring phone checks in
// at least every ~30 s (polls, score pushes), so 75 s of silence means it
// has lost its signal (or the screen is off).
export const PHONE_QUIET_SECONDS = 75;
export function phoneSignal(lastSeenIso, nowMs, skewMs = 0) {
  if (!lastSeenIso) return { quiet: false, seconds: 0 };
  const seconds = Math.max(0, Math.floor((nowMs + skewMs - Date.parse(lastSeenIso)) / 1000));
  return { quiet: seconds >= PHONE_QUIET_SECONDS, seconds };
}

// The server's answer to a submit, as what the phone should do next.
//   done    — saved (or it was an earlier attempt that already saved)
//   closed  — the organizer closed the match first; drop the result
//   invalid — something to fix on the phone (e.g. signature missing)
//   signout — the link was turned off or the session expired
export function submitOutcome(res) {
  if (res?.ok) return 'done';
  if (res?.error === 'signed_out') return 'signout';
  if (res?.closed) return 'closed';
  return 'invalid';
}

// Matches an umpire phone has just finished, from the organizer's change
// rows: completed with finished_by 'umpire', not announced yet, and finished
// since `sinceMs` (so opening the page doesn't replay old results).
// Knockout brackets to move on after phone results: Single Elimination only
// creates its next round on organizer devices, so any screen that sees an
// umpire-finished match it hasn't handled yet advances that bracket (safe to
// repeat; a unique index keeps one copy of each new match).
export function umpireBracketsToAdvance(rows, doneIds, knockoutCategoryIds) {
  const picked = rows.filter(
    (m) => m.status === 'completed' && m.finished_by === 'umpire' && m.bracket_id && !doneIds.has(m.id) && knockoutCategoryIds.has(m.bracket?.category_id)
  );
  return { matchIds: picked.map((m) => m.id), bracketIds: [...new Set(picked.map((m) => m.bracket_id))] };
}

export function newUmpireResults(rows, seenIds, sinceMs) {
  return rows.filter(
    (m) => m.status === 'completed' && m.finished_by === 'umpire' && !seenIds.has(m.id) && m.finished_at && Date.parse(m.finished_at) >= sinceMs
  );
}

// Whether this phone can get "New match" notifications, and what the umpire
// needs to do first. iPhones only allow web notifications for a site added
// to the Home Screen and opened from there.
//   on | off (can turn on) | blocked (denied in settings) | home-screen | unsupported
export function alertsState({ ios, standalone, pushSupported, permission, subscribed }) {
  if (ios && !standalone) return 'home-screen';
  if (!pushSupported) return 'unsupported';
  if (permission === 'denied') return 'blocked';
  if (permission === 'granted' && subscribed) return 'on';
  return 'off';
}

// VAPID public key (base64url) → the bytes PushManager.subscribe wants.
export function base64UrlToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Match settings the organizer sets per category for umpire phones
// (categories.umpire_settings). Knockout = playoff brackets; everything else
// is pool play. Missing or odd values fall back to game to 11, sudden
// death, no timeouts.
export const UMPIRE_TARGETS = [11, 15, 21];
export const UMPIRE_TIMEOUTS = [0, 1, 2, 3];
// How a game is won: 1 = sudden death (first to the target wins, 11-10 ends
// it), 2 = slide 2 (keep playing until one team leads by 2).
export const UMPIRE_WIN_BY = [1, 2];
export const winByLabel = (winBy) => (winBy === 2 ? 'Slide 2' : 'Sudden death');
export const DEFAULT_UMPIRE_RULES = { target: 11, timeouts: 0, winBy: 1 };

export function cleanUmpireRules(rules) {
  // Rules saved before the winning-point choice existed were always win by 2:
  // keep those on Slide 2 so a running event doesn't change mid-way.
  const savedBefore = rules && typeof rules === 'object' && rules.winBy === undefined;
  return {
    target: UMPIRE_TARGETS.includes(rules?.target) ? rules.target : DEFAULT_UMPIRE_RULES.target,
    timeouts: UMPIRE_TIMEOUTS.includes(rules?.timeouts) ? rules.timeouts : DEFAULT_UMPIRE_RULES.timeouts,
    winBy: UMPIRE_WIN_BY.includes(rules?.winBy) ? rules.winBy : savedBefore ? 2 : DEFAULT_UMPIRE_RULES.winBy,
  };
}

export const umpireStage = (bracketKind) => (bracketKind === 'playoff' ? 'knockout' : 'pool');

// The rules a phone uses for this match, and whether the organizer set them.
export function umpireRulesFor(settings, bracketKind) {
  const part = settings?.[umpireStage(bracketKind)];
  return { ...cleanUmpireRules(part), fromOrganizer: Boolean(part) };
}

export const umpireRulesLabel = (rules) =>
  `Game to ${rules.target} · ${winByLabel(rules.winBy).toLowerCase()} · ${rules.timeouts === 0 ? 'no timeouts' : `${rules.timeouts} timeout${rules.timeouts === 1 ? '' : 's'} per team`}`;

// Umpire breaks. Planned minutes match umpire_set_away in the SQL.
export const AWAY_REASONS = [
  { key: 'brb', label: 'BRB', long: 'Be right back', minutes: 5 },
  { key: 'cr', label: 'CR', long: 'Comfort room', minutes: 5 },
  { key: 'break', label: 'Break', long: 'Short rest', minutes: 15 },
  { key: 'lunch', label: 'Lunch', long: 'Meal break', minutes: 30 },
  { key: 'other', label: 'Other', long: 'Another reason', minutes: 10 },
];

export const awayReason = (key) => AWAY_REASONS.find((r) => r.key === key) || { key, label: String(key || '').toUpperCase(), long: '', minutes: 10 };

// 75 → "1:15", 3725 → "1:02:05".
export function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// A break's timer: elapsed seconds, and whether it has run past the plan.
// `skewMs` = server clock − this device's clock (0 when unknown).
export function awayTimer(away, nowMs, skewMs = 0) {
  if (!away?.since) return null;
  const elapsed = Math.max(0, Math.floor((nowMs + skewMs - Date.parse(away.since)) / 1000));
  const planned = (away.planned_minutes ?? awayReason(away.reason).minutes) * 60;
  return { elapsed, planned, over: planned > 0 && elapsed > planned, overBy: Math.max(0, elapsed - planned) };
}

// Today's breaks per umpire from umpire_breaks rows: {count, seconds}; an
// open break counts up to now.
export function breakTotals(rows, nowMs) {
  const out = new Map();
  for (const r of rows || []) {
    const end = r.ended_at ? Date.parse(r.ended_at) : nowMs;
    const secs = Math.max(0, Math.floor((end - Date.parse(r.started_at)) / 1000));
    const t = out.get(r.umpire_id) || { count: 0, seconds: 0 };
    out.set(r.umpire_id, { count: t.count + 1, seconds: t.seconds + secs });
  }
  return out;
}

// Help calls and medical timeouts from umpire phones (umpire_requests).
export const ASSIST_TOPICS = [
  { key: 'rules', label: 'Rules question' },
  { key: 'dispute', label: 'Score dispute' },
  { key: 'conduct', label: 'Player conduct' },
  { key: 'equipment', label: 'Equipment / court' },
  { key: 'other', label: 'Other' },
];
export const MEDICAL_MINUTES = 15;
export const MEDICAL_OPTIONS = [5, 10, 15];

// The medical timeout length the organizer set for the category (default 15).
export const medicalMinutesFor = (settings) => (MEDICAL_OPTIONS.includes(settings?.medical_minutes) ? settings.medical_minutes : MEDICAL_MINUTES);

export const topicLabel = (key) => ASSIST_TOPICS.find((t) => t.key === key)?.label || 'Help';

// "Court 3 · Score dispute" / "Court 3 · Medical timeout · Smith / Cruz".
export function requestTitle(req) {
  const where = req.court ? `Court ${req.court}` : 'Not on a court';
  return req.kind === 'medical' ? `${where} · Medical timeout${req.team_name ? ` · ${req.team_name}` : ''}` : `${where} · ${topicLabel(req.topic)}`;
}

// Medical timeout countdown: seconds left (negative once over).
export function medicalLeft(req, nowMs, skewMs = 0) {
  const total = (req.minutes || MEDICAL_MINUTES) * 60;
  return total - Math.floor((nowMs + skewMs - Date.parse(req.created_at)) / 1000);
}

// Open requests this screen hasn't alerted about yet.
export const unseenRequests = (rows, seenIds) => (rows || []).filter((r) => !r.resolved_at && !seenIds.has(r.id));

// Auto-assign: the next umpire lined up for a court (umpire_on_deck rows).
// "Court 2 · Next umpire: Ana" / "Court 2 · No free umpire yet" / "Court 2 · Sent to Ana".
export function onDeckTitle(d) {
  const where = d.court ? `Court ${d.court}` : 'Next match';
  if (d.status === 'waiting') return `${where} · Next umpire: ${d.umpire_name}`;
  if (d.status === 'no_umpire') return `${where} · No free umpire yet`;
  if (d.status === 'sent') return `${where} · Next match sent to ${d.umpire_name}`;
  return `${where} · Line-up cancelled`;
}

// Line-ups worth an alert this screen hasn't shown yet. The key includes the
// status and umpire, so "lined up" → "sent" or a new umpire alerts again.
export const onDeckKey = (d) => `${d.id}:${d.status}:${d.umpire_id || ''}`;
export const unseenOnDeck = (rows, seenKeys) => (rows || []).filter((d) => d.status !== 'cancelled' && !seenKeys.has(onDeckKey(d)));
