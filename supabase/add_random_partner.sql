-- Random partner categories: players register alone (one person per
-- registration) and the organizer draws partners before play. After the
-- draw each pair becomes a normal team, so every format works unchanged.
-- Safe to run more than once. Mirrored into schema.sql.

-- Category settings.
alter table categories add column if not exists random_partner boolean not null default false;
alter table categories add column if not exists partner_balance boolean not null default false;
alter table categories add column if not exists ask_rating text not null default 'off';
alter table categories drop constraint if exists categories_ask_rating_check;
alter table categories add constraint categories_ask_rating_check check (ask_rating in ('off', 'optional', 'required'));
-- When the draw is shown on screens. The TV and the public page time the
-- pair-by-pair reveal from this, so every screen shows the same pair at the
-- same moment. Null = not revealed (or not drawn).
alter table categories add column if not exists partner_drawn_at timestamptz;

-- Per-player rating (e.g. 3.25) and the drawn partner, with the pair's
-- number in the reveal. Both rows of a pair point at each other.
alter table registrations add column if not exists player_rating numeric(4, 2);
alter table registrations drop constraint if exists registrations_player_rating_range;
alter table registrations add constraint registrations_player_rating_range
  check (player_rating is null or (player_rating >= 0 and player_rating <= 10));
alter table registrations add column if not exists partner_registration_id uuid references registrations(id) on delete set null;
alter table registrations add column if not exists partner_order integer;
create index if not exists registrations_partner_idx on registrations (partner_registration_id);

-- The second player of a drawn pair (registration_id stays player 1).
alter table teams add column if not exists registration2_id uuid references registrations(id) on delete set null;
create index if not exists teams_registration2_idx on teams (registration2_id);

