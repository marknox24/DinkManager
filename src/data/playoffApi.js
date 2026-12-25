import { supabase } from '../lib/supabaseClient';
import { isDoubleForfeit, matchIsDecided, resolveFixture } from '../utils/forfeit';
import { compareMatchCode } from '../utils/match';
import { arePoolsReady } from '../utils/scheduling';
import { rankTeams, isTiedAtCut, applyManualOrder } from '../utils/standings';
import { isTeamEvent } from '../utils/teamRoster';
import { collapseTieMatches } from '../utils/teamTies';
import { insertTieMatches } from './bracketsApi';
// The pure ladder-derivation logic lives in utils/playoffLadder.js (no
// Supabase import) so utils/bracketTree.js and anything else that only
// needs the pure math can import it without pulling this file's `supabase`
// import along for the ride — that breaks under the plain `node --test`
// runner, which has no `import.meta.env`. Re-exported here so every
// existing `from '../../data/playoffApi'` import (CategoryEditor.jsx,
// PlayoffStagesEditor.jsx, PlayoffCrossoverConfirmModal.jsx,
// MatchScheduleView.jsx) keeps working unchanged.
// (a plain `export { X } from 'Y'` re-export wouldn't bind these names
// locally, and this file's own functions below call them directly)
import {
  PLAYOFF_STAGES,
  matchLevelLabel,
  deriveLadder,
  deriveLadderFromPlan,
  priorStageOf,
  stageMatchCode,
  unpairedPools,
  expandFirstStageSlots,
  expandSinglePoolSlots,
  usesPointsSeeding,
  hasSemifinal,
  semifinalOpensKnockout,
  semifinalPairing,
  applySeedOrder,
  seedSemifinals,
  withSemifinalSetup,
  isPplPlan,
  semifinalEntrantSource,
  semifinalPairs,
  hasFirstRoundMatchmaking,
  seededBracketPairs,
  manualPairsError,
  rankByPoints,
} from '../utils/playoffLadder';
import { PPL_GROUP_LETTERS, pplFeeders, pplFirstStage, pplRanksNeeded, rankAcrossGroups, tieMatters, unevenGroups } from '../utils/pplPreset';
export { PLAYOFF_STAGES, matchLevelLabel, deriveLadder, deriveLadderFromPlan, unpairedPools, expandFirstStageSlots, expandSinglePoolSlots };

function ordinal(n) {
  if (n % 10 === 1 && n % 100 !== 11) return `${n}st`;
  if (n % 10 === 2 && n % 100 !== 12) return `${n}nd`;
  if (n % 10 === 3 && n % 100 !== 13) return `${n}rd`;
  return `${n}th`;
}

// ---------------------------------------------------------------------------
// PLAN PERSISTENCE
// ---------------------------------------------------------------------------

export function readPlan(category) {
  return {
    playoff_enabled: category.playoff_enabled,
    playoff_pool_count: category.playoff_pool_count,
    playoff_advance_per_pool: category.playoff_advance_per_pool,
    playoff_pool_pairs: category.playoff_pool_pairs || [],
    playoff_third_place: category.playoff_third_place,
    playoff_semifinal_seeding: category.playoff_semifinal_seeding || 'crossover',
    playoff_semifinal_pairing: category.playoff_semifinal_pairing || '1v4',
    playoff_points_metric: category.playoff_points_metric || 'total',
    // Only present once the column exists, so saving a plan never sends a
    // column an older database doesn't have.
    ...(category.playoff_preset !== undefined ? { playoff_preset: category.playoff_preset || null } : {}),
    ...(category.playoff_semifinal_pairs !== undefined ? { playoff_semifinal_pairs: category.playoff_semifinal_pairs || null } : {}),
  };
}

