// Deployed via the Supabase Dashboard (Edge Functions -> Via Editor), not
// the CLI -- paste this file's contents in as-is, with "Verify JWT" turned
// OFF: the database (pg_net, see supabase/add_umpire_alerts.sql) and umpire
// phones (no login) call it.
//
// Sends umpire phone notifications: "NEW MATCH FOUND!", reminders until the
// umpire responds, "You're up next" and test alerts. It never decides what to
// send: every call claims whatever the database says is due right now
// (claim_umpire_pushes, which moves each alert's next send time in the same
// statement), so a stranger calling it can at most send reminders that were
// already due, and two calls at once never send the same reminder twice.
//
//   GET                      -> { publicKey } for the phone to subscribe with
//   POST {}                  -> send everything that is due
//   POST { ack: {alertId, code} }        -> "Acknowledge" on the notification
//   POST { rotate: {oldEndpoint, subscription} } -> the browser renewed a
//                               phone's subscription (pushsubscriptionchange)
//
// Required secrets (Edge Functions -> Secrets), beyond the auto-injected
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY:
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY  -- from `npx web-push generate-vapid-keys`
//   VAPID_SUBJECT (optional)             -- defaults to https://dinkmanager.com
import { createClient } from 'jsr:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, apikey, authorization, x-client-info',
  'Access-Control-Max-Age': '86400',
};

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function vapid() {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY');
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY');
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: Deno.env.get('VAPID_SUBJECT') || 'https://dinkmanager.com' };
}

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

// One push to one device. web-push only encrypts and signs (it works the same
// in Deno); the request itself goes through fetch with a time limit.
async function pushOne(keys, device, alert) {
  const payload = JSON.stringify({
    kind: alert.kind,
    title: alert.title,
    body: alert.body,
    url: alert.url,
    tag: alert.tag,
    alertId: alert.id,
    ackCode: alert.kind === 'match' ? alert.ack_code : undefined,
    matchId: alert.match_id || undefined,
    reminder: alert.reminder || false,
  });
  const options = {
    vapidDetails: keys,
    TTL: alert.ttl || 600,
    urgency: 'high',
    ...(alert.topic ? { topic: alert.topic } : {}),
  };
  try {
    const details = webpush.generateRequestDetails(device.subscription, payload, options);
    const res = await fetch(details.endpoint, {
      method: details.method,
      headers: details.headers,
      body: details.body,
      signal: AbortSignal.timeout(8000),
    });
    await res.body?.cancel().catch(() => {});
    return res.status;
  } catch (e) {
    console.error(`umpire-push: send failed (${e?.name || 'error'})`);
    return 0;
  }
}

// A new match buzzes 5 times, 3 seconds apart: one call stays up for the
// burst and sends each one when the database says it is due (the 10 s cron
// check is too slow for that). Each send is still claimed from the database,
// so an umpire answering mid-burst stops it, and two calls never double up.
const BURST_WAIT_MS = 5000; // wait for a send due within this long
const RUN_LIMIT_MS = 30000; // after this, only finish bursts under way...
const HARD_LIMIT_MS = 75000; // ...and stop here whatever happens (the cron check carries on)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function dispatch(db) {
  const keys = vapid();
  // Not configured: leave everything queued rather than claiming and losing it.
  if (!keys) return reply({ error: 'Not configured' }, 500);
  const started = Date.now();
  let sent = 0;
  let alerts = 0;
  let burstDue = false; // a burst send should be due now
  while (Date.now() - started < HARD_LIMIT_MS) {
    // Running long (alerts kept arriving): new ones have calls of their own,
    // so this one just finishes the bursts it may be in the middle of.
    const burstsOnly = Date.now() - started >= RUN_LIMIT_MS;
    const { data, error } = await db.rpc('claim_umpire_pushes', { p_limit: 50, p_bursts_only: burstsOnly });
    const claimedAt = Date.now();
    if (error) {
      console.error(`umpire-push: claim failed (${error.code})`);
      return reply({ error: 'Database error' }, 500);
    }
    const batch = Array.isArray(data) ? data : [];
    if (batch.length === 0) {
      // Nothing due. A burst send we waited for is gone when the umpire
      // answered (or another call sent it); one short retry covers clocks
      // that are a hair apart.
      if (!burstDue) break;
      burstDue = false;
      await sleep(400);
      continue;
    }
    alerts += batch.length;
    const results = [];
    await Promise.all(
      batch.flatMap((alert) =>
        (alert.devices || []).map(async (device) => {
          const status = await pushOne(keys, device, alert);
          if (status >= 200 && status < 300) sent += 1;
          results.push({ alert_id: alert.id, endpoint: device.endpoint, status });
        })
      )
    );
    const { error: recErr } = await db.rpc('record_umpire_push_results', { p_results: results });
    if (recErr) console.error(`umpire-push: record failed (${recErr.code})`);
    // The next buzz of a burst under way: wait for it here.
    const waits = batch.map((a) => a.next_in_ms).filter((n) => typeof n === 'number' && n <= BURST_WAIT_MS);
    burstDue = waits.length > 0;
    if (burstDue) {
      const ms = Math.min(...waits) + 150 - (Date.now() - claimedAt);
      if (Date.now() - started + ms > HARD_LIMIT_MS) break; // the cron check carries on
      await sleep(Math.max(0, ms));
    }
  }
  return reply({ alerts, sent });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method === 'GET') {
    const keys = vapid();
    return keys ? reply({ publicKey: keys.publicKey }) : reply({ error: 'Not configured' }, 503);
  }
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

  const db = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false },
  });
  const body = await req.json().catch(() => ({}));

  if (body?.ack) {
    const { alertId, code } = body.ack;
    if (!isUuid(alertId) || typeof code !== 'string' || code.length > 64) return reply({ error: 'Bad request' }, 400);
    const { data, error } = await db.rpc('ack_umpire_alert_by_code', { p_alert_id: alertId, p_code: code });
    if (error) return reply({ error: 'Database error' }, 500);
    return reply({ ok: Boolean(data) });
  }

  if (body?.rotate) {
    const { oldEndpoint, subscription } = body.rotate;
    if (typeof oldEndpoint !== 'string' || !subscription || typeof subscription !== 'object') return reply({ error: 'Bad request' }, 400);
    const { data, error } = await db.rpc('rotate_umpire_push', { p_old_endpoint: oldEndpoint, p_subscription: subscription });
    if (error) return reply({ error: 'Database error' }, 500);
    return reply({ ok: Boolean(data) });
  }

  return dispatch(db);
});
