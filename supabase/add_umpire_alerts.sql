-- Umpire phone alerts sent by the server, with reminders until the umpire
-- responds. Safe to run more than once. Mirrored in schema.sql.
--
-- How it works:
--   * A match sent to (or moved to) an umpire's phone gets a row in
--     umpire_alerts, due right away, and the database calls the umpire-push
--     edge function (pg_net, after the transaction commits).
--   * pg_cron checks every 10 seconds for sends that are due and calls the
--     function again only when there are some.
--   * The function claims due alerts (claim_umpire_pushes moves each one's
--     next send time in the same statement, with SKIP LOCKED, so two calls at
--     once never send the same reminder) and pushes them to every phone the
--     umpire turned alerts on for.
--   * A new match buzzes the phone 5 times, 3 seconds apart, so a phone in
--     a pocket is noticed (burst_left). The edge function stays up for the
--     burst and sends each one when it is due; the 10 s cron check picks a
--     burst up again if that call is cut off. Then reminders: 1 minute
--     after the burst, then every 2 minutes, until the event's reminder
--     window (events.umpire_reminder_minutes, default 10) runs out. Off =
--     the burst only. They stop when the umpire acknowledges or opens the match, or
--     when the match is finished, reset, moved to another umpire, taken back
--     by the organizer, or the organizer stops them.
-- Nothing here changes how a match is sent, scored or finished: the triggers
-- only write to umpire_alerts, and their errors are caught.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---- settings ---------------------------------------------------------------

-- Where the database sends "something is due". One row; a local test stack
-- points it at its own function runtime.
create table if not exists umpire_push_config (
  id boolean primary key default true check (id),
  function_url text not null
);
insert into umpire_push_config (function_url)
values ('https://dypycavkxxamhamhauca.supabase.co/functions/v1/umpire-push')
on conflict (id) do nothing;
alter table umpire_push_config enable row level security;
revoke all on umpire_push_config from anon, authenticated;

-- How long reminders keep coming: 0 (first alert only), 5, 10 or 15 minutes.
alter table events add column if not exists umpire_reminder_minutes integer not null default 10;
alter table events drop constraint if exists events_umpire_reminder_minutes_check;
alter table events add constraint events_umpire_reminder_minutes_check check (umpire_reminder_minutes in (0, 5, 10, 15));

-- Per device: when an alert last reached it / last failed, and a short label
-- ("Android - Chrome") for the organizer.
alter table umpire_push_subscriptions add column if not exists last_ok_at timestamptz;
alter table umpire_push_subscriptions add column if not exists last_error_at timestamptz;
alter table umpire_push_subscriptions add column if not exists device_label text;

-- ---- alerts -----------------------------------------------------------------

--   kind match  a match on the umpire's phone (reminders until answered)
--   kind next   "You're up next" from auto-assign (sent once)
--   kind test   the umpire's own test button (sent once)
create table if not exists umpire_alerts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  match_id uuid references matches(id) on delete cascade,
  umpire_id uuid not null references umpires(id) on delete cascade,
  kind text not null check (kind in ('match', 'next', 'test')),
  -- Lets the notification's own "Acknowledge" button answer without a login.
  ack_code text not null default encode(extensions.gen_random_bytes(12), 'hex'),
  created_at timestamptz not null default now(),
  next_at timestamptz,
  remind_until timestamptz not null default now(),
  sent_count integer not null default 0,
  delivered_count integer not null default 0,
  last_sent_at timestamptz,
  -- sending | sent | failed | no_devices
  last_result text,
  acknowledged_at timestamptz,
  -- screen (match on screen) | button | notification | opened
  ack_via text check (ack_via is null or ack_via in ('screen', 'button', 'notification', 'opened')),
  opened_at timestamptz,
  stopped_at timestamptz,
  ended_at timestamptz,
  end_reason text check (end_reason is null or end_reason in ('reassigned', 'cancelled', 'completed', 'superseded', 'delivered')),
  check (kind = 'test' or match_id is not null)
);
-- Sends left in the quick burst at the start of a match alert (5 = a new
-- match: buzz, then 4 more 3 seconds apart).
alter table umpire_alerts add column if not exists burst_left smallint not null default 0;
create unique index if not exists umpire_alerts_one_open on umpire_alerts (match_id, kind)
  where ended_at is null and kind in ('match', 'next');
create index if not exists umpire_alerts_due on umpire_alerts (next_at) where ended_at is null and next_at is not null;
create index if not exists umpire_alerts_by_match on umpire_alerts (match_id, created_at desc);
create index if not exists umpire_alerts_by_umpire on umpire_alerts (umpire_id, created_at desc);
alter table umpire_alerts enable row level security;
revoke all on umpire_alerts from anon, authenticated;

