// Live rally scoring for traditional side-out pickleball (singles + doubles).
//
// The rally log ([{ winner: 'A' | 'B', at }]) is the only stored state —
// everything else (score, who serves, server 1 vs 2, which court each player
// stands in, stats) is replayed from it. That makes Undo exact (drop the last
// rally) and means the stats can never drift from the score.
//
// Rules modelled:
// - Only the serving team scores. When it wins a rally its two players swap
//   sides (doubles); the receiving team never moves.
// - Doubles: server 1 loses a rally → partner serves as server 2; server 2
//   loses → side-out. The new server 1 is whoever stands in the right court.
// - The game opens at 0-0-2: the first serving team gets one server only.
// - Singles: the server loses → side-out; serve from the right on an even
//   score, from the left on an odd score.
// - The game ends once a team reaches the target with a lead of `winBy`.
//
// The log also holds umpire actions besides rallies (entries without a
// `type` are rallies, so older saved games still replay):
//   { type: 'timeout', team }      one of the team's timeouts (setup.timeouts)
//   { type: 'switch_ends' }        the teams changed ends (flips the screen)
//   { type: 'side_out' }           a forced side-out, whatever the server number
//   { type: 'stack', team, right }  the team is stacking: player `right` plays
//                                  the right side whatever the score (null =
//                                  stops). Only changes where the court shows
//                                  them; who serves/receives from which court
//                                  still follows the rules.
//   { type: 'set_server', player } the serve moves to that player of the
//                                  serving team; if needed the pair swap
//                                  courts so they serve from the right side

export const TEAMS = ['A', 'B'];
export const other = (team) => (team === 'A' ? 'B' : 'A');

export const DEFAULT_SETUP = {
  type: 'doubles',
  target: 11,
  // 1 = sudden death (first to the target wins), 2 = slide 2 (win by 2).
  winBy: 1,
  teams: {
    A: { name: 'Team A', players: ['Player 1', 'Player 2'] },
    B: { name: 'Team B', players: ['Player 3', 'Player 4'] },
  },
  firstServer: 'A',
  // Index (0/1) of the player starting in the right court, per team.
  startRight: { A: 0, B: 0 },
  timeouts: 0,
};

export const eventType = (e) => e?.type || 'rally';
// The midpoint where the teams change ends in a single game: 6 in a game
// to 11, 8 to 15, 11 to 21.
export const switchPoint = (target = 11) => Math.ceil(target / 2);

function initialState(setup) {
  const doubles = setup.type === 'doubles';
  const positions = {
    A: doubles ? [setup.startRight?.A ?? 0, 1 - (setup.startRight?.A ?? 0)] : [0],
    B: doubles ? [setup.startRight?.B ?? 0, 1 - (setup.startRight?.B ?? 0)] : [0],
  };
  const servingTeam = setup.firstServer === 'B' ? 'B' : 'A';
  return {
    score: { A: 0, B: 0 },
    positions, // positions[team] = [playerInRightCourt, playerInLeftCourt]
    servingTeam,
    serverNumber: doubles ? 2 : 1,
    serverPlayer: positions[servingTeam][0],
    opening: true, // still in the 0-0-2 first service turn
    turn: 1,
    timeouts: { A: 0, B: 0 },
    stack: { A: null, B: null },
    endsSwapped: false,
    switchDue: false,
    switchDone: false,
  };
}

function sideOf(state, setup) {
  if (setup.type !== 'doubles') return state.score[state.servingTeam] % 2 === 0 ? 'right' : 'left';
  return state.positions[state.servingTeam][0] === state.serverPlayer ? 'right' : 'left';
}

export function isGameOver(score, setup) {
  const { target = 11, winBy = 2 } = setup;
  const hi = Math.max(score.A, score.B);
  return hi >= target && Math.abs(score.A - score.B) >= winBy;
}

