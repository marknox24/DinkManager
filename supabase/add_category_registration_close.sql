-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it: the organizer's "Accepting registrations" switch saves
-- categories.registration_closed, and public sign-ups to a closed or full
-- category are stored as 'waitlisted', which the old insert policy rejects.
-- Safe to re-run. Mirrors the matching sections of schema.sql.
begin;

-- ----------------------------------------------------------------------------
-- PER-CATEGORY REGISTRATION CLOSE + WAITING LIST
-- ----------------------------------------------------------------------------
-- Organizer switch on a category. Closed, new public sign-ups can still come
-- in but only onto the waiting list (no payment asked). Inherits
-- categories_update_owner (owner or edit_event, event not finished).
alter table categories add column if not exists registration_closed boolean not null default false;

-- Public sign-ups may now land as 'waitlisted' too — but the client never
-- decides which: assign_registration_waitlist() below overwrites the status
-- before this check runs (RLS WITH CHECK is evaluated after BEFORE triggers),
-- so a crafted request still can't self-approve or skip the waiting list.
drop policy if exists "registrations_insert_public" on registrations;
create policy "registrations_insert_public" on registrations for insert
  with check (
    exists (select 1 from events e where e.id = registrations.event_id and e.is_published = true and e.status <> 'finished')
    and (player_id is null or player_id = auth.uid())
    and status in ('pending', 'waitlisted')
  );

-- A new pending/waitlisted row goes on the waiting list when its category is
-- closed or already holds max_slots pending+approved entries (the same count
-- public_category_counts shows); otherwise it's pending. Organizer inserts
-- ('approved' manual adds / imports) are left alone. Security definer so the
-- count sees every row, not just what the anonymous caller can read.
create or replace function assign_registration_waitlist()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_closed boolean;
  v_max integer;
  v_active integer;
begin
  if new.status not in ('pending', 'waitlisted') then
    return new;
  end if;

  select registration_closed, max_slots into v_closed, v_max from categories where id = new.category_id;

  if coalesce(v_closed, false) then
    new.status := 'waitlisted';
    return new;
  end if;

  if v_max is not null then
    select count(*) into v_active
    from registrations
    where category_id = new.category_id and status in ('pending', 'approved');
    if v_active >= v_max then
      new.status := 'waitlisted';
      return new;
    end if;
  end if;

  new.status := 'pending';
  return new;
end;
$$;

drop trigger if exists registrations_assign_waitlist on registrations;
create trigger registrations_assign_waitlist
  before insert on registrations
  for each row execute function assign_registration_waitlist();

commit;
