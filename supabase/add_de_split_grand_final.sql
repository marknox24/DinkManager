-- Double Elimination, Split after Round 1: a Grand Final between the Upper
-- and Lower bracket champions. Safe to run more than once. ASCII only.
--
-- true (default): the two champions meet in a Grand Final. With
-- elim_grand_final_reset (shared with the Classic style), a deciding
-- Grand Final 2 is played only if the Lower champion wins the first one.
-- false: nobody crosses back; the Upper champion takes the title and the
-- Lower bracket keeps its own prize (the Upper 3rd place match follows
-- categories.playoff_third_place).
-- A bracket keeps what it was drawn with (frozen in its Round 1 rows), so
-- this only affects brackets drawn after it changes.

alter table categories add column if not exists elim_split_grand_final boolean not null default true;