export function replay(setup, rallies = []) {
  const doubles = setup.type === 'doubles';
  const maxTimeouts = setup.timeouts ?? 2;
  const mid = switchPoint(setup.target);
  let s = initialState(setup);
  const annotated = [];
  let winner = null;
  let lastEvent = null;
  let switchJustDue = false;

  for (const rally of rallies) {
    if (winner) break; // ignore anything logged after the game ended
    const type = eventType(rally);
    switchJustDue = false;

    if (type === 'timeout') {
      const team = rally.team === 'B' ? 'B' : 'A';
      if (s.timeouts[team] < maxTimeouts) {
        s = { ...s, timeouts: { ...s.timeouts, [team]: s.timeouts[team] + 1 } };
        lastEvent = { ...rally, type };
      }
      continue;
    }
    if (type === 'stack') {
      const team = rally.team === 'B' ? 'B' : 'A';
      if (doubles) {
        const right = rally.right === 0 || rally.right === 1 ? rally.right : null;
        s = { ...s, stack: { ...s.stack, [team]: right } };
        lastEvent = { ...rally, type, team, right };
      }
      continue;
    }
    if (type === 'switch_ends') {
      s = { ...s, endsSwapped: !s.endsSwapped, switchDone: s.switchDone || s.switchDue, switchDue: false };
      lastEvent = { ...rally, type };
      continue;
    }
    if (type === 'side_out') {
      const servingTeam = other(s.servingTeam);
      s = { ...s, servingTeam, serverNumber: 1, serverPlayer: s.positions[servingTeam][0], opening: false, turn: s.turn + 1 };
      lastEvent = { ...rally, type };
      continue;
    }
    if (type === 'set_server') {
      const player = rally.player === 1 ? 1 : 0;
      if (doubles && player !== s.serverPlayer) {
        const side = sideOf(s, setup);
        const team = s.servingTeam;
        const positions = { ...s.positions, [team]: side === 'right' ? [player, 1 - player] : [1 - player, player] };
        s = { ...s, positions, serverPlayer: player };
        lastEvent = { ...rally, type, player };
      }
      continue;
    }

    const before = {
      servingTeam: s.servingTeam,
      serverNumber: s.serverNumber,
      serverPlayer: s.serverPlayer,
      side: sideOf(s, setup),
      opening: s.opening,
      turn: s.turn,
    };
    let outcome;
    const score = { ...s.score };
    const positions = { A: [...s.positions.A], B: [...s.positions.B] };
    let { servingTeam, serverNumber, serverPlayer, opening, turn } = s;

    if (rally.winner === servingTeam) {
      outcome = 'point';
      score[servingTeam] += 1;
      if (doubles) positions[servingTeam].reverse();
    } else if (doubles && serverNumber === 1) {
      outcome = 'to_second_server';
      serverNumber = 2;
      serverPlayer = 1 - serverPlayer;
    } else {
      outcome = 'side_out';
      servingTeam = other(servingTeam);
      serverNumber = 1;
      serverPlayer = positions[servingTeam][0];
      opening = false;
      turn += 1;
    }

    let { switchDue, switchDone } = s;
    if (isGameOver(score, setup)) winner = score.A > score.B ? 'A' : 'B';
    else if (!switchDue && !switchDone && Math.max(score.A, score.B) >= mid) {
      switchDue = true;
      switchJustDue = true;
    }
    s = { ...s, score, positions, servingTeam, serverNumber, serverPlayer, opening, turn, switchDue, switchDone };
    const entry = { ...rally, ...before, outcome, scoreAfter: { ...score } };
    annotated.push(entry);
    lastEvent = { ...entry, type: 'rally' };
  }

  const { target = 11, winBy = 2 } = setup;
  const srv = s.servingTeam;
  const nextScore = { ...s.score, [srv]: s.score[srv] + 1 };
  const gamePoint = !winner && isGameOver(nextScore, setup);
  const side = sideOf(s, setup);
  const receivingTeam = other(srv);
  // The serve goes diagonally: from the right court to the receiver standing
  // in their own right court, from the left to their left.
  const receiverPlayer = doubles ? s.positions[receivingTeam][side === 'right' ? 0 : 1] : 0;

  // The base player is the one who started the game in the right court. With
  // side-out scoring a team's base is back in the right court whenever that
  // team's own score is even: the quickest check for stacking teams.
  const base = { A: setup.startRight?.A ?? 0, B: setup.startRight?.B ?? 0 };
  const baseSide = doubles
    ? { A: s.positions.A[0] === base.A ? 'right' : 'left', B: s.positions.B[0] === base.B ? 'right' : 'left' }
    : { A: null, B: null };

  return {
    ...s,
    side,
    base,
    baseSide,
    receivingTeam,
    receiverPlayer,
    receiverSide: side,
    gameOver: Boolean(winner),
    winner,
    gamePoint,
    target,
    winBy,
    maxTimeouts,
    timeoutsLeft: { A: maxTimeouts - s.timeouts.A, B: maxTimeouts - s.timeouts.B },
    lastEvent,
    switchJustDue,
    eventCount: rallies.length,
    call: formatCall({ ...s, type: setup.type }),
    annotated,
  };
}

