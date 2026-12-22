import { supabase } from '../lib/supabaseClient';

// Umpire phones: no account, a QR link (token) + 4-digit PIN. The phone-side
// calls below run as anon and carry the session key umpire_sign_in returns;
// see the UMPIRE PHONES section of schema.sql.

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

// Phone calls give up after a while: on a weak signal a request can hang
// instead of failing, and a hung push or poll would block the next one.
async function phoneRpc(name, args, timeoutMs = 10000) {
  const { data, error } = await supabase.rpc(name, args).abortSignal(AbortSignal.timeout(timeoutMs));
  if (error) throw error;
  return data;
}

// ---- phone -------------------------------------------------------------

export const umpireSignIn = (token, pin) => phoneRpc('umpire_sign_in', { p_token: token, p_pin: pin });

export const umpireCurrentMatch = (session) => phoneRpc('umpire_current_match', { p_session: session });

export const umpirePushLive = (session, matchId, live) => phoneRpc('umpire_push_live', { p_session: session, p_match_id: matchId, p_live: live });

// payload: { matchId, operationId, clientTs, scoreA, scoreB, signerName, signaturePng, setup, rallies }
export const umpireSubmitResult = (session, p) =>
  phoneRpc('umpire_submit_result', {
    p_session: session,
    p_match_id: p.matchId,
    p_operation_id: p.operationId,
    p_client_ts: p.clientTs,
    p_score_a: p.scoreA,
    p_score_b: p.scoreB,
    p_signer_name: p.signerName,
    p_signature_png: p.signaturePng,
    p_setup: p.setup,
    p_rally_log: p.rallies,
  }, 25000);

// ---- organizer -----------------------------------------------------------

// { token, pin, last_seen_at }. reset: 'pin' | 'link' | undefined.
export const getUmpireAccess = (umpireId, reset) => rpc('get_umpire_access', { p_umpire_id: umpireId, p_reset: reset ?? null });

export const revokeUmpireAccess = (umpireId) => rpc('revoke_umpire_access', { p_umpire_id: umpireId });

// Map umpire_id → last_seen_at (null = link made, phone never opened it).
export async function listUmpirePhones(eventId) {
  const rows = await rpc('list_umpire_phones', { p_event_id: eventId });
  return new Map((rows || []).map((r) => [r.umpire_id, r.last_seen_at]));
}

export async function getMatchSignature(matchId) {
  const { data, error } = await supabase.from('match_signatures').select('signer_name, signature_png, signed_at, team_id').eq('match_id', matchId).maybeSingle();
  if (error) throw error;
  return data;
}

export const umpireLinkUrl = (token) => `${window.location.origin}/u/${token}`;

// ---- match alerts (Web Push) ---------------------------------------------------
// The server sends every alert and reminder itself (umpire_alerts + the
// umpire-push edge function, see supabase/add_umpire_alerts.sql); nothing here
// sends a notification from an organizer's screen.

