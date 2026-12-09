// Shared pool-play standings ranker (organizer Brackets page, public Preview
// screen, playoff qualification).
//
// Teams are always ranked by matches won first. Teams level on wins are then
// separated by the category's tie-breakers, in the order the organizer chose
// (categories.tie_breakers; null = DEFAULT_TIE_BREAKERS, which is exactly the
// order used before tie-breakers were configurable: fewest losses, point
// differential, points scored — so existing events rank the same).
//
// Each tie-breaker is applied to the teams still tied at that point, and
// the head-to-head ones are worked out among just those teams: with three
// teams level, "head-to-head" is each team's wins in the matches the three
// played against each other. Whatever is still level after the last
// tie-breaker stays tied (tiedWithNext) and has to be settled by hand.

export const TIE_BREAKERS = {
  losses: { label: 'Fewest matches lost', hint: 'Only differs while some teams have played fewer matches.' },
  head_to_head: { label: 'Head-to-head record', hint: 'Matches won against the other tied teams.' },
  point_diff: { label: 'Point differential (all games)', hint: 'Points scored minus points allowed, every round-robin game.' },
  h2h_point_diff: { label: 'Head-to-head point differential', hint: 'Point differential in games between the tied teams only.' },
  next_best_point_diff: {
    label: 'Point differential vs the next-best team',
    hint: 'Against the team(s) with the next-highest number of wins (e.g. tied for 2nd → games against 1st).',
  },
  points_for: { label: 'Most points scored', hint: 'Total points scored across the round robin.' },
  points_against: { label: 'Fewest points allowed', hint: 'Total points the opponents scored.' },
};

export const DEFAULT_TIE_BREAKERS = ['losses', 'point_diff', 'points_for'];
// USA Pickleball Tournament Rulebook 15.B.4.b–f.
export const USA_TIE_BREAKERS = ['head_to_head', 'point_diff', 'h2h_point_diff', 'next_best_point_diff', 'points_for'];

export const TIE_BREAKER_PRESETS = [
  { key: 'default', label: 'Standard', order: DEFAULT_TIE_BREAKERS },
  { key: 'usa', label: 'USA Pickleball (15.B.4)', order: USA_TIE_BREAKERS },
];

// Keeps only known keys, each once; null/empty means the default order.
export function cleanTieBreakers(order) {
  if (!Array.isArray(order)) return DEFAULT_TIE_BREAKERS;
  const seen = new Set();
  const out = order.filter((k) => Object.hasOwn(TIE_BREAKERS, k) && !seen.has(k) && seen.add(k));
  return out.length ? out : DEFAULT_TIE_BREAKERS;
}

export function presetFor(order) {
  const clean = cleanTieBreakers(order);
  const hit = TIE_BREAKER_PRESETS.find((p) => p.order.join() === clean.join());
  return hit ? hit.key : 'custom';
}

// Results of the completed matches between teams of this pool, as
// [{ a, b, sa, sb, winner }]. Matches without both scores still count
// towards the head-to-head record (forfeits), with no points.
function results(matches, ids) {
  return (matches || [])
    .filter((m) => m.status === 'completed' && ids.has(m.team_a_id) && ids.has(m.team_b_id))
    .map((m) => ({ a: m.team_a_id, b: m.team_b_id, sa: m.score_a ?? 0, sb: m.score_b ?? 0, winner: m.winner_team_id }));
}

function against(res, teamId, opponents) {
  let won = 0;
  let diff = 0;
  for (const r of res) {
    if (r.a === teamId && opponents.has(r.b)) {
      diff += r.sa - r.sb;
      if (r.winner === teamId) won += 1;
    } else if (r.b === teamId && opponents.has(r.a)) {
      diff += r.sb - r.sa;
      if (r.winner === teamId) won += 1;
    }
  }
  return { won, diff };
}

