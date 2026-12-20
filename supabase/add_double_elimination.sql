-- Double Elimination: winners bracket, losers bracket, Grand Final (with an
-- optional reset match). Safe to run more than once.
--
-- Matches are still created only once both players are known (see
-- src/utils/doubleElimination.js). These columns let every screen label a
-- match by its side ("Losers Round 2") and freeze the seeding the bracket was
-- drawn with, so a later withdrawal can't reshape it.

alter table categories add column if not exists elim_grand_final_reset boolean not null default true;

alter table matches add column if not exists elim_side text;
alter table matches add column if not exists elim_round integer;
alter table matches add column if not exists elim_meta jsonb;
alter table matches drop constraint if exists matches_elim_side_check;
alter table matches add constraint matches_elim_side_check
  check (elim_side is null or elim_side in ('winners', 'winners_final', 'losers', 'losers_final', 'grand_final', 'grand_final_reset'));

-- The two guards that stop undoing a result a later knockout match was built
-- from now cover Double Elimination as well as Single Elimination.

-- Undoes a mistaken withdrawal. Only touches forfeits withdraw_team created
-- (hand-entered results stay), and refuses once later results depend on the
-- withdrawal: playoffs seeded without this player, or a knockout round built
-- from their forfeit.
create or replace function reinstate_team(p_team_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_category uuid;
  v_match matches;
  v_self uuid;
  v_opponent uuid;
  v_opponent_withdrawn boolean;
  v_reopened integer := 0;
begin
  if not can_edit_team(p_team_id) then
    raise exception 'You don''t have permission to reinstate this player' using errcode = '42501';
  end if;

  v_ids := linked_team_ids(p_team_id);
  select b.category_id into v_category from teams t join brackets b on b.id = t.bracket_id where t.id = p_team_id;

  -- transferred_out_at is added by the PLAYER TRANSFERS section further down.
  if exists (select 1 from teams where id = any(v_ids) and transferred_out_at is not null) then
    raise exception 'This player was transferred to another category, so they can''t be reinstated here.' using errcode = 'check_violation';
  end if;

  if exists (select 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = v_category and b.kind = 'playoff')
    and (
      not exists (select 1 from teams t join brackets b on b.id = t.bracket_id where t.id = any(v_ids) and b.kind = 'playoff')
      or exists (select 1 from matches m join brackets b on b.id = m.bracket_id where m.auto_forfeit_team_id = any(v_ids) and b.kind = 'pool')
    ) then
    raise exception 'Playoffs have already been drawn from these results, so this player can''t be reinstated.' using errcode = 'check_violation';
  end if;

  if exists (
    select 1 from matches m
    join brackets b on b.id = m.bracket_id
    join categories c on c.id = b.category_id
    where m.auto_forfeit_team_id = any(v_ids)
      and (b.kind = 'playoff' or c.format ilike '%elimination%')
      and exists (
        select 1 from matches later
        where later.bracket_id = m.bracket_id and later.round_number > m.round_number
          and (later.team_a_id in (m.team_a_id, m.team_b_id) or later.team_b_id in (m.team_a_id, m.team_b_id))
      )
  ) then
    raise exception 'A later round has already been built from this player''s forfeit, so they can''t be reinstated.' using errcode = 'check_violation';
  end if;

  update teams set withdrawn_at = null where id = any(v_ids);

  for v_match in select * from matches where auto_forfeit_team_id = any(v_ids) for update
  loop
    v_self := v_match.auto_forfeit_team_id;
    v_opponent := case when v_match.team_a_id = v_self then v_match.team_b_id else v_match.team_a_id end;
    select withdrawn_at is not null into v_opponent_withdrawn from teams where id = v_opponent;

    if v_opponent_withdrawn then
      -- The opponent left too, so this match still can't be played.
      update matches
      set result_type = 'forfeit',
          score_a = case when team_a_id = v_self then forfeit_points() else 0 end,
          score_b = case when team_b_id = v_self then forfeit_points() else 0 end,
          winner_team_id = v_self,
          auto_forfeit_team_id = v_opponent
      where id = v_match.id;
    else
      update matches
      set status = 'scheduled', result_type = 'played', auto_forfeit_team_id = null,
          score_a = null, score_b = null, winner_team_id = null, finished_at = null,
          court = null, umpire_name = null, started_at = null, running_since = null, accumulated_seconds = 0
      where id = v_match.id;
    end if;
    v_reopened := v_reopened + 1;
  end loop;

  return jsonb_build_object('reopened', v_reopened);
end;
$$;
revoke all on function reinstate_team(uuid) from public, anon;
grant execute on function reinstate_team(uuid) to authenticated;

-- sync_log_score: an older result replayed from an offline device can't bring
-- back a match that was cleared after it, and an older clear can't wipe a
-- newer result.
--
-- Refused when something was already built on this result:
-- - a later knockout round drawn from it (Single or Double Elimination, or a playoff
--   stage);
-- - playoffs drawn from the pool it belongs to;
-- - a forfeit created by a withdrawal, which reinstate_team undoes instead.
create or replace function sync_clear_result(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
  v_bracket brackets;
  v_format text;
  v_last_client_ts timestamptz;
  v_last_type text;
  v_reason text;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'clear_result', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  select * into v_match from matches where id = p_match_id for update;

  select client_ts, operation_type into v_last_client_ts, v_last_type
  from sync_operations
  where match_id = p_match_id and operation_type in ('finish', 'log_score', 'clear_result') and operation_id <> p_operation_id
  order by client_ts desc
  limit 1;

  if v_last_client_ts is not null and v_last_client_ts > p_client_ts then
    return jsonb_build_object('status', 'rejected_stale', 'match', to_jsonb(v_match), 'reason', stale_reason(v_last_type));
  end if;

  select * into v_bracket from brackets where id = v_match.bracket_id;
  select format into v_format from categories where id = v_bracket.category_id;

  if v_match.status <> 'completed' then
    v_reason := 'This match has no result to clear.';
  elsif v_match.auto_forfeit_team_id is not null then
    v_reason := 'This forfeit came from a withdrawal. Reinstate the player on the Brackets page to undo it.';
  elsif (v_bracket.kind = 'playoff' or v_format ilike '%elimination%')
    and exists (
      select 1 from matches o
      where o.bracket_id = v_match.bracket_id and o.id <> v_match.id
        and coalesce(o.round_number, 0) > coalesce(v_match.round_number, 0)
        and (o.team_a_id in (v_match.team_a_id, v_match.team_b_id) or o.team_b_id in (v_match.team_a_id, v_match.team_b_id))
    ) then
    v_reason := 'A later round was already drawn from this result.';
  elsif v_bracket.kind = 'pool' and v_format not ilike '%elimination%'
    and exists (
      select 1 from matches o join brackets ob on ob.id = o.bracket_id
      where ob.category_id = v_bracket.category_id and ob.kind = 'playoff'
    ) then
    v_reason := 'Playoffs were already drawn from these pool results.';
  end if;

  if v_reason is not null then
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match), 'reason', v_reason);
  end if;

  update matches
  set status = 'scheduled', result_type = 'played', auto_forfeit_team_id = null,
      score_a = null, score_b = null, winner_team_id = null, finished_at = null, duration_minutes = null,
      court = null, umpire_name = null, started_at = null, running_since = null, accumulated_seconds = 0
  where id = p_match_id
  returning * into v_match;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_clear_result(uuid, uuid, uuid, timestamptz) from public, anon;
grant execute on function sync_clear_result(uuid, uuid, uuid, timestamptz) to authenticated;
