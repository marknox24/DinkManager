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

export const umpireSavePush = (session, subscription) => phoneRpc('umpire_save_push', { p_session: session, p_subscription: subscription });

// After a match is sent to a phone: ask the server to notify that phone (in
// case the umpire is in another app). Best effort — the phone also checks
// every few seconds while the page is open.
// { matchId } after the organizer sends a match, or { onDeckId } for an
// auto-assign line-up ("You're up next" / "New match"); the server sends
// each line-up's notification once even if several screens ask.
export async function notifyUmpire(matchId) {
  return postNotify({ matchId });
}
export const notifyOnDeck = (onDeckId) => postNotify({ onDeckId });

async function postNotify(body) {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) return null;
    const res = await fetch('/api/notify-umpire', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return res.ok ? res.json() : null;
  } catch {
    return null;
  }
}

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