// "4-2-1" (server's score first) in doubles, "4-2" in singles.
export function formatCall(state) {
  const srv = state.servingTeam;
  const base = `${state.score[srv]}-${state.score[other(srv)]}`;
  return state.type === 'doubles' ? `${base}-${state.serverNumber}` : base;
}

const pct = (won, played) => (played ? Math.round((won / played) * 100) : null);

// Per-team serve stats derived from replay().annotated.
// - s1 / s2: rallies served by server 1 / server 2 (the 0-0-2 opening turn is
//   kept apart in `opening` so it doesn't skew server-2 numbers).
// - receive: rallies played while receiving; won = stopped the serve.
// - sideOuts: service turns the team took off the opponents.
// - s2Holds: of the team's turns that reached server 2, how many times
//   server 2 scored at least once before the side-out.
export function serveStats(annotated = []) {
  const blank = () => ({
    s1: { played: 0, won: 0 },
    s2: { played: 0, won: 0 },
    opening: { played: 0, won: 0 },
    receive: { played: 0, won: 0 },
    sideOuts: 0,
    serviceTurns: 0,
    pointsServed: 0,
    s2Turns: 0,
    s2Holds: 0,
  });
  const stats = { A: blank(), B: blank() };
  const seenTurn = new Set();
  const s2TurnScored = new Map(); // turn -> boolean

  for (const r of annotated) {
    const t = stats[r.servingTeam];
    const rcv = stats[other(r.servingTeam)];
    const servingWon = r.winner === r.servingTeam;
    if (!seenTurn.has(r.turn)) {
      seenTurn.add(r.turn);
      t.serviceTurns += 1;
    }
    const bucket = r.opening ? t.opening : r.serverNumber === 1 ? t.s1 : t.s2;
    bucket.played += 1;
    if (servingWon) {
      bucket.won += 1;
      t.pointsServed += 1;
    }
    rcv.receive.played += 1;
    if (!servingWon) rcv.receive.won += 1;
    if (r.outcome === 'side_out') rcv.sideOuts += 1;

    if (r.serverNumber === 2 && !r.opening) {
      const key = `${r.servingTeam}:${r.turn}`;
      if (!s2TurnScored.has(key)) {
        s2TurnScored.set(key, false);
        t.s2Turns += 1;
      }
      if (servingWon && !s2TurnScored.get(key)) {
        s2TurnScored.set(key, true);
        t.s2Holds += 1;
      }
    }
  }

  for (const team of TEAMS) {
    const t = stats[team];
    t.s1Pct = pct(t.s1.won, t.s1.played);
    t.s2Pct = pct(t.s2.won, t.s2.played);
    t.receivePct = pct(t.receive.won, t.receive.played);
    t.pointsPerTurn = t.serviceTurns ? Math.round((t.pointsServed / t.serviceTurns) * 10) / 10 : null;
  }
  return stats;
}

