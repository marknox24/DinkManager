// The forfeit score. Mirrored by forfeit_points() in schema.sql, which is
// what the server actually stores — this copy only drives optimistic UI and
// the walkover rows the client inserts when a knockout round is built.
export const FORFEIT_POINTS = 11;

export function isDoubleForfeit(match) {
  return match.result_type === 'double_forfeit';
}

// A finished match that can feed the next stage: it has a winner, or it was
// double-forfeited and deliberately has none. A completed row with neither
// (its winner team was deleted) stays undecided.
export function matchIsDecided(match) {
  return match.status === 'completed' && (Boolean(match.winner_team_id) || isDoubleForfeit(match));
}

// True when a later knockout match was built from this one's result, so
// changing it wouldn't change who has already moved on. Goes by the teams
// rather than the round number alone: the Final and the 3rd-place match sit
// in different rounds but neither feeds the other.
export function hasDependentMatch(match, matches) {
  const sides = [match.team_a_id, match.team_b_id];
  return matches.some(
    (o) => o.bracket_id === match.bracket_id && (o.round_number || 0) > (match.round_number || 0) && (sides.includes(o.team_a_id) || sides.includes(o.team_b_id))
  );
}

// Why a completed match's result can't be cleared, or null if it can. The
// same refusals as sync_clear_result in schema.sql, so the Clear result
// button explains itself instead of failing. `knockout` is a playoff stage or
// a Single Elimination category, where later rounds are drawn from results.
export function clearBlockedReason(match, matches, knockout) {
  if (match.auto_forfeit_team_id) return 'This forfeit came from a withdrawal. Reinstate the player on the Brackets page to undo it.';
  if (knockout && hasDependentMatch(match, matches)) return 'A later round was already drawn from this result.';
  if (!knockout && matches.some((o) => o.playoff_stage)) return 'Playoffs were already drawn from these pool results.';
  return null;
}

// The score/winner columns for a forfeit won by `winnerTeamId`, or a double
// forfeit when `winnerTeamId` is null.
export function forfeitResult(teamAId, winnerTeamId) {
  if (!winnerTeamId) return { result_type: 'double_forfeit', score_a: 0, score_b: 0, winner_team_id: null };
  const aWon = winnerTeamId === teamAId;
  return {
    result_type: 'forfeit',
    score_a: aWon ? FORFEIT_POINTS : 0,
    score_b: aWon ? 0 : FORFEIT_POINTS,
    winner_team_id: winnerTeamId,
  };
}

// A bulk insert sends one column list for every row, so a key missing from
// one row goes in as NULL — not the column default. A walkover (result_type,
// scores, winner) inserted next to a normal match would put NULL into the
// NOT NULL result_type and fail the whole batch. This gives every row the
// same keys, filling the gaps with what the database would have used.
const ROW_DEFAULTS = { result_type: 'played', status: 'scheduled' };
export function uniformMatchRows(rows) {
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  return rows.map((r) => {
    const out = { ...r };
    for (const k of keys) if (!(k in out)) out[k] = k in ROW_DEFAULTS ? ROW_DEFAULTS[k] : null;
    return out;
  });
}

// The row fields for a knockout fixture. matches.team_a_id/team_b_id are NOT
// NULL and the bracket tree expects a row per position after Round 1, so a
// side with nobody left to send (deadA/deadB: the prior match was double-
// forfeited) still gets a team — one of the two who forfeited — and the
// fixture is closed on the spot rather than waiting for a no-show. A
// withdrawn team is treated the same way, which also covers a team whose
// next match didn't exist yet when they withdrew (a bye recipient, or a
// later stage that hadn't been generated).
export function resolveFixture({ teamA, teamB, deadA = false, deadB = false, withdrawnIds = new Set() }) {
  const aOut = deadA || withdrawnIds.has(teamA);
  const bOut = deadB || withdrawnIds.has(teamB);
  const sides = { team_a_id: teamA, team_b_id: teamB };
  if (!aOut && !bOut) return { ...sides, status: 'scheduled' };
  const winner = aOut && bOut ? null : aOut ? teamB : teamA;
  const withdrawn = withdrawnIds.has(teamA) ? teamA : withdrawnIds.has(teamB) ? teamB : null;
  return {
    ...sides,
    status: 'completed',
    ...forfeitResult(teamA, winner),
    // Lets reinstate_team undo this one too.
    ...(withdrawn ? { auto_forfeit_team_id: withdrawn } : {}),
  };
}
