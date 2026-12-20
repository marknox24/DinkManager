// Pure playoff-ladder derivation — no I/O, no Supabase. Moved out of
// data/playoffApi.js (which re-exports all of this for backward
// compatibility) so utils/bracketTree.js and utils/timetable.js can import
// it without pulling in the Supabase client, which breaks under the plain
// `node --test` runner (import.meta.env doesn't exist there).

import { doubleEliminationLabel } from './doubleElimination.js';

// Knockout levels in play order — every stage after the first is fully
// determined by pool count + advance-per-pool. The check constraint on
// matches.playoff_stage (schema.sql) lists these same keys.
export const PLAYOFF_STAGES = {
  round_of_32: { label: 'Round of 32', short: 'R32' },
  round_of_16: { label: 'Round of 16', short: 'R16' },
  quarterfinal: { label: 'Quarterfinals', short: 'QF' },
  semifinal: { label: 'Semifinals', short: 'SF' },
  third_place: { label: 'Fight for 3rd', short: '3RD' },
  final: { label: 'Championship', short: 'F' },
};

// The knockout stage with this many matches, largest first. 16 matches (32
// teams advancing) is the top: a bigger bracket couldn't fit a Preview Screen,
// which has no way to scroll.
const STAGE_BY_MATCH_COUNT = { 16: 'round_of_32', 8: 'round_of_16', 4: 'quarterfinal', 2: 'semifinal' };

// A stage's match_code for its match at 1-based `position`. A short code that
// ends in a number takes a separator: R16-3, never "R163".
export function stageMatchCode(kind, position) {
  if (kind === 'third_place') return '3RD';
  if (kind === 'final') return 'F';
  const { short } = PLAYOFF_STAGES[kind];
  return `${short}${/\d$/.test(short) ? '-' : ''}${position}`;
}

// Which stage feeds `kind`, given the specific ladder in play — not a fixed
// chain, since a small enough plan skips levels (one pool pair advancing 1
// each goes straight to a 2-team Final, fed directly by pools). The 3rd-place
// match is fed by the same stage as the Final. Null means pools feed it.
export function priorStageOf(kind, ladderKinds) {
  const order = Object.keys(PLAYOFF_STAGES).filter((k) => k !== 'third_place');
  const position = order.indexOf(kind === 'third_place' ? 'final' : kind);
  return order.slice(0, position).reverse().find((k) => ladderKinds.has(k)) ?? null;
}

// The human-readable "level" a match belongs to — a playoff stage name, or
// the pool round-robin round number when it isn't a playoff match. Shared by
// the Match List round headers, the Start/Log-score modals, and the public
// Preview Screen so the same match is always described the same way.
// A Double Elimination match names its side instead ("Losers Round 2").
export function matchLevelLabel(match) {
  if (match.playoff_stage) return PLAYOFF_STAGES[match.playoff_stage].label;
  return doubleEliminationLabel(match) ?? `Round ${match.round_number || 1}`;
}

