-- T-shirt claiming at check-in. Safe to run more than once. ASCII only.
--
-- registrations.shirts_claimed: which shirts of an entry were handed out, as
-- { "<key>": "<time claimed>" }. The key is player1 / player2, or for a Team
-- Event entry the player's name in lower case (one shirt per player).
--
-- Players claim on the public check-in page through claim_checkin_shirts,
-- after checking in. They can't take a claim back: only the organizer (or
-- staff with check-in access) can, through set_shirt_claimed. anon has no
-- access to the column itself (column grants on registrations).

alter table registrations add column if not exists shirts_claimed jsonb not null default '{}'::jsonb;
alter table registrations drop constraint if exists registrations_shirts_claimed_object;
alter table registrations add constraint registrations_shirts_claimed_object
  check (jsonb_typeof(shirts_claimed) = 'object');

-- The shirts of one entry: [{ key, name, size, checked_in, claimed_at }].
create or replace function registration_shirts(p_reg registrations)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', s.key, 'name', s.name, 'size', s.size,
           'checked_in', s.checked_in, 'claimed_at', p_reg.shirts_claimed ->> s.key
         ) order by s.ord), '[]'::jsonb)
  from (
    select lower(regexp_replace(btrim(m ->> 'name'), '\s+', ' ', 'g')) as key,
           m ->> 'name' as name,
           nullif(m ->> 'shirt', '') as size,
           p_reg.player1_checked_in_at is not null as checked_in,
           ord
    from jsonb_array_elements(case when jsonb_typeof(p_reg.roster) = 'array' then p_reg.roster else '[]'::jsonb end)
         with ordinality as x(m, ord)
    where btrim(coalesce(m ->> 'name', '')) <> ''
    union all
    select 'player1', p_reg.player_name, nullif(p_reg.player1_shirt_size, ''), p_reg.player1_checked_in_at is not null, 1
    where not exists (select 1 from categories c where c.id = p_reg.category_id and c.match_type = 'Team Event')
    union all
    select 'player2', p_reg.player2_name, nullif(p_reg.player2_shirt_size, ''), p_reg.player2_checked_in_at is not null, 2
    where coalesce(p_reg.player2_name, '') <> ''
      and not exists (select 1 from categories c where c.id = p_reg.category_id and c.match_type = 'Team Event')
  ) s;
$$;

revoke all on function registration_shirts(registrations) from public, anon;
grant execute on function registration_shirts(registrations) to authenticated;

-- Public: the shirts of an entry's checked-in players, or [] when the event
-- doesn't ask for shirts (or the entry isn't approved / published).
create or replace function checkin_shirts(p_registration_id uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((
    select jsonb_agg(s order by ord)
    from registrations r
    join events e on e.id = r.event_id
    cross join lateral jsonb_array_elements(registration_shirts(r)) with ordinality as x(s, ord)
    where r.id = p_registration_id and r.status = 'approved'
      and e.is_published = true and e.ask_shirt_size = true
      and (s ->> 'checked_in')::boolean
  ), '[]'::jsonb);
$$;

revoke all on function checkin_shirts(uuid) from public;
grant execute on function checkin_shirts(uuid) to anon, authenticated;

-- Public: marks shirts as received. Only for checked-in players; a shirt
-- already claimed keeps its first time. Returns the same list as above.
create or replace function claim_checkin_shirts(p_registration_id uuid, p_keys text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg registrations%rowtype;
  v_event events%rowtype;
  v_new jsonb;
begin
  select * into v_reg from registrations where id = p_registration_id and status = 'approved' for update;
  if not found then
    raise exception 'Registration not found.' using errcode = 'no_data_found';
  end if;
  select * into v_event from events where id = v_reg.event_id;
  if not coalesce(v_event.is_published, false) or not coalesce(v_event.ask_shirt_size, false) then
    raise exception 'This event has no T-shirts to claim.' using errcode = 'check_violation';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished. Ask the organizer about your shirt.' using errcode = 'check_violation';
  end if;

  select coalesce(jsonb_object_agg(s ->> 'key', to_jsonb(now())), '{}'::jsonb) into v_new
  from jsonb_array_elements(registration_shirts(v_reg)) as x(s)
  where s ->> 'key' = any (coalesce(p_keys, '{}'::text[]))
    and (s ->> 'checked_in')::boolean
    and s ->> 'claimed_at' is null;

  if v_new <> '{}'::jsonb then
    update registrations set shirts_claimed = shirts_claimed || v_new where id = v_reg.id;
  end if;
  return checkin_shirts(p_registration_id);
end;
$$;

revoke all on function claim_checkin_shirts(uuid, text[]) from public;
grant execute on function claim_checkin_shirts(uuid, text[]) to anon, authenticated;

-- Organizer / check-in staff: marks one shirt handed out, or takes it back.
-- Runs as the caller, so registrations_update_owner decides who may. Returns
-- the entry's shirts_claimed.
create or replace function set_shirt_claimed(p_registration_id uuid, p_key text, p_claimed boolean)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_claimed jsonb;
begin
  update registrations r
  set shirts_claimed = case
    when not p_claimed then r.shirts_claimed - p_key
    when r.shirts_claimed ? p_key then r.shirts_claimed
    else r.shirts_claimed || jsonb_build_object(p_key, now())
  end
  where r.id = p_registration_id
    and (not p_claimed or exists (
      select 1 from jsonb_array_elements(registration_shirts(r)) as x(s) where s ->> 'key' = p_key
    ))
  returning r.shirts_claimed into v_claimed;
  if not found then
    raise exception 'This shirt can''t be changed. The event may be finished, or you don''t have check-in access.' using errcode = '42501';
  end if;
  return v_claimed;
end;
$$;

revoke all on function set_shirt_claimed(uuid, text, boolean) from public, anon;
grant execute on function set_shirt_claimed(uuid, text, boolean) to authenticated;

-- Public self check-in (p_in false = the 5-minute partner wait ran out).
-- The check-in page used to update the row directly, which only works for
-- visitors who aren't signed in: for a player signed in to their own account
-- the update matched no row and the page waited forever. Same rule for both
-- now: an approved entry of a published event.
create or replace function self_check_in(p_registration_id uuid, p_slot text, p_in boolean default true)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_slot not in ('player1', 'player2') then
    raise exception 'Unknown player.' using errcode = 'check_violation';
  end if;
  update registrations r
  set player1_checked_in_at = case when p_slot = 'player1' then (case when p_in then now() end) else r.player1_checked_in_at end,
      player2_checked_in_at = case when p_slot = 'player2' then (case when p_in then now() end) else r.player2_checked_in_at end
  where r.id = p_registration_id and r.status = 'approved'
    and exists (select 1 from events e where e.id = r.event_id and e.is_published = true);
  if not found then
    raise exception 'We couldn''t check you in. Ask the organizer for help.' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke all on function self_check_in(uuid, text, boolean) from public;
grant execute on function self_check_in(uuid, text, boolean) to anon, authenticated;
