-- Double Elimination "Bracket style". Safe to run more than once.
--
-- classic (default): today's bracket. Round 1 losers drop to the lower
-- bracket and can still win it all.
-- split: Round 1 is a placement round. Winners play the Upper bracket for
-- the title, losers play the Lower bracket for its own prize, and nobody
-- crosses back (see src/utils/doubleElimination.js). The Upper 3rd place
-- match follows categories.playoff_third_place.

alter table categories add column if not exists elim_style text not null default 'classic';
alter table categories drop constraint if exists categories_elim_style_check;
alter table categories add constraint categories_elim_style_check check (elim_style in ('classic', 'split'));

-- What the Lower bracket's winner is called on the awarding strip, e.g.
-- "Plate champion". Null = "Lower bracket champion".
alter table categories add column if not exists elim_lower_prize text;
alter table categories drop constraint if exists categories_elim_lower_prize_length;
alter table categories add constraint categories_elim_lower_prize_length
  check (elim_lower_prize is null or char_length(elim_lower_prize) <= 40);

alter table matches drop constraint if exists matches_elim_side_check;
alter table matches add constraint matches_elim_side_check
  check (elim_side is null or elim_side in (
    'winners', 'winners_final', 'losers', 'losers_final', 'grand_final', 'grand_final_reset',
    'placement', 'upper', 'upper_final', 'upper_third', 'lower', 'lower_final'
  ));