// How many knockout levels a { poolPairs, advancePerPool, thirdPlace } plan
// produces, and how many matches each level has. Round of 32 is the largest
// first-round stage this ladder supports (see STAGE_BY_MATCH_COUNT), and a
// team count that can't halve down to a Final comes back invalid too, each
// with a concrete message rather than silently producing an unsupported stage.
export function deriveLadder({ poolCount, poolPairs, advancePerPool, thirdPlace, preset = null }) {
  if (preset === PPL_PRESET) return pplLadder(poolCount, thirdPlace);
  // A single, self-contained pool seeds its own top-N into the bracket —
  // no crossover partner needed. Capped at top-4/semifinal (not extended to
  // an 8-team quarterfinal bracket) to match the same "out of scope for v1"
  // ceiling the multi-pool path below already applies.
  if (poolCount === 1) {
    if (advancePerPool < 2) {
      return { valid: false, error: 'Advance at least 2 players from the pool to form a knockout bracket.', levels: [] };
    }
    const firstRoundMatches = advancePerPool / 2;
    const isPowerOfTwo = Number.isInteger(firstRoundMatches) && firstRoundMatches > 0 && (firstRoundMatches & (firstRoundMatches - 1)) === 0;
    if (!isPowerOfTwo || firstRoundMatches > 2) {
      return { valid: false, error: `Top ${advancePerPool} advancing from one pool doesn't fit a knockout bracket. Use 2 or 4.`, levels: [] };
    }
    if (firstRoundMatches === 1) {
      return { valid: true, error: null, levels: [{ kind: 'final', label: PLAYOFF_STAGES.final.label, matchCount: 1 }] };
    }
    const levels = [{ kind: 'semifinal', label: PLAYOFF_STAGES.semifinal.label, matchCount: 2 }];
    if (thirdPlace) levels.push({ kind: 'third_place', label: PLAYOFF_STAGES.third_place.label, matchCount: 1 });
    levels.push({ kind: 'final', label: PLAYOFF_STAGES.final.label, matchCount: 1 });
    return { valid: true, error: null, levels };
  }

  const pairs = poolPairs || [];
  if (pairs.length === 0) {
    return { valid: false, error: 'Choose at least one pool pair to cross over into the knockout stage.', levels: [] };
  }
  const letters = pairs.flat();
  if (new Set(letters).size !== letters.length) {
    return { valid: false, error: 'Each pool can only appear in one crossover pair.', levels: [] };
  }

  const firstRoundMatches = pairs.length * advancePerPool;
  const isPowerOfTwo = firstRoundMatches > 0 && (firstRoundMatches & (firstRoundMatches - 1)) === 0;
  if (!isPowerOfTwo || firstRoundMatches > 16) {
    const teamCount = firstRoundMatches * 2;
    return {
      valid: false,
      error: `${pairs.length} pool pair${pairs.length === 1 ? '' : 's'} × top ${advancePerPool} = ${teamCount} team${teamCount === 1 ? '' : 's'} advancing. A knockout bracket needs exactly 2, 4, 8, 16 or 32 teams.`,
      levels: [],
    };
  }

  const levels = [];
  // A single pool-pair (2 teams advancing) skips straight to the final —
  // the loop adds no earlier stage for it.
  for (let matchCount = firstRoundMatches; matchCount > 1; matchCount /= 2) {
    const kind = STAGE_BY_MATCH_COUNT[matchCount];
    levels.push({ kind, label: PLAYOFF_STAGES[kind].label, matchCount });
  }
  if (firstRoundMatches === 1) {
    levels.push({ kind: 'final', label: PLAYOFF_STAGES.final.label, matchCount: 1 });
    return { valid: true, error: null, levels };
  }
  if (thirdPlace) {
    levels.push({ kind: 'third_place', label: PLAYOFF_STAGES.third_place.label, matchCount: 1 });
  }
  levels.push({ kind: 'final', label: PLAYOFF_STAGES.final.label, matchCount: 1 });
  return { valid: true, error: null, levels };
}

// deriveLadder for a saved plan. A `categories` row and readPlan()'s result
// both carry the plan under snake_case column names, which deriveLadder
// doesn't read — handed one directly it sees no pool count or pairs and
// reports every plan invalid. This is the one place those names are mapped;
// call deriveLadder itself only with an editor's own unsaved state.
export function deriveLadderFromPlan(plan) {
  return deriveLadder({
    poolCount: plan.playoff_pool_count,
    poolPairs: plan.playoff_pool_pairs,
    advancePerPool: plan.playoff_advance_per_pool,
    thirdPlace: plan.playoff_third_place,
    ...(plan.playoff_preset ? { preset: plan.playoff_preset } : {}),
  });
}

// ---------------------------------------------------------------------------
// "PPL 3 BRACKETS RR" PRESET
// ---------------------------------------------------------------------------
// A fixed layout rather than pool pairs. 3 groups: the top 2 of each are
// seeded 1-6 across groups; seeds 3-6 play the quarterfinals while seeds 1
// and 2 wait in the semifinals. 6 groups: the top 2 of each plus the best
// four 3rd-place teams play a Round of 16. The fixtures themselves live in
// utils/pplPreset.js; this is only the ladder shape every screen derives.
export const PPL_PRESET = 'ppl_rr';
export const PPL_LABEL = 'PPL 3 brackets RR';
export const PPL_POOL_COUNTS = [3, 6];

export function isPplPlan(plan) {
  return plan?.playoff_preset === PPL_PRESET;
}

export function pplLadder(poolCount, thirdPlace) {
  const level = (kind, matchCount) => ({ kind, label: PLAYOFF_STAGES[kind].label, matchCount });
  let levels;
  if (poolCount === 3) levels = [level('quarterfinal', 2), level('semifinal', 2)];
  else if (poolCount === 6) levels = [level('round_of_16', 8), level('quarterfinal', 4), level('semifinal', 2)];
  else return { valid: false, error: `${PPL_LABEL} needs 3 or 6 groups.`, levels: [] };
  if (thirdPlace) levels.push(level('third_place', 1));
  levels.push(level('final', 1));
  return { valid: true, error: null, levels };
}