// First name only, so long names fit a phone screen: "Dane Tethony Paul Y.
// Mansing" -> "Dane". Placeholder names ("Player 1", "Team A #2") stay whole.
export function shortName(name) {
  const s = String(name || '').trim();
  if (!s || /\s#?\d+$/.test(s)) return s;
  return s.split(/\s+/)[0];
}

// Short team label: tournament teams are named after their players ("Ana
// Cruz & Bea Lim"), so they show as first names ("Ana & Bea"). A name the
// umpire typed themselves ("Team A", "Sharks") stays as it is.
export function teamLabel(setup, team) {
  const t = setup.teams?.[team] || {};
  const name = (t.name || '').trim() || `Team ${team}`;
  const players = (t.players || []).map((p) => (p || '').trim()).filter(Boolean);
  if (players.length && players.every((p) => name.includes(p))) return players.map(shortName).join(' & ');
  return name;
}

// The same label as it is said out loud ("Ana and Bea").
export const spokenTeam = (setup, team) => teamLabel(setup, team).replace(/\s*&\s*/g, ' and ');

// Player display name for a team slot, falling back to the team name.
export function playerName(setup, team, idx) {
  const p = setup.teams?.[team]?.players?.[idx];
  return (p && p.trim()) || (setup.type === 'doubles' ? `${setup.teams?.[team]?.name || team} #${idx + 1}` : setup.teams?.[team]?.name || team);
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS = { 2: 'twenty', 3: 'thirty' };
export function numberWord(n) {
  if (n < WORDS.length) return WORDS[n];
  const t = Math.floor(n / 10);
  const u = n % 10;
  return `${TENS[t] || String(t * 10)}${u ? `-${WORDS[u]}` : ''}`;
}

// The call spelled out for the speaker: "four, two, one" (server's score
// first, then the server number in doubles).
export function spokenScore(state, setup) {
  const srv = state.servingTeam;
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  const parts = [cap(numberWord(state.score[srv])), numberWord(state.score[other(srv)])];
  if (setup.type === 'doubles') parts.push(numberWord(state.serverNumber));
  // Each number is its own beat ("Two. Four. One."): run together with
  // commas, the human voice swallowed the server number at the end.
  return parts.map((w, i) => (i ? cap(w) : w)).join('. ');
}

// Said the moment the umpire taps (Point, Fault, a tool). The score itself is
// not said here: the umpire calls it with scoreCall() once both teams are
// ready, the way a referee does before each serve.
export function spokenCall(state, setup) {
  const team = (t) => spokenTeam(setup, t);
  const e = state.lastEvent;
  if (state.gameOver) {
    const hi = Math.max(state.score.A, state.score.B);
    const lo = Math.min(state.score.A, state.score.B);
    return `Game. ${team(state.winner)} wins, ${numberWord(hi)} to ${numberWord(lo)}.`;
  }
  if (!e) return 'Players ready.';
  if (e.type === 'timeout') return `Timeout, ${team(e.team)}.`;
  if (e.type === 'switch_ends') return 'Ends changed.';
  if (e.type === 'stack') return e.right == null ? `${team(e.team)}, stacking off.` : `${team(e.team)} stacking.`;
  if (e.type === 'side_out') return 'Side out.';
  if (e.type === 'set_server') return `${shortName(playerName(setup, state.servingTeam, e.player))} to serve.`;
  let text = e.outcome === 'side_out' ? 'Side out.' : e.outcome === 'to_second_server' ? 'Second server.' : 'Point.';
  if (state.switchJustDue) text += ' Switch ends.';
  return text;
}

// The umpire's call before a serve: "One. Two. One. Serve."
export function scoreCall(state, setup) {
  if (state.gameOver) return spokenCall(state, setup);
  return `${spokenScore(state, setup)}.${state.gamePoint ? ' Game point.' : ''} Serve.`;
}
