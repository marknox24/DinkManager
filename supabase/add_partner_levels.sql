-- Skill levels inside a random partner category (e.g. Beginner, Novice) and
-- the organizer's "can't be partners" rules between them. Players pick a
-- level when they register; the organizer can move them. The draw itself
-- runs in the app (src/utils/partnerDraw.js) and is saved with
-- save_partner_draw as before. Safe to run more than once. Mirrored into
-- schema.sql (RANDOM PARTNER section).

-- [{"name": "Beginner", "note": "New to tournaments"}, ...], lowest first.
-- Null = no levels.
alter table categories add column if not exists partner_levels jsonb;
alter table categories drop constraint if exists categories_partner_levels_check;
alter table categories add constraint categories_partner_levels_check
  check (partner_levels is null or jsonb_typeof(partner_levels) = 'array');

-- [["Novice", "Novice"], ["Beginner", "Intermediate"], ...]: level
-- combinations that can't be partners.
alter table categories add column if not exists partner_blocked jsonb;
alter table categories drop constraint if exists categories_partner_blocked_check;
alter table categories add constraint categories_partner_blocked_check
  check (partner_blocked is null or jsonb_typeof(partner_blocked) = 'array');

-- The level the player picked (or the organizer moved them to).
alter table registrations add column if not exists player_level text;
alter table registrations drop constraint if exists registrations_player_level_length;
alter table registrations add constraint registrations_player_level_length
  check (player_level is null or char_length(player_level) <= 60);

-- The revealed pairs now carry each player's level for the TV and the
-- public Partners tab. The return type changes, so drop and recreate.
drop function if exists public_partner_draw(uuid, uuid);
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
  b_rating numeric,
  a_level text,
  b_level text
)
language sql
security definer
set search_path = public
stable
as $$
  select c.id, a.partner_order, c.partner_drawn_at,
         a.id, a.player_name, a.club_name, a.player_rating,
         b.id, b.player_name, b.club_name, b.player_rating,
         a.player_level, b.player_level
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

-- The status link shows the player's level too.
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
  player_level text
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.player_name, r.player2_name, c.name, e.name, e.slug, r.status, r.created_at, r.refunded_at,
         case when c.partner_drawn_at is not null then p.player_name end,
         r.player_level
  from registrations r
  join events e on e.id = r.event_id
  left join categories c on c.id = r.category_id
  left join registrations p on p.id = r.partner_registration_id
  where r.id = p_id and e.is_published = true;
$$;

revoke all on function registration_status(uuid) from public;
grant execute on function registration_status(uuid) to anon, authenticated;
