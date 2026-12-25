import { supabase } from '../lib/supabaseClient';
import { fetchCachedJson } from '../lib/cachedFetch';
import {
  computeMissingPairs,
  effectiveGames,
  expectedRoundRobin,
  expectedTemplateMatches,
  matchCounts,
  missingTemplatePairs,
  planCustomAdjust,
  planRoundRobin,
  planSingleEliminationRound1,
  planTemplateMatches,
} from '../utils/scheduling';
import { getCustomFormat } from './customFormats';
import { sequenceFor } from '../utils/matchSequence';
import { compareMatchCode } from '../utils/match';
import { getDeviceId } from '../lib/deviceId';
import { computeReadySingleEliminationMatches } from '../utils/bracketTree';
import { uniformMatchRows } from '../utils/forfeit';
import { CLASSIC, SPLIT, elimStyle, expectedMatchCount, isDoubleElimination, planDoubleEliminationRound1, readMeta, resolveBracket, toInsertRows } from '../utils/doubleElimination';
import { isTeamEvent } from '../utils/teamRoster';
import { collapseTieMatches, expandTieRows } from '../utils/teamTies';

// ---------------------------------------------------------------------------
// OFFLINE-SYNC-AWARE MATCH WRITES
// ---------------------------------------------------------------------------
// startScheduledMatch/recordScheduledMatchResult/pauseMatch/resumeMatch/
// cancelLiveMatch/finishMatch/deleteMatch below all route through the
// sync_* RPCs (see schema.sql) instead of raw .update()/.delete() calls, so
// the exact same call can either apply immediately (this file's normal
// online use, from both this page and BracketsPage.jsx) or be replayed
// later from OfflineSyncContext's queue after reconnecting — one code path
// for both. The optional trailing `opts` is how a queued replay passes back
// the operation_id/client_ts it was originally queued with (so the RPC's
// dedup check treats a retry as the same operation, not a new one);
// omitted, as every existing online caller does, a fresh id pair is
// generated here exactly as before this change.
function newOperation(opts = {}) {
  return {
    operationId: opts.operationId || crypto.randomUUID(),
    clientTs: opts.clientTs || new Date().toISOString(),
    deviceId: getDeviceId(),
  };
}

// The RPCs return the match's current row plus a status: 'applied' (this
// call's write took effect), 'noop_replay' (this operation_id was already
// applied by an earlier attempt — nothing to do), 'rejected_stale' (a newer
// result from another device already won — see sync_log_score/
// sync_finish_match in schema.sql), or 'rejected_invalid_state' (the
// match's state moved on since this write was queued, e.g. someone else
// already started/canceled it). The latter two throw so callers/the sync
// queue can surface them distinctly from a plain network failure.
function unwrapSyncResult(data) {
  if (data?.status === 'rejected_stale') {
    const err = new Error(data.reason || 'A newer result from another device was kept');
    err.code = 'sync_rejected_stale';
    throw err;
  }
  if (data?.status === 'rejected_invalid_state') {
    const err = new Error(data.reason || 'This match already changed state on the server — reload to see its current status.');
    err.code = 'sync_rejected_invalid_state';
    throw err;
  }
  return data?.match ?? null;
}

// ---------------------------------------------------------------------------
// BRACKETS
// ---------------------------------------------------------------------------
export async function listBracketsForCategory(categoryId) {
  const { data, error } = await supabase.from('brackets').select('*').eq('category_id', categoryId).order('order_index');
  if (error) throw error;
  return data;
}

// For the Overview setup guide: which categories have brackets drawn and
// which have a match list. Two small queries (ids only), so it's cheap.
export async function getSetupProgress(categoryIds) {
  if (!categoryIds.length) return { withBrackets: new Set(), withMatches: new Set() };
  const { data: brackets, error } = await supabase.from('brackets').select('id, category_id').in('category_id', categoryIds);
  if (error) throw error;
  const withBrackets = new Set((brackets || []).map((b) => b.category_id));
  const withMatches = new Set();
  if (brackets?.length) {
    const catOf = new Map(brackets.map((b) => [b.id, b.category_id]));
    // One row per bracket is enough to know a match list exists.
    const { data: rows, error: mErr } = await supabase.from('matches').select('bracket_id').in('bracket_id', [...catOf.keys()]).limit(2000);
    if (mErr) throw mErr;
    (rows || []).forEach((m) => withMatches.add(catOf.get(m.bracket_id)));
  }
  return { withBrackets, withMatches };
}

export async function deleteBracketsForCategory(categoryId) {
  const { error } = await supabase.from('brackets').delete().eq('category_id', categoryId);
  if (error) throw error;
}

// Maps registration_id -> "Bracket X" for every category in this event, so
// the Registrations page can show where each approved team ended up.
export async function getBracketAssignmentsForEvent(categoryIds) {
  if (categoryIds.length === 0) return {};
  const { data: brackets, error: bracketErr } = await supabase.from('brackets').select('id, letter, category_id').in('category_id', categoryIds);
  if (bracketErr) throw bracketErr;
  if (brackets.length === 0) return {};

  const bracketMap = new Map(brackets.map((b) => [b.id, b.letter]));
  const { data: teams, error: teamErr } = await supabase
    .from('teams')
    .select('registration_id, registration2_id, bracket_id')
    .in('bracket_id', brackets.map((b) => b.id))
    .not('registration_id', 'is', null);
  if (teamErr) throw teamErr;

  const assignments = {};
  teams.forEach((t) => {
    assignments[t.registration_id] = bracketMap.get(t.bracket_id);
    // The second player of a random partner pair has their own registration.
    if (t.registration2_id) assignments[t.registration2_id] = bracketMap.get(t.bracket_id);
  });
  return assignments;
}

