-- Umpire phones: umpires score matches on their own phones (no account -- a
-- QR link + 4-digit PIN), the live point score syncs to the organizer and the
-- TV screen, and at game end the winner signs before the result is submitted.
--
-- LOCAL TRIAL -- do not run in production without the owner's approval.
-- Run once in the SQL editor BEFORE the frontend that uses it. Safe to re-run.
-- Mirrors the UMPIRE PHONES section of schema.sql.
begin;

-- ----------------------------------------------------------------------------
-- UMPIRE PHONES
-- ----------------------------------------------------------------------------

-- One phone link per umpire. The token in the link is long and random; the
-- PIN is a second check in case a photo of the QR code gets around. Wrong
-- PINs lock the link for 10 minutes after 5 tries. The token and PIN are
-- kept so the organizer can show them again (an umpire who forgot the PIN);
-- clients never read this table directly, only through the RPCs below.
create table if not exists umpire_access (
  umpire_id uuid primary key references umpires(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  token text not null unique,
  pin text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
alter table umpire_access enable row level security;
revoke all on umpire_access from anon, authenticated;

-- A signed-in phone. Only the sha256 of the session key is stored.
create table if not exists umpire_sessions (
  session_hash text primary key,
  umpire_id uuid not null references umpires(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists umpire_sessions_by_umpire on umpire_sessions (umpire_id);
alter table umpire_sessions enable row level security;
revoke all on umpire_sessions from anon, authenticated;

-- matches: which phone umpire has it, where that phone is in its flow
-- (sent = waiting for the umpire to start, scoring = points coming in), the
-- latest live score from the phone ({a, b, call, server, seq}; seq only ever
-- goes up, so a late, out-of-order update is ignored) and who closed it.
alter table matches add column if not exists umpire_id uuid references umpires(id) on delete set null;
alter table matches add column if not exists umpire_stage text;
alter table matches drop constraint if exists matches_umpire_stage_check;
alter table matches add constraint matches_umpire_stage_check check (umpire_stage is null or umpire_stage in ('sent', 'scoring'));
alter table matches add column if not exists live_score jsonb;
alter table matches add column if not exists live_updated_at timestamptz;
alter table matches add column if not exists finished_by text;
alter table matches drop constraint if exists matches_finished_by_check;
alter table matches add constraint matches_finished_by_check check (finished_by is null or finished_by in ('organizer', 'umpire'));
create index if not exists matches_live_umpire on matches (umpire_id) where umpire_stage is not null;

-- The winner's signature, as a PNG data URL (small: a few KB to ~60 KB).
create table if not exists match_signatures (
  match_id uuid not null references matches(id) on delete cascade,
  team_id uuid references teams(id) on delete set null,
  signer_name text not null,
  signature_png text not null check (length(signature_png) <= 300000),
  signed_at timestamptz not null default now(),
  primary key (match_id)
);
alter table match_signatures enable row level security;
revoke insert, update, delete on match_signatures from anon, authenticated;
drop policy if exists "match_signatures_event_read" on match_signatures;
create policy "match_signatures_event_read" on match_signatures for select to authenticated
  using (exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id join events e on e.id = c.event_id
    where m.id = match_signatures.match_id and (e.organizer_id = (select auth.uid()) or has_event_permission(e.id, 'member'))
  ));

-- Every rally of a phone-scored match, for disputes and serve stats.
create table if not exists match_score_logs (
  match_id uuid primary key references matches(id) on delete cascade,
  setup jsonb not null,
  rally_log jsonb not null,
  created_at timestamptz not null default now()
);
alter table match_score_logs enable row level security;
revoke insert, update, delete on match_score_logs from anon, authenticated;
drop policy if exists "match_score_logs_event_read" on match_score_logs;
create policy "match_score_logs_event_read" on match_score_logs for select to authenticated
  using (exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id join events e on e.id = c.event_id
    where m.id = match_score_logs.match_id and (e.organizer_id = (select auth.uid()) or has_event_permission(e.id, 'member'))
  ));

-- A match leaving the court (finished, canceled, sent back) is no longer the
-- phone's to score; a result being cleared also drops its signature + log.
create or replace function matches_umpire_flow_reset()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'in_progress' and new.status <> 'in_progress' then
    new.umpire_stage := null;
    new.live_score := null;
  end if;
  if new.status <> 'completed' then
    new.finished_by := null;
  elsif old.finished_by = 'umpire' and new.finished_by = 'umpire'
        and (new.score_a, new.score_b, new.winner_team_id) is distinct from (old.score_a, old.score_b, old.winner_team_id) then
    -- The organizer corrected a phone result: it's theirs now, and the
    -- winner's signature (for the old score) no longer vouches for it.
    new.finished_by := 'organizer';
  end if;
  return new;
end;
$$;
drop trigger if exists matches_umpire_flow_reset on matches;
create trigger matches_umpire_flow_reset before update of status, score_a, score_b, winner_team_id on matches
  for each row execute function matches_umpire_flow_reset();

create or replace function matches_drop_signoff_on_reset()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status = 'completed' and new.status <> 'completed' then
    delete from match_signatures where match_id = new.id;
    delete from match_score_logs where match_id = new.id;
  elsif old.finished_by = 'umpire' and new.finished_by = 'organizer' then
    -- Score corrected by the organizer: the signature was for the old one.
    delete from match_signatures where match_id = new.id;
  end if;
  return null;
end;
$$;
drop trigger if exists matches_drop_signoff_on_reset on matches;
create trigger matches_drop_signoff_on_reset after update of status, score_a, score_b, winner_team_id on matches
  for each row execute function matches_drop_signoff_on_reset();

-- Organizer finishes through sync_finish_match / sync_log_score mark nothing;
-- null finished_by on a completed match means "the organizer's devices".

-- ---- helpers ---------------------------------------------------------------

create or replace function can_manage_umpires(p_event_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (select 1 from events e where e.id = p_event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'umpires')));
$$;
revoke all on function can_manage_umpires(uuid) from public, anon;
grant execute on function can_manage_umpires(uuid) to authenticated;

-- The umpire a phone's session belongs to, or null when the session is
-- unknown/expired, the link was turned off, or the event is finished.
create or replace function umpire_from_session(p_session text)
returns uuid
language sql
security definer
set search_path = public, extensions
stable
as $$
  select s.umpire_id
  from umpire_sessions s
  join umpire_access a on a.umpire_id = s.umpire_id
  join events e on e.id = a.event_id
  where s.session_hash = encode(extensions.digest(coalesce(p_session, ''), 'sha256'), 'hex')
    and s.expires_at > now()
    and e.status <> 'finished';
$$;
revoke all on function umpire_from_session(text) from public, anon, authenticated;

-- ---- organizer side --------------------------------------------------------

-- Returns the umpire's phone link token + PIN, creating them the first time.
-- p_reset: 'pin' = new PIN (signed-in phones stay in), 'link' = new link and
-- PIN (every phone on the old link is signed out).
create or replace function get_umpire_access(p_umpire_id uuid, p_reset text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_event uuid;
  v_row umpire_access;
  v_pin text := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 10000))::text, 4, '0');
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  select event_id into v_event from umpires where id = p_umpire_id;
  if v_event is null or not can_manage_umpires(v_event) then
    raise exception 'not authorized';
  end if;

  if p_reset = 'link' then
    delete from umpire_push_subscriptions where umpire_id = p_umpire_id;
    delete from umpire_sessions where umpire_id = p_umpire_id;
    delete from umpire_access where umpire_id = p_umpire_id;
  end if;

  insert into umpire_access (umpire_id, event_id, token, pin)
  values (p_umpire_id, v_event, v_token, v_pin)
  on conflict (umpire_id) do update
    set pin = case when p_reset = 'pin' then excluded.pin else umpire_access.pin end,
        failed_attempts = case when p_reset = 'pin' then 0 else umpire_access.failed_attempts end,
        locked_until = case when p_reset = 'pin' then null else umpire_access.locked_until end
  returning * into v_row;

  return jsonb_build_object('token', v_row.token, 'pin', v_row.pin, 'last_seen_at', v_row.last_seen_at);
