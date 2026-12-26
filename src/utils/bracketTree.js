import { isDoubleForfeit, resolveFixture } from './forfeit.js';
import { compareMatchCode, teamLabel } from './match.js';
import { collapseTieMatches } from './teamTies.js';
import {
  expandFirstStageSlots,
  expandSinglePoolSlots,
  isPplPlan,
  PLAYOFF_STAGES,
  POINTS_METRICS,
  semifinalEntrantLabel,
  semifinalPairing,
  semifinalPairs,
  stageMatchCode,
  usesPointsSeeding,
} from './playoffLadder.js';
import { PPL3_QUARTERFINALS, PPL6_QF_FEEDERS, pplRoundOf16, pplSlotLabel } from './pplPreset.js';
import { buildDoubleEliminationTree, isDoubleElimination } from './doubleElimination.js';

// Turns a category's matches into the shape a visual bracket tree can
// render directly — one or more trees (a pure Single Elimination category
// can have several independent brackets; a pool+playoff category always has
// exactly one knockout ladder), each a list of rounds, each round a list of
// matches with real team names where known and placeholder labels
// ("Winner of R1 Match 2") where the match hasn't been generated yet.
//
// Only applies to formats with a knowable bracket shape — Round Robin has
// no tree. Double Elimination's tree comes from utils/doubleElimination.js.

// True for the formats with a bracket picture: Single and Double
// Elimination (see utils/doubleElimination.js), and pool play with a
// knockout stage.
export function bracketTreeApplies(category) {
  return category.format === 'Single Elimination' || isDoubleElimination(category.format) || Boolean(category.playoff_enabled);
}

export function stageLabel(roundIndex, totalRounds) {
  const fromEnd = totalRounds - roundIndex;
  if (fromEnd <= 0) return 'Final';
  if (fromEnd === 1) return 'Semi-Final';
  if (fromEnd === 2) return 'Quarter-Final';
  return `Round of ${2 ** (fromEnd + 1)}`;
}

function sideFromMatch(m, side) {
  const team = side === 'a' ? m.team_a : m.team_b;
  if (!team) return null;
  return { label: teamLabel(team), isPlaceholder: false, teamId: side === 'a' ? m.team_a_id : m.team_b_id };
}

function matchNode({ key, matchCode, m, placeholderA, placeholderB }) {
  if (m) {
    return {
      key,
      matchCode: matchCode ?? m.match_code,
      teamA: sideFromMatch(m, 'a'),
      teamB: sideFromMatch(m, 'b'),
      // Team Event: a meeting shows matches won ("2–0"), not points.
      scoreA: (m.tie_matches ? m.wins_a : m.score_a) ?? null,
      scoreB: (m.tie_matches ? m.wins_b : m.score_b) ?? null,
      winnerSide: m.winner_team_id ? (m.winner_team_id === m.team_a_id ? 'a' : 'b') : null,
      status: m.status,
      resultType: m.result_type ?? 'played',
    };
  }
  return {
    key,
    matchCode: matchCode ?? null,
    teamA: placeholderA ? { label: placeholderA, isPlaceholder: true } : null,
    teamB: placeholderB ? { label: placeholderB, isPlaceholder: true } : null,
    scoreA: null,
    scoreB: null,
    winnerSide: null,
    status: 'projected',
  };
}

// Pure, bracket-agnostic elimination shape: pairs `enteringSlots` entrants
// two at a time, carrying an odd leftover straight through as a bye — the
// exact rule planSingleEliminationRound1 already uses for Round 1, applied
// recursively so later rounds stay consistent with it. Byes beyond Round 1
// aren't attributed to a specific team (Round 1 bye-team identity isn't
// recoverable from match rows alone, since a bye produces no row) — a
// known, documented simplification, not an attempt at full accuracy.
export function projectShape(enteringSlots, startRound) {
  const rounds = [];
  let slots = enteringSlots;
  let round = startRound;
  while (slots > 1) {
    const matches = Math.floor(slots / 2);
    rounds.push({ round, matches });
    slots = matches + (slots % 2);
    round += 1;
  }
  return rounds;
}

function sortedByCreation(list) {
  return [...list].sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '') || String(a.id).localeCompare(String(b.id)));
}

// The teams Round 1 left unpaired, in bye order. Someone who withdrew before
// the draw is left out: the draw never included them, so counting them would
// add a slot the bracket wasn't built with and re-pair everyone after it. A
// team that withdrew after the draw stays, since it really was given a bye —
// resolveFixture closes its next match.
function findByeTeams(round1, bracketTeams) {
  const pairedTeamIds = new Set();
  for (const m of round1) {
    if (m.team_a_id) pairedTeamIds.add(m.team_a_id);
    if (m.team_b_id) pairedTeamIds.add(m.team_b_id);
  }
  const drawnAt = Math.min(...round1.map((m) => new Date(m.created_at).getTime()));
  const missedDraw = (t) => Boolean(t.withdrawn_at) && new Date(t.withdrawn_at).getTime() < drawnAt;
  return sortedByCreation(bracketTeams).filter((t) => !pairedTeamIds.has(t.id) && !missedDraw(t));
}