-- What phones and organizer screens see of an alert (never the ack code).
create or replace function umpire_alert_json(a umpire_alerts)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'match_id', a.match_id, 'umpire_id', a.umpire_id,
    'created_at', a.created_at, 'sent_count', a.sent_count, 'delivered_count', a.delivered_count,
    'last_sent_at', a.last_sent_at, 'last_result', a.last_result,
    'acknowledged_at', a.acknowledged_at, 'ack_via', a.ack_via, 'opened_at', a.opened_at,
    'stopped_at', a.stopped_at, 'reminding', a.next_at is not null, 'remind_until', a.remind_until,
    'ended_at', a.ended_at, 'end_reason', a.end_reason);
$$;
revoke all on function umpire_alert_json(umpire_alerts) from public, anon, authenticated;

-- ---- sending ----------------------------------------------------------------

-- Ask the edge function to send whatever is due. Never raises: a missing
-- function or network problem must not stop a match being sent.
create or replace function umpire_push_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select function_url into v_url from umpire_push_config where id;
  if v_url is null then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 90000
  );
exception when others then
  raise warning 'umpire_push_kick: %', sqlerrm;
end;
$$;
revoke all on function umpire_push_kick() from public, anon, authenticated;

-- pg_cron, every 10 s: one cheap check, and a call only when a send is due.
create or replace function umpire_push_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from umpire_alerts where ended_at is null and next_at <= now()) then
    perform umpire_push_kick();
  end if;
end;
$$;
revoke all on function umpire_push_tick() from public, anon, authenticated;

-- The notification for one alert, plus the devices to send it to.
create or replace function umpire_alert_push_json(a umpire_alerts)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_court integer;
  v_code text;
  v_category text;
  v_token text;
  v_lines text;
  v_title text;
  v_body text;
  v_url text;
begin
  select token into v_token from umpire_access where umpire_id = a.umpire_id;
  if a.match_id is not null then
    select m.court, m.match_code, c.name into v_court, v_code, v_category
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where m.id = a.match_id;
  end if;
  -- A lined-up match has no court yet: it gets the line-up's court.
  if a.kind = 'next' and v_court is null then
    select d.court into v_court from umpire_on_deck d
    where d.match_id = a.match_id and d.umpire_id = a.umpire_id order by d.created_at desc limit 1;
  end if;
  v_lines := concat_ws(E'\n',
    case when v_court is not null then 'COURT ' || v_court end,
    case when nullif(v_code, '') is not null then 'MATCH #' || v_code end,
    v_category);
  if a.kind = 'match' then
    if a.sent_count <= 5 then
      v_title := 'NEW MATCH FOUND!';
      v_body := concat_ws(E'\n', 'You have been assigned a new match.', nullif(v_lines, ''));
    else
      v_title := 'REMINDER: NEW MATCH WAITING';
      v_body := concat_ws(E'\n', 'Please acknowledge your match.', nullif(v_lines, ''));
    end if;
    v_url := '/u/' || coalesce(v_token, '') || '?m=' || a.match_id;
  elsif a.kind = 'next' then
    v_title := 'YOU''RE UP NEXT';
    v_body := concat_ws(E'\n', nullif(v_lines, ''), 'Head to the court. The match opens when the current game ends.');
    v_url := '/u/' || coalesce(v_token, '');
  else
    v_title := 'TEST NOTIFICATION';
    v_body := 'Match alerts work on this device. Your next match will arrive like this.';
    v_url := '/u/' || coalesce(v_token, '');
  end if;
  return jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'match_id', a.match_id, 'ack_code', a.ack_code,
    'title', v_title, 'body', v_body, 'url', v_url,
    -- A reminder replaces the notification already on screen (and buzzes
    -- again) instead of stacking; the push service's Topic replaces one
    -- that hasn't reached the phone yet.
    'tag', case a.kind when 'match' then 'match-' || a.match_id when 'next' then 'next-' || a.match_id else 'test-' || a.umpire_id end,
    'topic', case when a.kind = 'match' then replace(a.match_id::text, '-', '') end,
    'ttl', case when a.kind = 'test' then 120 else 600 end,
    'reminder', a.kind = 'match' and a.sent_count > 1,
    -- When this alert's next send is due (ms from now), so the edge function
    -- can wait for the rest of a burst instead of leaving it to the cron.
    'next_in_ms', case when a.next_at is null then null else greatest(0, (extract(epoch from a.next_at - now()) * 1000)::integer) end,
    'devices', coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'subscription', s.subscription))
      from umpire_push_subscriptions s where s.umpire_id = a.umpire_id), '[]'::jsonb));