end;
$$;
revoke all on function get_umpire_access(uuid, text) from public, anon;
grant execute on function get_umpire_access(uuid, text) to authenticated;

create or replace function revoke_umpire_access(p_umpire_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
begin
  select event_id into v_event from umpires where id = p_umpire_id;
  if v_event is null or not can_manage_umpires(v_event) then
    raise exception 'not authorized';
  end if;
  delete from umpire_push_subscriptions where umpire_id = p_umpire_id;
  delete from umpire_sessions where umpire_id = p_umpire_id;
  delete from umpire_access where umpire_id = p_umpire_id;
end;
$$;
revoke all on function revoke_umpire_access(uuid) from public, anon;
grant execute on function revoke_umpire_access(uuid) to authenticated;

-- Which umpires have a phone link (and when each phone last checked in), for
-- the Umpires page and the Start match popup. Readable by anyone who can see
-- the match list, since that's who sends matches to phones.
create or replace function list_umpire_phones(p_event_id uuid)
returns table (umpire_id uuid, last_seen_at timestamptz)
language sql
security definer
set search_path = public
stable
as $$
  select a.umpire_id, a.last_seen_at
  from umpire_access a
  where a.event_id = p_event_id
    and exists (select 1 from events e where e.id = p_event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'member')));
$$;
revoke all on function list_umpire_phones(uuid) from public, anon;
grant execute on function list_umpire_phones(uuid) to authenticated;

-- Starts a match on a court and hands it to an umpire's phone. Same checks
-- and court lock as sync_start_match (which it calls), plus: the umpire has
-- a phone link and isn't already scoring another match.
create or replace function send_match_to_umpire(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz,
  p_court integer, p_umpire_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
  v_umpire umpires;
  v_busy matches;
  v_result jsonb;
  v_match matches;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  select c.event_id into v_event
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
  where m.id = p_match_id;

  select * into v_umpire from umpires where id = p_umpire_id and event_id = v_event;
  if v_umpire.id is null or not exists (select 1 from umpire_access where umpire_id = p_umpire_id) then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match), 'reason', 'This umpire has no phone link yet. Set one up on the Umpires page.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('umpire:' || p_umpire_id, 0));
  if v_umpire.away_since is not null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match),
      'reason', v_umpire.name || ' is on a break (' || upper(v_umpire.away_reason) || '). End their break on the Umpires page first.');
  end if;
  select * into v_busy from matches where umpire_id = p_umpire_id and umpire_stage is not null and status = 'in_progress' and id <> p_match_id limit 1;
  if v_busy.id is not null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match),
      'reason', v_umpire.name || ' is still scoring Court ' || coalesce(v_busy.court::text, '?') || '.');
  end if;

  v_result := sync_start_match(p_operation_id, p_device_id, p_match_id, p_client_ts, p_court, v_umpire.name);
  if v_result->>'status' = 'applied' then
    update matches set umpire_id = p_umpire_id, umpire_stage = 'sent', live_score = null, live_updated_at = null
    where id = p_match_id
    returning * into v_match;
    perform on_deck_repick(d.id, p_umpire_id) from umpire_on_deck d
    where d.umpire_id = p_umpire_id and d.status = 'waiting' and d.match_id <> p_match_id;
    v_result := jsonb_set(v_result, '{match}', to_jsonb(v_match));
  end if;
  return v_result;
end;
$$;
revoke all on function send_match_to_umpire(uuid, uuid, uuid, timestamptz, integer, uuid) from public, anon;
grant execute on function send_match_to_umpire(uuid, uuid, uuid, timestamptz, integer, uuid) to authenticated;

-- ---- umpire phone (no account: anon + session key) -------------------------

-- Never raises for a wrong PIN: the attempt counter has to survive, and a
-- raised error would roll it back.
create or replace function umpire_sign_in(p_token text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_access umpire_access;
  v_session text := encode(extensions.gen_random_bytes(32), 'hex');
  v_umpire_name text;
  v_event events;
begin
  select * into v_access from umpire_access where token = coalesce(p_token, '') for update;
  if v_access.umpire_id is null then
    return jsonb_build_object('ok', false, 'error', 'This umpire link is no longer active. Ask the organizer for a new one.');
  end if;
  select * into v_event from events where id = v_access.event_id;
  if v_event.status = 'finished' then
    return jsonb_build_object('ok', false, 'error', 'This event has finished.');
  end if;
  if v_access.locked_until is not null and v_access.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'Too many wrong PINs. Try again in ' || ceil(extract(epoch from v_access.locked_until - now()) / 60)::int || ' min, or ask the organizer.');
  end if;
  if coalesce(p_pin, '') <> v_access.pin then
    update umpire_access
    set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
        locked_until = case when failed_attempts + 1 >= 5 then now() + interval '10 minutes' else null end
    where umpire_id = v_access.umpire_id;
    return jsonb_build_object('ok', false, 'error',
      case when v_access.failed_attempts + 1 >= 5 then 'Too many wrong PINs. Try again in 10 min, or ask the organizer.'
           else 'Wrong PIN. ' || (5 - v_access.failed_attempts - 1) || case when v_access.failed_attempts = 3 then ' try left.' else ' tries left.' end end);
  end if;

  update umpire_access set failed_attempts = 0, locked_until = null, last_seen_at = now() where umpire_id = v_access.umpire_id;
  delete from umpire_sessions where umpire_id = v_access.umpire_id and expires_at < now();
  insert into umpire_sessions (session_hash, umpire_id, expires_at)
  values (encode(extensions.digest(v_session, 'sha256'), 'hex'), v_access.umpire_id, now() + interval '3 days');
  select name into v_umpire_name from umpires where id = v_access.umpire_id;

  return jsonb_build_object('ok', true, 'session', v_session, 'umpire_name', v_umpire_name, 'event_name', v_event.name);
