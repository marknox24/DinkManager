-- Team Event, part 2: ties. Safe to run more than once. ASCII only.
--
-- A tie is one meeting of two Team Event teams. It is played as three
-- ordinary matches rows (tie_slot womens / mens / mixed, match codes
-- <tie code>-1, -2, -3), so starting, umpire phones, live scoring and score
-- entry all work as for any match. lineup_a / lineup_b hold the two players
-- each team sent out for that match, as ["Ana Cruz", "Bea Reyes"].
--
-- Results:
--  * each match adds its points to the teams (points for / against), but
--    no win or loss (apply_match_result);
--  * the tie adds the win and the loss (recompute_tie), once it's decided:
--      best_of 1 = all three matches are played (round robin): decided when
--                  all are done, by matches won, then points;
--      best_of 3 = first to win two (semifinals and final): the match not
--                  needed any more is set to canceled, and set back to
--                  scheduled if a corrected score makes it needed again.
-- So teams.wins counts ties won and points_for counts every point played,
-- which is what the round robin standings rank by.

create table if not exists ties (
  id uuid primary key default gen_random_uuid(),
  bracket_id uuid not null references brackets(id) on delete cascade,
  team_a_id uuid references teams(id) on delete cascade,
  team_b_id uuid references teams(id) on delete cascade,
  match_code text not null,
  round_number integer,
  playoff_stage text,
  best_of smallint not null default 1,
  wins_a smallint not null default 0,
  wins_b smallint not null default 0,
  points_a integer not null default 0,
  points_b integer not null default 0,
  winner_team_id uuid references teams(id) on delete set null,
  status text not null default 'scheduled',
  created_at timestamptz not null default now()
);
alter table ties drop constraint if exists ties_best_of_check;
alter table ties add constraint ties_best_of_check check (best_of in (1, 3));
alter table ties drop constraint if exists ties_status_check;
alter table ties add constraint ties_status_check check (status in ('scheduled', 'in_progress', 'completed'));
create unique index if not exists ties_bracket_code on ties (bracket_id, match_code);
create index if not exists ties_team_a on ties (team_a_id);
create index if not exists ties_team_b on ties (team_b_id);

alter table matches add column if not exists tie_id uuid references ties(id) on delete cascade;
alter table matches add column if not exists tie_slot text;
alter table matches add column if not exists lineup_a jsonb;
alter table matches add column if not exists lineup_b jsonb;
alter table matches drop constraint if exists matches_tie_slot_check;
alter table matches add constraint matches_tie_slot_check check (tie_slot is null or tie_slot in ('womens', 'mens', 'mixed'));
alter table matches drop constraint if exists matches_lineup_shape;
alter table matches add constraint matches_lineup_shape check (
  (lineup_a is null or (jsonb_typeof(lineup_a) = 'array' and jsonb_array_length(lineup_a) <= 2))
  and (lineup_b is null or (jsonb_typeof(lineup_b) = 'array' and jsonb_array_length(lineup_b) <= 2))
);
create index if not exists matches_tie on matches (tie_id) where tie_id is not null;

alter table ties enable row level security;