// Round 1's slots in bracket order: a real match and a bye alternate (one
// real, one bye, one real, one bye, ...) for as long as both remain, so a
// bye recipient faces a REAL contender's winner next round whenever one is
// available, rather than every bye being clustered together to face only
// each other. Byes always outnumber (or tie) real Round 1 matches once any
// bye exists — see the byeCount math in planSingleEliminationRound1 — so
// any leftover byes trail at the end once real matches run out, pairing
// against each other in Round 2. Both the visual tree and real match
// generation (computeReadySingleEliminationMatches) walk this exact same
// order, so they can never disagree about who faces whom.
function interleaveRound1Slots(round1Matches, byeTeams) {
  const slots = [];
  let i = 0;
  let j = 0;
  while (i < round1Matches.length || j < byeTeams.length) {
    if (i < round1Matches.length) slots.push({ kind: 'real', match: round1Matches[i++] });
    if (j < byeTeams.length) slots.push({ kind: 'bye', team: byeTeams[j++] });
  }
  return slots;
}

// One bracket's worth of a pure Single Elimination category — Round 1 is
// whatever real matches exist, interleaved with byes (see
// interleaveRound1Slots); every later round is projected from however many
// Round 1 slots there are (see projectShape) and filled in with real data
// once those matches are generated.
//
// `bracketTeams` (every team row in this bracket, any status) is how byes
// get found: planSingleEliminationRound1 (utils/scheduling.js) pairs teams
// in created_at order and leaves however many teams the bracket's shape
// needs (not just one) unpaired, with no match row at all, so those
// players would otherwise never appear anywhere in the tree. Reproducing
// the exact same ordering here — rather than inventing a different rule —
// means the two can never disagree about who got a bye.
//
// A bye recipient never gets a "vs BYE" box in Round 1 — just their name,
// advancing straight through — and their name shows up immediately in
// whichever Round 2 box they feed into, even before that match has a row
// yet, rather than hiding behind a generic "Winner of..." placeholder.
function buildSingleEliminationTree(bracketLetter, bracketMatches, bracketTeams = []) {
  // A Single Elimination bracket's 3rd-place match (loser of each
  // semifinal) isn't part of the normal round sequence — pull it out
  // before grouping by round_number so it's never mistaken for an extra
  // round, same as buildPlayoffLadderTree already does for its own
  // thirdPlace. See computeReadySingleEliminationMatches for how/when it's
  // created (round_number = final round + 1, a number no real round uses).
  const thirdPlaceMatch = bracketMatches.find((m) => m.playoff_stage === 'third_place');
  const normalMatches = bracketMatches.filter((m) => m.playoff_stage !== 'third_place');

  const round1 = normalMatches.filter((m) => (m.round_number || 1) === 1).sort((a, b) => compareMatchCode(a.match_code, b.match_code));
  if (round1.length === 0) return null;

  const byeTeams = findByeTeams(round1, bracketTeams);
  const round1Slots = interleaveRound1Slots(round1, byeTeams);
  const round1Count = round1Slots.length;

  // Each Round 1 slot's resolved identity, for feeding Round 2's known-team
  // display below: a bye's own team immediately, a real match's winner
  // once it's completed (or unknown — `team: null` — until then).
  const round1Resolved = round1Slots.map((s) => (s.kind === 'bye' ? { team: s.team } : { team: null }));

  const shape = [{ round: 1, matches: round1Count }, ...projectShape(round1Count, 2)];
  const byRound = new Map();
  for (const m of normalMatches) {
    const r = m.round_number || 1;
    if (!byRound.has(r)) byRound.set(r, []);
    byRound.get(r).push(m);
  }
  for (const list of byRound.values()) list.sort((a, b) => compareMatchCode(a.match_code, b.match_code));

  const totalRounds = shape.length;

  // Round 1: a real match renders as a normal 2-player box; a bye renders
  // as a single advancing name, no "vs BYE" row.
  const round1Matches = round1Slots.map((s, i) =>
    s.kind === 'bye'
      ? {
          key: `${bracketLetter}-r1-bye-${i}`,
          matchCode: null,
          teamA: { label: teamLabel(s.team), isPlaceholder: false, teamId: s.team.id },
          teamB: null,
          scoreA: null,
          scoreB: null,
          winnerSide: 'a',
          status: 'bye',
          isBareBye: true,
        }
      : matchNode({ key: `${bracketLetter}-r1-${i}`, m: s.match })
  );

  const rounds = [{ id: `${bracketLetter}-1`, label: stageLabel(1, totalRounds), matches: round1Matches }];
  let prevResolved = round1Resolved;
  let prevLabel = stageLabel(1, totalRounds);
  for (let round = 2; round <= totalRounds; round++) {
    const real = byRound.get(round) || [];
    const count = shape[round - 1].matches;
    const nextResolved = [];
    const matches = Array.from({ length: count }, (_, i) => {
      const m = real[i];
      if (m) {
        nextResolved.push({ team: null });
        return matchNode({ key: `${bracketLetter}-r${round}-${i}`, m });
      }
      // No real row yet — show whichever side(s) are already known by
      // name (a bye that fed straight into this box) and a generic
      // "Winner of..." placeholder for whichever side(s) still depend on
      // an earlier round's result.
      const sideAt = (prevIndex, posInPrevRound) => {
        const known = prevResolved[prevIndex]?.team;
        if (known) return { label: teamLabel(known), isPlaceholder: false, teamId: known.id };
        return { label: `Winner of ${prevLabel} #${posInPrevRound + 1}`, isPlaceholder: true };
      };
      nextResolved.push({ team: null });
      return {
        key: `${bracketLetter}-r${round}-${i}`,
        matchCode: null,
        teamA: sideAt(i * 2, i * 2),
        teamB: sideAt(i * 2 + 1, i * 2 + 1),
        scoreA: null,
        scoreB: null,
        winnerSide: null,
        status: 'projected',
      };
    });
    rounds.push({ id: `${bracketLetter}-${round}`, label: stageLabel(round, totalRounds), matches });
    prevResolved = nextResolved;
    prevLabel = stageLabel(round, totalRounds);
  }

  // A real 4-player semifinal exists in the projected shape whenever the
  // second-to-last round has exactly 2 matches — show the 3rd-place slot
  // (real once decided, a placeholder before that) only then; a bracket
  // too small to ever have a real semifinal (e.g. 3 entrants) has nothing
  // meaningful to show here.
  const hasRealSemifinal = shape.length >= 2 && shape[shape.length - 2].matches === 2;
  const thirdPlace = thirdPlaceMatch
    ? matchNode({ key: `${bracketLetter}-third`, m: thirdPlaceMatch })
    : hasRealSemifinal
      ? matchNode({ key: `${bracketLetter}-third`, placeholderA: 'Loser of Semi-Final 1', placeholderB: 'Loser of Semi-Final 2' })
      : null;

  return { key: bracketLetter, title: `Bracket ${bracketLetter}`, rounds, thirdPlace };
}

