-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it: the Generate match list popup and Settings › Tournament
-- schedule save these three columns. Safe to re-run. Existing categories
-- stay null, so their Match Schedule is exactly as before. Mirrors the
-- categories section of schema.sql.
begin;

-- Play order for a category (see src/utils/bracketSets.js and the estimated
-- Match Schedule in src/utils/timetable.js; nothing is stored on matches):
--   start_time       — first match of the category, on its tournament day.
--                      Null = the event's daily start time.
--   court_numbers    — the courts its matches use, e.g. {1,2,3}. Null = all
--                      of the event's courts.
--   brackets_at_once — play the pools in sets of this many (A, B, C, then
--                      D, E, F, ...). Null = every pool at once, round by
--                      round, as before.
alter table categories add column if not exists start_time time;
alter table categories add column if not exists court_numbers integer[];
alter table categories add column if not exists brackets_at_once integer;
alter table categories drop constraint if exists categories_brackets_at_once_check;
alter table categories add constraint categories_brackets_at_once_check check (brackets_at_once is null or brackets_at_once > 0);

commit;
