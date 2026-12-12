// Deployed via the Supabase Dashboard (Edge Functions -> Via Editor), not
// the CLI -- paste this file's contents in as-is, with "Verify JWT" turned
// OFF: the database calls it (see supabase/add_purchase_alerts.sql) and has
// no user login.
//
// Emails the site owner when someone submits a plan purchase. The caller
// sends only a request id; everything in the email is read from the database,
// and the row is claimed first (admin_notified_at), so each purchase sends at
// most one email no matter who calls this.
//
// Required secrets (Edge Functions -> Secrets), beyond the auto-injected
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY:
//   RESEND_API_KEY      -- from resend.com
//   ADMIN_NOTIFY_EMAIL  -- where the alert goes
import { createClient } from 'jsr:@supabase/supabase-js@2';

// Resend's own sender works with no domain setup, but only delivers to the
// Resend account owner's address. Set the NOTIFY_FROM secret once
// dinkmanager.com is verified there, to send from it instead.
const FROM_ADDRESS = Deno.env.get('NOTIFY_FROM') || 'DinkManager <onboarding@resend.dev>';
const ADMIN_URL = 'https://dinkmanager.com/admin/customers';

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

  const resendKey = Deno.env.get('RESEND_API_KEY');
  const to = Deno.env.get('ADMIN_NOTIFY_EMAIL');
  if (!resendKey || !to) {
    console.error('notify-purchase: RESEND_API_KEY or ADMIN_NOTIFY_EMAIL is missing');
    return reply({ error: 'Not configured' }, 500);
  }
  const db = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));

  const body = await req.json().catch(() => ({}));
  const id = String(body?.requestId || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return reply({ error: 'Missing requestId' }, 400);

  const { data: claimed, error: claimErr } = await db
    .from('subscription_requests')
    .update({ admin_notified_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'pending')
    .is('admin_notified_at', null)
    .select('id, email, plan, event_id, created_at');
  if (claimErr) {
    console.error(`notify-purchase: claim failed (${claimErr.code})`);
    return reply({ error: 'Database error' }, 500);
  }
  const request = claimed?.[0];
  if (!request) return reply({ sent: false });

  const release = () => db.from('subscription_requests').update({ admin_notified_at: null }).eq('id', id);

  try {
    const [{ data: plan }, { data: event }] = await Promise.all([
      db.from('plan_catalog').select('label, price').eq('plan', request.plan).maybeSingle(),
      request.event_id
        ? db.from('events').select('name').eq('id', request.event_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const label = plan?.label ?? request.plan;
    const price = plan ? `PHP ${Number(plan.price).toLocaleString('en-PH')}` : '';
    const rows = [
      ['Plan', [label, price].filter(Boolean).join(' - ')],
      ['Buyer', request.email],
      ['Event', request.event_id ? `Upgrade of "${event?.name ?? 'unknown event'}"` : 'New event'],
      ['Submitted', new Date(request.created_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' })],
    ];
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM_ADDRESS,
        to: [to],
        subject: `New plan purchase: ${label}${price ? ` (${price})` : ''}`,
        text: `${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nReview it: ${ADMIN_URL}`,
        html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2430">
<h2 style="margin:0 0 12px">New plan purchase</h2>
<table cellpadding="4" style="border-collapse:collapse">${rows
          .map(([k, v]) => `<tr><td style="color:#6b7280">${k}</td><td><strong>${escapeHtml(v)}</strong></td></tr>`)
          .join('')}</table>
<p><a href="${ADMIN_URL}" style="display:inline-block;background:#6c5ce7;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-weight:bold">Review in Admin</a></p>
</div>`,
      }),
    });
    if (!res.ok) {
      console.error(`notify-purchase: Resend rejected the email (status ${res.status})`);
      await release();
      return reply({ error: 'Could not send' }, 502);
    }
  } catch (e) {
    console.error(`notify-purchase: ${e?.name || 'error'} while sending`);
    await release();
    return reply({ error: 'Could not send' }, 502);
  }
  return reply({ sent: true });
});