// Real bracket progression for one Single Elimination bracket: given its
// current matches (any round, any status, including an existing 3rd-place
// row) and teams, returns every winner-vs-winner pairing that is now fully
// decided but has no match row yet, plus a loser-vs-loser 3rd-place pairing
// once the semifinal resolves — the exact set the caller should insert.
// Pure and bracket-agnostic of persistence; the data layer
// (src/data/bracketsApi.js) is what actually writes these rows after a
// match finishes.
//
// Models each round as an ordered list of slots, each `{ value, loser }`:
// `value` is the team id once that slot is decided (null while pending),
// `loser` is the losing team id ONLY when `value` came from a real,
// completed match — a bye or a still-pending slot has no loser, since
// nobody actually played. Round 1's slots are built by interleaveRound1Slots
// — real match winners (winner_team_id, null if unplayed) alternating with
// bye teams (found exactly as buildSingleEliminationTree finds them, so the
// two can never disagree about slot order) — a bye is decided the instant
// the bracket is drawn, no match needed. To go from round R to R+1, slots pair
// sequentially from the front (0&1, 2&3, ...); an ODD leftover slot has no
// partner and carries straight through, still undecided by anyone, to the
// round AFTER R+1 — this is a real, multi-round bye chain for an unevenly-
// shaped bracket (a non-power-of-two team count drawn under the old rule,
// before byes were rounded up to a full power of two), not a bug: it
// mirrors projectShape's own carry-the-remainder rule, just resolved
// against real teams instead of just a shape. A bracket drawn with the
// current byeCount rule never hits this case — every round is already a
// clean power of two, so the semifinal always has exactly 2 real matches.
//
// A pair only becomes a real match once BOTH its slots are decided; there
// is no column linking a match to the one its winner feeds into, so the
// idempotency check (never recreate a pairing that already has a row) is
// the only available key: round_number + {team_a_id, team_b_id} as a set.
//
// `codeNumber`: the bracket tree's connector lines are drawn purely by
// POSITION — round R's box-pair (2i, 2i+1) is assumed to visually feed
// round R+1's box i — and buildSingleEliminationTree finds "box i of round
// R+1" by sorting that round's matches by match_code. That only lines up
// correctly if match_code order matches position order. It won't if codes
// are just handed out in the order pairings happen to become ready: a bye
// pairing can resolve (and so get inserted, and numbered) before an
// adjacent real match that's still being played, landing a LOWER number on
// a visually-LATER box and pointing every connector at the wrong match. So
// each ready entry carries its own `codeNumber` — position-based, not
// discovery-order-based — for the caller to use when assigning match_code:
// round 1's real matches already consume codes 1..round1.length (assigned
// positionally by planSingleEliminationRound1); round 2 continues right
// after that, position i getting `round1.length + i + 1`; each later round
// continues after the FULL previous round's position count (every round
// after Round 1 is all real matches, no byes, by construction — see the
// byeCount rule above). The Final gets position 0 of its round; 3rd place,
// generated alongside it, is numbered right after.
//
// 3rd place: the step that's about to produce the Final (exactly 2 slots
// left) is the semifinal. When BOTH of those slots have a real `loser` —
// i.e. both semifinalists actually played their way in, rather than one
// arriving via a bye/carry with nobody to send to 3rd — also emit a
// loser-vs-loser pairing tagged `playoff_stage: 'third_place'`, at
// `round_number: finalRound + 1` (a number no real round ever uses, so it
// gets its own Match List section instead of colliding with the Final's).
//
// Forfeits: a double-forfeited match is decided with nobody to send on, so
// its slot is `dead` — distinct from a pending slot, which also has no
// `value`. `dead` holds a team from that match to stand in on the next row
// (matches need two teams) and `deadLoser` the other, for the 3rd-place
// row. A pair with a dead side, or a withdrawn team, comes back carrying
// resolveFixture's completed-forfeit columns, so the caller can insert it
// closed and the winner moves straight on.
export function computeReadySingleEliminationMatches(bracketMatches, bracketTeams = []) {
  const byRound = new Map();
  for (const m of bracketMatches) {
    const r = m.round_number || 1;
    if (!byRound.has(r)) byRound.set(r, []);
    byRound.get(r).push(m);
  }
  for (const list of byRound.values()) list.sort((a, b) => compareMatchCode(a.match_code, b.match_code));

  const round1 = byRound.get(1) || [];
  if (round1.length === 0) return [];

  const byeTeams = findByeTeams(round1, bracketTeams);

  const withdrawnIds = new Set(bracketTeams.filter((t) => t.withdrawn_at).map((t) => t.id));
  const loserOf = (m) => (m.winner_team_id === m.team_a_id ? m.team_b_id : m.team_a_id);
  const slotFromMatch = (m) => {
    if (m.status !== 'completed') return { value: null, loser: null };
    if (isDoubleForfeit(m)) return { value: null, loser: null, dead: m.team_a_id, deadLoser: m.team_b_id };
    return { value: m.winner_team_id, loser: loserOf(m) };
  };
  // Only the forfeit columns: a normal pairing's entry stays as it was, and
  // the caller supplies 'scheduled'.
  const fixtureFields = (args) => {
    const { status, team_a_id: _a, team_b_id: _b, ...forfeit } = resolveFixture({ ...args, withdrawnIds });
    return status === 'completed' ? { status, ...forfeit } : {};
  };

  let slots = interleaveRound1Slots(round1, byeTeams).map((s) => (s.kind === 'bye' ? { value: s.team.id, loser: null } : slotFromMatch(s.match)));

  const ready = [];
  let round = 1;
  let codeOffset = round1.length;
  while (slots.length > 1) {
    const nextRound = round + 1;
    const pairCount = Math.floor(slots.length / 2);
    const nextSlots = [];
    const existingNextRound = byRound.get(nextRound) || [];
    const isSemifinalStep = slots.length === 2;
    for (let i = 0; i < pairCount; i++) {
      const a = slots[i * 2];
      const b = slots[i * 2 + 1];
      const teamA = a.value ?? a.dead;
      const teamB = b.value ?? b.dead;
      if (teamA == null || teamB == null) {
        nextSlots.push({ value: null, loser: null });
        continue;
      }
      const existing = existingNextRound.find((m) => (m.team_a_id === teamA && m.team_b_id === teamB) || (m.team_a_id === teamB && m.team_b_id === teamA));
      if (existing) {
        nextSlots.push(slotFromMatch(existing));
      } else {
        ready.push({
          round_number: nextRound,
          team_a_id: teamA,
          team_b_id: teamB,
          codeNumber: codeOffset + i + 1,
          ...fixtureFields({ teamA, teamB, deadA: a.dead != null, deadB: b.dead != null }),
        });
        nextSlots.push({ value: null, loser: null });
      }

      const loserA = a.loser ?? a.deadLoser;
      const loserB = b.loser ?? b.deadLoser;
      if (isSemifinalStep && loserA != null && loserB != null) {
        const thirdPlaceRound = byRound.get(nextRound + 1) || [];
        const thirdPlaceExists = thirdPlaceRound.some(
          (m) => m.playoff_stage === 'third_place' && ((m.team_a_id === loserA && m.team_b_id === loserB) || (m.team_a_id === loserB && m.team_b_id === loserA))
        );
        if (!thirdPlaceExists) {
          ready.push({
            round_number: nextRound + 1,
            team_a_id: loserA,
            team_b_id: loserB,
            playoff_stage: 'third_place',
            codeNumber: codeOffset + pairCount + 1,
            ...fixtureFields({ teamA: loserA, teamB: loserB, deadA: a.deadLoser != null, deadB: b.deadLoser != null }),
          });
        }
      }
    }
    // A carried-through slot's `loser` must NOT survive the carry — nobody
    // played this round, so whatever they won last round is not "this
    // round's semifinal" and must never resurface as a 3rd-place
    // contender. Only `value` (who they are) carries forward, or `dead` if
    // nobody is left to carry.
    if (slots.length % 2 === 1) {
      const carried = slots[slots.length - 1];
      nextSlots.push({ value: carried.value, loser: null, ...(carried.dead != null ? { dead: carried.dead } : {}) });
    }
    slots = nextSlots;
    round = nextRound;
    codeOffset += pairCount;
  }
  return ready;
}

