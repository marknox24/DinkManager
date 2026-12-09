-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it (round-robin tie-breakers + custom match order). Safe to
-- re-run. Mirrors the TIE-BREAKERS AND MATCH ORDER section of schema.sql.
begin;

-- ----------------------------------------------------------------------------
-- TIE-BREAKERS AND MATCH ORDER
-- ----------------------------------------------------------------------------
-- categories.tie_breakers: the round-robin tie-breakers after matches won,
-- in order, as an array of keys (utils/standings.js TIE_BREAKERS). Null =
-- the standard order used before this setting existed (fewest losses, point
-- differential, points scored), so existing categories rank exactly as
-- before.
alter table categories add column if not exists tie_breakers jsonb;
alter table categories drop constraint if exists categories_tie_breakers_array;
alter table categories add constraint categories_tie_breakers_array
  check (tie_breakers is null or jsonb_typeof(tie_breakers) = 'array');

-- categories.match_sequences: the round-robin match order used for this
-- category's pools, by team count: {"5": [[1,2],[3,4],...]} where numbers
-- are a team's position in its own bracket. Null / a missing team count =
-- the automatic order. Saved when the match list is generated, so "Start
-- over" regenerates the same order.
alter table categories add column if not exists match_sequences jsonb;
alter table categories drop constraint if exists categories_match_sequences_object;
alter table categories add constraint categories_match_sequences_object
  check (match_sequences is null or jsonb_typeof(match_sequences) = 'object');

-- profiles.match_sequences: the organizer's own library of match orders, by
-- team count (same shape), offered for every new category. Only the owner
-- reads/writes it (existing profiles policies).
alter table profiles add column if not exists match_sequences jsonb;
alter table profiles drop constraint if exists profiles_match_sequences_object;
alter table profiles add constraint profiles_match_sequences_object
  check (match_sequences is null or jsonb_typeof(match_sequences) = 'object');

commit;