-- Players signing up can't set a partner themselves: only the organizer's
-- draw (save_partner_draw, security definer) writes these two columns.
create or replace function guard_partner_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('dink.partner_draw', true) = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' or new.category_id is distinct from old.category_id then
    -- New sign-ups have no partner, and a player moved to another level
    -- leaves their drawn pair (the partner is redrawn there).
    new.partner_registration_id := null;
    new.partner_order := null;
  -- Clearing is allowed (a deleted partner's row sets this to null).
  elsif (new.partner_registration_id is not null and new.partner_registration_id is distinct from old.partner_registration_id)
     or (new.partner_order is not null and new.partner_order is distinct from old.partner_order) then
    new.partner_registration_id := old.partner_registration_id;
    new.partner_order := old.partner_order;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_partner_columns on registrations;
create trigger guard_partner_columns
  before insert or update on registrations
  for each row execute function guard_partner_columns();

-- Saves a partner draw. p_pairs: [{"a": registration id, "b": registration
-- id}, ...] in reveal order. Replaces any earlier draw for the category.
-- Players left out (e.g. not checked in) stay without a partner.
create or replace function save_partner_draw(p_category_id uuid, p_pairs jsonb, p_reveal boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_cat categories%rowtype;
  v_pair jsonb;
  v_a uuid;
  v_b uuid;
  v_ids uuid[] := '{}';
  v_order integer := 0;
  v_bad text;
begin
  v_event := bracket_edit_event(p_category_id);
  select * into v_cat from categories where id = p_category_id for update;
  if not v_cat.random_partner then
    raise exception 'This category isn''t a random partner category' using errcode = 'check_violation';
  end if;
  if exists (select 1 from brackets where category_id = p_category_id) then
    raise exception 'Brackets are already drawn for this category. Reset the brackets first, then redraw partners.' using errcode = 'check_violation';
  end if;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' or jsonb_array_length(p_pairs) = 0 then
    raise exception 'No pairs to save' using errcode = 'check_violation';
  end if;

  for v_pair in select * from jsonb_array_elements(p_pairs) loop
    v_a := (v_pair->>'a')::uuid;
    v_b := (v_pair->>'b')::uuid;
    if v_a is null or v_b is null or v_a = v_b then
      raise exception 'Every pair needs two different players' using errcode = 'check_violation';
    end if;
    v_ids := v_ids || v_a || v_b;
  end loop;
  if (select count(distinct x) from unnest(v_ids) x) <> array_length(v_ids, 1) then
    raise exception 'A player is in more than one pair' using errcode = 'check_violation';
  end if;

  select r.player_name into v_bad
  from unnest(v_ids) x
  left join registrations r on r.id = x
  where r.id is null or r.category_id <> p_category_id or r.status <> 'approved'
  limit 1;
  if found then
    raise exception '% isn''t an approved player in this category', coalesce(v_bad, 'A player') using errcode = 'check_violation';
  end if;

  perform set_config('dink.partner_draw', 'on', true);
  update registrations set partner_registration_id = null, partner_order = null
  where category_id = p_category_id and (partner_registration_id is not null or partner_order is not null);

  for v_pair in select * from jsonb_array_elements(p_pairs) loop
    v_order := v_order + 1;
    v_a := (v_pair->>'a')::uuid;
    v_b := (v_pair->>'b')::uuid;
    update registrations set partner_registration_id = v_b, partner_order = v_order where id = v_a;
    update registrations set partner_registration_id = v_a, partner_order = v_order where id = v_b;
  end loop;
  perform set_config('dink.partner_draw', 'off', true);

  update categories set partner_drawn_at = case when p_reveal then now() else null end where id = p_category_id;
  return v_order;
end;
$$;

revoke all on function save_partner_draw(uuid, jsonb, boolean) from public, anon;
grant execute on function save_partner_draw(uuid, jsonb, boolean) to authenticated;

-- Shows an already-saved draw on screens (starts the reveal now).
create or replace function reveal_partner_draw(p_category_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_at timestamptz := now();
begin
  v_event := bracket_edit_event(p_category_id);
  if not exists (select 1 from registrations where category_id = p_category_id and partner_order is not null) then
    raise exception 'Draw partners first' using errcode = 'check_violation';
  end if;
  update categories set partner_drawn_at = v_at where id = p_category_id;
  return v_at;
end;
$$;

revoke all on function reveal_partner_draw(uuid) from public, anon;
grant execute on function reveal_partner_draw(uuid) to authenticated;

-- Undoes the draw (Redraw). Only before brackets are drawn.
create or replace function clear_partner_draw(p_category_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
begin
  v_event := bracket_edit_event(p_category_id);
  if exists (select 1 from brackets where category_id = p_category_id) then
    raise exception 'Brackets are already drawn for this category. Reset the brackets first, then redraw partners.' using errcode = 'check_violation';
  end if;
  perform set_config('dink.partner_draw', 'on', true);
  update registrations set partner_registration_id = null, partner_order = null where category_id = p_category_id;
  perform set_config('dink.partner_draw', 'off', true);
  update categories set partner_drawn_at = null where id = p_category_id;
end;
$$;

revoke all on function clear_partner_draw(uuid) from public, anon;
grant execute on function clear_partner_draw(uuid) to authenticated;

-- The revealed pairs, for the public event page and the TV screen. Only
-- once the organizer has revealed the draw; names, club and rating only.
create or replace function public_partner_draw(p_event_id uuid, p_category_id uuid default null)
returns table (
  category_id uuid,
  partner_order integer,
  drawn_at timestamptz,
  a_id uuid,
  a_name text,
  a_club text,
  a_rating numeric,
  b_id uuid,
  b_name text,
  b_club text,
  b_rating numeric
)
language sql
security definer
set search_path = public
stable
as $$
  select c.id, a.partner_order, c.partner_drawn_at,
         a.id, a.player_name, a.club_name, a.player_rating,
         b.id, b.player_name, b.club_name, b.player_rating
  from categories c
  join events e on e.id = c.event_id
  join registrations a on a.category_id = c.id and a.partner_order is not null
  join registrations b on b.id = a.partner_registration_id and b.category_id = c.id and b.partner_registration_id = a.id
  where e.id = p_event_id
    -- Public once the event is published; the organizer's own screens (and
    -- staff with Preview) see it before that too.
    and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'preview'))
    and c.random_partner
    and c.partner_drawn_at is not null
    and (p_category_id is null or c.id = p_category_id)
    and a.id < b.id
  order by c.id, a.partner_order;
$$;

grant execute on function public_partner_draw(uuid, uuid) to anon, authenticated;

-- The status link shows the drawn partner too (once revealed).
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
  partner_name text
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.player_name, r.player2_name, c.name, e.name, e.slug, r.status, r.created_at, r.refunded_at,
         case when c.partner_drawn_at is not null then p.player_name end
  from registrations r
  join events e on e.id = r.event_id
  left join categories c on c.id = r.category_id
  left join registrations p on p.id = r.partner_registration_id
  where r.id = p_id and e.is_published = true;
$$;

revoke all on function registration_status(uuid) from public;
grant execute on function registration_status(uuid) to anon, authenticated;

-- Plan cap: in a random partner category two solo players make one entry,
-- so the cap counts heads at twice the plan's players/pairs number.
create or replace function enforce_player_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cap integer;
  v_approved integer;
begin
  if new.status <> 'approved' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'approved' and old.category_id = new.category_id then
    return new;
  end if;

  select entitlement_players_per_category into v_cap from events where id = new.event_id;
  if v_cap is null then
    return new;
  end if;
  if exists (select 1 from categories where id = new.category_id and random_partner) then
    v_cap := v_cap * 2;
  end if;

  select count(*) into v_approved
  from registrations
  where category_id = new.category_id and status = 'approved' and id <> new.id;

  if v_approved >= v_cap then
    raise exception 'Player limit reached: this event''s plan allows up to % players/pairs per category.', v_cap
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