// True once a team has lost a completed match inside its own bracket — a
// bye or an unplayed match never counts, only an actual result with someone
// else's name on `winner_team_id`.
function teamIsEliminated(teamId, bracketMatches) {
  return bracketMatches.some(
    (m) => m.status === 'completed' && (isDoubleForfeit(m) || (m.winner_team_id && m.winner_team_id !== teamId)) && (m.team_a_id === teamId || m.team_b_id === teamId)
  );
}

// Every registered team in a Single Elimination category, grouped by
// bracket in seed order — independent of whether the organizer has drawn
// Round 1 yet, and independent of whether a given team shows up in any
// match row (a bye never does). This is the direct fix for "players should
// be able to see every participant": the tree above only ever shows teams
// once matches exist to put them in; this list never waits for that.
// `categoryMatches` (optional) is how each entrant's `status` is known —
// 'eliminated' once they've lost a completed match in their own bracket,
// 'alive' otherwise — so the roster can mark players as they crash out
// without ever removing anyone from the list.
function buildEntrantList(categoryTeams, categoryMatches = []) {
  const byBracket = new Map();
  for (const t of categoryTeams) {
    if (!byBracket.has(t.bracket_letter)) byBracket.set(t.bracket_letter, []);
    byBracket.get(t.bracket_letter).push(t);
  }
  const matchesByBracket = new Map();
  for (const m of categoryMatches) {
    if (!matchesByBracket.has(m.bracket_letter)) matchesByBracket.set(m.bracket_letter, []);
    matchesByBracket.get(m.bracket_letter).push(m);
  }
  return [...byBracket.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([letter, teamsInBracket]) => ({
      bracketLetter: letter,
      teams: sortedByCreation(teamsInBracket).map((t, i) => ({
        seed: i + 1,
        label: teamLabel(t),
        id: t.id,
        status: teamIsEliminated(t.id, matchesByBracket.get(letter) || []) ? 'eliminated' : 'alive',
      })),
    }));
}