// The `ladder` buildTimetable and buildBracketTreesForCategory expect on a
// category: null unless it really runs playoffs. Playoffs only exist for
// the Round Robin family (the rule CategoryEditor uses to offer them) — a
// category switched to another format before the editor began clearing these
// fields can still carry a stale playoff_enabled, and must not project a
// knockout stage it will never play.
export function categoryLadder(category) {
  if (!category.playoff_enabled || !/round robin/i.test(category.format || '')) return null;
  return deriveLadderFromPlan(category);
}

// Pool letters that don't appear in any crossover pair. deriveLadder only
// checks that paired letters aren't duplicated — it has no notion of "every
// pool that exists," so an odd pool count (or a plan that predates a
// different draw) can leave one pool completely unpaired while still
// reporting a "valid" ladder, silently excluding that pool's teams from the
// knockout stage with no warning. Callers that know the full set of pool
// letters (the editor's own poolCount, or the actually-drawn pool letters at
// generation time) should check this before allowing save/generate.
export function unpairedPools(poolLetters, poolPairs) {
  const paired = new Set((poolPairs || []).flat());
  return (poolLetters || []).filter((l) => !paired.has(l));
}

// The actual first-round fixture list, e.g. [{a:{letter:'A',rank:1},
// b:{letter:'C',rank:2}}, {a:{letter:'B',rank:1}, b:{letter:'D',rank:2}}, ...].
// Seed order matters: rank is the OUTER loop and pool-pairs the inner loop,
// so the two fixtures born from one pool-pair land in opposite bracket
// halves — otherwise two teams from the same pool could meet again in the
// very next round. Mirrors how generateRoundRobinMatchList interleaves
// rounds across brackets.
export function expandFirstStageSlots(poolPairs, advancePerPool) {
  const slots = [];
  for (let rank = 1; rank <= advancePerPool; rank++) {
    for (const [x, y] of poolPairs || []) {
      slots.push({ a: { letter: x, rank }, b: { letter: y, rank: advancePerPool + 1 - rank } });
    }
  }
  return slots;
}

// Standard single-elimination seeding within one unpaired pool: 1v4 and 2v3
// for top-4 (so the top 2 seeds can only meet in the final, not the
// semifinal), or 1v2 for top-2. The single-pool counterpart to
// expandFirstStageSlots, which only knows how to pair two distinct pools.
export function expandSinglePoolSlots(letter, advancePerPool) {
  const slots = [];
  for (let i = 0; i < advancePerPool / 2; i++) {
    slots.push({ a: { letter, rank: i + 1 }, b: { letter, rank: advancePerPool - i } });
  }
  return slots;
}

// ---------------------------------------------------------------------------
// POINTS-SYSTEM SEMIFINAL SEEDING
// ---------------------------------------------------------------------------
// An alternative way to match the semifinals, for any ladder that has them.
// Who qualifies is unchanged (each pool's top N by the normal standings, and
// the earlier knockout rounds played as drawn); only the semifinal matchups
// differ. The four semifinalists (the qualifiers when the semifinals open the
// knockout, otherwise the winners of the round before) are reseeded 1-4 by
// point differential from round robin, ignoring wins and losses, and paired
// by the organizer's chosen pattern. Ties are settled by the organizer (a
// coin toss), never by the app.

// Pairing pattern key -> the two semifinals, as seed numbers. SF1 is listed
// first, so the Final is SF1's winner vs SF2's.
export const SEMIFINAL_PAIRINGS = {
  '1v4': { label: '1 vs 4 · 2 vs 3', matches: [[1, 4], [2, 3]] },
  '1v2': { label: '1 vs 2 · 3 vs 4', matches: [[1, 2], [3, 4]] },
  '1v3': { label: '1 vs 3 · 2 vs 4', matches: [[1, 3], [2, 4]] },
};

export const POINTS_METRICS = {
  total: { label: 'Total point differential', short: 'point diff' },
  average: { label: 'Average point differential per game', short: 'avg point diff' },
};