end;
$$;
revoke all on function umpire_alert_push_json(umpire_alerts) from public, anon, authenticated;

-- Edge function only (service role). Claims what is due and schedules the
-- next reminder in the same statement. p_bursts_only: just the next buzz of
-- bursts already under way (a call that has run long finishes those, and
-- leaves new alerts to their own call).
drop function if exists claim_umpire_pushes(integer);
create or replace function claim_umpire_pushes(p_limit integer default 50, p_bursts_only boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  -- Safety net: an alert whose match is no longer on that umpire's phone, or
  -- whose line-up has moved on, stops here even if a trigger missed it.
  update umpire_alerts a
  set ended_at = now(), next_at = null,
      end_reason = case when exists (select 1 from matches m where m.id = a.match_id and m.status = 'completed') then 'completed' else 'cancelled' end
  where a.kind = 'match' and a.ended_at is null
    and not exists (select 1 from matches m where m.id = a.match_id and m.umpire_id = a.umpire_id
                    and m.status = 'in_progress' and m.umpire_stage is not null);
  update umpire_alerts a
  set ended_at = now(), next_at = null, end_reason = 'cancelled'
  where a.kind = 'next' and a.ended_at is null
    and not exists (select 1 from umpire_on_deck d where d.match_id = a.match_id and d.umpire_id = a.umpire_id and d.status = 'waiting');

  with due as (
    select id from umpire_alerts
    where ended_at is null and next_at <= now()
      and (not coalesce(p_bursts_only, false) or (sent_count > 0 and burst_left > 0))
    order by next_at
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  ), upd as (
    update umpire_alerts a
    set sent_count = a.sent_count + 1,
        last_sent_at = now(),
        last_result = case when exists (select 1 from umpire_push_subscriptions s where s.umpire_id = a.umpire_id) then 'sending' else 'no_devices' end,
        -- The burst always finishes (unless the umpire answers); reminders
        -- after it only while the reminder window lasts.
        burst_left = greatest(a.burst_left - 1, 0),
        next_at = case
          when a.kind <> 'match' then null
          when a.burst_left > 1 then now() + interval '3 seconds'
          when now() + case when a.burst_left = 1 then interval '1 minute' else interval '2 minutes' end > a.remind_until then null
          else now() + case when a.burst_left = 1 then interval '1 minute' else interval '2 minutes' end
        end,
        ended_at = case when a.kind = 'match' then null else now() end,
        end_reason = case when a.kind = 'match' then null else 'delivered' end
    from due
    where a.id = due.id
    returning a.*
  )
  select coalesce(jsonb_agg(umpire_alert_push_json(u)), '[]'::jsonb) into v from upd u;
  return v;
end;
$$;
revoke all on function claim_umpire_pushes(integer, boolean) from public, anon, authenticated;
grant execute on function claim_umpire_pushes(integer, boolean) to service_role;

-- Edge function only: how each push went ([{alert_id, endpoint, status}]).
-- 404/410 = the browser dropped that subscription, so the device is removed.
create or replace function record_umpire_push_results(p_results jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_results is null or jsonb_typeof(p_results) <> 'array' then
    return;
  end if;
  update umpire_push_subscriptions s
  set last_ok_at = now()
  from jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
  where s.endpoint = r.endpoint and r.status between 200 and 299;
  update umpire_push_subscriptions s
  set last_error_at = now()
  from jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
  where s.endpoint = r.endpoint and not (r.status between 200 and 299) and r.status not in (404, 410);
  delete from umpire_push_subscriptions s
  using jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
  where s.endpoint = r.endpoint and r.status in (404, 410);

  update umpire_alerts a
  set delivered_count = a.delivered_count + case when x.ok > 0 then 1 else 0 end,
      last_result = case when x.ok > 0 then 'sent' else 'failed' end
  from (
    select r.alert_id, count(*) filter (where r.status between 200 and 299) as ok
    from jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
    group by r.alert_id
  ) x
  where a.id = x.alert_id;
end;
$$;
revoke all on function record_umpire_push_results(jsonb) from public, anon, authenticated;
grant execute on function record_umpire_push_results(jsonb) to service_role;

-- Edge function only: the "Acknowledge" button on the notification itself.
create or replace function ack_umpire_alert_by_code(p_alert_id uuid, p_code text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update umpire_alerts
  set acknowledged_at = coalesce(acknowledged_at, now()),
      ack_via = case when ack_via is null or ack_via = 'screen' then 'notification' else ack_via end,
      next_at = null
  where id = p_alert_id and ack_code = coalesce(p_code, '') and kind = 'match' and ended_at is null;
  return found;
end;
$$;
revoke all on function ack_umpire_alert_by_code(uuid, text) from public, anon, authenticated;
grant execute on function ack_umpire_alert_by_code(uuid, text) to service_role;

-- A valid Web Push subscription (what the browser's PushSubscription.toJSON gives).
create or replace function is_push_subscription(p jsonb)
returns boolean
language sql
immutable
as $$
  select p is not null and jsonb_typeof(p) = 'object'
    and coalesce(p->>'endpoint', '') like 'https://%'
    and length(p::text) <= 4000
    and p->'keys'->>'p256dh' is not null and p->'keys'->>'auth' is not null;
$$;

-- Edge function only: the browser renewed a phone's subscription
-- (pushsubscriptionchange). Knowing the old endpoint -- an unguessable URL --
-- is what proves it's the same phone.
create or replace function rotate_umpire_push(p_old_endpoint text, p_subscription jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old umpire_push_subscriptions;
begin
  if not is_push_subscription(p_subscription) then
    return false;
  end if;
  delete from umpire_push_subscriptions where endpoint = coalesce(p_old_endpoint, '') returning * into v_old;
  if v_old.endpoint is null then
    return false;
  end if;
  insert into umpire_push_subscriptions (endpoint, umpire_id, subscription, device_label)
  values (p_subscription->>'endpoint', v_old.umpire_id, p_subscription, v_old.device_label)
  on conflict (endpoint) do update set umpire_id = excluded.umpire_id, subscription = excluded.subscription, created_at = now();
  return true;
end;
$$;
revoke all on function rotate_umpire_push(text, jsonb) from public, anon, authenticated;
grant execute on function rotate_umpire_push(text, jsonb) to service_role;

-- ---- when to alert ------------------------------------------------------------

-- A new alert for the match now on p_umpire's phone, replacing any open one.
create or replace function umpire_alert_start(p_match_id uuid, p_umpire_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update umpire_alerts
  set ended_at = now(), next_at = null,
      end_reason = case when umpire_id is distinct from p_umpire_id then 'reassigned' else 'superseded' end
  where match_id = p_match_id and kind in ('match', 'next') and ended_at is null;
  insert into umpire_alerts (event_id, match_id, umpire_id, kind, next_at, remind_until, burst_left)
  select c.event_id, p_match_id, p_umpire_id, 'match', now(), now() + make_interval(mins => coalesce(e.umpire_reminder_minutes, 10)), 5
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id join events e on e.id = c.event_id
  where m.id = p_match_id;
  perform umpire_push_kick();
end;
$$;
revoke all on function umpire_alert_start(uuid, uuid) from public, anon, authenticated;

create or replace function matches_umpire_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    -- Off the phone: finished, reset/canceled, or taken back by the organizer.
    if old.umpire_stage is not null and (new.status <> 'in_progress' or new.umpire_stage is null) then
      update umpire_alerts
      set ended_at = now(), next_at = null, end_reason = case when new.status = 'completed' then 'completed' else 'cancelled' end
      where match_id = new.id and kind = 'match' and ended_at is null;
    end if;
    -- Sent to a phone, or moved to another umpire's phone.
    if new.status = 'in_progress' and new.umpire_stage is not null and new.umpire_id is not null
       and (old.umpire_stage is null or old.status is distinct from 'in_progress' or old.umpire_id is distinct from new.umpire_id) then
      perform umpire_alert_start(new.id, new.umpire_id);
    end if;
    -- The phone started scoring it: opened for sure.
    if old.umpire_stage = 'sent' and new.umpire_stage = 'scoring' then
      update umpire_alerts
      set opened_at = coalesce(opened_at, now()), acknowledged_at = coalesce(acknowledged_at, now()),
          ack_via = coalesce(ack_via, 'opened'), next_at = null
      where match_id = new.id and kind = 'match' and ended_at is null and umpire_id = new.umpire_id;
    end if;
  exception when others then
    raise warning 'matches_umpire_alerts: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists matches_umpire_alerts on matches;
create trigger matches_umpire_alerts after update of status, umpire_id, umpire_stage on matches
  for each row
  when (old.status is distinct from new.status or old.umpire_id is distinct from new.umpire_id or old.umpire_stage is distinct from new.umpire_stage)
  execute function matches_umpire_alerts();

-- Auto-assign lined someone up: "You're up next", once.
create or replace function umpire_on_deck_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'UPDATE' and old.status = 'waiting'
       and (new.status <> 'waiting' or new.umpire_id is distinct from old.umpire_id) then
      update umpire_alerts set ended_at = now(), next_at = null, end_reason = 'cancelled'
      where kind = 'next' and match_id = new.match_id and umpire_id = old.umpire_id and ended_at is null;
    end if;
    if new.status = 'waiting' and new.umpire_id is not null
       and (tg_op = 'INSERT' or old.status is distinct from 'waiting' or old.umpire_id is distinct from new.umpire_id) then
      insert into umpire_alerts (event_id, match_id, umpire_id, kind, next_at, remind_until)
      values (new.event_id, new.match_id, new.umpire_id, 'next', now(), now())
      on conflict do nothing;
      perform umpire_push_kick();
    end if;
  exception when others then
    raise warning 'umpire_on_deck_alerts: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists umpire_on_deck_alerts on umpire_on_deck;
create trigger umpire_on_deck_alerts after insert or update of status, umpire_id on umpire_on_deck
  for each row execute function umpire_on_deck_alerts();

-- ---- umpire phone (no account: anon + session key) -------------------------

-- p_label: a short device name for the organizer ("Android - Chrome").
drop function if exists umpire_save_push(text, jsonb);
create or replace function umpire_save_push(p_session text, p_subscription jsonb, p_label text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_endpoint text := p_subscription->>'endpoint';
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if not is_push_subscription(p_subscription) then
    return jsonb_build_object('ok', false, 'error', 'bad_subscription');
  end if;
  insert into umpire_push_subscriptions (endpoint, umpire_id, subscription, device_label)
  values (v_endpoint, v_umpire, p_subscription, left(nullif(trim(p_label), ''), 60))
  on conflict (endpoint) do update
    set umpire_id = excluded.umpire_id, subscription = excluded.subscription, created_at = now(),
        device_label = coalesce(excluded.device_label, umpire_push_subscriptions.device_label);
  -- A phone keeps at most a handful of old subscriptions around.
  delete from umpire_push_subscriptions
  where umpire_id = v_umpire and endpoint not in (
    select endpoint from umpire_push_subscriptions where umpire_id = v_umpire order by created_at desc limit 5);
  return jsonb_build_object('ok', true,
    'devices', (select count(*) from umpire_push_subscriptions where umpire_id = v_umpire));
end;
$$;
revoke all on function umpire_save_push(text, jsonb, text) from public;
grant execute on function umpire_save_push(text, jsonb, text) to anon, authenticated;

-- Sign out on a phone: it stops getting this umpire's alerts (a phone handed
-- to someone else, or put away at the end of a shift).
create or replace function umpire_forget_push(p_session text, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  delete from umpire_push_subscriptions where umpire_id = v_umpire and endpoint = coalesce(p_endpoint, '');
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_forget_push(text, text) from public;
grant execute on function umpire_forget_push(text, text) to anon, authenticated;

-- The phone answered a match: the match is on screen (screen), the umpire
-- tapped Acknowledge (button) or Open digital scoring (opened). Reminders
-- stop on any of them; opened is also kept as its own time.
create or replace function umpire_ack_match(p_session text, p_match_id uuid, p_via text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_alert umpire_alerts;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if p_via is null or p_via not in ('screen', 'button', 'opened') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  update umpire_alerts
  set acknowledged_at = coalesce(acknowledged_at, now()),
      ack_via = case when p_via = 'button' then 'button' else coalesce(ack_via, p_via) end,
      opened_at = case when p_via = 'opened' then coalesce(opened_at, now()) else opened_at end,
      next_at = null
  where match_id = p_match_id and umpire_id = v_umpire and kind = 'match' and ended_at is null
  returning * into v_alert;
  return jsonb_build_object('ok', true, 'alert', case when v_alert.id is null then null else umpire_alert_json(v_alert) end);
end;
$$;
revoke all on function umpire_ack_match(text, uuid, text) from public;
grant execute on function umpire_ack_match(text, uuid, text) to anon, authenticated;

-- A notification tapped after the fact: is that match still this phone's?
--   yours | reassigned | completed | cancelled | unknown
create or replace function umpire_match_status(p_session text, p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_reason text;
  v_status text;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if exists (select 1 from matches where id = p_match_id and umpire_id = v_umpire and status = 'in_progress' and umpire_stage is not null) then
    return jsonb_build_object('ok', true, 'status', 'yours');
  end if;
  select end_reason into v_reason from umpire_alerts
  where match_id = p_match_id and umpire_id = v_umpire and kind = 'match'
  order by created_at desc limit 1;
  select status into v_status from matches where id = p_match_id;
  return jsonb_build_object('ok', true, 'status',
    case when v_reason = 'reassigned' then 'reassigned'
         when v_status = 'completed' then 'completed'
         when v_reason is not null or v_status is not null then 'cancelled'
         else 'unknown' end);
end;
$$;
revoke all on function umpire_match_status(text, uuid) from public;
grant execute on function umpire_match_status(text, uuid) to anon, authenticated;

-- "Send test notification" on the waiting screen, at most every 30 s.
create or replace function umpire_test_push(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_devices integer;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  select count(*) into v_devices from umpire_push_subscriptions where umpire_id = v_umpire;
  if v_devices = 0 then
    return jsonb_build_object('ok', false, 'error', 'no_devices');
  end if;
  if exists (select 1 from umpire_alerts where umpire_id = v_umpire and kind = 'test' and created_at > now() - interval '30 seconds') then
    return jsonb_build_object('ok', false, 'error', 'too_soon');
  end if;
  insert into umpire_alerts (event_id, umpire_id, kind, next_at, remind_until)
  select u.event_id, u.id, 'test', now(), now() from umpires u where u.id = v_umpire;
  perform umpire_push_kick();
  return jsonb_build_object('ok', true, 'devices', v_devices);
end;
$$;
revoke all on function umpire_test_push(text) from public;
grant execute on function umpire_test_push(text) to anon, authenticated;

-- What the phone shows (now also its alert devices, the current match's
-- alert, and a match just moved away from it).
create or replace function umpire_current_match(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_match jsonb;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  update umpire_access set last_seen_at = now()
  where umpire_id = v_umpire and (last_seen_at is null or last_seen_at < now() - interval '30 seconds');

  select to_jsonb(m) - 'live_score'
    || jsonb_build_object(
      'live_score', m.live_score,
      'team_a', (select to_jsonb(t) from teams t where t.id = m.team_a_id),
      'team_b', (select to_jsonb(t) from teams t where t.id = m.team_b_id),
      'category_name', c.name,
      'category_format', c.format,
      'umpire_settings', c.umpire_settings,
      'bracket_letter', b.letter, 'bracket_kind', b.kind,
      'alert', (select umpire_alert_json(a) from umpire_alerts a
                where a.match_id = m.id and a.umpire_id = v_umpire and a.kind = 'match' and a.ended_at is null limit 1))
  into v_match
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
  where m.umpire_id = v_umpire and m.umpire_stage is not null and m.status = 'in_progress'
  order by m.started_at desc
  limit 1;

  return jsonb_build_object('ok', true, 'umpire_name', (select name from umpires where id = v_umpire),
    'event_name', (select e.name from umpires u join events e on e.id = u.event_id where u.id = v_umpire),
    'match', v_match,
    'away', (select case when u.away_since is null then null else jsonb_build_object(
      'reason', u.away_reason, 'note', u.away_note, 'since', u.away_since,
      'planned_minutes', u.away_planned_minutes, 'set_by', u.away_set_by) end from umpires u where u.id = v_umpire),
    'on_deck', (select umpire_on_deck_json(d) from umpire_on_deck d where d.umpire_id = v_umpire and d.status = 'waiting' limit 1),
    'requests', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from umpire_requests r
      where r.umpire_id = v_umpire and (r.resolved_at is null or r.resolved_at > now() - interval '2 minutes')), '[]'::jsonb),
    'devices', (select count(*) from umpire_push_subscriptions where umpire_id = v_umpire),
    -- A match taken off this phone in the last 10 minutes, so it can say why.
    'last_ended', (select jsonb_build_object('match_id', a.match_id, 'reason', a.end_reason, 'ended_at', a.ended_at)
      from umpire_alerts a
      where a.umpire_id = v_umpire and a.kind = 'match' and a.end_reason in ('reassigned', 'cancelled')
        and a.ended_at > now() - interval '10 minutes'
      order by a.ended_at desc limit 1),
    'server_now', now());
end;
$$;
revoke all on function umpire_current_match(text) from public;
grant execute on function umpire_current_match(text) to anon, authenticated;

-- ---- organizer --------------------------------------------------------------

-- "Resend alert": push again now; when not acknowledged yet, reminders start over.
create or replace function resend_umpire_alert(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match matches;
  v_alert umpire_alerts;
  v_minutes integer;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  select * into v_match from matches where id = p_match_id;
  if v_match.status is distinct from 'in_progress' or v_match.umpire_stage is null or v_match.umpire_id is null then
    return jsonb_build_object('ok', false, 'error', 'This match is not on an umpire''s phone.');
  end if;
  select * into v_alert from umpire_alerts where match_id = p_match_id and kind = 'match' and ended_at is null for update;
  if v_alert.id is null then
    perform umpire_alert_start(p_match_id, v_match.umpire_id);
  else
    if v_alert.burst_left > 0 and v_alert.next_at is not null then
      return jsonb_build_object('ok', false, 'error', 'Their phone is still buzzing for this match. Try again when it stops.');
    end if;
    if v_alert.last_sent_at > now() - interval '15 seconds' then
      return jsonb_build_object('ok', false, 'error', 'Just sent. Try again in a few seconds.');
    end if;
    select e.umpire_reminder_minutes into v_minutes
    from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
    where b.id = v_match.bracket_id;
    update umpire_alerts
    set next_at = now(), stopped_at = null, burst_left = 5,
        remind_until = case when acknowledged_at is null then now() + make_interval(mins => coalesce(v_minutes, 10)) else now() end
    where id = v_alert.id;
    perform umpire_push_kick();
  end if;
  return jsonb_build_object('ok', true,
    'devices', (select count(*) from umpire_push_subscriptions where umpire_id = v_match.umpire_id));
end;
$$;
revoke all on function resend_umpire_alert(uuid) from public, anon;
grant execute on function resend_umpire_alert(uuid) to authenticated;

-- "Stop reminders" (the umpire answered some other way).
create or replace function stop_umpire_alert(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  update umpire_alerts set next_at = null, stopped_at = now()
  where match_id = p_match_id and kind = 'match' and ended_at is null;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function stop_umpire_alert(uuid) from public, anon;
grant execute on function stop_umpire_alert(uuid) to authenticated;

-- "Change umpire": move a match on a phone to another umpire's phone. Same
-- checks as send_match_to_umpire. The old phone's score (if it started) is
-- dropped; the new umpire starts the game fresh. The alerts trigger ends the
-- old umpire's reminders and alerts the new one.
create or replace function reassign_umpire_match(p_match_id uuid, p_umpire_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
  v_match matches;
  v_umpire umpires;
  v_busy matches;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  -- Same lock order as send_match_to_umpire: the umpire, then the match.
  perform pg_advisory_xact_lock(hashtextextended('umpire:' || p_umpire_id, 0));
  select * into v_match from matches where id = p_match_id for update;
  if v_match.status is distinct from 'in_progress' or v_match.umpire_stage is null then
    return jsonb_build_object('ok', false, 'error', 'This match is no longer on an umpire''s phone.');
  end if;
  if v_match.umpire_id = p_umpire_id then
    return jsonb_build_object('ok', false, 'error', 'That umpire already has this match.');
  end if;
  select c.event_id into v_event from brackets b join categories c on c.id = b.category_id where b.id = v_match.bracket_id;
  select * into v_umpire from umpires where id = p_umpire_id and event_id = v_event;
  if v_umpire.id is null or not exists (select 1 from umpire_access where umpire_id = p_umpire_id) then
    return jsonb_build_object('ok', false, 'error', 'This umpire has no phone link yet. Set one up on the Umpires page.');
  end if;
  if v_umpire.away_since is not null then
    return jsonb_build_object('ok', false, 'error', v_umpire.name || ' is on a break (' || upper(v_umpire.away_reason) || '). End their break on the Umpires page first.');
  end if;
  select * into v_busy from matches where umpire_id = p_umpire_id and umpire_stage is not null and status = 'in_progress' and id <> p_match_id limit 1;
  if v_busy.id is not null then
    return jsonb_build_object('ok', false, 'error', v_umpire.name || ' is still scoring Court ' || coalesce(v_busy.court::text, '?') || '.');
  end if;

  update matches
  set umpire_id = p_umpire_id, umpire_name = v_umpire.name, umpire_stage = 'sent', live_score = null, live_updated_at = null
  where id = p_match_id
  returning * into v_match;
  perform on_deck_repick(d.id, p_umpire_id) from umpire_on_deck d
  where d.umpire_id = p_umpire_id and d.status = 'waiting' and d.match_id <> p_match_id;
  return jsonb_build_object('ok', true, 'match', to_jsonb(v_match));
end;
$$;
revoke all on function reassign_umpire_match(uuid, uuid) from public, anon;
grant execute on function reassign_umpire_match(uuid, uuid) to authenticated;

-- "Take back from phone": the match stays live and the organizer scores it
-- here. The phone stops (its next check says the match is gone).
create or replace function recall_umpire_match(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match matches;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  update matches
  set umpire_stage = null, umpire_id = null, live_score = null, live_updated_at = null
  where id = p_match_id and status = 'in_progress' and umpire_stage is not null
  returning * into v_match;
  if v_match.id is null then
    return jsonb_build_object('ok', false, 'error', 'This match is no longer on an umpire''s phone.');
  end if;
  return jsonb_build_object('ok', true, 'match', to_jsonb(v_match));
end;
$$;
revoke all on function recall_umpire_match(uuid) from public, anon;
grant execute on function recall_umpire_match(uuid) to authenticated;

-- "Remind until seen: Off / 5 / 10 / 15 min". Open reminders follow the new
-- setting at once.
create or replace function set_umpire_reminder_minutes(p_event_id uuid, p_minutes integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_handle_umpire_requests(p_event_id) then
    raise exception 'not authorized for this event';
  end if;
  if p_minutes is null or p_minutes not in (0, 5, 10, 15) then
    raise exception 'reminder minutes must be 0, 5, 10 or 15';
  end if;
  update events set umpire_reminder_minutes = p_minutes where id = p_event_id;
  -- A burst already under way still finishes (Off = the burst only).
  update umpire_alerts
  set remind_until = created_at + make_interval(mins => p_minutes),
      next_at = case when burst_left = 0 and next_at > created_at + make_interval(mins => p_minutes) then null else next_at end
  where event_id = p_event_id and kind = 'match' and ended_at is null and acknowledged_at is null and stopped_at is null
    and sent_count > 0;
  return p_minutes;
end;
$$;
revoke all on function set_umpire_reminder_minutes(uuid, integer) from public, anon;
grant execute on function set_umpire_reminder_minutes(uuid, integer) to authenticated;

-- Organizer screens (polled): now with each phone match's alert, the
-- reminder setting, and each umpire's alert devices.
create or replace function list_umpire_requests(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not can_handle_umpire_requests(p_event_id) then
    raise exception 'not authorized for this event';
  end if;
  return jsonb_build_object('server_now', now(),
    -- Does this event use umpire phones at all? Screens of events that
    -- don't check far less often.
    'active', exists (select 1 from umpire_access where event_id = p_event_id),
    'auto_assign', (select auto_assign_umpires from events where id = p_event_id),
    'reminder_minutes', (select umpire_reminder_minutes from events where id = p_event_id),
    -- Phones scoring a live match and when each last checked in, for the
    -- "No signal from the phone" badge on the court card, plus its alert.
    'phones', coalesce((
      select jsonb_agg(jsonb_build_object('match_id', m.id, 'umpire_id', m.umpire_id, 'last_seen_at', a.last_seen_at,
        'alert', (select umpire_alert_json(al) from umpire_alerts al
                  where al.match_id = m.id and al.kind = 'match' and al.ended_at is null limit 1),
        'devices', (select count(*) from umpire_push_subscriptions s where s.umpire_id = m.umpire_id)))
      from matches m
      join brackets b on b.id = m.bracket_id
      join categories c on c.id = b.category_id
      join umpire_access a on a.umpire_id = m.umpire_id
      where c.event_id = p_event_id and m.status = 'in_progress' and m.umpire_stage is not null), '[]'::jsonb),
    -- Phones with alerts turned on, per umpire.
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object('umpire_id', s.umpire_id, 'count', s.n, 'last_ok_at', s.last_ok_at,
        'last_error_at', s.last_error_at, 'labels', s.labels))
      from (
        select ps.umpire_id, count(*) as n, max(ps.last_ok_at) as last_ok_at, max(ps.last_error_at) as last_error_at,
          jsonb_agg(ps.device_label order by ps.created_at desc) filter (where ps.device_label is not null) as labels
        from umpire_push_subscriptions ps join umpires u on u.id = ps.umpire_id
        where u.event_id = p_event_id
        group by ps.umpire_id
      ) s), '[]'::jsonb),
    'on_deck', coalesce((
      select jsonb_agg(umpire_on_deck_json(d) order by d.created_at desc)
      from umpire_on_deck d
      where d.event_id = p_event_id and (d.status in ('waiting', 'no_umpire') or d.updated_at > now() - interval '10 minutes')), '[]'::jsonb),
    'requests', coalesce((
    select jsonb_agg(umpire_request_json(r) order by r.created_at desc)
    from umpire_requests r
    where r.event_id = p_event_id and (r.resolved_at is null or r.resolved_at > now() - interval '10 minutes')), '[]'::jsonb));
end;
$$;
revoke all on function list_umpire_requests(uuid) from public, anon;
grant execute on function list_umpire_requests(uuid) to authenticated;

-- ---- schedule ---------------------------------------------------------------

select cron.unschedule('umpire-push-reminders') where exists (select 1 from cron.job where jobname = 'umpire-push-reminders');
select cron.schedule('umpire-push-reminders', '10 seconds', 'select umpire_push_tick();');

-- The send check runs every 10 s, so keep pg_cron's run history short.
select cron.unschedule('purge-cron-history') where exists (select 1 from cron.job where jobname = 'purge-cron-history');
select cron.schedule('purge-cron-history', '17 3 * * *', $cron$delete from cron.job_run_details where end_time < now() - interval '7 days'$cron$);