// The knockout ladder a pool-play category crosses over into — same shape
// deriveLadder/generateStageMatches already use, just rendered as a tree
// instead of the vertical timeline the Playoff Stages editor shows
// organizers. `ladder` is categoryLadder(category) — computed by the
// caller so this module takes plain data, not a live category row.
// `pointsSeeding` ({ pairing, metric }) replaces the placeholders of a
// points-seeded semifinal with "Seed n" ones (pool-rank ones when the
// semifinals open the knockout, "Winner of QF1" ones when they follow it).
// Such a semifinal doesn't pair the earlier winners in bracket order, so
// until it's drawn its round is marked `unlinked` (no lines into it), and
// once it's drawn the rounds before it are reordered to match it.
function buildPlayoffLadderTree({ ladder, poolPairs, poolCount, advancePerPool, matches, pointsSeeding = null, semiPairs = null }) {
  if (!ladder?.valid || ladder.levels.length === 0) return null;
  const poMatches = matches.filter((m) => m.bracket_letter === 'PO' && m.status !== 'canceled');
  const byStage = new Map();
  for (const m of poMatches) {
    if (!byStage.has(m.playoff_stage)) byStage.set(m.playoff_stage, []);
    byStage.get(m.playoff_stage).push(m);
  }
  for (const list of byStage.values()) list.sort((a, b) => compareMatchCode(a.match_code, b.match_code));

  // One entry per box, column by column: the match row, or undefined.
  const treeLevels = ladder.levels.filter((level) => level.kind !== 'third_place'); // rendered as a side note, not a tree column — see thirdPlaceRow below
  const boxes = treeLevels.map((level) => Array.from({ length: level.matchCount }, (_, i) => (byStage.get(level.kind) || [])[i]));
  if (pointsSeeding) {
    for (let k = treeLevels.findIndex((l) => l.kind === 'semifinal'); k > 0; k--) boxes[k - 1] = feederOrder(boxes[k - 1], boxes[k]);
  }

  const semisFirst = ladder.levels[0].kind === 'semifinal';
  const firstSlots = pointsSeeding && semisFirst
    ? pointsSeeding.pairing.matches.map(([a, b]) => ({ a: { seed: a }, b: { seed: b } }))
    : poolCount === 1
      ? expandSinglePoolSlots('A', advancePerPool)
      : expandFirstStageSlots(poolPairs, advancePerPool);
  const slotLabel = (slot) => (slot.seed ? `Seed ${slot.seed} · ${POINTS_METRICS[pointsSeeding.metric].short}` : `Pool ${slot.letter} · Rank ${slot.rank}`);

  const rounds = treeLevels.map((level, levelIndex) => {
    const real = boxes[levelIndex];
    const isFirst = levelIndex === 0;
    const matches = Array.from({ length: level.matchCount }, (_, i) => {
      const m = real[i];
      let placeholderA = null;
      let placeholderB = null;
      if (!m) {
        if (isFirst) {
          // Each slot is one whole fixture, so box i is simply slot i.
          placeholderA = firstSlots[i] ? slotLabel(firstSlots[i].a) : null;
          placeholderB = firstSlots[i] ? slotLabel(firstSlots[i].b) : null;
        } else if (pointsSeeding && level.kind === 'semifinal') {
          // Who plays whom depends on round-robin point differential, so
          // the fixture can only be described by seed until it is generated.
          const [a, b] = pointsSeeding.pairing.matches[i] || [];
          placeholderA = a ? slotLabel({ seed: a }) : null;
          placeholderB = b ? slotLabel({ seed: b }) : null;
        } else {
          const prevKind = ladder.levels[levelIndex - 1].kind;
          placeholderA = `Winner of ${stageMatchCode(prevKind, i * 2 + 1)}`;
          placeholderB = `Winner of ${stageMatchCode(prevKind, i * 2 + 2)}`;
        }
      }
      // A box without a row yet still needs its code: the next round's
      // "Winner of SF1" has to point at something called SF1.
      const matchCode = m ? undefined : stageMatchCode(level.kind, i + 1);
      return matchNode({ key: `po-${level.kind}-${i}`, matchCode, m, placeholderA, placeholderB });
    });
    const unlinked = Boolean(pointsSeeding) && level.kind === 'semifinal' && !isFirst && !real.some(Boolean);
    return { id: `po-${level.kind}`, label: PLAYOFF_STAGES[level.kind]?.label || level.kind, matches, ...(unlinked ? { unlinked: true } : {}) };
  });

  // A semifinal crossover (saved, or as actually drawn): the semifinal boxes
  // say whose winners meet, and every earlier column is reordered so each
  // box still sits beside the one it meets and the lines join up.
  const sfIndex = treeLevels.findIndex((l) => l.kind === 'semifinal');
  if (semiPairs && sfIndex > 0) {
    const pairs = drawnSemifinalPairs(byStage.get('semifinal') || [], byStage.get(treeLevels[sfIndex - 1].kind) || [], new Map()) || semiPairs;
    rounds[sfIndex].matches = rounds[sfIndex].matches.map((node, i) =>
      node.status === 'projected' ? { ...node, teamA: entrantPlaceholder(pairs[i][0]), teamB: entrantPlaceholder(pairs[i][1]) } : node
    );
    let codes = pairs.flat();
    for (let k = sfIndex - 1; k >= 0; k--) {
      rounds[k].matches = reorderColumn(rounds[k].matches, codes);
      if (k > 0) {
        const prevKind = treeLevels[k - 1].kind;
        codes = codes.flatMap((c) => [stageMatchCode(prevKind, codeNumber(c) * 2 - 1), stageMatchCode(prevKind, codeNumber(c) * 2)]);
      }
    }
  }

  const thirdPlaceLevel = ladder.levels.find((l) => l.kind === 'third_place');
  const thirdPlace = thirdPlaceLevel
    ? matchNode({ key: 'po-third', m: (byStage.get('third_place') || [])[0], placeholderA: 'Loser of SF1', placeholderB: 'Loser of SF2' })
    : null;

  return { key: 'PO', title: 'Playoffs', rounds, thirdPlace };
}