// The setting only has meaning when the ladder has a semifinal round at all
// (a plain final-only ladder has nothing to seed). It applies whether the
// knockout opens with the semifinals (the four qualifiers are seeded) or
// with the quarterfinals or earlier (the four teams that reach the semifinals
// are seeded once the previous round is played).
export function hasSemifinal(ladder) {
  return Boolean(ladder?.valid) && ladder.levels.some((l) => l.kind === 'semifinal');
}

// True when the semifinals are the knockout's first round, so seeding picks
// the four qualifiers straight from the pools.
export function semifinalOpensKnockout(ladder) {
  return Boolean(ladder?.valid) && ladder.levels[0]?.kind === 'semifinal';
}

export function usesPointsSeeding(category, ladder) {
  // The PPL preset's semifinals are fixed by its layout.
  return !isPplPlan(category) && category.playoff_semifinal_seeding === 'points' && hasSemifinal(ladder);
}

export function semifinalPairing(category) {
  return SEMIFINAL_PAIRINGS[category.playoff_semifinal_pairing] || SEMIFINAL_PAIRINGS['1v4'];
}

// The non-points way of matching the semifinals, named for how this ladder
// actually does it (so a quarterfinals-first category doesn't say "crossover").
export function crossoverOption(poolCount, opensKnockout) {
  if (!opensKnockout) return { title: 'Bracket order', hint: 'Winners meet as drawn' };
  if (poolCount === 1) return { title: 'Standings', hint: 'Seeded by pool standings' };
  return { title: 'Crossover', hint: 'Pools play each other' };
}

// One line describing how a category's semifinals are set up, for showing
// where they get generated.
export function semifinalSetupSummary(category, ladder) {
  if (!hasSemifinal(ladder)) return '';
  if (isPplPlan(category)) return category.playoff_pool_count === 3 ? 'Seed 1 v QF2 winner · Seed 2 v QF1 winner' : 'Bracket order';
  if (usesPointsSeeding(category, ladder)) {
    const metric = POINTS_METRICS[category.playoff_points_metric] || POINTS_METRICS.total;
    return `Points system · ${semifinalPairing(category).label} · ${metric.short}`;
  }
  return crossoverOption(category.playoff_pool_count, semifinalOpensKnockout(ladder)).title;
}

// A team's seeding value as an exact fraction, so "average per game" ties
// are found exactly rather than through rounded floats. Games played is
// wins + losses (pickleball has no draws); a team yet to play counts as 1 so
// its value is simply 0.
function pointsFraction(team, metric) {
  const diff = (team.points_for || 0) - (team.points_against || 0);
  const games = metric === 'average' ? Math.max(1, (team.wins || 0) + (team.losses || 0)) : 1;
  return { diff, games };
}

function comparePoints(a, b, metric) {
  const x = pointsFraction(a, metric);
  const y = pointsFraction(b, metric);
  return y.diff * x.games - x.diff * y.games; // > 0 when b is higher
}

// A semifinalist marked `dead` lost a double forfeit in the round before: it
// is only carried along so its opponent gets a walkover. It goes after every
// team still playing (so the walkover goes to the top seed, as a bye would),
// whatever its round-robin record, and is never "tied" with anyone.
function compareSeeds(a, b, metric) {
  if (a.dead || b.dead) return (a.dead ? 1 : 0) - (b.dead ? 1 : 0);
  return comparePoints(a, b, metric);
}

// The number shown next to a seed: "+12", or "+2.40" per game.
export function formatPointsValue(team, metric) {
  const { diff, games } = pointsFraction(team, metric);
  const value = metric === 'average' ? diff / games : diff;
  const text = metric === 'average' ? Math.abs(value).toFixed(2) : String(Math.abs(value));
  return `${value < 0 ? '−' : '+'}${text}`;
}

// Qualifiers best-first with their tie groups: [{ team, group }], where
// teams sharing a `group` number are level on the metric and need the
// organizer to order them. Within a tie, the incoming order is kept, so
// passing the teams in an organizer's chosen order keeps that order.
export function rankByPoints(teams, metric) {
  const sorted = teams.map((team, i) => ({ team, i })).sort((a, b) => compareSeeds(a.team, b.team, metric) || a.i - b.i);
  let group = 0;
  return sorted.map(({ team }, i) => {
    if (i > 0 && (team.dead || compareSeeds(sorted[i - 1].team, team, metric) !== 0)) group += 1;
    return { team, group };
  });
}