export async function savePlan(categoryId, plan) {
  const { data, error } = await supabase.from('categories').update(plan).eq('id', categoryId).select().single();
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// RUNTIME  (readiness + generation, once pools exist and are being played)
// ---------------------------------------------------------------------------

export async function getPlayoffBracket(categoryId) {
  const { data, error } = await supabase.from('brackets').select('*').eq('category_id', categoryId).eq('kind', 'playoff').maybeSingle();
  if (error) throw error;
  return data;
}

// Per-stage readiness for a category's derived ladder. Returns one row per
// ladder level, in play order.
export async function getPlayoffStatus(categoryId) {
  const { data: category, error: catErr } = await supabase.from('categories').select('*').eq('id', categoryId).single();
  if (catErr) throw catErr;
  const plan = readPlan(category);
  if (!plan.playoff_enabled) return [];

  const ladder = deriveLadderFromPlan(plan);
  if (!ladder.valid) return [];

  const [{ data: poolBrackets, error: poolErr }, poBracket] = await Promise.all([
    supabase.from('brackets').select('id, letter').eq('category_id', categoryId).eq('kind', 'pool'),
    getPlayoffBracket(categoryId),
  ]);
  if (poolErr) throw poolErr;

  let poMatches = [];
  if (poBracket) {
    const { data, error } = await supabase.from('matches').select('*').eq('bracket_id', poBracket.id);
    if (error) throw error;
    // Team Event: a stage is made of meetings (best of 3), not their matches.
    poMatches = collapseTieMatches(data);
  }

  const poolsReady = await arePoolsComplete(poolBrackets.map((b) => b.id));
  const ladderKinds = new Set(ladder.levels.map((l) => l.kind));

  return ladder.levels.map((level) => {
    const stageMatches = poMatches.filter((m) => m.playoff_stage === level.kind);
    const completedCount = stageMatches.filter((m) => m.status === 'completed').length;

    if (stageMatches.length > 0) {
      return {
        ...level,
        status: completedCount === stageMatches.length ? 'complete' : 'generated',
        matchCount: stageMatches.length,
        completedCount,
        blockedReason: null,
      };
    }

    const prior = priorStageOf(level.kind, ladderKinds);
    if (prior === null) {
      // First stage — gated on pool play, not a prior knockout stage.
      return {
        ...level,
        status: poolsReady.ok ? 'ready' : 'locked',
        completedCount: 0,
        blockedReason: poolsReady.ok ? null : poolsReady.reason,
      };
    }

    const priorMatches = poMatches.filter((m) => m.playoff_stage === prior);
    const priorLevel = ladder.levels.find((l) => l.kind === prior);
    const priorComplete = priorMatches.length === priorLevel?.matchCount && priorMatches.every(matchIsDecided);
    return {
      ...level,
      status: priorComplete ? 'ready' : 'locked',
      completedCount: 0,
      blockedReason: priorComplete ? null : `${PLAYOFF_STAGES[prior].label} isn't finished yet.`,
    };
  });
}

// Ranks a pool with its category's round-robin tie-breakers
// (categories.tie_breakers) and the pool's completed matches, which the
// head-to-head tie-breakers need — the same ranking the standings show,
// including an organizer's "Adjust standings" order (brackets.manual_order).
async function loadPoolRanker(poolBracketIds) {
  const ids = [...poolBracketIds];
  if (ids.length === 0) return (teams) => rankTeams(teams);
  const [{ data: matches, error: mErr }, { data: brackets, error: bErr }] = await Promise.all([
    supabase.from('matches').select('bracket_id, team_a_id, team_b_id, score_a, score_b, winner_team_id, status, tie_id, tie_slot, match_code, started_at').in('bracket_id', ids).eq('status', 'completed'),
    // select('*'): manual_order only exists once add_manual_standings.sql ran.
    supabase.from('brackets').select('*').in('id', ids),
  ]);
  if (mErr) throw mErr;
  if (bErr) throw bErr;
  let order = null;
  if (brackets?.[0]?.category_id) {
    const { data: cat, error: cErr } = await supabase.from('categories').select('*').eq('id', brackets[0].category_id).single();
    if (cErr) throw cErr;
    order = cat?.tie_breakers ?? null;
  }
  const bracketById = new Map((brackets || []).map((b) => [b.id, b]));
  return (teams, bracketId = null) =>
    applyManualOrder(rankTeams(teams, { matches: (matches || []).filter((m) => bracketId == null || m.bracket_id === bracketId), order }), bracketById.get(bracketId));
}

async function arePoolsComplete(poolBracketIds) {
  if (poolBracketIds.length === 0) return { ok: false, reason: 'No pools have been drawn yet.' };
  const [{ data: teams, error: teamErr }, { data: matches, error: matchErr }] = await Promise.all([
    supabase.from('teams').select('id, bracket_id, withdrawn_at').in('bracket_id', poolBracketIds),
    supabase.from('matches').select('id, bracket_id, team_a_id, team_b_id, status, tie_id, winner_team_id, score_a, score_b, match_code, started_at').in('bracket_id', poolBracketIds),
  ]);
  if (teamErr) throw teamErr;
  if (matchErr) throw matchErr;
  return arePoolsReady(poolBracketIds, teams, matches);
}

// Every pool's qualifiers for a points-seeded semifinal: each pool's top N
// by the normal standings, exactly as the crossover picks them. Only the
// seeding afterwards differs. Each team carries its pool letter for display.
async function loadPointsQualifiers(plan, poolBrackets, level) {
  if (poolBrackets.length !== plan.playoff_pool_count) {
    throw new Error(
      `This plan expects ${plan.playoff_pool_count} pool${plan.playoff_pool_count === 1 ? '' : 's'}, but ${poolBrackets.length} ${poolBrackets.length === 1 ? 'was' : 'were'} drawn — update the playoff plan to match.`
    );
  }
  const { data: poolRows, error } = await supabase
    .from('teams')
    .select('*')
    .in(
      'bracket_id',
      poolBrackets.map((b) => b.id)
    );
  if (error) throw error;
  const rank = await loadPoolRanker(poolBrackets.map((b) => b.id));
  const qualifiers = [];
  for (const b of poolBrackets) {
    const poolTeams = poolRows.filter((t) => t.bracket_id === b.id && !t.withdrawn_at);
    if (poolTeams.length < plan.playoff_advance_per_pool) {
      throw new Error(`Pool ${b.letter} only has ${poolTeams.length} team${poolTeams.length === 1 ? '' : 's'}, fewer than the ${plan.playoff_advance_per_pool} needed to advance.`);
    }
    const ranked = rank(poolTeams, b.id);
    for (let place = 1; place <= plan.playoff_advance_per_pool; place++) {
      if (isTiedAtCut(ranked, place)) {
        throw new Error(`Pool ${b.letter} has a tie for ${ordinal(place)} place — settle it with Adjust standings on the Brackets page before generating ${level.label}.`);
      }
    }
    qualifiers.push(...ranked.slice(0, plan.playoff_advance_per_pool).map((t) => ({ ...t, pool_letter: b.letter })));
  }
  return qualifiers;
}

// A double-forfeited match sends nobody on, but a fixture needs two
// teams — one who forfeited fills the slot and resolveFixture closes the
// match as a walkover (see utils/forfeit.js).
const winnerSide = (m) => (isDoubleForfeit(m) ? { team: m.team_a_id, dead: true } : { team: m.winner_team_id, dead: false });
const loserSide = (m) =>
  isDoubleForfeit(m) ? { team: m.team_b_id, dead: true } : { team: m.winner_team_id === m.team_a_id ? m.team_b_id : m.team_a_id, dead: false };

// The previous knockout round's matches in code order (numerically: the
// database sorts R32-10 before R32-2, which would pair the wrong winners),
// once every one of them has a result.
async function loadDecidedStage(poBracket, prior, priorLevel) {
  if (!poBracket) throw new Error('Generate the earlier playoff stages first.');
  const { data: rawMatches, error } = await supabase.from('matches').select('*').eq('bracket_id', poBracket.id).eq('playoff_stage', prior);
  if (error) throw error;
  // Team Event: each meeting's winner moves on, not each match's.
  const priorMatches = collapseTieMatches(rawMatches);
  priorMatches.sort((a, b) => compareMatchCode(a.match_code, b.match_code));
  if (priorMatches.length !== priorLevel?.matchCount || !priorMatches.every(matchIsDecided)) {
    throw new Error(`${PLAYOFF_STAGES[prior].label} isn't finished yet.`);
  }
  return priorMatches;
}

// The four teams that won their way into a points-seeded semifinal that
// follows an earlier knockout round, each carrying its round-robin record
// (what the seeding ranks on), its pool letter, and the knockout-bracket
// team (`poTeamId`) that actually plays the fixture.
// A team marked `dead` lost a double forfeit and is ranked last (see
// rankByPoints), so the walkover goes to the top seed.
async function loadPointsWinners(priorMatches, poolBrackets) {
  const sides = priorMatches.map(winnerSide);
  if (sides.length !== 4) throw new Error('A points-seeded semifinal needs exactly four teams.');
  // One request: each knockout team with its pool row embedded.
  const { data: poTeams, error } = await supabase
    .from('teams')
    .select('id, source:source_team_id(*)')
    .in(
      'id',
      sides.map((s) => s.team)
    );
  if (error) throw error;
  const letterByBracket = new Map(poolBrackets.map((b) => [b.id, b.letter]));
  return sides.map((side) => {
    const source = poTeams.find((t) => t.id === side.team)?.source;
    if (!source) throw new Error("Couldn't find a semifinalist's round-robin record to seed from.");
    return { ...source, pool_letter: letterByBracket.get(source.bracket_id), poTeamId: side.team, dead: side.dead };
  });
}

// The four teams a points-seeded semifinal would be drawn from (with their
// round-robin records), unranked: the generate popup ranks them itself so the
// organizer can switch the ranking metric without another round trip.
// The category, its pools and its knockout bracket don't depend on each
// other, so they're fetched together (this runs while the popup says
// "Loading the standings…", often on venue mobile data).
export async function getSemifinalCandidates(categoryId) {
  const [{ data: category, error: catErr }, { data: poolBrackets, error: poolErr }, poBracket] = await Promise.all([
    supabase.from('categories').select('*').eq('id', categoryId).single(),
    supabase.from('brackets').select('id, letter').eq('category_id', categoryId).eq('kind', 'pool'),
    getPlayoffBracket(categoryId),
  ]);
  if (catErr) throw catErr;
  if (poolErr) throw poolErr;
  const plan = readPlan(category);
  const ladder = deriveLadderFromPlan(plan);
  if (!plan.playoff_enabled || !hasSemifinal(ladder)) throw new Error('This category has no semifinals.');
  poolBrackets.sort((a, b) => a.letter.localeCompare(b.letter));
  if (semifinalOpensKnockout(ladder)) return loadPointsQualifiers(plan, poolBrackets, ladder.levels[0]);
  const prior = priorStageOf('semifinal', new Set(ladder.levels.map((l) => l.kind)));
  const priorMatches = await loadDecidedStage(poBracket, prior, ladder.levels.find((l) => l.kind === prior));
  return loadPointsWinners(priorMatches, poolBrackets);
}

// Who each semifinal entrant is, once known: { QF1: team, S1: team, ... },
// for showing names in the semifinal crossover when generating. Entrants
// whose match isn't decided yet are left out.
export async function getSemifinalEntrantTeams(categoryId) {
  const poBracket = await getPlayoffBracket(categoryId);
  if (!poBracket) return {};
  const [{ data: matches, error: mErr }, { data: teams, error: tErr }] = await Promise.all([
    supabase.from('matches').select('*').eq('bracket_id', poBracket.id),
    supabase.from('teams').select('*').eq('bracket_id', poBracket.id),
  ]);
  if (mErr) throw mErr;
  if (tErr) throw tErr;
  const byId = new Map(teams.map((t) => [t.id, t]));
  const result = {};
  for (const t of teams) if (t.seed_label && /^S\d$/.test(t.seed_label)) result[t.seed_label] = t;
  for (const m of matches) {
    if (!m.match_code || !matchIsDecided(m)) continue;
    const side = winnerSide(m);
    if (byId.get(side.team)) result[m.match_code] = { ...byId.get(side.team), dead: side.dead };
  }
  return result;
}

// Generates exactly one stage's matches. { replace: true } deletes that
// stage's still-scheduled rows first (refusing if any are completed/
// in_progress) before regenerating — used after the plan changes.
// `seedOrder` (team ids, best first) is the organizer's tie-settled order for
// a points-seeded semifinal; see applySeedOrder. `semifinal`
// ({ seeding, pairing, metric }) is what the organizer confirmed in the
// generate popup: it overrides the category's saved semifinal setup for this
// one generation, so someone without permission to edit categories can still
// generate with the settings they confirmed.
// Each group of a "PPL 3 brackets RR" category ranked by its own standings
// (withdrawn teams removed), after checking the drawn groups are exactly the
// ones the layout reads and no group's cut is tied.
async function loadPplGroups(plan, poolBrackets, stageLabel) {
  const poolCount = plan.playoff_pool_count;
  const letters = PPL_GROUP_LETTERS[poolCount];
  if (!letters) throw new Error('PPL 3 brackets RR needs 3 or 6 groups.');
  const drawn = poolBrackets.map((b) => b.letter).sort();
  if (drawn.join('') !== letters.join('')) {
    throw new Error(`This setup expects groups ${letters.join(', ')}, but the drawn groups are ${drawn.join(', ') || 'none'}. Redraw ${poolCount} groups or change the playoff setup.`);
  }
  const { data: poolRows, error } = await supabase
    .from('teams')
    .select('*')
    .in(
      'bracket_id',
      poolBrackets.map((b) => b.id)
    );
  if (error) throw error;
  const needed = pplRanksNeeded(poolCount);
  const rankPool = await loadPoolRanker(poolBrackets.map((b) => b.id));
  const rankedByLetter = new Map();
  for (const b of poolBrackets) {
    const groupTeams = poolRows.filter((t) => t.bracket_id === b.id && !t.withdrawn_at);
    if (groupTeams.length < needed) {
      throw new Error(`Group ${b.letter} only has ${groupTeams.length} team${groupTeams.length === 1 ? '' : 's'}, fewer than the ${needed} this setup needs.`);
    }
    const ranked = rankPool(groupTeams, b.id);
    for (let rank = 1; rank <= needed; rank++) {
      if (isTiedAtCut(ranked, rank)) throw new Error(`Group ${b.letter} has a tie for ${ordinal(rank)} place — settle it with Adjust standings on the Brackets page before generating ${stageLabel}.`);
    }
    rankedByLetter.set(b.letter, ranked);
  }
  return rankedByLetter;
}

// What the seeding popup shows before a PPL category's first knockout stage:
// the teams the organizer may reorder (the six qualifiers with 3 groups, the
// six 3rd-place teams with 6) ranked by wins, point differential and points
// scored, with tie groups, plus each group's ranked teams.
export async function getPplCandidates(categoryId) {
  const { data: category, error: catErr } = await supabase.from('categories').select('*').eq('id', categoryId).single();
  if (catErr) throw catErr;
  const plan = readPlan(category);
  if (!isPplPlan(plan)) throw new Error('This category does not use PPL 3 brackets RR.');
  const { data: poolBrackets, error: poolErr } = await supabase.from('brackets').select('id, letter').eq('category_id', categoryId).eq('kind', 'pool');
  if (poolErr) throw poolErr;
  const ladder = deriveLadderFromPlan(plan);
  const rankedByLetter = await loadPplGroups(plan, poolBrackets, ladder.levels[0]?.label || 'the playoffs');
  const poolCount = plan.playoff_pool_count;
  const letters = PPL_GROUP_LETTERS[poolCount];
  const candidates = letters.flatMap((letter) => {
    const ranks = poolCount === 6 ? [3] : [1, 2];
    return ranks.map((rank) => ({ ...rankedByLetter.get(letter).find((t) => t.rank === rank), group_letter: letter, group_rank: rank }));
  });
  const ranked = rankAcrossGroups(candidates);
  return {
    poolCount,
    ranked,
    tieMatters: tieMatters(ranked, poolCount),
    uneven: unevenGroups(rankedByLetter),
    rankedByLetter,
  };
}

// Every qualifier for the first knockout round (each pool's top N by the
// normal standings, with its pool letter), unranked: the matchmaking popup
// ranks them by point differential itself so the metric can be switched
// without another round trip.
export async function getFirstRoundCandidates(categoryId) {
  const [{ data: category, error: catErr }, { data: poolBrackets, error: poolErr }] = await Promise.all([
    supabase.from('categories').select('*').eq('id', categoryId).single(),
    supabase.from('brackets').select('id, letter').eq('category_id', categoryId).eq('kind', 'pool'),
  ]);
  if (catErr) throw catErr;
  if (poolErr) throw poolErr;
  const plan = readPlan(category);
  const ladder = deriveLadderFromPlan(plan);
  if (!plan.playoff_enabled || !hasFirstRoundMatchmaking(plan, ladder)) throw new Error('This category has no first knockout round to match.');
  poolBrackets.sort((a, b) => a.letter.localeCompare(b.letter));
  return loadPointsQualifiers(plan, poolBrackets, ladder.levels[0]);
}

// `firstRound` ({ mode: 'points' | 'manual', metric, seedOrder, pairs }) is
// the organizer's matchmaking for the first knockout round of a ladder that
// opens before the semifinals; see hasFirstRoundMatchmaking. Without it (or
// with mode 'crossover') the pool crossover is used, as before.
export async function generateStageMatches(categoryId, kind, { replace = false, seedOrder = null, semifinal = null, firstRound = null } = {}) {
  const { data: category, error: catErr } = await supabase.from('categories').select('*').eq('id', categoryId).single();
  if (catErr) throw catErr;
  const plan = withSemifinalSetup(readPlan(category), semifinal);
  const ladder = deriveLadderFromPlan(plan);
  if (!plan.playoff_enabled || !ladder.valid) throw new Error('This category has no valid playoff plan.');
  const level = ladder.levels.find((l) => l.kind === kind);
  if (!level) throw new Error('Unknown playoff stage.');

  const { data: poolBrackets, error: poolErr } = await supabase.from('brackets').select('id, letter').eq('category_id', categoryId).eq('kind', 'pool');
  if (poolErr) throw poolErr;

  let poBracket = await getPlayoffBracket(categoryId);

  // Without a playoff bracket yet, no match row for this category's playoff
  // stages could possibly exist — skip the delete entirely rather than
  // running it unscoped by bracket_id, which would otherwise delete every
  // still-scheduled match at this stage across every category and event.
  if (replace && poBracket) {
    const { error: delErr } = await supabase.from('matches').delete().eq('bracket_id', poBracket.id).eq('playoff_stage', kind).eq('status', 'scheduled');
    if (delErr) throw delErr;
  }

  const { data: existingRows, error: existingErr } = poBracket
    ? await supabase.from('matches').select('id').eq('bracket_id', poBracket.id).eq('playoff_stage', kind)
    : { data: [], error: null };
  if (existingErr) throw existingErr;
  if (existingRows.length > 0) throw new Error(`${level.label} has already been generated.`);

  const { data: poolMatches, error: poolMatchErr } = await supabase
    .from('matches')
    .select('round_number')
    .in(
      'bracket_id',
      poolBrackets.map((b) => b.id)
    );
  if (poolMatchErr) throw poolMatchErr;
  const baseRound = poolMatches.reduce((max, m) => Math.max(max, m.round_number || 0), 0);
  const ladderIndex = ladder.levels.findIndex((l) => l.kind === kind);
  const roundNumber = baseRound + 1 + ladderIndex;

  const ladderKinds = new Set(ladder.levels.map((l) => l.kind));
  const isFirstStage = priorStageOf(kind, ladderKinds) === null;
  let teamPairs; // [{ a: teamId, b: teamId }, ...]

  if (isFirstStage) {
    let rankedByLetter;
    let slots;
    // Every seed this stage needs ({ seedLabel, source team }) and its
    // fixtures as pairs of seed labels.
    let seedEntries;
    let slotLabels;

    const matchmaking = firstRound && (firstRound.mode === 'points' || firstRound.mode === 'manual') && hasFirstRoundMatchmaking(plan, ladder) ? firstRound : null;

    if (matchmaking) {
      // Qualification is unchanged; only who meets whom differs.
      const qualifiers = await loadPointsQualifiers(plan, poolBrackets, level);
      if (qualifiers.length !== level.matchCount * 2) {
        throw new Error(`${level.label} needs ${level.matchCount * 2} teams, but ${qualifiers.length} qualified. Check the playoff plan.`);
      }
      const metric = matchmaking.metric === 'average' ? 'average' : 'total';
      if (matchmaking.mode === 'points') {
        const seeds = applySeedOrder(qualifiers, metric, matchmaking.seedOrder, level.label);
        seedEntries = seeds.map((source, i) => ({ seedLabel: `S${i + 1}`, source }));
        slotLabels = seededBracketPairs(seeds.length).map(([a, b]) => ({ a: `S${a}`, b: `S${b}` }));
      } else {
        // Seeds are still numbered by point differential (ties in the order
        // given), so the bracket shows "Seed 3"; the matchups are as chosen.
        const problem = manualPairsError(matchmaking.pairs, qualifiers.map((t) => t.id), level.matchCount);
        if (problem) throw new Error(problem);
        const ranked = rankByPoints(qualifiers, metric).map((r) => r.team);
        seedEntries = ranked.map((source, i) => ({ seedLabel: `S${i + 1}`, source }));
        const labelById = new Map(seedEntries.map((e) => [e.source.id, e.seedLabel]));
        slotLabels = matchmaking.pairs.map(([a, b]) => ({ a: labelById.get(a), b: labelById.get(b) }));
      }
    } else if (isPplPlan(plan)) {
      const rankedGroups = await loadPplGroups(plan, poolBrackets, level.label);
      const stage = pplFirstStage(plan.playoff_pool_count, rankedGroups, seedOrder);
      seedEntries = stage.seedEntries;
      slotLabels = stage.fixtures.map(([a, b]) => ({ a, b }));
    } else if (usesPointsSeeding(plan, ladder) && semifinalOpensKnockout(ladder)) {
      const qualifiers = await loadPointsQualifiers(plan, poolBrackets, level);
      const seeds = applySeedOrder(qualifiers, plan.playoff_points_metric, seedOrder);
      seedEntries = seeds.map((source, i) => ({ seedLabel: `S${i + 1}`, source }));
      slotLabels = semifinalPairing(plan).matches.map(([a, b]) => ({ a: `S${a}`, b: `S${b}` }));
    } else if (plan.playoff_pool_count === 1) {
      if (poolBrackets.length !== 1) {
        throw new Error(`This plan expects 1 pool, but ${poolBrackets.length} pool${poolBrackets.length === 1 ? '' : 's'} were drawn — update the playoff plan to match.`);
      }
      const pool = poolBrackets[0];
      const { data: poolRows, error: teamErr } = await supabase.from('teams').select('*').eq('bracket_id', pool.id);
      if (teamErr) throw teamErr;
      const allTeams = poolRows.filter((t) => !t.withdrawn_at); // the next-ranked player takes a withdrawn player's seed
      if (allTeams.length < plan.playoff_advance_per_pool) {
        throw new Error(`Pool ${pool.letter} only has ${allTeams.length} team${allTeams.length === 1 ? '' : 's'}, fewer than the ${plan.playoff_advance_per_pool} needed to advance.`);
      }
      const ranked = (await loadPoolRanker([pool.id]))(allTeams, pool.id);
      for (let rank = 1; rank <= plan.playoff_advance_per_pool; rank++) {
        if (isTiedAtCut(ranked, rank)) {
          throw new Error(`Pool ${pool.letter} has a tie for ${ordinal(rank)} place — settle it with Adjust standings on the Brackets page before generating ${level.label}.`);
        }
      }
      rankedByLetter = new Map([[pool.letter, ranked]]);
      slots = expandSinglePoolSlots(pool.letter, plan.playoff_advance_per_pool);
    } else {
      const letters = plan.playoff_pool_pairs.flat();
      const byLetter = new Map(poolBrackets.map((b) => [b.letter, b]));
      const missing = letters.filter((l) => !byLetter.has(l));
      if (missing.length > 0) throw new Error(`Pool${missing.length === 1 ? '' : 's'} ${missing.join(', ')} no longer exist — update the playoff plan to match the pools you drew.`);
      const extraLetters = poolBrackets.map((b) => b.letter).filter((l) => !letters.includes(l));
      if (extraLetters.length > 0) throw new Error(`Pool${extraLetters.length === 1 ? '' : 's'} ${extraLetters.join(', ')} ${extraLetters.length === 1 ? "isn't" : "aren't"} included in the playoff plan — update it before generating.`);

      const { data: poolRows, error: teamErr } = await supabase
        .from('teams')
        .select('*')
        .in(
          'bracket_id',
          poolBrackets.map((b) => b.id)
        );
      if (teamErr) throw teamErr;
      const allTeams = poolRows.filter((t) => !t.withdrawn_at); // the next-ranked player takes a withdrawn player's seed

      rankedByLetter = new Map();
      const rankPool = await loadPoolRanker(poolBrackets.map((b) => b.id));
      for (const b of poolBrackets) {
        const poolTeams = allTeams.filter((t) => t.bracket_id === b.id);
        if (poolTeams.length < plan.playoff_advance_per_pool) {
          throw new Error(`Bracket ${b.letter} only has ${poolTeams.length} team${poolTeams.length === 1 ? '' : 's'}, fewer than the ${plan.playoff_advance_per_pool} needed to advance.`);
        }
        const ranked = rankPool(poolTeams, b.id);
        for (let rank = 1; rank <= plan.playoff_advance_per_pool; rank++) {
          if (isTiedAtCut(ranked, rank)) {
            throw new Error(`Bracket ${b.letter} has a tie for ${ordinal(rank)} place — settle it with Adjust standings on the Brackets page before generating ${level.label}.`);
          }
        }
        rankedByLetter.set(b.letter, ranked);
      }
      slots = expandFirstStageSlots(plan.playoff_pool_pairs, plan.playoff_advance_per_pool);
    }

    if (!seedEntries) {
      const seedTeam = (letter, rank) => rankedByLetter.get(letter).find((t) => t.rank === rank);
      const neededSeeds = new Map();
      slots.forEach((slot) => {
        neededSeeds.set(`${slot.a.letter}${slot.a.rank}`, slot.a);
        neededSeeds.set(`${slot.b.letter}${slot.b.rank}`, slot.b);
      });
      seedEntries = Array.from(neededSeeds.entries()).map(([seedLabel, { letter, rank }]) => ({ seedLabel, source: seedTeam(letter, rank) }));
      slotLabels = slots.map((slot) => ({ a: `${slot.a.letter}${slot.a.rank}`, b: `${slot.b.letter}${slot.b.rank}` }));
    }

    if (!poBracket) {
      // Another organizer may be generating this same stage right now, so
      // this keeps whichever copy got there first and reads it back.
      const { error: createErr } = await supabase
        .from('brackets')
        .upsert({ category_id: categoryId, letter: 'PO', order_index: 99, kind: 'playoff' }, { onConflict: 'category_id,letter', ignoreDuplicates: true });
      if (createErr) throw createErr;
      poBracket = await getPlayoffBracket(categoryId);
    }

    const teamRows = seedEntries.map(({ seedLabel, source }) => {
      return {
        bracket_id: poBracket.id,
        registration_id: null,
        player1_name: source.player1_name,
        player2_name: source.player2_name,
        club_name: source.club_name,
        source_team_id: source.id,
        seed_label: seedLabel,
        // A transferred player keeps their TRANSFERRED badge in the playoffs.
        // Only sent when set, so this works on a database without the column.
        ...(source.transferred_in_at ? { transferred_in_at: source.transferred_in_at, transferred_from: source.transferred_from } : {}),
      };
    });
    const { data: insertedTeams, error: teamInsertErr } = await supabase
      .from('teams')
      .upsert(teamRows, { onConflict: 'bracket_id,source_team_id' })
      .select();
    if (teamInsertErr) throw teamInsertErr;
    const teamBySeed = new Map(insertedTeams.map((t) => [t.seed_label, t]));

    teamPairs = slotLabels.map((slot) => ({ a: teamBySeed.get(slot.a).id, b: teamBySeed.get(slot.b).id }));
  } else {
    const prior = priorStageOf(kind, ladderKinds);
    const priorLevel = ladder.levels.find((l) => l.kind === prior);
    const priorMatches = await loadDecidedStage(poBracket, prior, priorLevel);
    const pairOf = (sideA, sideB) => ({ a: sideA.team, b: sideB.team, deadA: sideA.dead, deadB: sideB.dead });

    // Semifinals in bracket order follow the organizer's semifinal crossover
    // (bracket order unless they changed it); PPL stages follow its layout.
    const sfPairs = kind === 'semifinal' && !usesPointsSeeding(plan, ladder) ? semifinalPairs(plan, ladder) : null;
    const feeders = sfPairs
      ? sfPairs.map(([a, b]) => [semifinalEntrantSource(a), semifinalEntrantSource(b)])
      : isPplPlan(plan)
        ? pplFeeders(kind, plan.playoff_pool_count)
        : null;
    if (feeders) {
      // The layout says which match (or waiting seed) feeds each side.
      const byCode = new Map(priorMatches.map((m) => [m.match_code, m]));
      const { data: seedRows, error: seedErr } = await supabase.from('teams').select('id, seed_label').eq('bracket_id', poBracket.id);
      if (seedErr) throw seedErr;
      const sideOf = (source) => {
        if (source.seed) {
          const seedTeam = seedRows.find((t) => t.seed_label === source.seed);
          if (!seedTeam) throw new Error(`${source.seed.replace('S', 'Seed ')} is missing from the playoff bracket. Regenerate the first stage.`);
          return { team: seedTeam.id, dead: false };
        }
        const m = byCode.get(source.winnerOf);
        if (!m) throw new Error(`${source.winnerOf} hasn't been played yet.`);
        return winnerSide(m);
      };
      teamPairs = feeders.map(([a, b]) => pairOf(sideOf(a), sideOf(b)));
    } else if (kind === 'semifinal' && usesPointsSeeding(plan, ladder)) {
      // Seeded by round-robin point differential, not by bracket position.
      const winners = await loadPointsWinners(priorMatches, poolBrackets);
      teamPairs = seedSemifinals(winners, plan, seedOrder).map(([a, b]) => pairOf({ team: a.poTeamId, dead: a.dead }, { team: b.poTeamId, dead: b.dead }));
    } else if (kind === 'third_place') {
      teamPairs = [pairOf(loserSide(priorMatches[0]), loserSide(priorMatches[1]))];
    } else {
      teamPairs = [];
      for (let i = 0; i < priorMatches.length; i += 2) {
        teamPairs.push(pairOf(winnerSide(priorMatches[i]), winnerSide(priorMatches[i + 1])));
      }
    }
  }

  const { data: playoffTeams, error: playoffTeamErr } = await supabase.from('teams').select('id, withdrawn_at').eq('bracket_id', poBracket.id);
  if (playoffTeamErr) throw playoffTeamErr;
  const withdrawnIds = new Set(playoffTeams.filter((t) => t.withdrawn_at).map((t) => t.id));
  const finishedAt = new Date().toISOString();

  const rows = teamPairs.map((pair, i) => {
    const fixture = resolveFixture({ teamA: pair.a, teamB: pair.b, deadA: pair.deadA, deadB: pair.deadB, withdrawnIds });
    return {
      bracket_id: poBracket.id,
      ...fixture,
      ...(fixture.status === 'completed' ? { finished_at: finishedAt } : {}),
      round_number: roundNumber,
      playoff_stage: kind,
      match_code: stageMatchCode(kind, i + 1),
    };
  });
  // Team Event: each knockout meeting is best of 3 (Women's, then Men's;
  // Mixed only at 1-1 -- the database marks it "not needed" otherwise).
  if (isTeamEvent(category)) {
    try {
      return await insertTieMatches(rows, { bestOf: 3 });
    } catch (e) {
      // The ties' (bracket, code) key: another organizer got there first.
      if (e?.code === '23505') throw new Error(`${level.label} has already been generated.`);
      throw e;
    }
  }
  const { data, error } = await supabase.from('matches').upsert(rows, { onConflict: 'bracket_id,match_code', ignoreDuplicates: true }).select();
  if (error) throw error;
  // Nothing written means another organizer's identical request got in first.
  if (data.length === 0) throw new Error(`${level.label} has already been generated.`);
  return data;
}