// Who actually met in drawn semifinals, as entrant pairs ([['QF1','QF3'],
// ...], or 'S1' for a seed that waited with a bye) — so the tree follows a
// crossover changed on the day, not just the saved one. Null until both
// semifinals exist and every side can be traced.
function drawnSemifinalPairs(sfMatches, priorMatches, seedByTeamId) {
  if (sfMatches.length !== 2) return null;
  const advancedFrom = (m) => (isDoubleForfeit(m) ? m.team_a_id : m.winner_team_id);
  const entrantOf = (teamId) => seedByTeamId.get(teamId) || priorMatches.find((p) => advancedFrom(p) === teamId)?.match_code || null;
  const pairs = sfMatches.map((m) => [entrantOf(m.team_a_id), entrantOf(m.team_b_id)]);
  return pairs.flat().every(Boolean) ? pairs : null;
}

const codeNumber = (code) => Number(code.match(/(\d+)$/)?.[1]);

function reorderColumn(nodes, codes) {
  const byCode = new Map(nodes.map((n) => [n.matchCode, n]));
  return codes.every((c) => byCode.has(c)) && codes.length === nodes.length ? codes.map((c) => byCode.get(c)) : nodes;
}

const entrantPlaceholder = (entrant, seedNames) =>
  seedNames?.get(entrant) ? { label: seedNames.get(entrant) } : { label: semifinalEntrantLabel(entrant), isPlaceholder: true };

