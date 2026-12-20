-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it ("Adjust standings"). Safe to re-run. Mirrors the ADJUST
-- STANDINGS section of schema.sql.
begin;

-- ----------------------------------------------------------------------------
-- ADJUST STANDINGS
-- ----------------------------------------------------------------------------
-- An organizer's manual final order for one round-robin pool, for cases the
-- tie-breakers don't settle (a coin toss, a decision made on the day, a
-- protest). When set, the standings and playoff qualification follow it
-- (utils/standings.js applyManualOrder); null = the calculated order.
--   manual_order       team ids, best first
--   manual_order_note  the organizer's reason, shown with the standings
--   manual_order_base  the calculated order when it was saved, so the app
--                      can warn if results change afterwards
--   manual_order_at    when it was saved
-- Writes go through the existing brackets_owner_all policy (owner, or staff
-- with bracket permission, while the event isn't finished).
alter table brackets add column if not exists manual_order jsonb;
alter table brackets add column if not exists manual_order_note text;
alter table brackets add column if not exists manual_order_base jsonb;
alter table brackets add column if not exists manual_order_at timestamptz;

alter table brackets drop constraint if exists brackets_manual_order_array;
alter table brackets add constraint brackets_manual_order_array
  check (manual_order is null or jsonb_typeof(manual_order) = 'array');
alter table brackets drop constraint if exists brackets_manual_order_base_array;
alter table brackets add constraint brackets_manual_order_base_array
  check (manual_order_base is null or jsonb_typeof(manual_order_base) = 'array');
alter table brackets drop constraint if exists brackets_manual_order_note_length;
alter table brackets add constraint brackets_manual_order_note_length
  check (manual_order_note is null or char_length(manual_order_note) <= 300);

commit;
