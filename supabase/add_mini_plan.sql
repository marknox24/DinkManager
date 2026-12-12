-- Mini Tournament plan: 399 pesos per event, 3 categories, 20 players/pairs
-- per category, 3 courts, Excel import included. Safe to run more than once.
-- Existing events keep their own limits.

begin;

alter table events drop constraint if exists events_plan_check;
alter table events add constraint events_plan_check
  check (plan in ('free', 'mini', 'starter', 'pro', 'business'));

alter table profiles drop constraint if exists profiles_plan_check;
alter table profiles add constraint profiles_plan_check
  check (plan in ('free', 'mini', 'starter', 'pro', 'business'));

alter table subscription_requests drop constraint if exists subscription_requests_plan_check;
alter table subscription_requests add constraint subscription_requests_plan_check
  check (plan in ('mini', 'starter', 'pro', 'business'));

alter table plan_catalog drop constraint if exists plan_catalog_plan_check;
alter table plan_catalog add constraint plan_catalog_plan_check
  check (plan in ('free', 'mini', 'starter', 'pro', 'business'));

insert into plan_catalog (plan, label, price, categories, players_per_category, courts, csv_import)
values ('mini', 'Mini Tournament', 399, 3, 20, 3, true)
on conflict (plan) do update set
  label = excluded.label, price = excluded.price, categories = excluded.categories,
  players_per_category = excluded.players_per_category, courts = excluded.courts,
  csv_import = excluded.csv_import;

commit;
