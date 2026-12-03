-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it: Event Details saves categories.playoff_preset and
-- categories.playoff_semifinal_pairs with every category edit once they
-- exist, and the Playoffs editor sends them when "PPL 3 brackets RR" or a
-- semifinal crossover is picked. Safe to re-run. Existing categories
-- stay null (the pool-crossover plan), so nothing changes for them. Mirrors
-- the PLAYOFF PLAN section of schema.sql.
begin;

-- "PPL 3 brackets RR": a fixed knockout layout in place of pool pairs. Null
-- = the pool-crossover plan. 'ppl_rr' with playoff_pool_count 3: the
-- top 2 of each group are seeded 1-6 across groups, seeds 3-6 play the
-- quarterfinals (3 v 5, 4 v 6) and seeds 1-2 wait in the semifinals. With 6:
-- the top 2 of each group plus the best four 3rd-place teams play a Round of
-- 16. The fixtures live in src/utils/pplPreset.js.
alter table categories add column if not exists playoff_preset text;
alter table categories drop constraint if exists categories_playoff_preset_check;
alter table categories add constraint categories_playoff_preset_check check (playoff_preset is null or playoff_preset = 'ppl_rr');

-- Semifinal crossover: which teams reaching the semifinals meet, when they
-- follow an earlier round and use bracket order. [["QF1","QF3"],["QF2","QF4"]]
-- = SF1 is QF1's winner v QF3's, SF2 QF2's v QF4's; "S1"/"S2" are seeds
-- waiting with a bye (PPL 3 brackets RR). Null = bracket order. The Match
-- List can change it for one generation without saving it.
alter table categories add column if not exists playoff_semifinal_pairs jsonb;

commit;
