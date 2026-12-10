// Sends "New match · Court 3" to an umpire's phone(s) right after the
// organizer sends them a match, so an umpire who switched to another app
// still knows. Called by the organizer's browser with its own login; the
// database (umpire_push_targets) decides whether that login may notify for
// this match. Needs VAPID_PRIVATE_KEY + VITE_VAPID_PUBLIC_KEY (+ optional
// VAPID_SUBJECT) in the environment.
import webpush from 'web-push';
import { isUuid, sendError } from './_cache.js';

function config() {
  const url = process.env.VITE_SUPABASE_URL;
  const anon = process.env.VITE_SUPABASE_ANON_KEY;
  const publicKey = process.env.VITE_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!url || !anon || !publicKey || !privateKey) return null;
  return { url, anon, publicKey, privateKey, subject: process.env.VAPID_SUBJECT || 'https://dinkmanager.com' };
}

async function rpc(cfg, auth, name, args) {
  const res = await fetch(`${cfg.url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: cfg.anon, Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Object.assign(new Error(`${name} failed`), { status: res.status });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return sendError(res, 405, 'POST only');
  const auth = req.headers.authorization || '';
  if (!/^Bearer \S+$/.test(auth)) return sendError(res, 401, 'sign in first');
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  // { matchId }: a match the organizer just sent. { onDeckId }: an
  // auto-assign line-up — "You're up next" or, once sent, "New match".
  const { matchId, onDeckId } = body;
  if (!isUuid(matchId) && !isUuid(onDeckId)) return sendError(res, 400, 'matchId or onDeckId must be a UUID');
  const cfg = config();
  if (!cfg) return sendError(res, 500, 'notifications are not configured');

  let target;
  try {
    target = onDeckId
      ? await rpc(cfg, auth, 'on_deck_push_targets', { p_id: onDeckId })
      : await rpc(cfg, auth, 'umpire_push_targets', { p_match_id: matchId });
  } catch (e) {
    return sendError(res, e.status === 401 || e.status === 403 ? 403 : 502, 'not allowed');
  }
  if (onDeckId && target) {
    target.team_a = target.team_a_name;
    target.team_b = target.team_b_name;
  }
  const subs = target?.subscriptions || [];
  if (subs.length === 0) {
    res.status(200).json({ sent: 0, reason: 'no_subscriptions' });
    return;
  }

  webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
  const upNext = target.kind === 'next';
  const payload = JSON.stringify({
    title: `${upNext ? "You're up next" : 'New match'}${target.court ? ` · Court ${target.court}` : ''}`,
    body: upNext
      ? `${target.team_a} vs ${target.team_b}. Head to the court — the match opens when the current game ends.`
      : `${target.team_a} vs ${target.team_b}${target.category_name ? ` — ${target.category_name}` : ''}. Tap to open.`,
    url: `/u/${target.token}`,
    tag: onDeckId ? `ondeck-${onDeckId}-${target.kind}` : `match-${matchId}`,
  });

  let sent = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, payload, { TTL: 600, urgency: 'high' });
        sent += 1;
      } catch (e) {
        // 404/410: the phone unsubscribed or the browser dropped it.
        if (e.statusCode === 404 || e.statusCode === 410) {
          await (onDeckId
            ? rpc(cfg, auth, 'forget_on_deck_push', { p_id: onDeckId, p_endpoint: sub.endpoint })
            : rpc(cfg, auth, 'forget_umpire_push', { p_match_id: matchId, p_endpoint: sub.endpoint })
          ).catch(() => {});
        }
      }
    })
  );
  res.status(200).json({ sent });
}
