import { isDoubleForfeit, resolveFixture, uniformMatchRows } from './forfeit.js';
import { teamLabel } from './match.js';

// Double Elimination: a winners bracket, a losers bracket that every
// first-time loser drops into, and a Grand Final between the two champions
// (plus, when the category asks for it, a deciding reset match if the
// losers-bracket champion wins the first one). Everyone is out after their
// second loss.
//
// Like Single Elimination, a match row only exists once both of its players
// are known (team_a_id/team_b_id are NOT NULL), so nothing here is stored
// ahead of time. Everything is worked out from three facts frozen when Round 1
// is generated (elim_meta, saved on every Round 1 row): how many teams were
// drawn, their seed order, and whether a reset match is played. From those,
// buildStructure lays out the whole bracket — every match and what feeds it —
// and resolveBracket walks it against the rows that exist to find who is
// where, which new matches are ready, and what the tree should show.
//
// Seeds are the bracket's draw order (created_at, then id — the same order
// planMatchListForCategory reads teams in). Round 1 places them the classic
// way (1 v 16, 8 v 9, 4 v 13 ...), so the top seeds meet as late as possible,
// and the empty spots of a bracket that isn't full (10 teams in a 16-spot
// bracket) are byes for the top seeds. A bye in the winners bracket drops
// nobody into the losers bracket, so the losers bracket gets matching byes
// on its own.
//
// match_code: A1, A2 ... numbered in play order over the matches that will
// really be played (byes get no number), fixed by the structure — so a row
// always maps back to its spot, and the unique (bracket_id, match_code)
// index keeps two screens advancing at once from inserting a match twice.
//
// round_number is play order across both sides: Winners R1 = 1, Winners R2
// and Losers R1 = 2, Losers R2 = 3, Winners R3 and Losers R3 = 4 ... Grand
// Final, then the reset. A team's next match therefore always has a higher
// round_number than its last, which is what the existing "a later round was
// already drawn from this result" protections check (hasDependentMatch in
// forfeit.js, sync_clear_result and reinstate_team in schema.sql).

export const DOUBLE_ELIMINATION = 'Double Elimination';

export function isDoubleElimination(format) {
  return /double elimination/i.test(format || '');
}

export function bracketSize(teamCount) {
  let size = 2;
  while (size < teamCount) size *= 2;
  return size;
}

// Classic seeded placement: 2 → [1,2]; each doubling puts seed s against
// (2m + 1 - s) in the slot s had. 16 → 1,16,8,9,4,13,5,12,2,15,7,10,3,14,6,11.
export function seedOrder(size) {
  let order = [1, 2];
  while (order.length < size) {
    const m = order.length * 2;
    order = order.flatMap((s) => [s, m + 1 - s]);
  }
  return order.slice(0, size);
}

// Total matches a bracket of `teamCount` produces: every team but the
// champion loses twice, the champion at most once — 2n - 2, plus the reset
// match when it is played.
export function expectedMatchCount(teamCount, { reset = false, style = CLASSIC, thirdPlace = false, grandFinal = false } = {}) {
  if (style === SPLIT) {
    if (teamCount < SPLIT_MIN_TEAMS) return 0;
    // The reset (Grand Final 2) only counts when asked, as in Classic.
    return splitStructure(teamCount, { thirdPlace, grandFinal, reset }).nodes.filter((n) => n.real).length;
  }
  if (teamCount < 2) return 0;
  return 2 * teamCount - 2 + (reset ? 1 : 0);
}

// Bracket styles (categories.elim_style). Classic: losers drop into the
// lower bracket and can still win it all. Split: Round 1 (the placement
// round) only sorts teams — winners play the Upper bracket, losers the Lower
// bracket (with its own prize). By default the two champions then meet in a
// Grand Final (categories.elim_split_grand_final), with the same optional
// reset as Classic (elim_grand_final_reset); turned off, nobody crosses back
// and the Upper champion takes the title.
export const CLASSIC = 'classic';
export const SPLIT = 'split';
export const SPLIT_MIN_TEAMS = 4;
export const elimStyle = (category) => (category?.elim_style === SPLIT ? SPLIT : CLASSIC);

const SIDE_RANK = {
  winners: 0,
  winners_final: 0,
  losers: 1,
  losers_final: 1,
  grand_final: 2,
  grand_final_reset: 3,
  placement: 0,
  upper: 0,
  upper_final: 0,
  upper_third: 0.5,
  lower: 1,
  lower_final: 1,
};