// Pure core of getBracketProgressForCategory: given the category, its
// brackets, and the teams/matches already loaded for them, returns the same
// per-bracket progress rows without any of its own queries. Split out so a
// caller that already has brackets/teams/matches in hand (e.g. the Preview
// Screen's poll) can derive progress for free instead of re-fetching them —
// see getBracketProgressForCategory below for the querying wrapper most
// callers still want, and PreviewDisplayPage.jsx for the reuse.
export function computeBracketProgress(category, brackets, teams, matches) {
  if (brackets.length === 0) return [];
  const isDouble = /double round robin/i.test(category?.format || '');
  const isRoundRobin = /round robin/i.test(category?.format || '');
  const template = getCustomFormat(category?.format);

  // Team Event: progress counts meetings (ties), not their three matches.
  const { byBracket } = matchCounts(collapseTieMatches(matches));
  return brackets.map((b) => {
    const teamCount = teams.filter((t) => t.bracket_id === b.id).length;
    const actual = byBracket.get(b.id);
    const expected = !actual && b.kind !== 'playoff';
    const games = isRoundRobin || template ? (b.games_per_team ?? category?.games_per_team) : null;
    const expectedTotal = template
      ? expectedTemplateMatches(template, b.letter, teamCount, effectiveGames(teamCount, games))
      : expectedRoundRobin(teamCount, isDouble, games).total;
    let totalMatches = actual ? actual.total : expected ? expectedTotal : 0;
    // Double Elimination creates matches as results come in, so the rows so
    // far undercount: the bracket always plays 2n - 2 (n = the teams it was
    // drawn with), plus the reset match once it's needed.
    if (isDoubleElimination(category?.format)) {
      const bracketMatches = matches.filter((m) => m.bracket_id === b.id && m.status !== 'canceled');
      const meta = readMeta(bracketMatches);
      const drawn = meta ? meta.seeds.length : teams.filter((t) => t.bracket_id === b.id && !t.withdrawn_at).length;
      const resetPlayed = bracketMatches.some((m) => m.elim_side === 'grand_final_reset');
      const style = meta ? meta.style || CLASSIC : elimStyle(category);
      const grandFinal = style === SPLIT && (meta ? meta.grandFinal === true : category?.elim_split_grand_final !== false);
      const thirdPlace = meta ? Boolean(meta.thirdPlace) : style === SPLIT && !grandFinal && category?.playoff_third_place !== false;
      totalMatches = Math.max(actual ? actual.total : 0, expectedMatchCount(drawn, { reset: resetPlayed, style, thirdPlace, grandFinal }));
    }
    const completedCount = actual ? actual.completed : 0;
    return { bracket_id: b.id, letter: b.letter, kind: b.kind, teamCount, totalMatches, completedCount, remaining: totalMatches - completedCount, expected };
  });
}

// Per-bracket team/match counts for a category, so the Brackets page can
// show "how many matches remain" and estimate time-to-finish. Once a
// bracket has a generated matchlist, its total is the real number of
// matches in it (canceled ones excluded — see matchCounts), so moves, added
// players and regenerations are reflected exactly. Before that, a pool
// bracket shows the round-robin expectation (expected: true) — the only
// scheduling model this app implements for pools. A knockout bracket's
// total is always just the matches generated for it so far.
export async function getBracketProgressForCategory(categoryId) {
  const [{ data: category, error: catErr }, { data: brackets, error: bracketErr }] = await Promise.all([
    supabase.from('categories').select('format, games_per_team, elim_style, elim_split_grand_final, playoff_third_place').eq('id', categoryId).single(),
    supabase.from('brackets').select('id, letter, kind, games_per_team').eq('category_id', categoryId),
  ]);
  if (catErr) throw catErr;
  if (bracketErr) throw bracketErr;
  if (brackets.length === 0) return [];
  const bracketIds = brackets.map((b) => b.id);

  const [{ data: teams, error: teamErr }, { data: matches, error: matchErr }] = await Promise.all([
    supabase.from('teams').select('id, bracket_id, withdrawn_at').in('bracket_id', bracketIds),
    supabase.from('matches').select('id, bracket_id, team_a_id, team_b_id, status, elim_side, elim_meta, tie_id, winner_team_id, score_a, score_b, match_code, started_at').in('bracket_id', bracketIds),
  ]);
  if (teamErr) throw teamErr;
  if (matchErr) throw matchErr;

  return computeBracketProgress(category, brackets, teams, matches);
}

// Creates brackets + teams from a { letter: [registration, ...] } grouping.
export async function generateBrackets(categoryId, grouping) {
  const letters = Object.keys(grouping).sort();
  const bracketRows = letters.map((letter, i) => ({ category_id: categoryId, letter, order_index: i }));
  const { data: brackets, error: bracketErr } = await supabase.from('brackets').insert(bracketRows).select();
  if (bracketErr) throw bracketErr;

  const teamRows = [];
  // One INSERT stamps every row with the same created_at, which would leave a
  // bracket's team order (created_at, then id) to the random uuids. Spacing
  // the stamps by a millisecond in draw order makes "Team 1, Team 2…" — what
  // match-template formats like "RR:Custom Match 1" number teams by — the
  // order the randomizer placed them.
  const drawStart = Date.now();
  let drawn = 0;
  brackets.forEach((bracket) => {
    (grouping[bracket.letter] || []).forEach((reg) => {
      teamRows.push({
        created_at: new Date(drawStart + drawn++).toISOString(),
        bracket_id: bracket.id,
        registration_id: reg.id,
        // A random partner pair (pairsAsEntries in utils/partnerDraw.js).
        registration2_id: reg.registration2_id || null,
        player1_name: reg.player_name,
        player2_name: reg.player2_name || null,
        club_name: reg.club_name || null,
      });
    });
  });
  if (teamRows.length > 0) {
    const { error: teamErr } = await supabase.from('teams').insert(teamRows);
    if (teamErr) throw teamErr;
  }
  return brackets;
}