drop policy if exists "ties_owner_all" on ties;
create policy "ties_owner_all" on ties for all
  using (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = ties.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist')) and e.status <> 'finished'))
  with check (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = ties.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist')) and e.status <> 'finished'));

drop policy if exists "ties_select_public_or_owner" on ties;
create policy "ties_select_public_or_owner" on ties for select
  using (
    exists (
      select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
      where b.id = ties.bracket_id and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

grant select on ties to anon, authenticated;
grant insert, update, delete on ties to authenticated;

-- A match of a tie adds points only; the tie adds the win and the loss.
create or replace function apply_match_result()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'completed' then
    update teams set
      wins = wins - case when old.tie_id is null and id = old.winner_team_id then 1 else 0 end,
      losses = losses - case when old.tie_id is null and id is distinct from old.winner_team_id then 1 else 0 end,
      points_for = points_for - case when id = old.team_a_id then old.score_a else old.score_b end,
      points_against = points_against - case when id = old.team_a_id then old.score_b else old.score_a end
    where id in (old.team_a_id, old.team_b_id);
  end if;

  if new.status <> 'completed' then
    return new;
  end if;

  update teams set
    wins = wins + case when new.tie_id is null and id = new.winner_team_id then 1 else 0 end,
    losses = losses + case when new.tie_id is null and id is distinct from new.winner_team_id then 1 else 0 end,
    points_for = points_for + case when id = new.team_a_id then new.score_a else new.score_b end,
    points_against = points_against + case when id = new.team_a_id then new.score_b else new.score_a end
  where id in (new.team_a_id, new.team_b_id);
  return new;
end;
$$;

-- Recounts one tie from its matches and moves the tie's win and loss on the
-- teams when its result changes. Safe to call any number of times.
create or replace function recompute_tie(p_tie_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t ties%rowtype;
  v_wa integer;
  v_wb integer;
  v_pa integer;
  v_pb integer;
  v_open integer;
  v_started integer;
  v_total integer;
  v_winner uuid;
  v_status text;
begin
  select * into t from ties where id = p_tie_id for update;
  if not found then
    return;
  end if;

  select count(*) into v_total from matches where tie_id = t.id;
  if v_total = 0 then
    -- Its matches were removed (Start over, a team moved): the tie goes too.
    if t.status = 'completed' and t.winner_team_id is not null then
      update teams set wins = wins - 1 where id = t.winner_team_id;
      update teams set losses = losses - 1
      where id = case when t.winner_team_id = t.team_a_id then t.team_b_id else t.team_a_id end;
    end if;
    delete from ties where id = t.id;
    return;
  end if;

  -- Best of 3: once a team has won two, the match left over isn't needed.
  -- A corrected score that makes it needed again puts it back.
  if t.best_of = 3 then
    select count(*) filter (where status = 'completed' and winner_team_id = t.team_a_id),
           count(*) filter (where status = 'completed' and winner_team_id = t.team_b_id)
      into v_wa, v_wb
    from matches where tie_id = t.id;
    if greatest(v_wa, v_wb) >= 2 then
      update matches set status = 'canceled'
      where tie_id = t.id and status = 'scheduled' and started_at is null;
    else
      update matches set status = 'scheduled'
      where tie_id = t.id and status = 'canceled' and score_a is null and score_b is null;
    end if;
    -- The updates above can run this function again; read the tie afresh.
    select * into t from ties where id = p_tie_id for update;
    if not found then
      return;
    end if;
  end if;

  select
    count(*) filter (where status = 'completed' and winner_team_id = t.team_a_id),
    count(*) filter (where status = 'completed' and winner_team_id = t.team_b_id),
    coalesce(sum(case when status <> 'completed' then 0 when team_a_id = t.team_a_id then coalesce(score_a, 0) else coalesce(score_b, 0) end), 0),
    coalesce(sum(case when status <> 'completed' then 0 when team_a_id = t.team_a_id then coalesce(score_b, 0) else coalesce(score_a, 0) end), 0),
    count(*) filter (where status not in ('completed', 'canceled')),
    count(*) filter (where status in ('in_progress', 'completed') or started_at is not null)
    into v_wa, v_wb, v_pa, v_pb, v_open, v_started
  from matches where tie_id = t.id;

  if (t.best_of = 3 and greatest(v_wa, v_wb) >= 2) or v_open = 0 then
    v_status := 'completed';
    v_winner := case
      when v_wa > v_wb then t.team_a_id
      when v_wb > v_wa then t.team_b_id
      when v_pa > v_pb then t.team_a_id
      when v_pb > v_pa then t.team_b_id
      else null
    end;
  else
    v_status := case when v_started > 0 then 'in_progress' else 'scheduled' end;
    v_winner := null;
  end if;

  -- Move the tie's win/loss only when the decided result changes.
  if (t.status = 'completed') is distinct from (v_status = 'completed') or t.winner_team_id is distinct from v_winner then
    if t.status = 'completed' and t.winner_team_id is not null then
      update teams set wins = wins - 1 where id = t.winner_team_id;
      update teams set losses = losses - 1
      where id = case when t.winner_team_id = t.team_a_id then t.team_b_id else t.team_a_id end;
    end if;
    if v_status = 'completed' and v_winner is not null then
      update teams set wins = wins + 1 where id = v_winner;
      update teams set losses = losses + 1
      where id = case when v_winner = t.team_a_id then t.team_b_id else t.team_a_id end;
    end if;
  end if;

  update ties set wins_a = v_wa, wins_b = v_wb, points_a = v_pa, points_b = v_pb,
         winner_team_id = v_winner, status = v_status
  where id = t.id
    and (wins_a, wins_b, points_a, points_b, winner_team_id, status)
        is distinct from (v_wa, v_wb, v_pa, v_pb, v_winner, v_status);
end;
$$;

revoke all on function recompute_tie(uuid) from public, anon, authenticated;

create or replace function matches_tie_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.tie_id is not null then
    perform recompute_tie(old.tie_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.tie_id is not null
     and (tg_op = 'INSERT' or new.tie_id is distinct from old.tie_id) then
    perform recompute_tie(new.tie_id);
  end if;
  return null;
end;
$$;

drop trigger if exists matches_tie_sync on matches;
create trigger matches_tie_sync
  after insert or update of status, score_a, score_b, winner_team_id, tie_id, started_at or delete on matches
  for each row execute function matches_tie_sync();

-- Start over also clears the category's ties (their matches go with them).
create or replace function reset_category_matchlist(p_category_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_count integer;
begin
  select e.* into v_event from categories c join events e on e.id = c.event_id where c.id = p_category_id;
  if not found then
    raise exception 'Category not found';
  end if;
  if not (v_event.organizer_id = auth.uid() or has_event_permission(v_event.id, 'brackets') or has_event_permission(v_event.id, 'matchlist')) then
    raise exception 'You don''t have permission to change this match list' using errcode = '42501';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished and locked.' using errcode = 'check_violation';
  end if;

  perform 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = p_category_id for update of m;
  if exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id
    where b.category_id = p_category_id
      and (m.started_at is not null or m.score_a is not null or m.score_b is not null or m.status = 'in_progress')
  ) then
    raise exception 'Some matches in this category have already been started or scored, so the match list can''t be started over. Use Update match list instead.'
      using errcode = 'check_violation';
  end if;

  delete from matches m using brackets b where b.id = m.bracket_id and b.category_id = p_category_id;
  get diagnostics v_count = row_count;
  delete from ties t using brackets b where b.id = t.bracket_id and b.category_id = p_category_id;
  delete from teams t using brackets b where b.id = t.bracket_id and b.category_id = p_category_id and b.kind = 'playoff';
  return v_count;
end;
$$;

revoke all on function reset_category_matchlist(uuid) from public, anon;
grant execute on function reset_category_matchlist(uuid) to authenticated;

notify pgrst, 'reload schema';
