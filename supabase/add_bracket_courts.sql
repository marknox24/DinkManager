-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it (One court per bracket and Regenerate on the Match List).
-- Safe to re-run. Mirrors the BRACKET COURTS section of schema.sql.
begin;

-- ----------------------------------------------------------------------------
-- BRACKET COURTS
-- ----------------------------------------------------------------------------
-- "One court per bracket" for a category's pools. Null = off (pools share the
-- category's courts). An object = on: {} assigns courts in turn (A→1st court,
-- B→2nd, …, wrapping around), {"A": 1, "D": 3} pins those letters. Queue
-- order only (utils/bracketSets.js): nothing is stored on the matches.
alter table categories add column if not exists bracket_courts jsonb;
alter table categories drop constraint if exists categories_bracket_courts_object;
alter table categories add constraint categories_bracket_courts_object
  check (bracket_courts is null or jsonb_typeof(bracket_courts) = 'object');

-- "Start over" on the Match List: deletes a category's whole match list (and
-- its playoff bracket's teams) so it can be generated fresh. Only while no
-- match in the category has been started or scored; one transaction, so a
-- match started by another organizer meanwhile makes it refuse rather than
-- half-delete. Returns how many matches were deleted.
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
  delete from teams t using brackets b where b.id = t.bracket_id and b.category_id = p_category_id and b.kind = 'playoff';
  return v_count;
end;
$$;

revoke all on function reset_category_matchlist(uuid) from public, anon;
grant execute on function reset_category_matchlist(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