// Single-row equivalent of generateBrackets' bulk insert — used by "Add
// Player to Bracket" to drop one already-approved registration into an
// existing bracket without touching anything else (no regeneration, no
// re-draw of the other teams already in it). `registration` is a row from
// listRegistrations/eventsApi (player_name/player2_name/club_name), and one
// row here covers a doubles pair exactly like generateBrackets does — there
// is no per-player row, ever.
//
// Re-checks "not already assigned" against the live table right before
// inserting (not just whatever the caller's UI last fetched) since this is
// the one guard that actually matters for data integrity — a stale client
// list could otherwise let the same registration end up on two different
// teams.
export async function addPlayerToBracket(bracketId, registration) {
  const { data: existing, error: existingErr } = await supabase
    .from('teams')
    .select('id, bracket_id, brackets(letter)')
    .eq('registration_id', registration.id)
    .maybeSingle();
  if (existingErr) throw existingErr;
  if (existing) {
    const err = new Error(`Player is already assigned to Bracket ${existing.brackets?.letter ?? ''}.`.trim());
    err.code = 'already_assigned';
    throw err;
  }

  const { data, error } = await supabase
    .from('teams')
    .insert({
      bracket_id: bracketId,
      registration_id: registration.id,
      registration2_id: registration.registration2_id || null,
      player1_name: registration.player_name,
      player2_name: registration.player2_name || null,
      club_name: registration.club_name || null,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// BRACKET BALANCING  (see "BRACKET BALANCING" in schema.sql — every rule is
// enforced there: same category, pool brackets only, max size, not on
// court, registered team, event editable.)
// ---------------------------------------------------------------------------

// moves: [{ team_id, to_bracket_id }] — applied all-or-nothing. action is
// 'moved' (the Move dialog / drag-and-drop) or 'balanced' (Balance
// Brackets), for the change history. Returns { letter: teamCount }.
export async function moveBracketTeams(categoryId, moves, action = 'moved') {
  const { data, error } = await supabase.rpc('move_bracket_teams', { p_category_id: categoryId, p_moves: moves, p_action: action });
  if (error) throw error;
  return data;
}

// After the Randomizer draws a category: pre-fills the max bracket size
// with the even size and logs the draw. Returns the new max.
export async function recordBracketRandomization(categoryId, again) {
  const { data, error } = await supabase.rpc('record_bracket_randomization', { p_category_id: categoryId, p_again: again });
  if (error) throw error;
  return data;
}

// max = null removes the limit.
export async function setBracketCapacity(categoryId, max) {
  const { error } = await supabase.rpc('set_bracket_capacity', { p_category_id: categoryId, p_max: max });
  if (error) throw error;
}

export async function listBracketChanges(categoryId, limit = 20) {
  const { data, error } = await supabase
    .from('bracket_changes')
    .select('*')
    .eq('category_id', categoryId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// TEAMS
// ---------------------------------------------------------------------------
export async function listTeamsForBracket(bracketId) {
  const { data, error } = await supabase.from('teams').select('*').eq('bracket_id', bracketId).order('created_at').order('id');
  if (error) throw error;
  return data;
}

export async function listTeamsForCategory(categoryId, brackets) {
  const bracketIds = brackets.map((b) => b.id);
  if (bracketIds.length === 0) return [];
  const { data, error } = await supabase.from('teams').select('*').in('bracket_id', bracketIds);
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// MATCHES
// ---------------------------------------------------------------------------
export async function listMatchesForBracket(bracketId) {
  const { data, error } = await supabase
    .from('matches')
    .select('*')
    .eq('bracket_id', bracketId)
    .eq('status', 'completed')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

// Every live match across the whole event — not just the currently viewed
// bracket — so the "on court now" cards stay visible no matter which
// category/bracket tab the organizer has open. Carries team names and a
// category/bracket label straight from the query so cards can render
// without cross-referencing whatever bracket happens to be active.
export async function listLiveMatchesForEvent(eventId) {
  // One request: the event filter rides on the embedded bracket -> category,
  // instead of reading the categories, then the brackets, then the matches
  // one after another. Every organizer screen reloads this when a match goes
  // on or off court, and each extra round trip to the database is felt on
  // venue wifi. The partial index on in-progress matches keeps it small.
  const { data, error } = await supabase
    .from('matches')
    .select(
      '*, bracket:bracket_id!inner(letter, category:category_id!inner(name, event_id)), team_a:team_a_id(id, player1_name, player2_name, club_name, transferred_in_at), team_b:team_b_id(id, player1_name, player2_name, club_name, transferred_in_at)'
    )
    .eq('status', 'in_progress')
    .eq('bracket.category.event_id', eventId)
    .order('created_at');
  if (error) throw error;

  return data.map(({ bracket, ...m }) => ({
    ...m,
    bracket_letter: bracket?.letter,
    category_name: bracket?.category?.name,
  }));
}

export async function recordMatch(payload) {
  const { data, error } = await supabase
    .from('matches')
    .insert({ ...payload, status: 'completed', finished_at: new Date().toISOString() })
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Starts a live match on a court — no score yet, just a running timer.
export async function startMatch({ bracket_id, team_a_id, team_b_id, court, umpire_name }) {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('matches')
    .insert({
      bracket_id,
      team_a_id,
      team_b_id,
      court: court || null,
      umpire_name: umpire_name || null,
      status: 'in_progress',
      started_at: now,
      running_since: now,
      accumulated_seconds: 0,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function pauseMatch(matchId, accumulatedSeconds, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_pause_match', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
    p_accumulated_seconds: accumulatedSeconds,
  });
  if (error) throw error;
  return unwrapSyncResult(data);
}

export async function resumeMatch(matchId, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_resume_match', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
  });
  if (error) throw error;
  return unwrapSyncResult(data);
}

// Reverts a live match back to 'scheduled' rather than deleting it — used
// when the match originated from a generated match list (has a match_code)
// so canceling keeps its fixture/code instead of losing that schedule slot.
export async function cancelLiveMatch(matchId, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_cancel_match', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
  });
  if (error) throw error;
  return unwrapSyncResult(data);
}

// Puts a completed match back to scheduled, for a score logged by mistake.
// See sync_clear_result in schema.sql for when the server refuses.
export async function clearMatchResult(matchId, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_clear_result', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
  });
  if (error) throw error;
  return unwrapSyncResult(data);
}

export async function finishMatch(matchId, { score_a, score_b, winner_team_id, duration_minutes }, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_finish_match', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
    p_score_a: score_a,
    p_score_b: score_b,
    p_winner_team_id: winner_team_id,
    p_duration_minutes: duration_minutes,
  });
  if (error) throw error;
  const match = unwrapSyncResult(data);
  await advanceSingleEliminationBracket(match?.bracket_id);
  return match;
}

export async function deleteMatch(matchId, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_remove_match', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
  });
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// MATCH LIST  (auto-generated schedules)
// ---------------------------------------------------------------------------

// Every match across every bracket in a category, any status, with team
// names embedded and a bracket_letter for grouping — sorted to reconstruct
// the exact round-by-round, cross-bracket-interleaved generation order. This
// is the single source of truth for "match list order" — the Match List
// page and the Round Robin printable score sheets both read this same
// function/order rather than each doing their own sort, so they can never
// drift apart.
export async function listMatchesForCategory(categoryId) {
  const { data: brackets, error: bracketErr } = await supabase.from('brackets').select('id, letter').eq('category_id', categoryId).order('letter');
  if (bracketErr) throw bracketErr;
  if (brackets.length === 0) return [];
  const bracketById = new Map(brackets.map((b) => [b.id, b]));

  const { data: matches, error } = await supabase
    .from('matches')
    .select(
      '*, team_a:team_a_id(id, player1_name, player2_name, club_name, transferred_in_at), team_b:team_b_id(id, player1_name, player2_name, club_name, transferred_in_at)'
    )
    .in(
      'bracket_id',
      brackets.map((b) => b.id)
    );
  if (error) throw error;

  return matches
    .map((m) => ({ ...m, bracket_letter: bracketById.get(m.bracket_id)?.letter }))
    .sort(
      (a, b) =>
        (a.round_number || 0) - (b.round_number || 0) ||
        a.bracket_letter.localeCompare(b.bracket_letter) ||
        compareMatchCode(a.match_code, b.match_code)
    );
}

// Team Event: each team's players (registrations.roster), by team id, for
// picking who plays at Start match. A knockout team (made from a pool team
// by the playoff stage) uses its pool team's registration.
export async function listTeamRostersForCategory(categoryId) {
  const { data: brackets, error: bracketErr } = await supabase.from('brackets').select('id').eq('category_id', categoryId);
  if (bracketErr) throw bracketErr;
  if (brackets.length === 0) return new Map();
  const { data: teams, error: teamErr } = await supabase
    .from('teams')
    .select('id, registration_id, source_team_id')
    .in('bracket_id', brackets.map((b) => b.id));
  if (teamErr) throw teamErr;
  const regIds = [...new Set(teams.map((t) => t.registration_id).filter(Boolean))];
  const { data: regs, error: regErr } = regIds.length
    ? await supabase.from('registrations').select('id, roster').in('id', regIds)
    : { data: [], error: null };
  if (regErr) throw regErr;
  const rosterByReg = new Map(regs.map((r) => [r.id, Array.isArray(r.roster) ? r.roster : []]));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const out = new Map();
  for (const t of teams) {
    let cur = t;
    for (let hops = 0; cur && !cur.registration_id && cur.source_team_id && hops < 5; hops += 1) cur = teamById.get(cur.source_team_id);
    out.set(t.id, rosterByReg.get(cur?.registration_id) || []);
  }
  return out;
}