// The whole bracket for `teamCount` teams. Each node is one spot in the
// diagram: { id, side, round, index, order, a, b } where a/b are sources —
// { seed }, { winner: nodeId } or { loser: nodeId }. `real` marks the spots
// that are actually played (both sides have someone), and `codeNumber` their
// match number; a spot with one empty side is a bye (its other side walks
// through), one with two empty sides is nothing at all.
export function buildStructure(teamCount, { reset = true, style = CLASSIC, thirdPlace = false, grandFinal = false } = {}) {
  if (style === SPLIT) return splitStructure(teamCount, { thirdPlace, grandFinal, reset });
  const size = bracketSize(teamCount);
  const k = Math.log2(size);
  const nodes = [];
  const byId = new Map();
  const add = (node) => {
    nodes.push(node);
    byId.set(node.id, node);
    return node;
  };
  const order = seedOrder(size);
  const wOrder = (r) => (r === 1 ? 1 : 2 * r - 2);
  const lOrder = (r) => (r % 2 === 1 ? r + 1 : r + 1);

  for (let r = 1; r <= k; r++) {
    const count = size / 2 ** r;
    for (let i = 0; i < count; i++) {
      add({
        id: `W${r}-${i}`,
        side: r === k ? 'winners_final' : 'winners',
        round: r,
        index: i,
        order: wOrder(r),
        a: r === 1 ? { seed: order[2 * i] } : { winner: `W${r - 1}-${2 * i}` },
        b: r === 1 ? { seed: order[2 * i + 1] } : { winner: `W${r - 1}-${2 * i + 1}` },
      });
    }
  }

  const lastLosersRound = 2 * (k - 1);
  for (let r = 1; r <= lastLosersRound; r++) {
    const count = size / 2 ** (Math.floor((r + 1) / 2) + 1);
    for (let i = 0; i < count; i++) {
      let a;
      let b;
      if (r === 1) {
        a = { loser: `W1-${2 * i}` };
        b = { loser: `W1-${2 * i + 1}` };
      } else if (r % 2 === 0) {
        // Losers of winners round j+1 drop in here, in reverse order on
        // alternate rounds so nobody meets the team that just beat them.
        const j = r / 2;
        const drop = j % 2 === 1 ? count - 1 - i : i;
        a = { loser: `W${j + 1}-${drop}` };
        b = { winner: `L${r - 1}-${i}` };
      } else {
        a = { winner: `L${r - 1}-${2 * i}` };
        b = { winner: `L${r - 1}-${2 * i + 1}` };
      }
      add({ id: `L${r}-${i}`, side: r === lastLosersRound ? 'losers_final' : 'losers', round: r, index: i, order: lOrder(r), a, b });
    }
  }

  const finalOrder = Math.max(2 * k, 2);
  const losersChampion = lastLosersRound > 0 ? { winner: `L${lastLosersRound}-0` } : { loser: `W${k}-0` };
  add({ id: 'GF', side: 'grand_final', round: 1, index: 0, order: finalOrder, a: { winner: `W${k}-0` }, b: losersChampion });
  if (reset) add({ id: 'GF2', side: 'grand_final_reset', round: 2, index: 0, order: finalOrder + 1, a: { winner: `W${k}-0` }, b: losersChampion, conditional: true });

  // Which spots ever have someone in them: a seed past the team count is an
  // empty spot; a spot's winner exists if either side does, its loser only
  // if both do (a bye has no loser).
  const sorted = [...nodes].sort((x, y) => x.order - y.order || SIDE_RANK[x.side] - SIDE_RANK[y.side] || x.index - y.index);
  markPresent(sorted, byId, teamCount);
  return { size, k, teamCount, reset, nodes: sorted, byId, lastLosersRound };
}

// Which spots ever have someone in them, which are really played, and their
// match numbers in play order. Shared by both styles.
function markPresent(sorted, byId, teamCount) {
  const present = new Map();
  const sourcePresent = (src) => {
    if (src.seed != null) return src.seed <= teamCount;
    const node = byId.get(src.winner ?? src.loser);
    const both = present.get(node.id);
    return src.winner ? both.a || both.b : both.a && both.b;
  };
  for (const node of sorted) present.set(node.id, { a: sourcePresent(node.a), b: sourcePresent(node.b) });
  let code = 0;
  for (const node of sorted) {
    const p = present.get(node.id);
    node.aPresent = p.a;
    node.bPresent = p.b;
    node.real = p.a && p.b;
    if (node.real) node.codeNumber = ++code;
  }
}