end;
$$;
revoke all on function umpire_sign_in(text, text) from public;
grant execute on function umpire_sign_in(text, text) to anon, authenticated;

-- What the phone shows: the umpire, the event and the match sent to it (or
-- null while waiting). Called every few seconds by a waiting phone, so it's
-- one indexed lookup; last_seen_at is written at most every 30 s.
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
      'bracket_letter', b.letter, 'bracket_kind', b.kind)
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
    'server_now', now());
end;
$$;
revoke all on function umpire_current_match(text) from public;
grant execute on function umpire_current_match(text) to anon, authenticated;

-- The phone's latest point score. Returns closed = true when the match is no
-- longer this phone's (organizer finished/canceled it), so the phone stops.
create or replace function umpire_push_live(p_session text, p_match_id uuid, p_live jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_count int;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if p_live is null or jsonb_typeof(p_live) <> 'object' or length(p_live::text) > 2000 then
    return jsonb_build_object('ok', false, 'error', 'bad_score');
  end if;
  if not exists (select 1 from matches where id = p_match_id and umpire_id = v_umpire and umpire_stage is not null and status = 'in_progress') then
    return jsonb_build_object('ok', true, 'closed', true);
  end if;
  -- A score push is also a sign of life for the organizer's "no signal" badge.
  update umpire_access set last_seen_at = now()
  where umpire_id = v_umpire and (last_seen_at is null or last_seen_at < now() - interval '15 seconds');
  update matches
  set live_score = p_live, live_updated_at = now(), umpire_stage = 'scoring'
  where id = p_match_id
    and coalesce((live_score->>'seq')::bigint, -1) < coalesce((p_live->>'seq')::bigint, 0);
  get diagnostics v_count = row_count;
  -- Two points from game point (9 of 11): line up the next umpire for this
  -- court (see AUTO-ASSIGN below; a no-op when it's off or already done).
  if v_count > 0 and greatest(coalesce((p_live->>'a')::int, 0), coalesce((p_live->>'b')::int, 0))
       >= coalesce(nullif(p_live->>'target', '')::int, 11) - 2 then
    perform line_up_next_umpire(p_match_id, v_umpire);
  end if;
  return jsonb_build_object('ok', true, 'closed', false, 'applied', v_count > 0);
end;
$$;
revoke all on function umpire_push_live(text, uuid, jsonb) from public;
grant execute on function umpire_push_live(text, uuid, jsonb) to anon, authenticated;

-- Game over: the winner has signed. Completes the match exactly as an
-- organizer finish does (same columns, same sync_operations ledger so an
-- older offline organizer write can't overwrite it), stores the signature
-- and rally log, and marks it finished_by = 'umpire' so organizer screens
-- can announce it. Safe to resend: the same operation id is a no-op.
create or replace function umpire_submit_result(
  p_session text, p_match_id uuid, p_operation_id uuid, p_client_ts timestamptz,
  p_score_a integer, p_score_b integer, p_signer_name text, p_signature_png text,
  p_setup jsonb, p_rally_log jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_match matches;
  v_winner uuid;
  v_last_client_ts timestamptz;
  v_seconds int;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if exists (select 1 from sync_operations where operation_id = p_operation_id) then
    return jsonb_build_object('ok', true, 'replay', true);
  end if;
  if p_score_a is null or p_score_b is null or p_score_a < 0 or p_score_b < 0 or p_score_a = p_score_b or greatest(p_score_a, p_score_b) > 99 then
    return jsonb_build_object('ok', false, 'error', 'The score must have a winner.');
  end if;
  if coalesce(trim(p_signer_name), '') = '' or length(p_signer_name) > 120 then
    return jsonb_build_object('ok', false, 'error', 'Pick who is signing.');
  end if;
  if p_signature_png is null or p_signature_png not like 'data:image/png;base64,%' or length(p_signature_png) > 300000 then
    return jsonb_build_object('ok', false, 'error', 'The signature is missing. Please sign again.');
  end if;
  if length(coalesce(p_rally_log, '[]'::jsonb)::text) > 200000 or length(coalesce(p_setup, '{}'::jsonb)::text) > 10000 then
    return jsonb_build_object('ok', false, 'error', 'Score log too large.');
  end if;

  select * into v_match from matches where id = p_match_id for update;
  if v_match.id is null or v_match.umpire_id is distinct from v_umpire or v_match.umpire_stage is null or v_match.status <> 'in_progress' then
    return jsonb_build_object('ok', false, 'closed', true, 'error', 'This match was already closed by the organizer.');
  end if;

  select client_ts into v_last_client_ts from sync_operations
  where match_id = p_match_id and operation_type in ('finish', 'log_score', 'clear_result')
  order by client_ts desc limit 1;
  if v_last_client_ts is not null and v_last_client_ts > p_client_ts then
    return jsonb_build_object('ok', false, 'closed', true, 'error', 'A newer result for this match was already saved.');
  end if;

  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, v_umpire, p_match_id, 'finish', p_client_ts);

  v_winner := case when p_score_a > p_score_b then v_match.team_a_id else v_match.team_b_id end;
  v_seconds := coalesce(v_match.accumulated_seconds, 0)
    + coalesce(extract(epoch from now() - v_match.running_since)::int, 0);

  insert into match_signatures (match_id, team_id, signer_name, signature_png)
  values (p_match_id, v_winner, trim(p_signer_name), p_signature_png)
  on conflict (match_id) do update set team_id = excluded.team_id, signer_name = excluded.signer_name, signature_png = excluded.signature_png, signed_at = now();
  insert into match_score_logs (match_id, setup, rally_log)
  values (p_match_id, coalesce(p_setup, '{}'::jsonb), coalesce(p_rally_log, '[]'::jsonb))
  on conflict (match_id) do update set setup = excluded.setup, rally_log = excluded.rally_log, created_at = now();

  update matches
  set status = 'completed', result_type = 'played', auto_forfeit_team_id = null,
      score_a = p_score_a, score_b = p_score_b, winner_team_id = v_winner,
      duration_minutes = greatest(1, ceil(v_seconds / 60.0)::int), running_since = null, finished_at = now(),
      finished_by = 'umpire'
  where id = p_match_id
  returning * into v_match;

  return jsonb_build_object('ok', true, 'match_id', v_match.id);
end;
$$;
revoke all on function umpire_submit_result(text, uuid, uuid, timestamptz, integer, integer, text, text, jsonb, jsonb) from public;
grant execute on function umpire_submit_result(text, uuid, uuid, timestamptz, integer, integer, text, text, jsonb, jsonb) to anon, authenticated;

-- ---- match settings per category + phone notifications ---------------------

-- What the umpire's phone plays to, set by the organizer per category:
-- {"pool": {"target": 11, "timeouts": 2}, "knockout": {"target": 15, "timeouts": 2}}
-- (always win by 2). Null / a missing part = game to 11, 2 timeouts. Single
-- elimination categories use "knockout" for every match.
alter table categories add column if not exists umpire_settings jsonb;
alter table categories drop constraint if exists categories_umpire_settings_object;
alter table categories add constraint categories_umpire_settings_object
  check (umpire_settings is null or jsonb_typeof(umpire_settings) = 'object');

-- A phone's notification subscription (Web Push), so a new match reaches an
-- umpire who switched to another app. One row per phone/browser.
create table if not exists umpire_push_subscriptions (
  endpoint text primary key,
  umpire_id uuid not null references umpires(id) on delete cascade,
  subscription jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists umpire_push_by_umpire on umpire_push_subscriptions (umpire_id);
alter table umpire_push_subscriptions enable row level security;
revoke all on umpire_push_subscriptions from anon, authenticated;

create or replace function umpire_save_push(p_session text, p_subscription jsonb)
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
  if v_endpoint is null or v_endpoint not like 'https://%' or length(p_subscription::text) > 4000
     or p_subscription->'keys'->>'p256dh' is null or p_subscription->'keys'->>'auth' is null then
    return jsonb_build_object('ok', false, 'error', 'bad_subscription');
  end if;
  insert into umpire_push_subscriptions (endpoint, umpire_id, subscription)
  values (v_endpoint, v_umpire, p_subscription)
  on conflict (endpoint) do update set umpire_id = excluded.umpire_id, subscription = excluded.subscription, created_at = now();
  -- A phone keeps at most a handful of old subscriptions around.
  delete from umpire_push_subscriptions
  where umpire_id = v_umpire and endpoint not in (
    select endpoint from umpire_push_subscriptions where umpire_id = v_umpire order by created_at desc limit 5);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_save_push(text, jsonb) from public;
grant execute on function umpire_save_push(text, jsonb) to anon, authenticated;

-- For /api/notify-umpire, called with the organizer's own login right after
-- sending a match: where to send the notification and what it says. Only
-- someone who can edit the match gets anything back.
create or replace function umpire_push_targets(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v jsonb;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  select jsonb_build_object(
    'token', a.token,
    'court', m.court,
    'category_name', c.name,
    'team_a', coalesce(ta.player1_name || coalesce(' / ' || ta.player2_name, ''), 'Team A'),
    'team_b', coalesce(tb.player1_name || coalesce(' / ' || tb.player2_name, ''), 'Team B'),
    'subscriptions', coalesce((select jsonb_agg(ps.subscription) from umpire_push_subscriptions ps where ps.umpire_id = m.umpire_id), '[]'::jsonb))
  into v
  from matches m
  join brackets b on b.id = m.bracket_id
  join categories c on c.id = b.category_id
  join umpire_access a on a.umpire_id = m.umpire_id
  left join teams ta on ta.id = m.team_a_id
  left join teams tb on tb.id = m.team_b_id
  where m.id = p_match_id and m.umpire_stage is not null and m.status = 'in_progress';
  return v;
end;
$$;
revoke all on function umpire_push_targets(uuid) from public, anon;
grant execute on function umpire_push_targets(uuid) to authenticated;

-- A subscription the push service says is gone (phone unsubscribed).
create or replace function forget_umpire_push(p_match_id uuid, p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  delete from umpire_push_subscriptions ps
  using matches m
  where m.id = p_match_id and ps.umpire_id = m.umpire_id and ps.endpoint = p_endpoint;
end;
$$;
revoke all on function forget_umpire_push(uuid, text) from public, anon;
grant execute on function forget_umpire_push(uuid, text) to authenticated;

-- ---- umpire breaks (BRB / CR / Break / Lunch / Other) ----------------------

-- An umpire's current break, set from their phone or by the organizer. While
-- it is set the umpire can't be sent a match. Each break is also kept in
-- umpire_breaks so the organizer can see how many and how long.
alter table umpires add column if not exists away_reason text;
alter table umpires add column if not exists away_note text;
alter table umpires add column if not exists away_since timestamptz;
alter table umpires add column if not exists away_planned_minutes integer;
alter table umpires add column if not exists away_set_by text;
alter table umpires drop constraint if exists umpires_away_valid;
alter table umpires add constraint umpires_away_valid check (
  (away_reason is null and away_since is null)
  or (away_reason in ('brb', 'cr', 'break', 'lunch', 'other') and away_since is not null
      and coalesce(away_planned_minutes, 0) between 0 and 240
      and coalesce(away_set_by, 'organizer') in ('umpire', 'organizer')
      and length(coalesce(away_note, '')) <= 60));

create table if not exists umpire_breaks (
  id uuid primary key default gen_random_uuid(),
  umpire_id uuid not null references umpires(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  reason text not null,
  note text,
  planned_minutes integer,
  started_at timestamptz not null,
  started_by text,
  ended_at timestamptz,
  ended_by text
);
create index if not exists umpire_breaks_by_event on umpire_breaks (event_id, started_at desc);
create unique index if not exists umpire_breaks_one_open on umpire_breaks (umpire_id) where ended_at is null;
alter table umpire_breaks enable row level security;
revoke all on umpire_breaks from anon;
revoke insert, update, delete on umpire_breaks from authenticated;
drop policy if exists "umpire_breaks_read" on umpire_breaks;
create policy "umpire_breaks_read" on umpire_breaks for select
  using (exists (select 1 from events e where e.id = umpire_breaks.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'umpires'))));
grant select on umpire_breaks to authenticated;

-- Keeps the log in step with umpires.away_*, whoever changes it. The phone
-- RPCs set dm.away_actor = 'umpire'; anything else counts as the organizer.
create or replace function umpires_log_breaks()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := coalesce(nullif(current_setting('dm.away_actor', true), ''), 'organizer');
begin
  if new.away_since is distinct from old.away_since then
    if old.away_since is not null then
      update umpire_breaks set ended_at = now(), ended_by = v_actor
      where umpire_id = old.id and ended_at is null;
    end if;
    if new.away_since is not null then
      new.away_set_by := v_actor;
      insert into umpire_breaks (umpire_id, event_id, reason, note, planned_minutes, started_at, started_by)
      values (new.id, new.event_id, new.away_reason, new.away_note, new.away_planned_minutes, new.away_since, v_actor);
    end if;
  elsif new.away_since is not null and (new.away_reason, new.away_note, new.away_planned_minutes) is distinct from (old.away_reason, old.away_note, old.away_planned_minutes) then
    update umpire_breaks set reason = new.away_reason, note = new.away_note, planned_minutes = new.away_planned_minutes
    where umpire_id = new.id and ended_at is null;
  end if;
  return new;
end;
$$;
drop trigger if exists umpires_log_breaks on umpires;
create trigger umpires_log_breaks
  before update of away_reason, away_note, away_since, away_planned_minutes on umpires
  for each row execute function umpires_log_breaks();

create or replace function umpire_away_json(p_umpire_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when u.away_since is null then null else jsonb_build_object(
    'reason', u.away_reason, 'note', u.away_note, 'since', u.away_since,
    'planned_minutes', u.away_planned_minutes, 'set_by', u.away_set_by) end
  from umpires u where u.id = p_umpire_id;
$$;
revoke all on function umpire_away_json(uuid) from public, anon, authenticated;

-- Phone: "I'm taking a break". Not while the umpire has a match open.
create or replace function umpire_set_away(p_session text, p_reason text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_minutes integer;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  v_minutes := case p_reason when 'brb' then 5 when 'cr' then 5 when 'break' then 15 when 'lunch' then 30 when 'other' then 10 end;
  if v_minutes is null then
    return jsonb_build_object('ok', false, 'error', 'bad_reason');
  end if;
  if exists (select 1 from matches where umpire_id = v_umpire and umpire_stage is not null and status = 'in_progress') then
    return jsonb_build_object('ok', false, 'error', 'busy', 'message', 'Finish your match first.');
  end if;
  perform set_config('dm.away_actor', 'umpire', true);
  update umpires set away_reason = p_reason, away_note = nullif(left(btrim(coalesce(p_note, '')), 60), ''),
    away_since = case when away_since is null then now() else away_since end,
    away_planned_minutes = v_minutes
  where id = v_umpire;
  perform set_config('dm.away_actor', '', true);
  return jsonb_build_object('ok', true, 'away', umpire_away_json(v_umpire), 'server_now', now());
end;
$$;
revoke all on function umpire_set_away(text, text, text) from public;
grant execute on function umpire_set_away(text, text, text) to anon, authenticated;

create or replace function umpire_end_away(p_session text)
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
  perform set_config('dm.away_actor', 'umpire', true);
  update umpires set away_reason = null, away_note = null, away_since = null, away_planned_minutes = null, away_set_by = null
  where id = v_umpire and away_since is not null;
  perform set_config('dm.away_actor', '', true);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_end_away(text) from public;
grant execute on function umpire_end_away(text) to anon, authenticated;

-- ---- help requests + medical timeouts ---------------------------------------

-- An umpire calls the head umpire / organizer from the phone ("assist", with
-- a topic), or starts a medical timeout (15 min, for one team) during a
-- match. Organizer + staff with the Match List or Umpires permission see
-- them on every event page, mark "On my way" and "Resolved".
create table if not exists umpire_requests (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  umpire_id uuid not null references umpires(id) on delete cascade,
  match_id uuid references matches(id) on delete set null,
  court integer,
  kind text not null check (kind in ('assist', 'medical')),
  topic text check (topic is null or topic in ('rules', 'dispute', 'conduct', 'equipment', 'other')),
  team text check (team is null or team in ('A', 'B')),
  team_name text,
  note text check (note is null or length(note) <= 120),
  minutes integer,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by text,
  resolved_at timestamptz,
  resolved_by text,
  cancelled boolean not null default false
);
create index if not exists umpire_requests_by_event on umpire_requests (event_id, created_at desc);
create unique index if not exists umpire_requests_one_open on umpire_requests (umpire_id, kind) where resolved_at is null;
alter table umpire_requests enable row level security;
revoke all on umpire_requests from anon, authenticated;

create or replace function can_handle_umpire_requests(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from events e where e.id = p_event_id
    and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'matchlist') or has_event_permission(e.id, 'umpires')));
$$;
revoke all on function can_handle_umpire_requests(uuid) from public, anon;
grant execute on function can_handle_umpire_requests(uuid) to authenticated;

create or replace function umpire_request_json(r umpire_requests)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- Plus the match it happened in (teams and the live score), so whoever
  -- responds knows the situation before walking over.
  select to_jsonb(r) || jsonb_build_object(
    'umpire_name', (select name from umpires where id = r.umpire_id),
    'team_a_name', (select coalesce(t.player1_name || coalesce(' / ' || t.player2_name, ''), 'Team A') from matches m join teams t on t.id = m.team_a_id where m.id = r.match_id),
    'team_b_name', (select coalesce(t.player1_name || coalesce(' / ' || t.player2_name, ''), 'Team B') from matches m join teams t on t.id = m.team_b_id where m.id = r.match_id),
    'live_score', (select m.live_score from matches m where m.id = r.match_id and m.status = 'in_progress'),
    'category_name', (select c.name from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id where m.id = r.match_id));
$$;
revoke all on function umpire_request_json(umpire_requests) from public, anon, authenticated;

-- Phone: ask for help / start a medical timeout. One open request of each
-- kind per umpire; asking again returns the open one.
-- p_started_at: when the phone started it (server time), for a call queued
-- while the phone had no signal; trusted only within the last 30 minutes.
drop function if exists umpire_request_help(text, text, text, text, text);
create or replace function umpire_request_help(p_session text, p_kind text, p_topic text default null, p_team text default null, p_note text default null, p_started_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_event uuid;
  v_match matches;
  v_req umpire_requests;
  v_team_name text;
  v_minutes int;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if p_kind not in ('assist', 'medical') then
    return jsonb_build_object('ok', false, 'error', 'bad_kind');
  end if;
  select event_id into v_event from umpires where id = v_umpire;
  select * into v_match from matches
  where umpire_id = v_umpire and umpire_stage is not null and status = 'in_progress'
  order by started_at desc limit 1;
  if p_kind = 'medical' then
    if v_match.id is null then
      return jsonb_build_object('ok', false, 'error', 'no_match', 'message', 'A medical timeout needs a match in progress.');
    end if;
    if p_team not in ('A', 'B') then
      return jsonb_build_object('ok', false, 'error', 'bad_team');
    end if;
    select coalesce(t.player1_name || coalesce(' / ' || t.player2_name, ''), 'Team ' || p_team) into v_team_name
    from teams t where t.id = case p_team when 'A' then v_match.team_a_id else v_match.team_b_id end;
    select case when c.umpire_settings->>'medical_minutes' in ('5', '10', '15') then (c.umpire_settings->>'medical_minutes')::int end
    into v_minutes
    from brackets b join categories c on c.id = b.category_id where b.id = v_match.bracket_id;
  elsif p_topic is null or p_topic not in ('rules', 'dispute', 'conduct', 'equipment', 'other') then
    return jsonb_build_object('ok', false, 'error', 'bad_topic');
  end if;

  select * into v_req from umpire_requests where umpire_id = v_umpire and kind = p_kind and resolved_at is null;
  if v_req.id is null then
    insert into umpire_requests (event_id, umpire_id, match_id, court, kind, topic, team, team_name, note, minutes, created_at)
    values (v_event, v_umpire, v_match.id, v_match.court, p_kind,
      case when p_kind = 'assist' then p_topic end,
      case when p_kind = 'medical' then p_team end,
      v_team_name,
      nullif(left(btrim(coalesce(p_note, '')), 120), ''),
      case when p_kind = 'medical' then coalesce(v_minutes, 15) end,
      least(now(), greatest(coalesce(p_started_at, now()), now() - interval '30 minutes')))
    returning * into v_req;
  end if;
  return jsonb_build_object('ok', true, 'request', umpire_request_json(v_req), 'server_now', now());
end;
$$;
revoke all on function umpire_request_help(text, text, text, text, text, timestamptz) from public;
grant execute on function umpire_request_help(text, text, text, text, text, timestamptz) to anon, authenticated;

-- Phone: cancel a help call, or end a medical timeout (play resumes).
create or replace function umpire_close_request(p_session text, p_request_id uuid)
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
  update umpire_requests
  set resolved_at = now(), resolved_by = 'umpire', cancelled = (kind = 'assist' and acknowledged_at is null)
  where id = p_request_id and umpire_id = v_umpire and resolved_at is null;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_close_request(text, uuid) from public;
grant execute on function umpire_close_request(text, uuid) to anon, authenticated;

-- Organizer screens: open requests plus those closed in the last 10 min.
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
    -- Phones scoring a live match and when each last checked in, for the
    -- "No signal from the phone" badge on the court card.
    'phones', coalesce((
      select jsonb_agg(jsonb_build_object('match_id', m.id, 'umpire_id', m.umpire_id, 'last_seen_at', a.last_seen_at))
      from matches m
      join brackets b on b.id = m.bracket_id
      join categories c on c.id = b.category_id
      join umpire_access a on a.umpire_id = m.umpire_id
      where c.event_id = p_event_id and m.status = 'in_progress' and m.umpire_stage is not null), '[]'::jsonb),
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

-- Organizer: "On my way" (ack) or "Resolved" (resolve). The name shown to
-- the umpire is the signed-in person's display name or email.
create or replace function respond_umpire_request(p_request_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req umpire_requests;
  v_name text;
begin
  select * into v_req from umpire_requests where id = p_request_id;
  if v_req.id is null or not can_handle_umpire_requests(v_req.event_id) then
    raise exception 'not authorized for this request';
  end if;
  select coalesce(nullif(p.display_name, ''), split_part(p.email, '@', 1), 'Organizer') into v_name from profiles p where p.id = auth.uid();
  v_name := coalesce(v_name, 'Organizer');
  if p_action = 'ack' then
    update umpire_requests set acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by = coalesce(acknowledged_by, v_name)
    where id = p_request_id and resolved_at is null returning * into v_req;
  elsif p_action = 'resolve' then
    update umpire_requests set resolved_at = now(), resolved_by = v_name,
      acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by = coalesce(acknowledged_by, v_name)
    where id = p_request_id and resolved_at is null returning * into v_req;
  else
    raise exception 'unknown action';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function respond_umpire_request(uuid, text) from public, anon;
grant execute on function respond_umpire_request(uuid, text) to authenticated;

-- ---- auto-assign the next umpire -------------------------------------------

-- With events.auto_assign_umpires on, a phone-scored game that reaches two
-- points from game point (9 of 11, 13 of 15, 19 of 21) lines up a free
-- umpire for that court's next match: their phone shows "You're up next"
-- and the organizer gets an alert. When the game ends the next match goes to
-- that umpire's phone automatically. Organizer + staff with the Match List
-- or Umpires permission turn it on and off during the event.
alter table events add column if not exists auto_assign_umpires boolean not null default false;

-- One row per court hand-over: from_match (the game being played) -> match
-- (the next one on that court) for umpire_id.
--   waiting   umpire lined up, the game is still on
--   no_umpire nobody free yet (retried on every score and when it ends)
--   sent      the next match went to the umpire's phone
--   cancelled turned off, the game was reset, or the organizer stepped in
create table if not exists umpire_on_deck (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  from_match_id uuid not null references matches(id) on delete cascade,
  match_id uuid not null references matches(id) on delete cascade,
  umpire_id uuid references umpires(id) on delete set null,
  court integer,
  status text not null check (status in ('waiting', 'no_umpire', 'sent', 'cancelled')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  pushed_at timestamptz,
  sent_pushed_at timestamptz,
  check (status <> 'waiting' or umpire_id is not null)
);
create unique index if not exists umpire_on_deck_one_per_from on umpire_on_deck (from_match_id) where status in ('waiting', 'no_umpire');
create unique index if not exists umpire_on_deck_one_per_match on umpire_on_deck (match_id) where status in ('waiting', 'no_umpire');
create unique index if not exists umpire_on_deck_one_per_umpire on umpire_on_deck (umpire_id) where status = 'waiting';
create index if not exists umpire_on_deck_by_event on umpire_on_deck (event_id, updated_at desc);
alter table umpire_on_deck enable row level security;
revoke all on umpire_on_deck from anon, authenticated;

-- "Smith / Cruz" for a team id.
create or replace function team_label(p_team_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select t.player1_name || coalesce(' / ' || t.player2_name, '') from teams t where t.id = p_team_id), 'TBD');
$$;
revoke all on function team_label(uuid) from public, anon, authenticated;

-- The court's next match after p_from, in the order the Match List plays
-- them: pool play before knockout, then round -> bracket -> match code. With
-- one court per bracket the same bracket comes first, and another court's
-- bracket (playing, or already lined up there) is never taken. Teams still
-- on another court are skipped.
create or replace function on_deck_next_match(p_from uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  with f as (
    select m.id, m.bracket_id, b.category_id, c.event_id,
      (c.bracket_courts is not null and jsonb_typeof(c.bracket_courts) = 'object') as per_bracket
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where m.id = p_from
  )
  select m.id
  from f
  join brackets b on b.category_id = f.category_id
  join matches m on m.bracket_id = b.id
  where m.status = 'scheduled' and m.id <> f.id
    and m.team_a_id is not null and m.team_b_id is not null
    and not exists (select 1 from umpire_on_deck d where d.match_id = m.id and d.status in ('waiting', 'no_umpire'))
    and not exists (
      select 1 from matches x join brackets xb on xb.id = x.bracket_id join categories xc on xc.id = xb.category_id
      where xc.event_id = f.event_id and x.status = 'in_progress' and x.id <> f.id
        and (x.team_a_id in (m.team_a_id, m.team_b_id) or x.team_b_id in (m.team_a_id, m.team_b_id)))
    and (not f.per_bracket or m.bracket_id = f.bracket_id or (
      not exists (select 1 from matches x where x.bracket_id = m.bracket_id and x.status = 'in_progress' and x.id <> f.id)
      and not exists (select 1 from umpire_on_deck d join matches dm on dm.id = d.match_id
        where dm.bracket_id = m.bracket_id and d.status in ('waiting', 'no_umpire') and d.from_match_id <> f.id)))
  order by (m.playoff_stage is not null), (f.per_bracket and m.bracket_id <> f.bracket_id),
    -- A9 before A10: the number part as a number, like the Match List.
    m.round_number nulls last, b.letter,
    coalesce(nullif(substring(m.match_code from '[0-9]+$'), '')::int, 0), m.match_code
  limit 1;
$$;
revoke all on function on_deck_next_match(uuid) from public, anon, authenticated;

-- A free umpire with a phone link: not on a break, not on a court, not lined
-- up elsewhere. Fewest games first, then the one who finished longest ago
-- (same order as the Match List's umpire picker).
create or replace function on_deck_pick_umpire(p_event uuid, p_exclude uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select u.id
  from umpires u
  join umpire_access a on a.umpire_id = u.id
  left join lateral (
    select count(*) as n, max(m.finished_at) as last_at
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where c.event_id = p_event and m.status = 'completed' and m.result_type = 'played' and m.umpire_name = u.name
  ) w on true
  where u.event_id = p_event and u.away_since is null and u.id is distinct from p_exclude
    and not exists (
      select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
      where c.event_id = p_event and m.status = 'in_progress' and (m.umpire_id = u.id or m.umpire_name = u.name))
    and not exists (select 1 from umpire_on_deck d where d.umpire_id = u.id and d.status = 'waiting')
  order by w.n, w.last_at nulls first, u.created_at
  limit 1;
$$;
revoke all on function on_deck_pick_umpire(uuid, uuid) from public, anon, authenticated;

-- Hand a lined-up court to someone else (the umpire took a break, was sent
-- another match, or the organizer asked). Nobody free -> no_umpire.
create or replace function on_deck_repick(p_id uuid, p_exclude uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_new uuid;
begin
  select * into v_row from umpire_on_deck where id = p_id and status in ('waiting', 'no_umpire') for update;
  if v_row.id is null then
    return null;
  end if;
  v_new := on_deck_pick_umpire(v_row.event_id, p_exclude);
  update umpire_on_deck
  set umpire_id = v_new, status = case when v_new is null then 'no_umpire' else 'waiting' end,
      pushed_at = case when v_new is distinct from umpire_id then null else pushed_at end, updated_at = now()
  where id = p_id;
  return v_new;
end;
$$;
revoke all on function on_deck_repick(uuid, uuid) from public, anon, authenticated;

-- Line up the next umpire for p_from's court (no-op when auto-assign is off
-- or someone is already lined up). p_exclude: the umpire scoring p_from.
create or replace function line_up_next_umpire(p_from uuid, p_exclude uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from matches;
  v_event uuid;
  v_auto boolean;
  v_row umpire_on_deck;
  v_next uuid;
  v_umpire uuid;
begin
  select * into v_from from matches where id = p_from;
  select c.event_id, e.auto_assign_umpires into v_event, v_auto
  from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
  where b.id = v_from.bracket_id;
  if not coalesce(v_auto, false) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ondeck:' || v_event, 0));
  select * into v_row from umpire_on_deck where from_match_id = p_from and status in ('waiting', 'no_umpire');
  if v_row.status = 'waiting' then
    return;
  end if;
  if v_row.id is not null then
    perform on_deck_repick(v_row.id, p_exclude);
    return;
  end if;
  v_next := on_deck_next_match(p_from);
  if v_next is null then
    return;
  end if;
  v_umpire := on_deck_pick_umpire(v_event, p_exclude);
  insert into umpire_on_deck (event_id, from_match_id, match_id, umpire_id, court, status)
  values (v_event, p_from, v_next, v_umpire, v_from.court, case when v_umpire is null then 'no_umpire' else 'waiting' end);
end;
$$;
revoke all on function line_up_next_umpire(uuid, uuid) from public, anon, authenticated;

-- The game on p_from's court just ended: send the next match to whoever is
-- lined up (lining someone up now if nobody was -- the umpire who just
-- finished counts as free). Starts it exactly as Start match does.
create or replace function send_on_deck_match(p_from uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_umpire umpires;
begin
  perform line_up_next_umpire(p_from, null);
  select * into v_row from umpire_on_deck where from_match_id = p_from and status in ('waiting', 'no_umpire') for update;
  if v_row.id is null or v_row.status <> 'waiting' then
    return;
  end if;

  select * into v_umpire from umpires where id = v_row.umpire_id;
  if v_umpire.away_since is not null or not exists (select 1 from umpire_access where umpire_id = v_umpire.id) or exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where c.event_id = v_row.event_id and m.status = 'in_progress' and (m.umpire_id = v_umpire.id or m.umpire_name = v_umpire.name)
  ) then
    if on_deck_repick(v_row.id, v_umpire.id) is null then
      return;
    end if;
    select * into v_row from umpire_on_deck where id = v_row.id;
    select * into v_umpire from umpires where id = v_row.umpire_id;
  end if;

  if v_row.court is not null then
    perform pg_advisory_xact_lock(hashtextextended('court:' || v_row.event_id || ':' || v_row.court, 0));
    if exists (
      select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
      where c.event_id = v_row.event_id and m.court = v_row.court and m.status = 'in_progress'
    ) then
      update umpire_on_deck set status = 'cancelled', note = 'court_busy', updated_at = now() where id = v_row.id;
      return;
    end if;
  end if;

  update umpire_on_deck set status = 'sent', updated_at = now() where id = v_row.id;
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (gen_random_uuid(), v_row.id, v_row.match_id, 'start', now());
  update matches
  set status = 'in_progress', started_at = now(), running_since = now(), accumulated_seconds = 0,
      court = v_row.court, umpire_name = v_umpire.name, umpire_id = v_umpire.id, umpire_stage = 'sent',
      live_score = null, live_updated_at = null
  where id = v_row.match_id and status = 'scheduled';
  if not found then
    update umpire_on_deck set status = 'cancelled', note = 'match_gone', updated_at = now() where id = v_row.id;
  end if;
end;
$$;
revoke all on function send_on_deck_match(uuid) from public, anon, authenticated;

-- Game ended -> send the next match; game reset/canceled -> drop its line-up;
-- a lined-up match started some other way -> drop that line-up.
create or replace function matches_on_deck_flow()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status = 'in_progress' and new.status = 'completed' then
    perform send_on_deck_match(new.id);
  elsif old.status = 'in_progress' then
    update umpire_on_deck set status = 'cancelled', note = 'match_reset', updated_at = now()
    where from_match_id = new.id and status in ('waiting', 'no_umpire');
  end if;
  if old.status = 'scheduled' then
    update umpire_on_deck set status = 'cancelled', note = 'started_elsewhere', updated_at = now()
    where match_id = new.id and status in ('waiting', 'no_umpire');
  end if;
  return null;
end;
$$;
drop trigger if exists matches_on_deck_flow on matches;
create trigger matches_on_deck_flow after update of status on matches
  for each row when (old.status is distinct from new.status) execute function matches_on_deck_flow();

-- A lined-up umpire who goes on a break hands the court to someone else.
create or replace function umpires_on_deck_away()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if old.away_since is null and new.away_since is not null then
    for v_id in select id from umpire_on_deck where umpire_id = new.id and status = 'waiting' loop
      perform on_deck_repick(v_id, new.id);
    end loop;
  end if;
  return null;
end;
$$;
drop trigger if exists umpires_on_deck_away on umpires;
create trigger umpires_on_deck_away after update of away_since on umpires
  for each row execute function umpires_on_deck_away();

-- What phones and organizer screens show for a line-up.
create or replace function umpire_on_deck_json(d umpire_on_deck)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(d) || jsonb_build_object(
    'umpire_name', (select name from umpires where id = d.umpire_id),
    'match_code', m.match_code,
    'category_name', c.name,
    'team_a_name', team_label(m.team_a_id),
    'team_b_name', team_label(m.team_b_id),
    'from_score', (select f.live_score from matches f where f.id = d.from_match_id and f.status = 'in_progress'))
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
  where m.id = d.match_id;
$$;
revoke all on function umpire_on_deck_json(umpire_on_deck) from public, anon, authenticated;

-- Organizer: the on/off switch. Turning it off drops every pending line-up.
create or replace function set_auto_assign_umpires(p_event_id uuid, p_on boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_handle_umpire_requests(p_event_id) then
    raise exception 'not authorized for this event';
  end if;
  update events set auto_assign_umpires = coalesce(p_on, false) where id = p_event_id;
  if not coalesce(p_on, false) then
    update umpire_on_deck set status = 'cancelled', note = 'turned_off', updated_at = now()
    where event_id = p_event_id and status in ('waiting', 'no_umpire');
  end if;
  return coalesce(p_on, false);
end;
$$;
revoke all on function set_auto_assign_umpires(uuid, boolean) from public, anon;
grant execute on function set_auto_assign_umpires(uuid, boolean) to authenticated;

-- Organizer: "Pick another" (someone else, or nobody free) or "Cancel".
create or replace function respond_on_deck(p_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_new uuid;
begin
  select * into v_row from umpire_on_deck where id = p_id;
  if v_row.id is null or not can_handle_umpire_requests(v_row.event_id) then
    raise exception 'not authorized for this line-up';
  end if;
  if v_row.status not in ('waiting', 'no_umpire') then
    return jsonb_build_object('ok', false, 'error', 'This line-up is already closed.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ondeck:' || v_row.event_id, 0));
  if p_action = 'cancel' then
    update umpire_on_deck set status = 'cancelled', note = 'organizer', updated_at = now() where id = p_id;
    return jsonb_build_object('ok', true);
  elsif p_action = 'reassign' then
    v_new := on_deck_pick_umpire(v_row.event_id, v_row.umpire_id);
    if v_new is null then
      return jsonb_build_object('ok', false, 'error', 'No other umpire is free right now.');
    end if;
    update umpire_on_deck set umpire_id = v_new, status = 'waiting', pushed_at = null, updated_at = now() where id = p_id;
    return jsonb_build_object('ok', true, 'umpire_name', (select name from umpires where id = v_new));
  end if;
  raise exception 'unknown action';
end;
$$;
revoke all on function respond_on_deck(uuid, text) from public, anon;
grant execute on function respond_on_deck(uuid, text) to authenticated;

-- Push notification for a line-up, claimed once so several organizer
-- screens don't all send it: "You're up next" while waiting, "New match"
-- once sent. Null when there's nothing (left) to send.
create or replace function on_deck_push_targets(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_kind text;
begin
  select * into v_row from umpire_on_deck where id = p_id for update;
  if v_row.id is null or not can_handle_umpire_requests(v_row.event_id) then
    raise exception 'not authorized for this line-up';
  end if;
  if v_row.status = 'waiting' and v_row.pushed_at is null then
    update umpire_on_deck set pushed_at = now() where id = p_id;
    v_kind := 'next';
  elsif v_row.status = 'sent' and v_row.sent_pushed_at is null and v_row.updated_at > now() - interval '10 minutes' then
    update umpire_on_deck set sent_pushed_at = now() where id = p_id;
    v_kind := 'sent';
  else
    return null;
  end if;
  return umpire_on_deck_json(v_row) || jsonb_build_object(
    'kind', v_kind,
    'token', (select token from umpire_access where umpire_id = v_row.umpire_id),
    'subscriptions', coalesce((select jsonb_agg(ps.subscription) from umpire_push_subscriptions ps where ps.umpire_id = v_row.umpire_id), '[]'::jsonb));
end;
$$;
revoke all on function on_deck_push_targets(uuid) from public, anon;
grant execute on function on_deck_push_targets(uuid) to authenticated;

create or replace function forget_on_deck_push(p_id uuid, p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
begin
  select * into v_row from umpire_on_deck where id = p_id;
  if v_row.id is null or not can_handle_umpire_requests(v_row.event_id) then
    raise exception 'not authorized for this line-up';
  end if;
  delete from umpire_push_subscriptions where umpire_id = v_row.umpire_id and endpoint = p_endpoint;
end;
$$;
revoke all on function forget_on_deck_push(uuid, text) from public, anon;
grant execute on function forget_on_deck_push(uuid, text) to authenticated;

commit;