export function hasPointsTie(ranked) {
  return ranked.some((r, i) => i > 0 && ranked[i - 1].group === r.group);
}

// Turns an organizer's seed order (team ids, best first) into the final
// seeding. The order may only rearrange teams within a tie: anything else
// would let a lower differential outrank a higher one. Without an order, a
// tie is refused rather than broken silently.
export function applySeedOrder(teams, metric, seedOrder, stageLabel = 'Semifinals') {
  const ranked = rankByPoints(teams, metric);
  const isSemi = stageLabel === 'Semifinals';
  if (!seedOrder) {
    if (hasPointsTie(ranked)) {
      throw new Error(`Two or more ${isSemi ? 'semifinalists' : 'qualifiers'} are tied on point differential. Settle the tie before generating the ${stageLabel}.`);
    }
    return ranked.map((r) => r.team);
  }
  const byId = new Map(teams.map((t) => [t.id, t]));
  const what = isSemi ? 'semifinal' : `${stageLabel}`;
  if (seedOrder.length !== teams.length || new Set(seedOrder).size !== teams.length || !seedOrder.every((id) => byId.has(id))) {
    throw new Error(`The ${what} seeding no longer matches the qualified teams. Check the refreshed list and try again.`);
  }
  const ordered = seedOrder.map((id) => byId.get(id));
  for (let i = 1; i < ordered.length; i++) {
    if (compareSeeds(ordered[i - 1], ordered[i], metric) > 0) {
      throw new Error(`The ${what} seeding no longer matches the standings. Check the refreshed order and try again.`);
    }
  }
  return ordered;
}

// The two semifinals as [higher seed, lower seed] team pairs, from the
// semifinalists, the organizer's seed order and the plan's pairing pattern.
export function seedSemifinals(teams, plan, seedOrder) {
  const seeds = applySeedOrder(teams, plan.playoff_points_metric, seedOrder);
  return semifinalPairing(plan).matches.map(([a, b]) => [seeds[a - 1], seeds[b - 1]]);
}

// ---------------------------------------------------------------------------
// SEMIFINAL CROSSOVER
// ---------------------------------------------------------------------------
// With "Bracket order" chosen, the organizer may pick which teams reaching
// the semifinals meet, the way they pick pool pairs. Only for a ladder whose
// semifinals follow an earlier round (when the semifinals open the knockout,
// the pool crossover already decides them). An entrant is the winner of an
// earlier match ('QF2') or, with PPL 3 brackets RR, a seed waiting with a bye
// ('S1'). Saved as [[a, b], [c, d]] in categories.playoff_semifinal_pairs:
// SF1 is a v b, SF2 is c v d. Null or stale means the default.

// The four semifinal entrants in default order, or null when the setting
// doesn't apply.
export function semifinalEntrants(plan, ladder) {
  if (!hasSemifinal(ladder) || semifinalOpensKnockout(ladder)) return null;
  if (isPplPlan(plan) && plan.playoff_pool_count === 3) return ['S1', 'QF2', 'S2', 'QF1'];
  const prior = priorStageOf('semifinal', new Set(ladder.levels.map((l) => l.kind)));
  return [1, 2, 3, 4].map((n) => stageMatchCode(prior, n));
}

export function defaultSemifinalPairs(entrants) {
  return entrants ? [entrants.slice(0, 2), entrants.slice(2, 4)] : null;
}

export function isValidSemifinalPairs(pairs, entrants) {
  if (!entrants || !Array.isArray(pairs) || pairs.length !== 2 || !pairs.every((p) => Array.isArray(p) && p.length === 2)) return false;
  const flat = pairs.flat();
  return new Set(flat).size === 4 && flat.every((e) => entrants.includes(e));
}

// The semifinal pairs in force: the saved ones when they still fit this
// ladder, otherwise bracket order.
export function semifinalPairs(plan, ladder) {
  const entrants = semifinalEntrants(plan, ladder);
  if (!entrants) return null;
  return isValidSemifinalPairs(plan.playoff_semifinal_pairs, entrants) ? plan.playoff_semifinal_pairs : defaultSemifinalPairs(entrants);
}

export function isDefaultSemifinalPairs(pairs, entrants) {
  const d = defaultSemifinalPairs(entrants);
  return Boolean(d) && JSON.stringify(pairs) === JSON.stringify(d);
}