// Split style. Placement round: everyone plays once, seed s against seed
// s + m (m = half the field, rounded down) — 1 v 6, 2 v 7 ... for 10 teams —
// so the top seeds don't meet first; with an odd count the top seed has a
// bye straight into the Upper bracket. Then two single-elimination trees:
// Upper over the placement winners (and the bye), Lower over the placement
// losers, each with byes for its top entrants. Upper and Lower rounds run
// side by side in play order. Then either a Grand Final between the two
// champions (with an optional reset, played only if the Lower champion wins
// the first one) or, without it, an optional Upper 3rd place match — with a
// Grand Final the Upper Final's loser is already 3rd, so there is none.
const NOBODY = { seed: Number.MAX_SAFE_INTEGER };

function splitStructure(teamCount, { thirdPlace = false, grandFinal = false, reset = false } = {}) {
  const nodes = [];
  const byId = new Map();
  const add = (node) => {
    nodes.push(node);
    byId.set(node.id, node);
    return node;
  };
  const odd = teamCount % 2 === 1;
  const m = Math.floor(teamCount / 2);
  const base = odd ? 1 : 0;
  for (let i = 0; i < m; i++) {
    add({ id: `P1-${i}`, side: 'placement', round: 1, index: i, order: 1, a: { seed: base + 1 + i }, b: { seed: base + 1 + i + m } });
  }
  const upperEntrants = [...(odd ? [{ seed: 1 }] : []), ...Array.from({ length: m }, (_, i) => ({ winner: `P1-${i}` }))];
  const lowerEntrants = Array.from({ length: m }, (_, i) => ({ loser: `P1-${i}` }));

  const tree = (prefix, entrants, sideName) => {
    if (entrants.length < 2) return null;
    const size = bracketSize(entrants.length);
    const k = Math.log2(size);
    const order = seedOrder(size);
    const entrant = (s) => (s <= entrants.length ? entrants[s - 1] : NOBODY);
    for (let r = 1; r <= k; r++) {
      const count = size / 2 ** r;
      for (let i = 0; i < count; i++) {
        add({
          id: `${prefix}${r}-${i}`,
          side: r === k ? `${sideName}_final` : sideName,
          round: r,
          index: i,
          order: r + 1,
          a: r === 1 ? entrant(order[2 * i]) : { winner: `${prefix}${r - 1}-${2 * i}` },
          b: r === 1 ? entrant(order[2 * i + 1]) : { winner: `${prefix}${r - 1}-${2 * i + 1}` },
        });
      }
    }
    return k;
  };
  const upperRounds = tree('U', upperEntrants, 'upper');
  const lowerRounds = tree('B', lowerEntrants, 'lower');
  const hasGrandFinal = Boolean(grandFinal && upperRounds && lowerRounds);
  const hasThird = Boolean(!hasGrandFinal && thirdPlace && upperRounds >= 2);
  if (hasThird) {
    const semi = upperRounds - 1;
    add({ id: 'U3RD', side: 'upper_third', round: upperRounds, index: 0, order: upperRounds + 1, a: { loser: `U${semi}-0` }, b: { loser: `U${semi}-1` } });
  }
  if (hasGrandFinal) {
    // After both finals: the Upper champion is side a, the Lower champion
    // side b (the reset check below relies on that, as in Classic).
    const finalOrder = Math.max(upperRounds, lowerRounds) + 2;
    const upperChampion = { winner: `U${upperRounds}-0` };
    const lowerChampion = { winner: `B${lowerRounds}-0` };
    add({ id: 'GF', side: 'grand_final', round: 1, index: 0, order: finalOrder, a: upperChampion, b: lowerChampion });
    if (reset) add({ id: 'GF2', side: 'grand_final_reset', round: 2, index: 0, order: finalOrder + 1, a: upperChampion, b: lowerChampion, conditional: true });
  }
  const sorted = [...nodes].sort((x, y) => x.order - y.order || SIDE_RANK[x.side] - SIDE_RANK[y.side] || x.index - y.index);
  markPresent(sorted, byId, teamCount);
  return {
    style: SPLIT,
    teamCount,
    grandFinal: hasGrandFinal,
    reset: Boolean(hasGrandFinal && reset),
    thirdPlace: hasThird,
    nodes: sorted,
    byId,
    upperFinal: upperRounds ? `U${upperRounds}-0` : null,
    lowerFinal: lowerRounds ? `B${lowerRounds}-0` : null,
  };
}

