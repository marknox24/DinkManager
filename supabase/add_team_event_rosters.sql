-- Team Event, part 1: team rosters. Safe to run more than once. ASCII only.
--
-- A Team Event entry signs up under a team name (registrations.player_name)
-- with 4 to 6 players, each a man (M) or a woman (F), kept in
-- registrations.roster as [{"name": "...", "gender": "M"|"F"}, ...]
-- (an optional "shirt" size when the event asks for one).
-- categories.team_roster_max: players allowed per team, 4 to 6.
-- The captain can fill in or change the roster later from the private
-- status link (update_team_roster) until the team's first match starts;
-- the organizer edits it like any other registration field.

alter table categories add column if not exists team_roster_max smallint not null default 6;
alter table categories drop constraint if exists categories_team_roster_max_range;
alter table categories add constraint categories_team_roster_max_range check (team_roster_max between 4 and 6);

alter table registrations add column if not exists roster jsonb;

-- Shape only: an array of at most 6 {name, gender[, shirt]} objects.
-- Whether the team has 2 men and 2 women is shown as a warning, not
-- enforced, so a captain can save a roster that's still being filled in.
create or replace function roster_is_valid(p jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p is null or (
    jsonb_typeof(p) = 'array'
    and jsonb_array_length(p) <= 6
    and not exists (
      select 1 from jsonb_array_elements(p) e
      where jsonb_typeof(e) <> 'object'
         or jsonb_typeof(e -> 'name') is distinct from 'string'
         or length(btrim(e ->> 'name')) not between 1 and 80
         or coalesce(e ->> 'gender', '') not in ('M', 'F')
         or (e ? 'shirt' and jsonb_typeof(e -> 'shirt') not in ('string', 'null'))
         or (e ? 'shirt' and length(coalesce(e ->> 'shirt', '')) > 20)
    )
  );
$$;

alter table registrations drop constraint if exists registrations_roster_valid;
alter table registrations add constraint registrations_roster_valid check (roster_is_valid(roster));

-- The captain's roster edit from the private status link (same trust as
-- registration_status: whoever has the link). Only Team Event entries of a
-- published, unfinished event, and only until the team's first match starts.
create or replace function update_team_roster(p_registration_id uuid, p_roster jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg registrations%rowtype;
  v_cat categories%rowtype;
  v_event events%rowtype;
  v_clean jsonb;
begin
  select * into v_reg from registrations where id = p_registration_id;
  if not found then
    raise exception 'Registration not found.' using errcode = 'no_data_found';
  end if;
  select * into v_event from events where id = v_reg.event_id;
  select * into v_cat from categories where id = v_reg.category_id;
  if not coalesce(v_event.is_published, false) or v_cat.id is null or v_cat.match_type <> 'Team Event' then
    raise exception 'Registration not found.' using errcode = 'no_data_found';
  end if;
  if v_event.status = 'finished' or v_reg.status in ('denied', 'refunded') then
    raise exception 'This team can no longer be changed.' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from matches m
    join teams t on t.id in (m.team_a_id, m.team_b_id)
    where t.registration_id = v_reg.id
      and (m.status in ('in_progress', 'completed') or m.started_at is not null)
  ) then
    raise exception 'Your team has started playing. Ask the organizer to change players.' using errcode = 'check_violation';
  end if;

  -- Trim names, keep only rows with a name.
  select coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'name', regexp_replace(btrim(e ->> 'name'), '\s+', ' ', 'g'),
             'gender', e ->> 'gender',
             'shirt', nullif(btrim(coalesce(e ->> 'shirt', '')), '')
           )) order by ord), '[]'::jsonb)
    into v_clean
  from jsonb_array_elements(coalesce(p_roster, '[]'::jsonb)) with ordinality as x(e, ord)
  where jsonb_typeof(e) = 'object' and btrim(coalesce(e ->> 'name', '')) <> '';

  if jsonb_array_length(v_clean) > v_cat.team_roster_max then
    raise exception 'A team can have at most % players.', v_cat.team_roster_max using errcode = 'check_violation';
  end if;
  if not roster_is_valid(v_clean) then
    raise exception 'Give every player a name and mark them as a man or a woman.' using errcode = 'check_violation';
  end if;

  update registrations set roster = v_clean where id = v_reg.id;
  return v_clean;
end;
$$;

revoke all on function update_team_roster(uuid, jsonb) from public;
grant execute on function update_team_roster(uuid, jsonb) to anon, authenticated;

-- The status link also shows the team's roster and whether it can still be
-- changed there.
drop function if exists registration_status(uuid);
create or replace function registration_status(p_id uuid)
returns table (
  id uuid,
  player_name text,
  player2_name text,
  category_name text,
  event_name text,
  event_slug text,
  status text,
  created_at timestamptz,
  refunded_at timestamptz,
  partner_name text,
  player_level text,
  is_team boolean,
  roster jsonb,
  roster_max smallint,
  roster_locked boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.player_name, r.player2_name, c.name, e.name, e.slug, r.status, r.created_at, r.refunded_at,
         case when c.partner_drawn_at is not null then p.player_name end,
         r.player_level,
         coalesce(c.match_type = 'Team Event', false),
         case when c.match_type = 'Team Event' then coalesce(r.roster, '[]'::jsonb) end,
         c.team_roster_max,
         (e.status = 'finished' or r.status in ('denied', 'refunded') or exists (
           select 1 from matches m
           join teams t on t.id in (m.team_a_id, m.team_b_id)
           where t.registration_id = r.id
             and (m.status in ('in_progress', 'completed') or m.started_at is not null)
         ))
  from registrations r
  join events e on e.id = r.event_id
  left join categories c on c.id = r.category_id
  left join registrations p on p.id = r.partner_registration_id
  where r.id = p_id and e.is_published = true;
$$;

revoke all on function registration_status(uuid) from public;
grant execute on function registration_status(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