// "Seed 1" or "Winner of QF2".
export function semifinalEntrantLabel(entrant) {
  return entrant.startsWith('S') && !entrant.startsWith('SF') ? `Seed ${entrant.slice(1)}` : `Winner of ${entrant}`;
}

// Where an entrant's team comes from, in the shape generation reads.
export function semifinalEntrantSource(entrant) {
  return entrant.startsWith('S') && !entrant.startsWith('SF') ? { seed: entrant } : { winnerOf: entrant };
}

// The plan with the semifinal setup an organizer confirmed when generating
// ({ seeding, pairing, metric }) in place of the saved one. It applies to that
// one generation only and is never written back to the category.
export function withSemifinalSetup(plan, semifinal) {
  if (!semifinal) return plan;
  return {
    ...plan,
    playoff_semifinal_seeding: semifinal.seeding === 'points' ? 'points' : 'crossover',
    playoff_semifinal_pairing: Object.hasOwn(SEMIFINAL_PAIRINGS, semifinal.pairing) ? semifinal.pairing : '1v4',
    playoff_points_metric: semifinal.metric === 'average' ? 'average' : 'total',
    ...(semifinal.pairs ? { playoff_semifinal_pairs: semifinal.pairs } : {}),
  };
}

// ---------------------------------------------------------------------------
// FIRST KNOCKOUT ROUND MATCHMAKING
// ---------------------------------------------------------------------------
// When the knockout opens before the semifinals (Round of 32, Round of 16 or
// Quarterfinals), the organizer picks how that first round is matched when
// generating it, for that one generation only (nothing is saved):
//   'crossover' — the pool crossover set up for the category (as before);
//   'points'    — every qualifier seeded 1..N by round-robin point
//                 differential, 1 v N, 2 v N-1, ...; ties settled by the
//                 organizer (coin toss), never by the app;
//   'manual'    — the organizer chooses every matchup.
// Who qualifies never changes: each pool's top N by the normal standings.

export const FIRST_ROUND_MODES = {
  crossover: { title: 'Pool crossover', hint: 'As set up for the category' },
  points: { title: 'Points differential', hint: 'Top 1 vs last, 2 vs 2nd last…' },
  manual: { title: 'Manual', hint: 'You choose every matchup' },
};

// True when the first knockout round can use points or manual matchmaking:
// any pools-then-playoffs ladder that opens before the semifinals (a
// semifinals-first ladder has its own setup; PPL follows its layout).
export function hasFirstRoundMatchmaking(plan, ladder) {
  if (isPplPlan(plan) || !ladder?.valid) return false;
  return ['round_of_32', 'round_of_16', 'quarterfinal'].includes(ladder.levels[0]?.kind);
}

// Seed numbers in standard bracket order for `size` teams (a power of two),
// as match pairs: for 16, [1,16] [8,9] [4,13] [5,12] [2,15] [7,10] [3,14]
// [6,11]. The next round pairs winners of matches 1&2, 3&4, ..., so the top
// two seeds can only meet in the final, and seeds 1-4 only in the semifinals.
export function seededBracketPairs(size) {
  let order = [1];
  while (order.length < size) {
    const total = order.length * 2 + 1;
    order = order.flatMap((s) => [s, total - s]);
  }
  const pairs = [];
  for (let i = 0; i < order.length; i += 2) pairs.push([order[i], order[i + 1]]);
  return pairs;
}

// The organizer's manual matchups ([[idA, idB], ...]) if they use every
// qualifier exactly once in the right number of matches, else an error message.
export function manualPairsError(pairs, teamIds, matchCount) {
  if (!Array.isArray(pairs) || pairs.length !== matchCount || !pairs.every((p) => Array.isArray(p) && p.length === 2)) {
    return `Set all ${matchCount} matchups before generating.`;
  }
  const flat = pairs.flat();
  const known = new Set(teamIds);
  if (flat.some((id) => !known.has(id))) return 'The matchups no longer match the qualified teams. Check the refreshed list and try again.';
  if (new Set(flat).size !== flat.length || flat.length !== teamIds.length) return 'Every qualified team must play exactly once.';
  return null;
}

// Matchups whose two teams came out of the same pool (they've already met):
// [index, ...]. Shown as a warning, never blocked.
export function samePoolMatchups(pairs, teamById) {
  return pairs.flatMap(([a, b], i) => {
    const x = teamById.get(a);
    const y = teamById.get(b);
    return x && y && x.pool_letter && x.pool_letter === y.pool_letter ? [i] : [];
  });
}