// The edge function that sends alerts; it also hands out the public key.
export const UMPIRE_PUSH_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/umpire-push`;

// The key phones subscribe with, or null when alerts aren't set up on the
// server. Kept for the session so a reload doesn't ask again.
let publicKeyPromise = null;
export function fetchPushPublicKey() {
  if (!publicKeyPromise) {
    publicKeyPromise = fetch(UMPIRE_PUSH_URL, { signal: AbortSignal.timeout(8000) })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => (typeof body?.publicKey === 'string' && body.publicKey ? body.publicKey : null))
      .catch(() => null)
      .then((key) => {
        if (!key) publicKeyPromise = null; // try again next time
        return key;
      });
  }
  return publicKeyPromise;
}

// label: a short device name the organizer sees ("Android · Chrome").
export const umpireSavePush = (session, subscription, label = null) =>
  phoneRpc('umpire_save_push', { p_session: session, p_subscription: subscription, p_label: label });

// Sign out: this phone stops getting the umpire's alerts.
export const umpireForgetPush = (session, endpoint) => phoneRpc('umpire_forget_push', { p_session: session, p_endpoint: endpoint });

// via: 'screen' (the new match is on screen) | 'button' (Acknowledge) |
// 'opened' (Open digital scoring). Reminders stop on any of them.
export const umpireAckMatch = (session, matchId, via) => phoneRpc('umpire_ack_match', { p_session: session, p_match_id: matchId, p_via: via });

// A notification tapped later: { status: yours | reassigned | completed | cancelled | unknown }.
export const umpireMatchStatus = (session, matchId) => phoneRpc('umpire_match_status', { p_session: session, p_match_id: matchId });

// { ok, devices } or { ok: false, error: 'no_devices' | 'too_soon' }.
export const umpireTestPush = (session) => phoneRpc('umpire_test_push', { p_session: session });

// Organizer: push this match's alert again / stop its reminders.
export const resendUmpireAlert = (matchId) => rpc('resend_umpire_alert', { p_match_id: matchId });
export const stopUmpireAlert = (matchId) => rpc('stop_umpire_alert', { p_match_id: matchId });

// Organizer: move a match on a phone to another umpire's phone, or take it
// back to score here. { ok, match } or { ok: false, error }.
export const reassignUmpireMatch = (matchId, umpireId) => rpc('reassign_umpire_match', { p_match_id: matchId, p_umpire_id: umpireId });
export const recallUmpireMatch = (matchId) => rpc('recall_umpire_match', { p_match_id: matchId });

// Organizer: "Remind until seen" — 0 (first alert only), 5, 10 or 15 minutes.
export const setUmpireReminderMinutes = (eventId, minutes) => rpc('set_umpire_reminder_minutes', { p_event_id: eventId, p_minutes: minutes });

// ---- breaks ----------------------------------------------------------------

export const umpireSetAway = (session, reason, note) => phoneRpc('umpire_set_away', { p_session: session, p_reason: reason, p_note: note || null });
export const umpireEndAway = (session) => phoneRpc('umpire_end_away', { p_session: session });

const AWAY_COLUMNS = 'id, away_reason, away_note, away_since, away_planned_minutes, away_set_by';

// Organizer: who is on a break right now (polled while the page is open).
export async function listUmpireAway(eventId) {
  const { data, error } = await supabase.from('umpires').select(AWAY_COLUMNS).eq('event_id', eventId);
  if (error) throw error;
  return data || [];
}

// Organizer puts an umpire on a break (e.g. one without a phone) or ends it.
export async function setUmpireAway(umpireId, reason, minutes) {
  const { data, error } = await supabase
    .from('umpires')
    .update({ away_reason: reason, away_note: null, away_since: new Date().toISOString(), away_planned_minutes: minutes })
    .eq('id', umpireId)
    .select(AWAY_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}

export async function endUmpireAway(umpireId) {
  const { data, error } = await supabase
    .from('umpires')
    .update({ away_reason: null, away_note: null, away_since: null, away_planned_minutes: null, away_set_by: null })
    .eq('id', umpireId)
    .select(AWAY_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}

// Break log since a time (start of today), for "3 breaks · 27 min".
export async function listUmpireBreaks(eventId, sinceIso) {
  const { data, error } = await supabase
    .from('umpire_breaks')
    .select('umpire_id, reason, note, started_at, ended_at, planned_minutes, started_by, ended_by')
    .eq('event_id', eventId)
    .gte('started_at', sinceIso)
    .order('started_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return data || [];
}

// ---- help calls + medical timeouts --------------------------------------------

// startedAt (ISO, server time): for a call made with no signal and sent later.
export const umpireRequestHelp = (session, kind, { topic = null, team = null, note = null, startedAt = null } = {}) =>
  phoneRpc('umpire_request_help', { p_session: session, p_kind: kind, p_topic: topic, p_team: team, p_note: note || null, p_started_at: startedAt });
export const umpireCloseRequest = (session, requestId) => phoneRpc('umpire_close_request', { p_session: session, p_request_id: requestId });

export const listUmpireRequests = (eventId) => rpc('list_umpire_requests', { p_event_id: eventId });
export const respondUmpireRequest = (requestId, action) => rpc('respond_umpire_request', { p_request_id: requestId, p_action: action });

// ---- auto-assign the next umpire -------------------------------------------

export const setAutoAssignUmpires = (eventId, on) => rpc('set_auto_assign_umpires', { p_event_id: eventId, p_on: on });
// action: 'reassign' (someone else) | 'cancel'
export const respondOnDeck = (id, action) => rpc('respond_on_deck', { p_id: id, p_action: action });