// Both styles say Upper / Lower (what players call the two brackets); the
// stored elim_side values of the classic style stay winners/losers.
export function roundLabel(side, round) {
  switch (side) {
    case 'winners_final':
    case 'upper_final':
      return 'Upper Final';
    case 'losers_final':
    case 'lower_final':
      return 'Lower Final';
    case 'losers':
    case 'lower':
      return `Lower Round ${round}`;
    case 'grand_final':
      return 'Grand Final';
    case 'grand_final_reset':
      return 'Grand Final 2';
    case 'placement':
      return 'Placement Round';
    case 'upper_third':
      return 'Upper 3rd Place';
    default:
      return `Upper Round ${round}`;
  }
}

// The second-chance side of either style (classic losers, split lower), for
// screens that give it its own card or column.
export const isLowerSide = (side) => Boolean(side && (side.startsWith('losers') || side.startsWith('lower')));

// A match row's own label, from the columns saved on it — used by the
// Match List, score sheets and the umpire phone (see matchLevelLabel).
export function doubleEliminationLabel(match) {
  if (!match?.elim_side) return null;
  return roundLabel(match.elim_side, match.elim_round || 1);
}

// The frozen facts Round 1 was generated with, from whichever row carries
// them (every Round 1 row does).
export function readMeta(matches) {
  const row = matches.find((m) => m.elim_meta && Array.isArray(m.elim_meta.seeds));
  return row ? row.elim_meta : null;
}

function codeNumberOf(matchCode) {
  const m = /(\d+)$/.exec(matchCode || '');
  return m ? Number(m[1]) : null;
}

const EMPTY = { k: 'empty' };
const PENDING = { k: 'pending' };