// The "PPL 3 brackets RR" tree. Its fixtures come from utils/pplPreset.js
// rather than bracket order, so each column is laid out to match who feeds
// whom: with 6 groups the Round of 16 is shown in the order its winners meet
// (R16-1 next to R16-6, R16-5 next to R16-7, ...); with 3 groups the first
// column also holds a box for each seed waiting in the semifinals, beside the
// quarterfinal whose winner it meets, so the usual two-into-one lines still
// apply. The semifinals follow the semifinal crossover (`semiPairs`), or who
// actually met once they're drawn. `seedNames` maps a seed label ("S1") to
// its team's name once drawn; `seedByTeamId` maps the other way.
function buildPplTree({ ladder, poolCount, matches, seedNames, seedByTeamId, semiPairs }) {
  const poMatches = matches.filter((m) => m.bracket_letter === 'PO' && m.status !== 'canceled');
  const byCode = new Map(poMatches.map((m) => [m.match_code, m]));
  const ofStage = (kind) => poMatches.filter((m) => m.playoff_stage === kind).sort((a, b) => compareMatchCode(a.match_code, b.match_code));
  const box = (kind, code, placeholders) => {
    const m = byCode.get(code);
    const [a, b] = placeholders || [];
    return matchNode({ key: `po-${kind}-${code}`, matchCode: m ? undefined : code, m, placeholderA: a, placeholderB: b });
  };
  const byeBox = (seed) => ({
    key: `po-bye-${seed}`,
    isBye: true,
    matchCode: seed,
    teamA: entrantPlaceholder(seed, seedNames),
    teamB: null,
    byeNote: 'Bye to the Semifinals',
    scoreA: null,
    scoreB: null,
    winnerSide: null,
    status: 'bye',
  });

  const pairs = drawnSemifinalPairs(ofStage('semifinal'), ofStage('quarterfinal'), seedByTeamId) || semiPairs;
  const qfBox = (code) => {
    const n = codeNumber(code);
    const placeholders = poolCount === 3 ? PPL3_QUARTERFINALS[n - 1].map(pplSlotLabel) : PPL6_QF_FEEDERS[n - 1].map((c) => `Winner of ${c}`);
    return box('quarterfinal', code, placeholders);
  };
  const r16 = pplRoundOf16();
  const r16Box = (code) => box('round_of_16', code, r16[codeNumber(code) - 1].map(pplSlotLabel));
  const sfEntrants = pairs.flat();

  const columns = {
    round_of_16: () => sfEntrants.flatMap((qf) => PPL6_QF_FEEDERS[codeNumber(qf) - 1]).map(r16Box),
    quarterfinal: () => sfEntrants.map((e) => (e.startsWith('S') ? byeBox(e) : qfBox(e))),
    semifinal: () =>
      pairs.map(([a, b], i) => {
        const node = box('semifinal', `SF${i + 1}`, [semifinalEntrantLabel(a), semifinalEntrantLabel(b)]);
        if (node.status === 'projected') {
          node.teamA = entrantPlaceholder(a, seedNames);
          node.teamB = entrantPlaceholder(b, seedNames);
        }
        return node;
      }),
    final: () => [box('final', 'F', ['Winner of SF1', 'Winner of SF2'])],
  };
  const treeLevels = ladder.levels.filter((l) => l.kind !== 'third_place');
  const rounds = treeLevels.map((level) => ({ id: `po-${level.kind}`, label: PLAYOFF_STAGES[level.kind]?.label || level.kind, matches: columns[level.kind]() }));

  const thirdPlace = ladder.levels.some((l) => l.kind === 'third_place')
    ? matchNode({ key: 'po-third', m: byCode.get('3RD'), placeholderA: 'Loser of SF1', placeholderB: 'Loser of SF2' })
    : null;
  return { key: 'PO', title: 'Playoffs', rounds, thirdPlace };
}

// The previous round's matches reordered so that each next-round box is fed
// by the two boxes beside it: box 2j holds the match the team in box j's
// side A came through, box 2j+1 side B's. Unchanged until the next round has
// been drawn; anything that can't be matched keeps its bracket-order place.
function feederOrder(prev, next) {
  if (!next.some(Boolean) || !prev.every(Boolean)) return prev;
  const advancedFrom = (m) => (isDoubleForfeit(m) ? m.team_a_id : m.winner_team_id);
  const placed = new Array(prev.length).fill(undefined);
  const used = new Set();
  next.forEach((m, j) => {
    if (!m) return;
    [m.team_a_id, m.team_b_id].forEach((team, side) => {
      const feeder = team ? prev.find((p) => !used.has(p) && advancedFrom(p) === team) : null;
      if (feeder && placed[2 * j + side] === undefined) {
        placed[2 * j + side] = feeder;
        used.add(feeder);
      }
    });
  });
  const rest = prev.filter((p) => !used.has(p));
  return placed.map((p) => p ?? rest.shift());
}

// False while a tree is nothing but projected placeholders — a playoff
// ladder whose first stage hasn't been generated yet. A split Double
// Elimination counts its placement round too: with no byes, its Upper bracket
// is all placeholders until that round is over.
export function treeHasRealMatch(tree) {
  return [...(tree.placement || []), ...tree.rounds].some((round) => round.matches.some((m) => m.status !== 'projected'));
}

