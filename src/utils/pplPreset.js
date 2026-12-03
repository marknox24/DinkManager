// "PPL 3 brackets RR" — the fixed knockout layouts behind the preset, and the
// cross-group ranking that seeds them. Pure: no I/O, so generation
// (data/playoffApi.js), the bracket tree (utils/bracketTree.js) and the
// seeding popup all read the same fixtures and can't disagree.
//
// 3 groups: the top 2 of each group (6 teams) are ranked across groups as
// Seeds 1-6. QF1 is Seed 3 v Seed 5, QF2 is Seed 4 v Seed 6; Seeds 1 and 2
// wait in the semifinals: SF1 is Seed 1 v the winner of QF2, SF2 is Seed 2 v
// the winner of QF1. The organizer may reorder the seeds by hand.
//
// 6 groups: the top 2 of each group plus the best four 3rd-place teams play a
// Round of 16. Four matches are fixed; the other four put a group winner
// against a 3rd-place team chosen by THIRD_PLACE_MATRIX, the 15-row table
// Euro 2016 used. The quarterfinal tree is the organizer's own (see
// PPL6_QF_FEEDERS), kept as written on purpose even though it lets teams from
// one group meet again before the Final.

import { PPL_LABEL } from './playoffLadder.js';

export { PPL_LABEL, PPL_POOL_COUNTS, PPL_PRESET, isPplPlan, pplLadder } from './playoffLadder.js';

export const PPL_GROUP_LETTERS = { 3: ['A', 'B', 'C'], 6: ['A', 'B', 'C', 'D', 'E', 'F'] };

// How many teams each group must send on, and the group ranks the knockout
// reads (3rd place only matters with 6 groups).
export const pplRanksNeeded = (poolCount) => (poolCount === 6 ? 3 : 2);

// --- 3 groups ---------------------------------------------------------------
export const PPL3_QUARTERFINALS = [
  ['S3', 'S5'],
  ['S4', 'S6'],
];
// Each semifinal: the seed waiting there v the winner of a quarterfinal.
export const PPL3_SEMIFINALS = [
  { seed: 'S1', winnerOf: 'QF2' },
  { seed: 'S2', winnerOf: 'QF1' },
];

// --- 6 groups ---------------------------------------------------------------
// Advancing 3rd-place groups (sorted) -> which group's 3rd place each of the
// winners of groups A, B, C and D plays. 1A only ever meets a 3rd place from
// C/D/E, 1B from A/C/D, 1C from A/B/F and 1D from B/E/F.
export const THIRD_PLACE_MATRIX = {
  ABCD: { A: 'C', B: 'D', C: 'A', D: 'B' },
  ABCE: { A: 'C', B: 'A', C: 'B', D: 'E' },
  ABCF: { A: 'C', B: 'A', C: 'B', D: 'F' },
  ABDE: { A: 'D', B: 'A', C: 'B', D: 'E' },
  ABDF: { A: 'D', B: 'A', C: 'B', D: 'F' },
  ABEF: { A: 'E', B: 'A', C: 'B', D: 'F' },
  ACDE: { A: 'C', B: 'D', C: 'A', D: 'E' },
  ACDF: { A: 'C', B: 'D', C: 'A', D: 'F' },
  ACEF: { A: 'C', B: 'A', C: 'F', D: 'E' },
  ADEF: { A: 'D', B: 'A', C: 'F', D: 'E' },
  BCDE: { A: 'C', B: 'D', C: 'B', D: 'E' },
  BCDF: { A: 'C', B: 'D', C: 'B', D: 'F' },
  BCEF: { A: 'E', B: 'C', C: 'B', D: 'F' },
  BDEF: { A: 'E', B: 'D', C: 'B', D: 'F' },
  CDEF: { A: 'C', B: 'D', C: 'F', D: 'E' },
};

// The groups a winner's 3rd-place opponent can come from, for placeholders
// before the 3rd-place teams are known ("3rd C/D/E").
export const THIRD_PLACE_OPTIONS = { A: 'CDE', B: 'ACD', C: 'ABF', D: 'BEF' };

export const thirdPlaceKey = (groups) => [...groups].sort().join('');

// The Round of 16 as seed labels ("A1" is 1st in group A), in match-code
// order R16-1 .. R16-8. Without the advancing 3rd-place groups, those four
// opponents come back as { thirdFrom: 'CDE' } placeholders.
export function pplRoundOf16(advancingThirdGroups = null) {
  const row = advancingThirdGroups ? THIRD_PLACE_MATRIX[thirdPlaceKey(advancingThirdGroups)] : null;
  if (advancingThirdGroups && !row) throw new Error('Pick exactly four different 3rd-place groups.');
  const third = (winner) => (row ? `${row[winner]}3` : { thirdFrom: THIRD_PLACE_OPTIONS[winner] });
  return [
    ['A2', 'B2'],
    ['E1', 'D2'],
    ['F1', 'E2'],
    ['C2', 'F2'],
    ['A1', third('A')],
    ['B1', third('B')],
    ['C1', third('C')],
    ['D1', third('D')],
  ];
}

export const PPL6_QF_FEEDERS = [
  ['R16-1', 'R16-6'],
  ['R16-5', 'R16-7'],
  ['R16-2', 'R16-8'],
  ['R16-3', 'R16-4'],
];

