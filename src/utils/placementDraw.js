import { SPLIT, SPLIT_MIN_TEAMS, elimStyle, planRound1 } from './doubleElimination.js';
import { isDoubleElimination } from './formats.js';
import { shuffle } from './randomizer.js';

// The placement-round draw of a "Split after Round 1" Double Elimination
// category: one bracket, drawn as who plays whom in the placement round.
export function usesPlacementDraw(category) {
  return isDoubleElimination(category?.format) && elimStyle(category) === SPLIT;
}

export const PLACEMENT_MIN_TEAMS = SPLIT_MIN_TEAMS;

export function teamNameOf(entry) {
  return entry.player2_name ? `${entry.player_name} & ${entry.player2_name}` : entry.player_name;
}

const clubOf = (entry) => (entry.club_name || '').trim().toLowerCase();

// The placement matches a draw order will create, straight from the planner
// that creates them, so what the show announces is what gets saved.
// Returns { matches: [{ a, b }], bye: entry | null }.
export function placementMatches(order) {
  const byId = new Map(order.map((e) => [e.id, e]));
  const { ready, byeSeeds } = planRound1(order.map((e) => e.id), { style: SPLIT });
  return {
    matches: ready.map((r) => ({ a: byId.get(r.team_a_id), b: byId.get(r.team_b_id) })),
    bye: byeSeeds.length ? order[byeSeeds[0] - 1] : null,
  };
}

// A random draw order for the bracket. Unless clubmates may meet, a match
// between two of the same club is broken up by swapping its second team with
// another match's, wherever that leaves fewer such matches.
export function drawPlacement(entries, { allowSameClub = false } = {}) {
  const order = shuffle(entries);
  if (allowSameClub) return order;
  const base = order.length % 2;
  const half = Math.floor(order.length / 2);
  const clash = (i) => {
    const club = clubOf(order[base + i]);
    return club && club === clubOf(order[base + half + i]) ? 1 : 0;
  };
  for (let i = 0; i < half; i++) {
    if (!clash(i)) continue;
    for (const j of shuffle(Array.from({ length: half }, (_, k) => k))) {
      if (j === i) continue;
      const x = base + half + i;
      const y = base + half + j;
      const before = clash(i) + clash(j);
      [order[x], order[y]] = [order[y], order[x]];
      if (clash(i) + clash(j) < before) break;
      [order[x], order[y]] = [order[y], order[x]];
    }
  }
  return order;
}

// Whether any match of the category has been started or scored: from then on
// the placement round can't be drawn again (the database refuses too, see
// reset_category_matchlist).
export function placementStarted(matches) {
  return matches.some((m) => m.status === 'in_progress' || m.started_at != null || m.score_a != null || m.score_b != null);
}