// Team Event: the two players each team sent out for one match.
export async function setMatchLineup(matchId, lineupA, lineupB) {
  const clean = (l) => (Array.isArray(l) && l.some(Boolean) ? l.filter(Boolean).slice(0, 2) : null);
  const { error } = await supabase.from('matches').update({ lineup_a: clean(lineupA), lineup_b: clean(lineupB) }).eq('id', matchId);
  if (error) throw error;
}

// Every match in the whole event (any status, any category) with team names
// and its category/bracket, in one query — the input to the estimated
// timetable (utils/timetable.js). Works for signed-out visitors on a
// published event: matches/brackets/teams are anon-readable under the same
// RLS the Preview Screen's snapshot relies on.
// Public-page variant: same rows, but served through the CDN-cached
// /api/schedule-matches endpoint. The organizer's own schedule keeps calling
// listScheduleMatchesForEvent directly (it needs live, authenticated reads).
// `directFallback: false` returns null instead of querying the database when
// the cached read fails: a poll with data already on screen should wait for
// the next one, not add to the load that probably caused the failure.
export async function listScheduleMatchesPublic(categoryIds, { directFallback = true } = {}) {
  if (categoryIds.length === 0) return [];
  const sorted = [...categoryIds].sort(); // stable URL = shared cache entry
  const cached = await fetchCachedJson(`/api/schedule-matches?categories=${sorted.join(',')}`, Array.isArray);
  return cached ?? (directFallback ? listScheduleMatchesForEvent(categoryIds) : null);
}

export async function listScheduleMatchesForEvent(categoryIds) {
  if (categoryIds.length === 0) return [];
  // PostgREST caps a response at 1000 rows; a big multi-category event can
  // exceed that, so page through with a stable order.
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('matches')
      .select(
        '*, bracket:bracket_id!inner(letter, kind, category_id), team_a:team_a_id(id, player1_name, player2_name, club_name), team_b:team_b_id(id, player1_name, player2_name, club_name)'
      )
      .in('bracket.category_id', categoryIds)
      .order('created_at')
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return rows.map(({ bracket, ...m }) => ({ ...m, bracket_letter: bracket.letter, bracket_kind: bracket.kind, category_id: bracket.category_id }));
}

// Every team across every category in the event, in one call — the entrant
// list a public Single Elimination bracket needs (utils/bracketTree.js),
// since a bye never gets a match row and so can't be found via
// listScheduleMatchesForEvent alone. Same anon-safe table (teams_select_
// public_or_owner, schema.sql) and the same 1000-row paging as that
// function, for the same reason.
// Public-page variant of listTeamsForEvent via the CDN-cached
// /api/event-teams endpoint, falling back to the direct query (see
// listScheduleMatchesPublic for `directFallback`).
export async function listTeamsPublic(categoryIds, { directFallback = true } = {}) {
  if (categoryIds.length === 0) return [];
  const sorted = [...categoryIds].sort(); // stable URL = shared cache entry
  const cached = await fetchCachedJson(`/api/event-teams?categories=${sorted.join(',')}`, Array.isArray);
  return cached ?? (directFallback ? listTeamsForEvent(categoryIds) : null);
}

export async function listTeamsForEvent(categoryIds) {
  if (categoryIds.length === 0) return [];
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('teams')
      .select('*, bracket:bracket_id!inner(letter, kind, category_id)')
      .in('bracket.category_id', categoryIds)
      .order('created_at')
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return rows.map(({ bracket, ...t }) => ({ ...t, bracket_letter: bracket.letter, bracket_kind: bracket.kind, category_id: bracket.category_id }));
}

// Everything the Preview Screen's poll needs (brackets, teams, matches for
// the selected category, plus in-progress matches event-wide) in a single
// round trip, via the preview_live_snapshot() SQL function (schema.sql) —
// instead of the ~7 separate queries listBracketsForCategory +
// listTeamsForCategory + listMatchesForCategory + listLiveMatchesForEvent
// make between them. Runs under the caller's own RLS (the function is
// security invoker), so a signed-out visitor on an unpublished event still
// gets empty arrays back, exactly as those separate queries would.
//
// Returns null instead of throwing when the function isn't deployed yet
// (error code PGRST202, "function not found") — PreviewDisplayPage.jsx
// falls back to the multi-query path in that case, so the frontend and this
// migration can ship independently of each other.
function normalizePreviewSnapshot(data) {
  const matches = (data.matches || []).sort(
    (a, b) =>
      (a.round_number || 0) - (b.round_number || 0) ||
      (a.bracket_letter || '').localeCompare(b.bracket_letter || '') ||
      compareMatchCode(a.match_code, b.match_code)
  );
  return { brackets: data.brackets || [], teams: data.teams || [], matches, live: data.live || [] };
}

// At most one direct-Supabase fallback attempt (CDN retry doesn't count —
// that's cheap and CDN-side) per event+category pair within this window, no
// matter how many of the crowd are polling it. Without this, a CDN hiccup
// or an organizer's own still-draft event would turn into every viewer's
// next poll hitting Postgres directly — the exact pile-up that overloaded
// the database at the Oct 10 event.
const FALLBACK_COOLDOWN_MS = 45000;
// A direct check that comes back empty too (not richer than the cache)
// means the category genuinely has no brackets yet — a normal, often
// long-lived state (before the draw), not a draft-event edge case. Without
// backing off much further here, every signed-in viewer parked on such a
// category would re-trigger a direct Postgres call every 45s indefinitely.
const CONFIRMED_EMPTY_COOLDOWN_MS = 5 * 60 * 1000;
const fallbackCooldownUntil = new Map();