// Walks the structure against the rows that exist. For every spot it
// returns its two sides and its winner/loser going forward, each one of:
// empty (nobody, ever), pending (not decided yet), team (that team) or dead
// (a team already out — a double forfeit — that still has to be carried to
// its next spot so that match closes as a walkover, as in Single
// Elimination). `ready` is every match that can be created right now.
export function resolveBracket(meta, matches, teams = []) {
  // A split bracket drawn before the Grand Final existed has no grandFinal
  // in its meta, and keeps the layout it was drawn with.
  const split = meta.style === SPLIT;
  const structure = buildStructure(meta.seeds.length, {
    reset: split ? Boolean(meta.grandFinal && meta.reset) : meta.reset !== false,
    style: split ? SPLIT : CLASSIC,
    thirdPlace: Boolean(meta.thirdPlace),
    grandFinal: split && meta.grandFinal === true,
  });
  const withdrawnIds = new Set(teams.filter((t) => t.withdrawn_at).map((t) => t.id));
  const rowsByCode = new Map();
  for (const m of matches) {
    if (m.status === 'canceled') continue;
    const n = codeNumberOf(m.match_code);
    if (n != null) rowsByCode.set(n, m);
  }
  const out = new Map();
  const spots = new Map();
  const ready = [];

  const sourceState = (src) => {
    if (src.seed != null) return src.seed <= meta.seeds.length ? { k: 'team', id: meta.seeds[src.seed - 1] } : EMPTY;
    const o = out.get(src.winner ?? src.loser);
    return src.winner ? o.winner : o.loser;
  };

  for (const node of structure.nodes) {
    const a = sourceState(node.a);
    const b = sourceState(node.b);
    const spot = { node, a, b, row: null };
    spots.set(node.id, spot);

    if (node.conditional) {
      // The reset is only played when the losers-bracket champion won the
      // Grand Final (a real win or a forfeit — a loss is a loss).
      const gf = spots.get('GF');
      const gfRow = gf.row;
      const needed = gfRow && gfRow.status === 'completed' && !isDoubleForfeit(gfRow) && gfRow.winner_team_id && gfRow.winner_team_id === gfRow.team_b_id;
      spot.needed = Boolean(needed);
      spot.decided = Boolean(gfRow && gfRow.status === 'completed');
      if (!needed) {
        out.set(node.id, { winner: PENDING, loser: PENDING });
        continue;
      }
      spot.a = { k: 'team', id: gfRow.team_a_id };
      spot.b = { k: 'team', id: gfRow.team_b_id };
    }

    if (spot.a.k === 'empty' && spot.b.k === 'empty') {
      out.set(node.id, { winner: EMPTY, loser: EMPTY });
      continue;
    }
    if (spot.a.k === 'empty' || spot.b.k === 'empty') {
      out.set(node.id, { winner: spot.a.k === 'empty' ? spot.b : spot.a, loser: EMPTY });
      continue;
    }
    if (spot.a.k === 'pending' || spot.b.k === 'pending') {
      out.set(node.id, { winner: PENDING, loser: PENDING });
      continue;
    }

    const row = rowsByCode.get(node.codeNumber);
    if (row) {
      spot.row = row;
      if (row.status !== 'completed') {
        out.set(node.id, { winner: PENDING, loser: PENDING });
      } else if (isDoubleForfeit(row)) {
        out.set(node.id, { winner: { k: 'dead', id: row.team_a_id }, loser: { k: 'dead', id: row.team_b_id } });
      } else {
        const winnerId = row.winner_team_id;
        const loserId = winnerId === row.team_a_id ? row.team_b_id : row.team_a_id;
        const wasDead = (spot.a.k === 'dead' && spot.a.id === loserId) || (spot.b.k === 'dead' && spot.b.id === loserId);
        out.set(node.id, { winner: { k: 'team', id: winnerId }, loser: { k: wasDead ? 'dead' : 'team', id: loserId } });
      }
      continue;
    }

    const teamA = spot.a.id;
    const teamB = spot.b.id;
    const fixture = resolveFixture({ teamA, teamB, deadA: spot.a.k === 'dead', deadB: spot.b.k === 'dead', withdrawnIds });
    const { status, team_a_id: _a, team_b_id: _b, ...forfeit } = fixture;
    ready.push({
      codeNumber: node.codeNumber,
      team_a_id: teamA,
      team_b_id: teamB,
      round_number: node.order,
      elim_side: node.side,
      elim_round: node.round,
      ...(node.order === 1 ? { elim_meta: meta } : {}),
      ...(status === 'completed' ? { status, ...forfeit } : {}),
    });
    out.set(node.id, { winner: PENDING, loser: PENDING });
  }

  const decidedWinner = (row) => (row && row.status === 'completed' && !isDoubleForfeit(row) ? row.winner_team_id : null);
  // The Grand Final decides it, or the reset when that was needed.
  const finalChampion = () => {
    const resetSpot = spots.get('GF2');
    return decidedWinner(resetSpot?.needed ? resetSpot.row : spots.get('GF')?.row);
  };
  if (structure.style === SPLIT) {
    // A tree whose final is a bye (e.g. a double forfeit upstream) has its
    // champion walk through: take whoever comes out of the final spot.
    const outOf = (id) => {
      if (!id) return null;
      const o = out.get(id)?.winner;
      return o && o.k === 'team' ? o.id : null;
    };
    const upperChampion = outOf(structure.upperFinal);
    const lowerChampion = outOf(structure.lowerFinal);
    const champion = structure.grandFinal ? finalChampion() : upperChampion;
    return { structure, spots, out, ready, champion, upperChampion, lowerChampion };
  }
  const champion = finalChampion();

  return { structure, spots, out, ready, champion };
}

// Round 1 for a freshly drawn bracket: seeds are `teamIds` in draw order.
// Returns the rows to insert (no bracket_id/match_code yet — see
// toInsertRows) and which seeds got a bye.
export function planRound1(teamIds, { reset = true, style = CLASSIC, thirdPlace = false, grandFinal = false } = {}) {
  if (style === SPLIT) {
    if (teamIds.length < SPLIT_MIN_TEAMS) return { meta: null, ready: [], byeSeeds: [] };
    const gf = Boolean(grandFinal);
    const meta = { seeds: teamIds, reset: gf && Boolean(reset), grandFinal: gf, style: SPLIT, thirdPlace: !gf && Boolean(thirdPlace), size: teamIds.length };
    const { ready } = resolveBracket(meta, []);
    return { meta, ready, byeSeeds: teamIds.length % 2 === 1 ? [1] : [] };
  }
  if (teamIds.length < 2) return { meta: null, ready: [], byeSeeds: [] };
  const meta = { seeds: teamIds, reset, size: bracketSize(teamIds.length) };
  const { ready } = resolveBracket(meta, []);
  const byeSeeds = [];
  for (let s = 1; s <= teamIds.length; s++) if (meta.size - s + 1 > teamIds.length) byeSeeds.push(s);
  return { meta, ready, byeSeeds };
}

