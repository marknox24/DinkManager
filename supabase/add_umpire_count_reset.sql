-- Umpire game counts: reset for some umpires or the whole pool (Umpires page).
-- A reset doesn't touch any match. It records when the count starts again,
-- and only games finished after that time count towards the rotation (the
-- Umpires page, the Match List umpire picker and auto-assign).
-- Safe to run more than once. ASCII only.

alter table umpires add column if not exists games_reset_at timestamptz;

-- Same as before, minus games finished before that umpire's reset.
create or replace function event_umpire_workload(p_event_id uuid)
returns table (umpire_name text, completed_count integer, last_finished_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  select m.umpire_name, count(*)::integer, max(m.finished_at)
  from matches m
  join brackets b on b.id = m.bracket_id
  join categories c on c.id = b.category_id
  where c.event_id = p_event_id
    and m.status = 'completed'
    and m.result_type = 'played'
    and m.umpire_name is not null
    and not exists (
      select 1 from umpires u
      where u.event_id = p_event_id and u.name = m.umpire_name and u.games_reset_at is not null
        and (m.finished_at is null or m.finished_at <= u.games_reset_at))
  group by m.umpire_name
$$;
revoke all on function event_umpire_workload(uuid) from public, anon;
grant execute on function event_umpire_workload(uuid) to authenticated;

-- Auto-assign's pick: fewest games since the reset first.
create or replace function on_deck_pick_umpire(p_event uuid, p_exclude uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select u.id
  from umpires u
  join umpire_access a on a.umpire_id = u.id
  left join lateral (
    select count(*) as n, max(m.finished_at) as last_at
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where c.event_id = p_event and m.status = 'completed' and m.result_type = 'played' and m.umpire_name = u.name
      and (u.games_reset_at is null or m.finished_at > u.games_reset_at)
  ) w on true
  where u.event_id = p_event and u.away_since is null and u.id is distinct from p_exclude
    and not exists (
      select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
      where c.event_id = p_event and m.status = 'in_progress' and (m.umpire_id = u.id or m.umpire_name = u.name))
    and not exists (select 1 from umpire_on_deck d where d.umpire_id = u.id and d.status = 'waiting')
  order by w.n, w.last_at nulls first, u.created_at
  limit 1;
$$;
revoke all on function on_deck_pick_umpire(uuid, uuid) from public, anon, authenticated;

-- Reset now (database time, so it lines up with finished_at from any
-- device). p_umpire_ids null = everyone in the event's pool. Security
-- invoker: the umpires table's own policy decides who may do it.
create or replace function reset_umpire_games(p_event_id uuid, p_umpire_ids uuid[])
returns setof umpires
language sql
security invoker
set search_path = public
as $$
  update umpires
  set games_reset_at = now()
  where event_id = p_event_id
    and (p_umpire_ids is null or id = any(p_umpire_ids))
  returning *;
$$;
revoke all on function reset_umpire_games(uuid, uuid[]) from public, anon;
grant execute on function reset_umpire_games(uuid, uuid[]) to authenticated;