export async function getPreviewLiveSnapshot(eventId, categoryId) {
  const key = `${eventId}:${categoryId}`;
  // Tried for EVERY viewer now, signed in or not — previously a signed-in
  // organizer (which, during an event, is most of the crowd: players sign
  // in to check in and register) skipped the CDN cache entirely and hit
  // Supabase directly on every single poll.
  let data = await fetchCachedJson(
    `/api/preview-snapshot?event=${encodeURIComponent(eventId)}&category=${encodeURIComponent(categoryId)}`,
    (body) => body && typeof body === 'object' && !Array.isArray(body)
  );

  // Zero brackets from the cache is ambiguous: a genuinely empty category,
  // or a draft/unpublished event the anonymous cache can't see (RLS hides
  // it) but its signed-in owner/staff can. `data === null` (the CDN itself
  // failed/timed out) is a third, unambiguous case — worth a direct check
  // for EVERY viewer, since preview_live_snapshot is granted to anon too,
  // not just the "maybe it's a draft" case which only a signed-in viewer
  // can resolve differently than the cache already did.
  const emptyFromCache = data && Array.isArray(data.brackets) && data.brackets.length === 0;
  if (!data || emptyFromCache) {
    const now = Date.now();
    if ((fallbackCooldownUntil.get(key) || 0) <= now) {
      const { data: auth } = await supabase.auth.getSession();
      if (!data || auth?.session) {
        const result = await supabase.rpc('preview_live_snapshot', { p_event_id: eventId, p_category_id: categoryId });
        if (result.error) {
          fallbackCooldownUntil.set(key, now + FALLBACK_COOLDOWN_MS);
          if (result.error.code === 'PGRST202') return data ? normalizePreviewSnapshot(data) : null;
          if (!data) throw result.error;
          // Direct check failed but the (possibly empty) cached answer is
          // still usable — fall through and serve that instead of erroring.
        } else {
          const gotMore = !data || (result.data.brackets || []).length > data.brackets.length;
          data = result.data;
          // Richer data than the cache (brackets just got drawn) — don't
          // suppress the next poll, so it's reflected immediately. Still
          // empty — back off hard; a bracket draw is a deliberate,
          // infrequent organizer action, not something worth rechecking
          // every 45s.
          fallbackCooldownUntil.set(key, now + (gotMore ? FALLBACK_COOLDOWN_MS : CONFIRMED_EMPTY_COOLDOWN_MS));
        }
      } else {
        // Cache answered with a valid empty object and nobody's signed in —
        // an anon direct check would see exactly the same RLS-filtered
        // view, so there's nothing to gain by repeating it. Still worth a
        // short cooldown so this path doesn't re-evaluate getSession() on
        // every single poll while staying anonymous and empty.
        fallbackCooldownUntil.set(key, now + FALLBACK_COOLDOWN_MS);
      }
    }
  } else {
    fallbackCooldownUntil.delete(key);
  }

  if (!data) {
    // CDN unreachable and either the direct check (open to everyone here)
    // also failed, or we're inside the cooldown — throw so the caller's
    // existing retry/backoff handles it, instead of hammering Supabase on
    // every poll.
    throw new Error('Preview snapshot temporarily unavailable');
  }
  return normalizePreviewSnapshot(data);
}

// Loads what a category's matchlist is generated from — its pool brackets
// (letter order) and their teams (created_at, then id, so the schedule is
// deterministic) — and plans it with the same pure planners the Matchlist
// Preview shows (planRoundRobin / planSingleEliminationRound1 in
// utils/scheduling.js). So Preview and Generate can never disagree: both go
// through this one function.
//
// `sequences` (optional) overrides the category's saved custom match order
// (categories.match_sequences, by team count) — the Generate popup passes
// what the organizer just picked so the preview shows it before saving.
export async function planMatchListForCategory(categoryId, { sequences } = {}) {
  const { data: category, error: catErr } = await supabase.from('categories').select('format, match_type, games_per_team, match_sequences, elim_grand_final_reset, elim_style, elim_split_grand_final, playoff_third_place').eq('id', categoryId).single();
  if (catErr) throw catErr;
  const format = category.format || '';
  // Team Event: every pairing is a tie of three matches (Women's, Men's,
  // Mixed); the planners below still plan one row per pairing.
  const teamEvent = isTeamEvent(category);
  const isDouble = /double round robin/i.test(format);

  // Excludes the knockout bracket (if playoffs have already been generated
  // for this category) — a pool schedule must never sweep it in.
  const { data: brackets, error: bracketErr } = await supabase
    .from('brackets')
    .select('id, letter, games_per_team')
    .eq('category_id', categoryId)
    .eq('kind', 'pool')
    .order('letter');
  if (bracketErr) throw bracketErr;
  if (brackets.length === 0) throw new Error('No brackets to generate a match list for.');

  const { data: allTeams, error: teamErr } = await supabase
    .from('teams')
    .select('id, bracket_id, player1_name, player2_name, club_name, created_at, withdrawn_at')
    .in(
      'bracket_id',
      brackets.map((b) => b.id)
    )
    .order('created_at')
    .order('id');
  if (teamErr) throw teamErr;
  // A withdrawn team is never scheduled, but it's still returned below: the
  // Matchlist Preview lists it alongside the matches it already played.
  const teams = allTeams.filter((t) => !t.withdrawn_at);

  // A match-template format ("RR:Custom Match 1"): every bracket plays the
  // same fixed sequence, Team N = the team's position inside its bracket.
  // Positions count withdrawn teams, the same as regenerateMatchListForCategory,
  // or the two would disagree on who Team N is; only their matches are dropped.
  const template = getCustomFormat(format);
  if (template) {
    const teamsByBracket = {};
    const gamesByBracket = {};
    brackets.forEach((b) => {
      teamsByBracket[b.id] = allTeams.filter((t) => t.bracket_id === b.id).map((t) => t.id);
      gamesByBracket[b.id] = effectiveGames(teamsByBracket[b.id].length, b.games_per_team ?? category.games_per_team);
    });
    const { rows: plannedRows, skippedByBracket } = planTemplateMatches(template, brackets, teamsByBracket, gamesByBracket);
    const activeIds = new Set(teams.map((t) => t.id));
    const rows = plannedRows.filter((r) => activeIds.has(r.team_a_id) && activeIds.has(r.team_b_id));
    return { kind: 'template', template, isDouble: false, brackets, teams: allTeams, teamsByBracket, skippedByBracket, gamesByBracket, rows, byes: [] };
  }

  if (/round robin/i.test(format)) {
    const teamsByBracket = {};
    // Effective custom games-per-team target per bracket (null = full):
    // the bracket's own setting, else the category's. Never for Double RR.
    const gamesByBracket = {};
    brackets.forEach((b) => {
      teamsByBracket[b.id] = teams.filter((t) => t.bracket_id === b.id).map((t) => t.id);
      gamesByBracket[b.id] = isDouble ? null : effectiveGames(teamsByBracket[b.id].length, b.games_per_team ?? category.games_per_team);
    });
    // Custom match order for pools whose size has one (full round robin only).
    const useSequences = sequences ?? category.match_sequences;
    const sequencesByBracket = {};
    brackets.forEach((b) => {
      sequencesByBracket[b.id] = gamesByBracket[b.id] == null ? sequenceFor(useSequences, teamsByBracket[b.id].length) : null;
    });
    return {
      kind: 'round_robin',
      isDouble,
      teamEvent,
      brackets,
      teams: allTeams,
      gamesByBracket,
      teamsByBracket,
      sequencesByBracket,
      rows: planRoundRobin(brackets, teamsByBracket, isDouble, gamesByBracket, sequencesByBracket),
      byes: [],
    };
  }
  // Double Elimination: seeds are this same draw order; byes go to the top
  // seeds (see utils/doubleElimination.js). Teams that already withdrew are
  // left out of the seeding, the same as Single Elimination's draw.
  if (isDoubleElimination(format)) {
    const style = elimStyle(category);
    // Split: a Grand Final between the two champions unless it's turned
    // off; the reset choice is the same one Classic uses.
    const grandFinal = style === SPLIT && category.elim_split_grand_final !== false;
    const reset = (style === CLASSIC || grandFinal) && category.elim_grand_final_reset !== false;
    const thirdPlace = style === SPLIT && !grandFinal && category.playoff_third_place !== false;
    const { rows, byes } = planDoubleEliminationRound1(brackets, teams, { reset, style, thirdPlace, grandFinal });
    return { kind: 'double_elimination', isDouble: false, reset, style, thirdPlace, grandFinal, brackets, teams: allTeams, gamesByBracket: {}, rows, byes };
  }
  const { rows, byes } = planSingleEliminationRound1(brackets, teams);
  return { kind: 'single_elimination', isDouble: false, brackets, teams: allTeams, gamesByBracket: {}, rows, byes };
}