export function toInsertRows(ready, bracket) {
  return uniformMatchRows(
    ready.map(({ codeNumber, ...r }) => ({
      bracket_id: bracket.id,
      status: 'scheduled',
      ...r,
      match_code: `${bracket.letter}${codeNumber}`,
      ...(r.status === 'completed' ? { finished_at: new Date().toISOString() } : {}),
    }))
  );
}

// Every bracket of a category, Round 1: teams already in draw order, the
// same input planSingleEliminationRound1 takes.
export function planDoubleEliminationRound1(brackets, teams, { reset = true, style = CLASSIC, thirdPlace = false, grandFinal = false } = {}) {
  const rows = [];
  const byes = [];
  for (const b of brackets) {
    const bracketTeams = teams.filter((t) => t.bracket_id === b.id);
    const { ready, byeSeeds } = planRound1(
      bracketTeams.map((t) => t.id),
      { reset, style, thirdPlace, grandFinal }
    );
    rows.push(...toInsertRows(ready, b));
    for (const s of byeSeeds) byes.push({ bracket: b, team: bracketTeams[s - 1], seed: s });
  }
  return { rows, byes };
}

// The bracket diagram: winners rounds, losers rounds and the finals, each a
// list of boxes in the shape BracketTreeView's boxes take, with real names
// where known and "Winner of A5" / "Loser of A5" where not yet.
export const DEFAULT_LOWER_PRIZE = 'Lower bracket champion';