// categories: category rows, each optionally carrying `ladder` (the caller
// computes categoryLadder(category) — same convention utils/timetable.js
// already uses for the same reason: keep this file free of Supabase imports
// beyond the pure helpers it borrows from utils/playoffLadder.js).
// matches: every match in the event, same shape listScheduleMatchesForEvent
// / listMatchesForCategory already produce (team_a/team_b embedded,
// bracket_letter, category_id, playoff_stage).
// teams: every team in the event, same shape listTeamsForEvent produces
// (bracket_letter, category_id attached the same way as matches above).
// Optional — omitting it only loses bye visibility and the entrant list,
// the tree itself still builds from matches alone.
export function buildBracketTreesForCategory(category, matches, teams = []) {
  if (!bracketTreeApplies(category)) return { applicable: false, trees: [], entrants: [] };
  // `category_id` is a synthetic field some callers attach (e.g.
  // listScheduleMatchesForEvent, for an event-wide list spanning every
  // category) — the matches/teams tables themselves have no such column,
  // only bracket_id. A caller that already scoped its query to one category
  // (the Preview Screen's listMatchesForCategory/snapshot) never attaches
  // it, so a missing category_id is treated as "already this category"
  // rather than filtered out.
  const belongsToCategory = (row) => row.category_id == null || row.category_id === category.id;
  // Team Event: one box per meeting (its "not needed" Mixed is dropped
  // with the other canceled rows first, so a 2-0 meeting counts as decided).
  const categoryMatches = collapseTieMatches(matches.filter((m) => belongsToCategory(m) && m.status !== 'canceled'));
  const categoryTeams = teams.filter(belongsToCategory);

  // A category switched to Single Elimination after once having pool play +
  // playoffs configured can still carry a stale playoff_enabled flag (the
  // editor hides that section for this format, but doesn't clear the field)
  // — without this guard it would render the leftover "Playoffs" ladder
  // tree instead of its real Single Elimination bracket.
  if (category.playoff_enabled && category.ladder?.valid && category.format !== 'Single Elimination' && !isDoubleElimination(category.format) && isPplPlan(category)) {
    const seeds = categoryTeams.filter((t) => t.bracket_letter === 'PO' && /^S[12]$/.test(t.seed_label || ''));
    const tree = buildPplTree({
      ladder: category.ladder,
      poolCount: category.playoff_pool_count,
      matches: categoryMatches,
      seedNames: new Map(seeds.map((t) => [t.seed_label, teamLabel(t)])),
      seedByTeamId: new Map(seeds.map((t) => [t.id, t.seed_label])),
      semiPairs: semifinalPairs(category, category.ladder),
    });
    return { applicable: true, trees: tree ? [tree] : [], entrants: [] };
  }

  if (category.playoff_enabled && category.ladder?.valid && category.format !== 'Single Elimination' && !isDoubleElimination(category.format)) {
    const tree = buildPlayoffLadderTree({
      ladder: category.ladder,
      poolPairs: category.playoff_pool_pairs || [],
      poolCount: category.playoff_pool_count,
      advancePerPool: category.playoff_advance_per_pool,
      matches: categoryMatches,
      pointsSeeding: usesPointsSeeding(category, category.ladder)
        ? { pairing: semifinalPairing(category), metric: category.playoff_points_metric === 'average' ? 'average' : 'total' }
        : null,
      semiPairs: usesPointsSeeding(category, category.ladder) ? null : semifinalPairs(category, category.ladder),
    });
    // Entrants aren't shown for playoff-ladder categories — their full
    // roster is already visible via the pool standings table and the
    // Registered Players tab (see the plan's non-goals).
    return { applicable: true, trees: tree ? [tree] : [], entrants: [] };
  }

  // Double Elimination: one tree per bracket, winners and losers sides plus
  // the finals (see buildDoubleEliminationTree).
  if (isDoubleElimination(category.format)) {
    const letters = [...new Set(categoryMatches.map((m) => m.bracket_letter))].sort();
    const trees = letters
      .map((letter) =>
        buildDoubleEliminationTree(
          letter,
          categoryMatches.filter((m) => m.bracket_letter === letter),
          categoryTeams.filter((t) => t.bracket_letter === letter),
          { lowerPrize: category.elim_lower_prize }
        )
      )
      .filter(Boolean);
    return { applicable: true, trees, entrants: [] };
  }

  if (category.format === 'Single Elimination') {
    const letters = [...new Set(categoryMatches.map((m) => m.bracket_letter))].sort();
    const trees = letters
      .map((letter) => buildSingleEliminationTree(letter, categoryMatches.filter((m) => m.bracket_letter === letter), categoryTeams.filter((t) => t.bracket_letter === letter)))
      .filter(Boolean);
    return { applicable: true, trees, entrants: buildEntrantList(categoryTeams, categoryMatches) };
  }

  return { applicable: false, trees: [], entrants: [] };
}