// Full round-robin schedule for every pool bracket in the category — see
// planRoundRobin for the round/interleave/coding rules ("Double Round Robin"
// runs the cycle twice with home/away reversed the second time).
//
// `sequences` (optional): the custom match order picked in the Generate
// popup, by team count. It's saved on the category first, so the match list
// and any later "Start over" use the same order.
export async function generateRoundRobinMatchList(categoryId, { sequences } = {}) {
  if (sequences !== undefined) await saveCategoryMatchSequences(categoryId, sequences);
  const { rows, teamEvent } = await planMatchListForCategory(categoryId);
  if (rows.length === 0) throw new Error('Not enough teams to generate matches.');
  if (teamEvent) return insertTieMatches(rows, { bestOf: 1 });
  const { data, error } = await supabase.from('matches').insert(rows).select();
  if (error) throw error;
  return data;
}

// Team Event: saves each planned pairing as a tie and its three matches
// (see utils/teamTies.js). If the matches can't be saved, the ties just made
// are removed again so a retry starts clean.
export async function insertTieMatches(rows, { bestOf = 1 } = {}) {
  const { ties, matches } = expandTieRows(rows, { bestOf });
  const { data: saved, error: tieErr } = await supabase
    .from('ties')
    .insert(ties.map(({ tie_key: _key, ...t }) => t))
    .select('id, bracket_id, match_code');
  if (tieErr) throw tieErr;
  const idByKey = new Map(saved.map((t) => [`${t.bracket_id}:${t.match_code}`, t.id]));
  const matchRows = matches.map(({ tie_key: key, ...m }) => ({ ...m, tie_id: idByKey.get(key) }));
  const { data, error } = await supabase.from('matches').insert(matchRows).select();
  if (error) {
    await supabase.from('ties').delete().in('id', saved.map((t) => t.id));
    throw error;
  }
  return data;
}

export async function saveCategoryMatchSequences(categoryId, sequences) {
  const clean = sequences && Object.keys(sequences).length ? sequences : null;
  const { error } = await supabase.from('categories').update({ match_sequences: clean }).eq('id', categoryId);
  if (error) throw error;
}

// Brings one category's round-robin matchlist in line with its current
// bracket assignments, after "Add Player to Bracket" or a bracket move:
//   1. Removes scheduled matches that no longer make sense because one of
//      their teams moved to another bracket — but only ones never started
//      or scored (prune_stale_scheduled_matches in schema.sql).
//   2. Adds every pair of teams in each pool bracket that doesn't already
//      have its expected number of matches (one meeting, or two for Double
//      Round Robin — see computeMissingPairs), as one new round per bracket.
// Every match that was started, scored or completed is left completely
// untouched — played matches of a moved team stay as history in their
// original bracket. Other categories are never affected.
//
// A bracket with a custom games-per-team target (Round Robin only) is
// instead adjusted towards that target with planCustomAdjust: extra
// balanced matchups when the target went up, and — when it went down —
// removal of unplayed matches only (remove_unplayed_matches in schema.sql
// skips anything started or scored), never a repeat matchup.
// "Start over" on the Match List: deletes the category's whole match list
// (and its playoff bracket's teams) so it can be generated fresh. The
// database refuses once any match has been started or scored (see
// reset_category_matchlist in schema.sql). Returns how many were deleted.
export async function resetCategoryMatchlist(categoryId) {
  const { data, error } = await supabase.rpc('reset_category_matchlist', { p_category_id: categoryId });
  if (error) throw error;
  return data;
}