export function buildDoubleEliminationTree(letter, matches, teams = [], { lowerPrize } = {}) {
  const meta = readMeta(matches);
  if (!meta) return null;
  const { structure, spots, out, champion, upperChampion, lowerChampion } = resolveBracket(meta, matches, teams);
  const teamsById = new Map(teams.map((t) => [t.id, t]));
  const nameOf = (id) => {
    const t = teamsById.get(id);
    return t ? teamLabel(t) : 'TBD';
  };

  // What one side of a not-yet-created box shows.
  const sideView = (src, state) => {
    if (state.k === 'team' || state.k === 'dead') return { label: nameOf(state.id), isPlaceholder: false, teamId: state.id };
    if (state.k === 'empty') return null;
    const fromId = src.winner ?? src.loser;
    const from = structure.byId.get(fromId);
    if (!from) return { label: 'TBD', isPlaceholder: true };
    if (!from.real) {
      // A bye passes its one real side straight through — name what feeds it.
      const fromSpot = spots.get(fromId);
      return from.aPresent ? sideView(from.a, fromSpot.a) : sideView(from.b, fromSpot.b);
    }
    return { label: `${src.winner ? 'Winner' : 'Loser'} of ${letter}${from.codeNumber}`, isPlaceholder: true };
  };

  const box = (node) => {
    const spot = spots.get(node.id);
    const key = `${letter}-${node.id}`;
    if (!node.aPresent && !node.bPresent) return { key, isEmpty: true };
    if (!node.real) {
      const view = node.aPresent ? sideView(node.a, spot.a) : sideView(node.b, spot.b);
      return { key, isBareBye: true, teamA: view, teamB: null, matchCode: null, winnerSide: 'a', status: 'bye' };
    }
    const row = spot.row;
    if (row) {
      return {
        key,
        matchId: row.id,
        court: row.court ?? null,
        matchCode: row.match_code,
        teamA: row.team_a ? { label: teamLabel(row.team_a), isPlaceholder: false, teamId: row.team_a_id } : { label: nameOf(row.team_a_id), isPlaceholder: false, teamId: row.team_a_id },
        teamB: row.team_b ? { label: teamLabel(row.team_b), isPlaceholder: false, teamId: row.team_b_id } : { label: nameOf(row.team_b_id), isPlaceholder: false, teamId: row.team_b_id },
        scoreA: row.score_a ?? null,
        scoreB: row.score_b ?? null,
        winnerSide: row.winner_team_id ? (row.winner_team_id === row.team_a_id ? 'a' : 'b') : null,
        status: row.status,
        resultType: row.result_type ?? 'played',
      };
    }
    return {
      key,
      matchCode: `${letter}${node.codeNumber}`,
      teamA: sideView(node.a, spot.a) || { label: 'TBD', isPlaceholder: true },
      teamB: sideView(node.b, spot.b) || { label: 'TBD', isPlaceholder: true },
      scoreA: null,
      scoreB: null,
      winnerSide: null,
      status: 'projected',
    };
  };

  const roundsOf = (sides) => {
    const byRound = new Map();
    for (const node of structure.nodes) {
      if (!sides.includes(node.side)) continue;
      if (!byRound.has(node.round)) byRound.set(node.round, []);
      byRound.get(node.round).push(node);
    }
    return [...byRound.entries()]
      .sort((x, y) => x[0] - y[0])
      .map(([round, nodes]) => ({
        id: `${letter}-${sides[0]}-${round}`,
        label: roundLabel(nodes[0].side, round),
        matches: nodes.sort((x, y) => x.index - y.index).map(box),
      }));
  };

  // Grand Final, then Grand Final 2 — shown "only if needed" until the first
  // one is decided.
  const finalsList = () => {
    const finals = [{ label: 'Grand Final', match: box(structure.byId.get('GF')) }];
    const resetSpot = spots.get('GF2');
    if (resetSpot && (resetSpot.needed || !resetSpot.decided)) {
      const resetBox = resetSpot.needed
        ? box(structure.byId.get('GF2'))
        : {
            key: `${letter}-GF2`,
            matchCode: null,
            teamA: { label: 'Played only if', isPlaceholder: true },
            teamB: { label: 'the lower champ wins', isPlaceholder: true },
            winnerSide: null,
            status: 'projected',
          };
      finals.push({ label: 'Grand Final 2 (if needed)', match: resetBox });
    }
    return finals;
  };

  if (structure.style === SPLIT) {
    // Who the placement round sent where, once every placement match is in:
    // the moment to announce Upper and Lower before the trees fill in.
    const placementNodes = structure.nodes.filter((n) => n.side === 'placement' && n.real);
    const placementDone = placementNodes.length > 0 && placementNodes.every((n) => spots.get(n.id)?.row?.status === 'completed');
    let placementResults = null;
    if (placementDone) {
      const pick = (which) =>
        placementNodes
          .map((n) => out.get(n.id)?.[which])
          .filter((o) => o && (o.k === 'team' || o.k === 'dead'))
          .map((o) => nameOf(o.id));
      const byeSeed = meta.seeds.length % 2 === 1 ? [nameOf(meta.seeds[0])] : [];
      placementResults = { upper: [...byeSeed, ...pick('winner')], lower: pick('loser') };
    }
    const thirdNode = structure.byId.get('U3RD');
    return {
      key: letter,
      title: `Bracket ${letter}`,
      kind: 'double',
      style: SPLIT,
      placement: roundsOf(['placement']),
      placementResults,
      // Odd number of teams: the one that skips the placement round.
      placementBye: meta.seeds.length % 2 === 1 ? nameOf(meta.seeds[0]) : null,
      rounds: roundsOf(['upper', 'upper_final']),
      losers: roundsOf(['lower', 'lower_final']),
      // With a Grand Final: the two bracket champions meet, so each tree
      // ends in its winner going on, and the title is decided in `finals`.
      grandFinal: Boolean(structure.grandFinal),
      finals: structure.grandFinal ? finalsList() : [],
      thirdPlace: thirdNode && (thirdNode.aPresent || thirdNode.bPresent) ? box(thirdNode) : null,
      champion: champion ? nameOf(champion) : null,
      upperChampion: upperChampion ? nameOf(upperChampion) : null,
      lowerChampion: lowerChampion ? nameOf(lowerChampion) : null,
      lowerPrize: (lowerPrize || '').trim() || DEFAULT_LOWER_PRIZE,
    };
  }

  const finals = finalsList();

  return {
    key: letter,
    title: `Bracket ${letter}`,
    kind: 'double',
    style: CLASSIC,
    rounds: roundsOf(['winners', 'winners_final']),
    losers: roundsOf(['losers', 'losers_final']),
    finals,
    champion: champion ? nameOf(champion) : null,
  };
}
