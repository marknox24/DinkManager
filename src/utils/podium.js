// Final placings for the awarding ceremony: Champion, 1st runner-up and
// 2nd runner-up, worked out from what the Preview Screen already has — the
// bracket trees (utils/bracketTree.js, utils/doubleElimination.js) for
// knockout formats, the standings for Round Robin. Nothing is shown until
// the champion is known; a 2nd runner-up still to be decided (a Fight for
// 3rd not yet played) is returned as pending.

export const PLACE_LABELS = ['Champion', '1st runner-up', '2nd runner-up'];

const realName = (side) => (side && !side.isPlaceholder && side.label ? side.label : null);

// A box with both teams known and a winner recorded (a double forfeit has no
// winner, so it never counts as decided).
function decided(box) {
  return Boolean(box && box.status === 'completed' && box.winnerSide && realName(box.teamA) && realName(box.teamB));
}
const winnerName = (box) => (box.winnerSide === 'a' ? box.teamA.label : box.teamB.label);
const loserName = (box) => (box.winnerSide === 'a' ? box.teamB.label : box.teamA.label);

function places(champion, runnerUp, third) {
  return [
    { place: 1, label: PLACE_LABELS[0], names: [champion] },
    { place: 2, label: PLACE_LABELS[1], names: [runnerUp] },
    { place: 3, label: PLACE_LABELS[2], names: third.names, pending: third.pending },
  ].filter((p) => p.place < 3 || p.names.length > 0 || p.pending);
}

// Double Elimination tree: the deciding final is the reset when it was
// played, otherwise the Grand Final. 2nd runner-up = loser of the losers final.
function doubleEliminationPodium(tree) {
  if (!tree.champion) return null;
  if (tree.style === 'split') return splitPodium(tree);
  const decider = [...(tree.finals || [])].reverse().map((f) => f.match).find(decided);
  if (!decider) return null;
  const losersFinal = tree.losers?.at(-1)?.matches?.[0];
  const third = decided(losersFinal) ? { names: [loserName(losersFinal)] } : { names: [], pending: Boolean(losersFinal && !losersFinal.isEmpty) };
  return places(winnerName(decider), loserName(decider), third);
}

// Split Double Elimination. With a Grand Final: its winner (or the reset's)
// is Champion, its loser 1st runner-up, and the Upper Final's loser 2nd
// runner-up (they lost only to the Upper champion). Without one, the Upper
// bracket decides the podium like a Single Elimination tree (its own 3rd
// place match, or both semifinal losers). Either way the Lower bracket's
// winner gets their own line under the organizer's prize name, once that
// bracket is decided.
function splitPodium(tree) {
  let list;
  if (tree.grandFinal) {
    const decider = [...(tree.finals || [])].reverse().map((f) => f.match).find(decided);
    if (!decider) return null;
    const upperFinal = tree.rounds?.at(-1)?.matches?.[0];
    const third = decided(upperFinal) ? { names: [loserName(upperFinal)] } : { names: [], pending: false };
    list = places(winnerName(decider), loserName(decider), third);
  } else {
    list = knockoutPodium({ rounds: tree.rounds, thirdPlace: tree.thirdPlace });
  }
  if (!list) return null;
  const lowerFinal = tree.losers?.at(-1)?.matches?.[0];
  if (tree.lowerChampion) list.push({ place: 4, label: tree.lowerPrize, names: [tree.lowerChampion] });
  else if (lowerFinal && !lowerFinal.isEmpty) list.push({ place: 4, label: tree.lowerPrize, names: [], pending: true });
  return list;
}

// Single Elimination tree or playoff ladder: the last round's one match is
// the final. 2nd runner-up = the Fight for 3rd winner when there is one,
// otherwise both semifinal losers share it.
function knockoutPodium(tree) {
  const lastRound = tree.rounds?.at(-1);
  if (!lastRound || lastRound.matches.length !== 1) return null;
  const final = lastRound.matches[0];
  if (!decided(final)) return null;
  let third;
  if (tree.thirdPlace) {
    third = decided(tree.thirdPlace) ? { names: [winnerName(tree.thirdPlace)] } : { names: [], pending: true };
  } else {
    const semis = tree.rounds.length > 1 ? tree.rounds.at(-2).matches : [];
    third = { names: semis.filter(decided).map(loserName) };
  }
  return places(winnerName(final), loserName(final), third);
}

export function podiumFromTree(tree) {
  if (!tree) return null;
  const list = tree.kind === 'double' ? doubleEliminationPodium(tree) : knockoutPodium(tree);
  return list ? { key: tree.key, title: tree.title, places: list } : null;
}

// Round Robin (no playoffs): the top three once every match in the bracket
// is finished. ranked: rankWithWithdrawn output (withdrawn teams have no rank).
export function podiumFromStandings({ key, title, ranked, matches }) {
  const own = (matches || []).filter((m) => m.status !== 'cancelled');
  if (own.length === 0 || own.some((m) => m.status !== 'completed')) return null;
  const byRank = (r) => ranked.find((t) => t.rank === r);
  const top = [1, 2, 3].map(byRank);
  if (!top[0] || !top[1]) return null;
  return {
    key,
    title,
    places: top
      // tied: level with the team just above or below after every
      // tie-breaker, so the organizer settles that place before awarding.
      .map((t, i) => (t ? { place: i + 1, label: PLACE_LABELS[i], names: [t.label], tied: Boolean(t.tiedWithNext || byRank(i)?.tiedWithNext) } : null))
      .filter(Boolean),
  };
}