export async function regenerateMatchListForCategory(categoryId) {
  const { data: category, error: catErr } = await supabase.from('categories').select('format, match_type, games_per_team').eq('id', categoryId).single();
  if (catErr) throw catErr;
  const template = getCustomFormat(category.format);
  if (!template && !/round robin/i.test(category.format || '')) {
    throw new Error('Regenerating the matchlist is only supported for Round Robin categories right now.');
  }
  const isDouble = /double round robin/i.test(category.format || '');
  // Team Event: pairings are counted by tie (three matches each), and new
  // pairings are saved as ties.
  const teamEvent = isTeamEvent(category);

  const { data: pruned, error: pruneErr } = await supabase.rpc('prune_stale_scheduled_matches', { p_category_id: categoryId });
  if (pruneErr) throw pruneErr;

  const { data: brackets, error: bracketErr } = await supabase
    .from('brackets')
    .select('id, letter, games_per_team')
    .eq('category_id', categoryId)
    .eq('kind', 'pool')
    .order('letter');
  if (bracketErr) throw bracketErr;
  if (brackets.length === 0) throw new Error('No brackets to regenerate a match list for.');
  const bracketIds = brackets.map((b) => b.id);

  const [{ data: allTeams, error: teamErr }, { data: rawMatches, error: matchErr }] = await Promise.all([
    supabase.from('teams').select('id, bracket_id, withdrawn_at').in('bracket_id', bracketIds).order('created_at').order('id'),
    supabase
      .from('matches')
      .select('id, bracket_id, team_a_id, team_b_id, round_number, match_code, status, score_a, score_b, court, started_at, tie_id, winner_team_id')
      .in('bracket_id', bracketIds),
  ]);
  if (teamErr) throw teamErr;
  if (matchErr) throw matchErr;
  const existingMatches = teamEvent ? collapseTieMatches(rawMatches) : rawMatches;

  // Withdrawn teams stay in teamIds so games-per-team targets and template
  // positions still count them; only a new match against one is dropped.
  const withdrawnIds = new Set(allTeams.filter((t) => t.withdrawn_at).map((t) => t.id));
  const playable = (a, b) => !withdrawnIds.has(a) && !withdrawnIds.has(b);

  const rows = [];
  const toRemove = [];
  for (const bracket of brackets) {
    const teamIds = allTeams.filter((t) => t.bracket_id === bracket.id).map((t) => t.id);
    const bracketMatches = existingMatches.filter((m) => m.bracket_id === bracket.id);
    const games = isDouble ? null : effectiveGames(teamIds.length, bracket.games_per_team ?? category.games_per_team);

    let newPairs;
    if (template) {
      // A template bracket only ever gains its missing template matches (up
      // to its games-per-team target, if any); nothing is removed except
      // stale unplayed ones (pruned above) — lowering the target after a
      // matchlist already exists doesn't retroactively drop matches. They
      // keep their template round and code (B2 is always Team 3 vs Team 4)
      // unless that code is already taken by another match.
      const taken = new Set(bracketMatches.map((m) => m.match_code));
      let highest = bracketMatches.reduce((max, m) => Math.max(max, parseInt((m.match_code || '').match(/\d+$/)?.[0] || '0', 10)), 0);
      missingTemplatePairs(template, bracket.letter, teamIds, bracketMatches, games).filter((m) => playable(m.a, m.b)).forEach((m) => {
        let code = `${bracket.letter}${m.matchNo}`;
        if (taken.has(code)) code = `${bracket.letter}${(highest += 1)}`;
        taken.add(code);
        rows.push({ bracket_id: bracket.id, team_a_id: m.a, team_b_id: m.b, status: 'scheduled', round_number: m.round, match_code: code });
      });
      continue;
    } else if (games != null) {
      const { add, remove } = planCustomAdjust(teamIds, bracketMatches, games);
      // A tie to remove is its three matches.
      const tieMatchIds = new Map(bracketMatches.filter((m) => m.tie_matches).map((m) => [m.id, m.tie_matches.map((x) => x.id)]));
      toRemove.push(...remove.flatMap((id) => tieMatchIds.get(id) || [id]));
      newPairs = add.filter(([a, b]) => playable(a, b));
    } else {
      newPairs = computeMissingPairs(teamIds, bracketMatches, isDouble).filter(([a, b]) => playable(a, b));
    }
    if (newPairs.length === 0) continue;

    const maxRound = bracketMatches.reduce((max, m) => Math.max(max, m.round_number || 0), 0);
    let codeCounter = bracketMatches.reduce((max, m) => {
      const num = parseInt((m.match_code || '').match(/\d+$/)?.[0] || '0', 10);
      return Math.max(max, num);
    }, 0);

    // New matches go in new rounds after the existing ones, each in the
    // first new round where neither team is already playing.
    const newRounds = [];
    newPairs.forEach(([teamA, teamB]) => {
      let r = newRounds.findIndex((busy) => !busy.has(teamA) && !busy.has(teamB));
      if (r === -1) {
        newRounds.push(new Set());
        r = newRounds.length - 1;
      }
      newRounds[r].add(teamA).add(teamB);
      codeCounter += 1;
      rows.push({
        bracket_id: bracket.id,
        team_a_id: teamA,
        team_b_id: teamB,
        status: 'scheduled',
        round_number: maxRound + 1 + r,
        match_code: `${bracket.letter}${codeCounter}`,
      });
    });
  }

  let trimmed = 0;
  if (toRemove.length > 0) {
    const { data: removedCount, error: removeErr } = await supabase.rpc('remove_unplayed_matches', { p_category_id: categoryId, p_match_ids: toRemove });
    if (removeErr) throw removeErr;
    trimmed = removedCount;
  }

  if (rows.length === 0) {
    if (pruned + trimmed > 0) return { added: 0, removed: pruned + trimmed };
    throw new Error('No changes are needed — every team already has its full schedule.');
  }
  if (teamEvent) {
    const saved = await insertTieMatches(rows, { bestOf: 1 });
    return { added: saved.length, meetings: rows.length, removed: pruned + trimmed };
  }
  const { data, error } = await supabase.from('matches').insert(rows).select();
  if (error) throw error;
  return { added: data.length, removed: pruned + trimmed };
}

// Custom games per team (single Round Robin and match-template categories
// only — see set_games_per_team in schema.sql for the exact format check).
// bracketId null sets the category default for all its brackets and clears
// their overrides; games null means Full Round Robin.
export async function setGamesPerTeam(categoryId, bracketId, games) {
  const { error } = await supabase.rpc('set_games_per_team', { p_category_id: categoryId, p_bracket_id: bracketId, p_games: games });
  if (error) throw error;
}

// Single Elimination only: after a match finishes, checks whether the
// bracket's next round is now fully decided (both feeding teams known —
// see computeReadySingleEliminationMatches) and inserts any newly-ready
// match rows, continuing the same flat per-bracket match_code counter
// generateSingleEliminationRound1 started. A losing team never produces a
// row, by construction — only winner_team_id (and a bye's own id) ever
// flow into a pairing.
//
// Fully additive and resilient: called from finishMatch/
// recordScheduledMatchResult right after their write succeeds, for every
// finish path (Match List, Brackets page, Live Match Card, and the offline
// sync queue flush, since they all funnel through those two functions). It
// must never fail the match-finish write itself, so every error here is
// caught and logged, not rethrown.
//
// Known, accepted limitation: there's no DB unique constraint on
// (bracket_id, round_number, team pair), so two matches finishing in the
// same instant could theoretically both insert the same next-round row —
// not worth a schema migration for this pass.
export async function advanceSingleEliminationBracket(bracketId) {
  if (!bracketId) return;
  try {
    const { data: bracket, error: bracketErr } = await supabase.from('brackets').select('id, letter, category_id').eq('id', bracketId).single();
    if (bracketErr || !bracket) return;
    const { data: category, error: catErr } = await supabase.from('categories').select('format').eq('id', bracket.category_id).single();
    if (catErr) return;
    if (isDoubleElimination(category?.format)) {
      await advanceDoubleEliminationBracket(bracket);
      return;
    }
    if (category?.format !== 'Single Elimination') return;

    // A row inserted already closed (a walkover) can make the next round
    // ready straight away, so keep going until a pass closes nothing. The
    // bound is just a backstop: a bracket has far fewer rounds than this.
    for (let pass = 0; pass < 32; pass++) {
      const [{ data: bracketMatches, error: matchErr }, { data: bracketTeams, error: teamErr }] = await Promise.all([
        supabase.from('matches').select('id, team_a_id, team_b_id, round_number, match_code, status, winner_team_id, playoff_stage, result_type, created_at').eq('bracket_id', bracketId).neq('status', 'canceled'),
        supabase.from('teams').select('id, created_at, withdrawn_at').eq('bracket_id', bracketId),
      ]);
      if (matchErr || teamErr || !bracketMatches) return;

      const ready = computeReadySingleEliminationMatches(bracketMatches, bracketTeams || []);
      if (ready.length === 0) return;

      // match_code uses computeReadySingleEliminationMatches's own
      // position-based codeNumber, NOT a flat "next available number"
      // counter — a flat counter numbers matches in whatever order they
      // happen to become ready (a bye's resulting match can resolve before
      // an adjacent real match that's still being played), which can land a
      // LOWER number on a visually-later bracket box than its neighbor and
      // point the bracket tree's connector lines at the wrong match. See
      // that function's codeNumber comment for the full reasoning.
      const finishedAt = new Date().toISOString();
      const rows = uniformMatchRows(
        ready.map(({ codeNumber, ...r }) => ({
          bracket_id: bracketId,
          status: 'scheduled',
          ...r,
          match_code: `${bracket.letter}${codeNumber}`,
          ...(r.status === 'completed' ? { finished_at: finishedAt } : {}),
        }))
      );
      // Two organizers finishing a round together both get here; the unique
      // index on (bracket_id, match_code) keeps the first copy of each match.
      const { error: insertErr } = await supabase.from('matches').upsert(rows, { onConflict: 'bracket_id,match_code', ignoreDuplicates: true });
      if (insertErr) {
        console.error('advanceSingleEliminationBracket insert failed', insertErr);
        return;
      }
      if (!rows.some((r) => r.status === 'completed')) return;
    }
  } catch (e) {
    console.error('advanceSingleEliminationBracket failed', e);
  }
}

