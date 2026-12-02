-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it: the Registrations page reads and writes registration_notes.
-- (The page treats a missing table as "no notes", so nothing breaks if the
-- frontend goes first; only adding a note fails.) Safe to re-run. Mirrors the
-- REGISTRATION NOTES section of schema.sql.
begin;

-- ----------------------------------------------------------------------------
-- REGISTRATION NOTES
-- ----------------------------------------------------------------------------
-- Private organizer/staff notes on a registration ("₱200 balance remaining",
-- "ID looks expired"), kept as a running list with author and time. A table
-- of its own rather than a column on registrations, because a signed-in
-- player can read their own registration row (registrations_select_own_player)
-- and these must never reach the player. Append-only: a wrong note is deleted
-- and re-added, so nobody's earlier note is silently rewritten.
create table if not exists registration_notes (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  registration_id uuid not null references registrations(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  author_id uuid references auth.users(id) on delete set null,
  author_name text,
  created_at timestamptz not null default now()
);

create index if not exists registration_notes_registration_idx on registration_notes (registration_id, created_at desc);
create index if not exists registration_notes_event_idx on registration_notes (event_id);

alter table registration_notes enable row level security;

-- The client never decides which event a note belongs to or who wrote it:
-- event_id comes from the registration and the author from the session.
-- Runs before the insert policy is checked, so the policy sees the real event.
create or replace function stamp_registration_note()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select event_id into new.event_id from registrations where id = new.registration_id;
  new.author_id := auth.uid();
  new.author_name := coalesce(
    (select nullif(btrim(display_name), '') from profiles where id = auth.uid()),
    (select email from auth.users where id = auth.uid())
  );
  new.body := btrim(new.body);
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists registration_notes_stamp on registration_notes;
create trigger registration_notes_stamp
  before insert on registration_notes
  for each row execute function stamp_registration_note();

-- Read and add: the organizer and staff who work with players (Registrations
-- or Check-in — a balance is often collected at the check-in desk).
drop policy if exists "registration_notes_select_staff" on registration_notes;
create policy "registration_notes_select_staff" on registration_notes for select
  using (exists (
    select 1 from events e
    where e.id = registration_notes.event_id
      and (e.organizer_id = (select auth.uid())
        or has_event_permission(e.id, 'registrations')
        or has_event_permission(e.id, 'checkin'))
  ));

drop policy if exists "registration_notes_insert_staff" on registration_notes;
create policy "registration_notes_insert_staff" on registration_notes for insert
  with check (exists (
    select 1 from events e
    where e.id = registration_notes.event_id
      and (e.organizer_id = (select auth.uid())
        or has_event_permission(e.id, 'registrations')
        or has_event_permission(e.id, 'checkin'))
  ));

-- Delete: the event owner, or the note's own author while they still have
-- access to the event. No update policy.
drop policy if exists "registration_notes_delete_author_or_owner" on registration_notes;
create policy "registration_notes_delete_author_or_owner" on registration_notes for delete
  using (exists (
    select 1 from events e
    where e.id = registration_notes.event_id
      and (e.organizer_id = (select auth.uid())
        or (registration_notes.author_id = (select auth.uid())
          and (has_event_permission(e.id, 'registrations') or has_event_permission(e.id, 'checkin'))))
  ));

commit;