// Where each match of a later stage takes its two teams from, in match-code
// order: { winnerOf: 'QF2' } or { seed: 'S1' } (a seed waiting with a bye).
// Null for the first stage (fed by the groups) and the 3rd-place match (the
// semifinal losers, as in every ladder).
export function pplFeeders(kind, poolCount) {
  const winners = (pairs) => pairs.map(([a, b]) => [{ winnerOf: a }, { winnerOf: b }]);
  if (kind === 'final') return winners([['SF1', 'SF2']]);
  if (kind === 'semifinal') {
    return poolCount === 3
      ? PPL3_SEMIFINALS.map(({ seed, winnerOf }) => [{ seed }, { winnerOf }])
      : winners([
          ['QF1', 'QF2'],
          ['QF3', 'QF4'],
        ]);
  }
  if (kind === 'quarterfinal' && poolCount === 6) return winners(PPL6_QF_FEEDERS);
  return null;
}

// --- Ranking across groups --------------------------------------------------
// Wins, then point differential, then points scored. Anything still level is
// a tie the organizer settles (coin toss) — never broken by the app.
function compareAcross(a, b) {
  const diff = (t) => (t.points_for || 0) - (t.points_against || 0);
  return (b.wins || 0) - (a.wins || 0) || diff(b) - diff(a) || (b.points_for || 0) - (a.points_for || 0);
}

// [{ team, group }] best first; teams sharing a `group` number are tied.
// Within a tie the incoming order is kept, so passing teams in an
// organizer's order keeps it.
export function rankAcrossGroups(teams) {
  const sorted = teams.map((team, i) => ({ team, i })).sort((a, b) => compareAcross(a.team, b.team) || a.i - b.i);
  let group = 0;
  return sorted.map(({ team }, i) => {
    if (i > 0 && compareAcross(sorted[i - 1].team, team) !== 0) group += 1;
    return { team, group };
  });
}

export function hasAcrossTie(ranked) {
  return ranked.some((r, i) => i > 0 && ranked[i - 1].group === r.group);
}

// A tie only matters where it changes something: with 6 groups, only at the
// cut between the 4th and 5th 3rd-place teams (the matrix places the four by
// group, not by rank); with 3 groups, anywhere, since every seed has its own
// slot.
export function tieMatters(ranked, poolCount) {
  if (poolCount !== 6) return hasAcrossTie(ranked);
  return ranked.length > 4 && ranked[3].group === ranked[4].group;
}

// The final order: the organizer's (any rearrangement — it's a manual
// override) or the standings when none was given. A tie that matters with no
// order is refused rather than broken silently.
export function applyManualOrder(teams, poolCount, order) {
  if (!order) {
    const ranked = rankAcrossGroups(teams);
    if (tieMatters(ranked, poolCount)) {
      throw new Error('Teams from different groups are tied on wins, point differential and points scored. Settle the tie (coin toss) before generating.');
    }
    return ranked.map((r) => r.team);
  }
  const byId = new Map(teams.map((t) => [t.id, t]));
  if (order.length !== teams.length || new Set(order).size !== teams.length || !order.every((id) => byId.has(id))) {
    throw new Error('The seeding no longer matches the qualified teams. Check the refreshed list and try again.');
  }
  return order.map((id) => byId.get(id));
}

// Group sizes that differ make win counts unfair to compare.
export function unevenGroups(teamsByLetter) {
  const sizes = new Set([...teamsByLetter.values()].map((list) => list.length));
  return sizes.size > 1;
}

// Everything the first knockout stage needs, from each group's ranked teams
// (Map letter -> rankTeams() output, withdrawn teams already removed) and
// an optional manual order (team ids). Returns:
//   candidates — the teams the organizer orders (6 qualifiers, or the six
//                3rd-place teams), already in the order used
//   seedEntries — [{ seedLabel, source }] for every playoff team row
//   fixtures — [[labelA, labelB]] in match-code order
export function pplFirstStage(poolCount, rankedByLetter, order = null) {
  const at = (letter, rank) => rankedByLetter.get(letter).find((t) => t.rank === rank);
  if (poolCount === 3) {
    const qualifiers = PPL_GROUP_LETTERS[3].flatMap((l) => [at(l, 1), at(l, 2)]);
    const seeds = applyManualOrder(qualifiers, 3, order);
    return {
      candidates: seeds,
      seedEntries: seeds.map((source, i) => ({ seedLabel: `S${i + 1}`, source })),
      fixtures: PPL3_QUARTERFINALS,
    };
  }
  if (poolCount === 6) {
    const letters = PPL_GROUP_LETTERS[6];
    const thirds = letters.map((l) => at(l, 3));
    const orderedThirds = applyManualOrder(thirds, 6, order);
    const advancing = orderedThirds.slice(0, 4).map((t) => letters.find((l) => at(l, 3) === t));
    const fixtures = pplRoundOf16(advancing);
    const labels = new Set(fixtures.flat());
    const seedEntries = [...labels].map((seedLabel) => ({ seedLabel, source: at(seedLabel[0], Number(seedLabel.slice(1))) }));
    return { candidates: orderedThirds, seedEntries, fixtures, advancing };
  }
  throw new Error(`${PPL_LABEL} needs 3 or 6 groups.`);
}

// "A1" -> "1A", "C3" -> "3C", "S3" -> "Seed 3": how the organizer's notes
// name each slot.
export function pplSlotLabel(label) {
  if (typeof label === 'object' && label?.thirdFrom) return `3rd ${label.thirdFrom.split('').join('/')}`;
  if (label.startsWith('S')) return `Seed ${label.slice(1)}`;
  return `${label.slice(1)}${label[0]}`;
}