// Every knockout bracket moves on through this one name — Single and Double
// Elimination alike (advanceSingleEliminationBracket picks by format).
export const advanceKnockoutBracket = advanceSingleEliminationBracket;

// Double Elimination's version of the loop above: works out, from the
// seeding saved on Round 1 and the rows so far, which matches can be created
// now (see resolveBracket in utils/doubleElimination.js), inserts them, and
// keeps going while a walkover closes one straight away. Never throws — a
// finish write must not fail because of this.
async function advanceDoubleEliminationBracket(bracket) {
  for (let pass = 0; pass < 64; pass++) {
    const [{ data: bracketMatches, error: matchErr }, { data: bracketTeams, error: teamErr }] = await Promise.all([
      supabase
        .from('matches')
        .select('id, team_a_id, team_b_id, round_number, match_code, status, winner_team_id, result_type, elim_side, elim_meta')
        .eq('bracket_id', bracket.id)
        .neq('status', 'canceled'),
      supabase.from('teams').select('id, withdrawn_at').eq('bracket_id', bracket.id),
    ]);
    if (matchErr || teamErr || !bracketMatches) return;
    const meta = readMeta(bracketMatches);
    if (!meta) return;
    const { ready } = resolveBracket(meta, bracketMatches, bracketTeams || []);
    if (ready.length === 0) return;
    const rows = toInsertRows(ready, bracket);
    const { error: insertErr } = await supabase.from('matches').upsert(rows, { onConflict: 'bracket_id,match_code', ignoreDuplicates: true });
    if (insertErr) {
      console.error('advanceDoubleEliminationBracket insert failed', insertErr);
      return;
    }
    if (!rows.some((r) => r.status === 'completed')) return;
  }
}

// Single elimination Round 1 only: pairs teams sequentially per bracket
// (1v2, 3v4, ...), rounded up to the bracket's next power of two — however
// many leftover teams that takes get a bye (no Round 1 row) rather than an
// auto-advance record, so every later round (including the semifinal,
// always exactly 4 real players) comes out a clean power of two too. Round
// 2+ is created automatically once both of its feeding teams are decided —
// see advanceSingleEliminationBracket, called from finishMatch/
// recordScheduledMatchResult below.
export async function generateSingleEliminationRound1(categoryId) {
  const { rows, byes } = await planMatchListForCategory(categoryId);
  if (rows.length === 0) throw new Error('Not enough teams to generate matches.');
  const { data, error } = await supabase.from('matches').insert(uniformMatchRows(rows)).select();
  if (error) throw error;
  // A bracket with more byes than real Round 1 matches has leftover byes
  // that pair with EACH OTHER (see interleaveRound1Slots in bracketTree.js)
  // — that Round 2 pairing is fully decided the instant the bracket is
  // drawn, with no match to finish first, so it needs this one explicit
  // advancement call right after insert rather than waiting on finishMatch/
  // recordScheduledMatchResult (which only fire once something is played).
  await Promise.all([...new Set(rows.map((r) => r.bracket_id))].map((bracketId) => advanceSingleEliminationBracket(bracketId)));
  return {
    matches: data,
    byes: byes.map(({ bracket, team, seed }) => ({ letter: bracket.letter, seed, name: team.player2_name ? `${team.player1_name} & ${team.player2_name}` : team.player1_name })),
  };
}

// Flips an existing scheduled match to a running live match (no new row) —
// so it immediately shows up in the Brackets page's live-match cards and
// keeps working with the existing pause/resume/finish flow unchanged.
export async function startScheduledMatch(matchId, { court, umpire_name }, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_start_match', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
    p_court: court ?? null,
    p_umpire_name: umpire_name ?? null,
  });
  if (error) throw error;
  return unwrapSyncResult(data);
}

// Starts a match and hands it to an umpire's phone (see send_match_to_umpire
// in schema.sql). Online only: the phone needs the server to see it anyway.
export async function sendMatchToUmpire(matchId, { court, umpire_id }) {
  const { operationId, clientTs, deviceId } = newOperation();
  const { data, error } = await supabase.rpc('send_match_to_umpire', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
    p_court: court ?? null,
    p_umpire_id: umpire_id,
  });
  if (error) throw error;
  return unwrapSyncResult(data);
}

// "Log score directly" equivalent for a pre-scheduled match row — also
// reused by the Match List "edit score" pencil to correct an already-
// completed match, so unlike start/pause/resume/cancel this can't rely on a
// simple status guard; see sync_log_score in schema.sql for the newer-wins
// conflict handling that covers that case instead.
export async function recordScheduledMatchResult(matchId, { score_a, score_b, winner_team_id, umpire_name, result_type }, opts) {
  const { operationId, clientTs, deviceId } = newOperation(opts);
  const { data, error } = await supabase.rpc('sync_log_score', {
    p_operation_id: operationId,
    p_device_id: deviceId,
    p_match_id: matchId,
    p_client_ts: clientTs,
    p_score_a: score_a,
    p_score_b: score_b,
    p_winner_team_id: winner_team_id,
    p_umpire_name: umpire_name ?? null,
    p_result_type: result_type ?? 'played',
  });
  if (error) throw error;
  const match = unwrapSyncResult(data);
  await advanceSingleEliminationBracket(match?.bracket_id);
  return match;
}

// Just enough of every match in the event to notice that another organizer
// changed something — see useOrganizerLiveSync. A full reload is many queries,
// so this one cheap read decides whether that's needed at all.
export async function listMatchChangeRows(categoryIds) {
  if (categoryIds.length === 0) return [];
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('matches')
      .select('id, status, score_a, score_b, court, winner_team_id, result_type, running_since, umpire_name, finished_at, finished_by, umpire_stage, live_score, bracket_id, bracket:bracket_id!inner(category_id)')
      .in('bracket.category_id', categoryIds)
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return rows;
}

// Takes a player out of the tournament — see withdraw_team in schema.sql.
// Goes straight to the server rather than through the offline queue: it
// closes many matches at once, and which ones depends on the server's state.
export async function withdrawTeam(teamId) {
  const { data, error } = await supabase.rpc('withdraw_team', { p_team_id: teamId });
  if (error) throw error;
  await Promise.all([...new Set(data.bracket_ids)].map((bracketId) => advanceSingleEliminationBracket(bracketId)));
  return data.closed;
}

export async function reinstateTeam(teamId) {
  const { data, error } = await supabase.rpc('reinstate_team', { p_team_id: teamId });
  if (error) throw error;
  return data.reopened;
}