// Higher is better for every value.
function valueOf(key, team, group, ctx) {
  switch (key) {
    case 'losses':
      return -(team.losses ?? 0);
    case 'point_diff':
      return (team.points_for ?? 0) - (team.points_against ?? 0);
    case 'points_for':
      return team.points_for ?? 0;
    case 'points_against':
      return -(team.points_against ?? 0);
    case 'head_to_head':
    case 'h2h_point_diff': {
      const others = new Set(group.filter((t) => t.id !== team.id).map((t) => t.id));
      const r = against(ctx.res, team.id, others);
      return key === 'head_to_head' ? r.won : r.diff;
    }
    case 'next_best_point_diff': {
      const ref = nextBestTeams(group, ctx.teams);
      return against(ctx.res, team.id, ref).diff;
    }
    default:
      return 0;
  }
}

// The teams with the next-highest number of wins above a tied group (or,
// for a tie at the top, the next-highest below it).
function nextBestTeams(group, teams) {
  const ids = new Set(group.map((t) => t.id));
  const w = group[0].wins ?? 0;
  const others = teams.filter((t) => !ids.has(t.id));
  const above = others.filter((t) => (t.wins ?? 0) > w);
  const pool = above.length ? above : others.filter((t) => (t.wins ?? 0) < w);
  if (!pool.length) return new Set();
  const target = above.length ? Math.min(...pool.map((t) => t.wins ?? 0)) : Math.max(...pool.map((t) => t.wins ?? 0));
  return new Set(pool.filter((t) => (t.wins ?? 0) === target).map((t) => t.id));
}

// Splits `group` into ordered clusters of still-tied teams.
function resolve(group, order, step, ctx) {
  if (group.length < 2 || step >= order.length) return [group];
  const key = order[step];
  const scored = group.map((t) => ({ t, v: valueOf(key, t, group, ctx) }));
  scored.sort((x, y) => y.v - x.v); // stable: keeps the incoming order on equal values
  const clusters = [];
  for (const s of scored) {
    const last = clusters[clusters.length - 1];
    if (last && last.v === s.v) last.teams.push(s.t);
    else clusters.push({ v: s.v, teams: [s.t] });
  }
  return clusters.flatMap((c) => resolve(c.teams, order, step + 1, ctx));
}

// teams: rows with id, wins, losses, points_for, points_against.
// opts.matches: the pool's matches (needed for the head-to-head and
//   next-best tie-breakers; without them those count as level).
// opts.order: the category's tie_breakers (null = default).
// Returns the teams in rank order with rank (1..n), diff, and tiedWithNext.
export function rankTeams(teams, opts = {}) {
  const order = cleanTieBreakers(opts.order);
  const ids = new Set(teams.map((t) => t.id));
  const ctx = { teams, res: results(opts.matches, ids) };
  const byWins = new Map();
  for (const t of teams) {
    const w = t.wins ?? 0;
    if (!byWins.has(w)) byWins.set(w, []);
    byWins.get(w).push(t);
  }
  const clusters = [...byWins.keys()].sort((a, b) => b - a).flatMap((w) => resolve(byWins.get(w), order, 0, ctx));
  const out = [];
  for (const c of clusters) {
    c.forEach((t, i) => out.push({ ...t, diff: (t.points_for ?? 0) - (t.points_against ?? 0), tiedWithNext: i < c.length - 1 }));
  }
  return out.map((t, i) => ({ ...t, rank: i + 1 }));
}

// Standings as displayed: active teams ranked by rankTeams, then withdrawn
// teams last with no rank, since they can't advance — so nobody reads a
// withdrawn team's place as one a playoff seed would come from.
export function rankWithWithdrawn(teams, opts = {}) {
  const active = rankTeams(
    teams.filter((t) => !t.withdrawn_at),
    opts
  );
  const withdrawn = rankTeams(teams.filter((t) => t.withdrawn_at)).map((t) => ({ ...t, rank: null, tiedWithNext: false }));
  return [...active, ...withdrawn];
}

// True when the team at `rank` and the team right after it are still tied
// after every tie-breaker — used to refuse advancing a playoff cutoff that
// hasn't actually been decided, rather than picking one by insertion order.
export function isTiedAtCut(rankedTeams, rank) {
  const a = rankedTeams.find((t) => t.rank === rank);
  const b = rankedTeams.find((t) => t.rank === rank + 1);
  if (!a || !b) return false;
  return Boolean(a.tiedWithNext);
}
