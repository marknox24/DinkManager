-- ----------------------------------------------------------------------------
-- SKILL LEVELS FOR PAIRS
-- Doubles categories where players bring their own partner can use skill
-- levels too (e.g. Novice / Intermediate): each of the two players has one.
-- registrations.player_level is player 1's, player2_level is player 2's.
-- Safe to run again.
-- ----------------------------------------------------------------------------
alter table registrations add column if not exists player2_level text;
alter table registrations drop constraint if exists registrations_player2_level_length;
alter table registrations add constraint registrations_player2_level_length
  check (player2_level is null or char_length(player2_level) <= 60);
