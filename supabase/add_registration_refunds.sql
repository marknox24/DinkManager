-- Refunded registrations + a private "check your status" lookup.
-- Safe to re-run. Apply in production BEFORE deploying the frontend.

-- Refunded: the organizer paid the player back and they're out of the
-- category, but the row is kept (own tab on the Registrations page) instead
-- of being removed. Treated like 'denied' by the roster, duplicate check and
-- slot count. The refund details are organizer-only: anon's column grant
-- on registrations doesn't include them.
alter table registrations drop constraint if exists registrations_status_check;
alter table registrations add constraint registrations_status_check
  check (status in ('pending', 'approved', 'denied', 'waitlisted', 'refunded'));
alter table registrations add column if not exists refund_amount numeric(10,2);
alter table registrations add column if not exists refunded_at timestamptz;
alter table registrations add column if not exists refund_note text;

-- A player's own status, by registration id, for the "Check your status"
-- link shown after registering (guests have no account to sign in with).
-- The id is a random UUID only the registrant was given, so it works as
-- the secret; this returns that one row's names/category/status and
-- nothing else (no email, phone, photo or refund amount), and works even
-- when the public player list is turned off. One primary-key lookup.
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
  refunded_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.player_name, r.player2_name, c.name, e.name, e.slug, r.status, r.created_at, r.refunded_at
  from registrations r
  join events e on e.id = r.event_id
  left join categories c on c.id = r.category_id
  where r.id = p_id and e.is_published = true;
$$;

revoke all on function registration_status(uuid) from public;
grant execute on function registration_status(uuid) to anon, authenticated;

-- Treat 'refunded' like 'denied' (and word it in the activity log / player
-- notification). Same bodies as schema.sql.

create or replace function check_registration_duplicate_player()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_name text;
  v_category_name text;
begin
  if tg_op = 'UPDATE' and new.player_name = old.player_name and coalesce(new.player2_name, '') = coalesce(old.player2_name, '') and new.category_id = old.category_id then
    return new;
  end if;

  select r.player_name into v_existing_name
  from registrations r
  where r.category_id = new.category_id
    and r.id <> new.id
    and r.status not in ('denied', 'refunded')
    and (
      lower(trim(r.player_name)) = lower(trim(new.player_name))
      or (new.player2_name is not null and lower(trim(r.player_name)) = lower(trim(new.player2_name)))
      or (r.player2_name is not null and lower(trim(r.player2_name)) = lower(trim(new.player_name)))
      or (new.player2_name is not null and r.player2_name is not null and lower(trim(r.player2_name)) = lower(trim(new.player2_name)))
    )
  limit 1;

  if v_existing_name is not null then
    select name into v_category_name from categories where id = new.category_id;
    raise exception 'A player named "%" is already registered for %.', v_existing_name, coalesce(v_category_name, 'this category')
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace function public_event_roster(p_event_id uuid, p_category_id uuid default null)
returns table (
  id uuid,
  category_id uuid,
  player_name text,
  player2_name text,
  club_name text,
  status text,
  created_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.category_id, r.player_name, r.player2_name, r.club_name, r.status, r.created_at
  from registrations r
  join events e on e.id = r.event_id
  where e.id = p_event_id
    and e.is_published = true
    and e.show_public_roster
    and r.status not in ('denied', 'refunded')
    and (p_category_id is null or r.category_id = p_category_id)
  order by r.created_at desc;
$$;

create or replace function log_registration_status_change()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  cat_name text;
  ev_name text;
begin
  if new.status is distinct from old.status then
    insert into activity_log (event_id, message)
    values (new.event_id, new.player_name || ' was ' ||
      case new.status
        when 'approved' then 'approved'
        when 'denied' then 'denied'
        when 'waitlisted' then 'moved to the waiting list'
        when 'refunded' then 'refunded'
        else new.status
      end);

    if new.player_id is not null then
      select name into cat_name from categories where id = new.category_id;
      select name into ev_name from events where id = new.event_id;
      -- new_status is stored structured (not just embedded in the message)
      -- so the frontend's approval pop-up can filter for 'approved'
      -- directly, without parsing message text.
      insert into player_notifications (player_id, event_id, registration_id, kind, message, new_status)
      values (new.player_id, new.event_id, new.id, 'status_change',
        'Your registration for ' || coalesce(cat_name, 'a category') || ' in ' || coalesce(ev_name, 'the tournament') ||
        ' is now ' ||
        case new.status
          when 'approved' then 'confirmed'
          when 'denied' then 'rejected'
          when 'waitlisted' then 'waitlisted'
          when 'refunded' then 'refunded'
          else new.status
        end || '.',
        new.status);
    end if;
  end if;
  return new;
end;
$$;

create or replace function notify_players_of_event_change()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_message text;
  v_kind text;
begin
  -- Nothing to notify about for an event that was never, and still isn't,
  -- published (no player could have a real stake in it yet).
  if not (old.is_published or new.is_published) then
    return new;
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    v_kind := 'event_cancelled';
    v_message := '"' || new.name || '" has been cancelled.';
  elsif (new.status = 'rescheduled' and old.status is distinct from 'rescheduled')
     or new.start_date is distinct from old.start_date
     or new.end_date is distinct from old.end_date then
    v_kind := 'event_updated';
    v_message := '"' || new.name || '" dates changed to ' || coalesce(new.start_date::text, 'TBD') ||
      case when new.end_date is not null and new.end_date is distinct from new.start_date
        then ' – ' || new.end_date::text else '' end || '.';
  else
    return new;
  end if;

  -- One row per distinct player, not per registration — see the comment on
  -- player_notifications.registration_id above.
  insert into player_notifications (player_id, event_id, kind, message)
  select distinct r.player_id, new.id, v_kind, v_message
  from registrations r
  where r.event_id = new.id and r.player_id is not null and r.status not in ('denied', 'refunded');

  return new;
end;
$$;

