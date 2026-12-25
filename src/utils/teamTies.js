// Team Event ties: one meeting of two teams, played as three matches
// (Women's, Men's, Mixed). In the database a tie is a `ties` row and its three
// matches are ordinary `matches` rows with tie_id / tie_slot, coded
// "<tie code>-1", "-2", "-3" (see supabase/add_team_event_ties.sql).

import { TIE_SLOTS, tieSlot } from './teamRoster.js';

// "A3-2" -> { tieCode: "A3", index: 2 }; null for an ordinary code.
export function splitTieCode(code) {
  const m = /^(.*\d)-([1-3])$/.exec(code || '');
  return m ? { tieCode: m[1], index: Number(m[2]) } : null;
}

// The tie code of a match known to be in a tie: "A3-2" -> "A3", "F-1" -> "F",
// "3RD-3" -> "3RD" (splitTieCode can't tell "F-1" from an ordinary code).
export function tieCodeOf(code) {
  return (code || '').replace(/-[1-3]$/, '');
}

export function tieMatchCode(tieCode, slotKey) {
  return `${tieCode}-${TIE_SLOTS.findIndex((s) => s.key === slotKey) + 1}`;
}

// Planned match rows (one per pairing, as planRoundRobin returns them)
// turned into ties and their three matches. Each match keeps the planned
// row's fields; `tie_key` links it to its tie until the tie has an id.
export function expandTieRows(rows, { bestOf = 1 } = {}) {
  const ties = [];
  const matches = [];
  for (const row of rows) {
    const key = `${row.bracket_id}:${row.match_code}`;
    ties.push({
      tie_key: key,
      bracket_id: row.bracket_id,
      team_a_id: row.team_a_id,
      team_b_id: row.team_b_id,
      match_code: row.match_code,
      round_number: row.round_number ?? null,
      playoff_stage: row.playoff_stage ?? null,
      best_of: bestOf,
    });
    for (const slot of TIE_SLOTS) {
      matches.push({ ...row, tie_key: key, tie_slot: slot.key, match_code: tieMatchCode(row.match_code, slot.key) });
    }
  }
  return { ties, matches };
}

// Who has won how many matches of each tie, from its match rows. Used to
// show "2–1" on the Match List without loading the ties table.
export function tieScores(matches) {
  const byTie = new Map();
  for (const m of matches) {
    if (!m.tie_id) continue;
    if (!byTie.has(m.tie_id)) byTie.set(m.tie_id, { tieId: m.tie_id, a: 0, b: 0, teamA: m.team_a_id, teamB: m.team_b_id, matches: [] });
    const t = byTie.get(m.tie_id);
    t.matches.push(m);
    if (m.status === 'completed' && m.winner_team_id) {
      if (m.winner_team_id === t.teamA) t.a += 1;
      else if (m.winner_team_id === t.teamB) t.b += 1;
    }
  }
  return byTie;
}

// Standings work on ties, not on the three matches: the matches of each tie
// are folded into one match-like row (completed once it's decided, the
// winner = more matches won, then more points), so head-to-head and
// "matches played" count meetings. Ordinary matches pass through unchanged.
export function collapseTieMatches(matches) {
  if (!matches.some((m) => m.tie_id)) return matches;
  const out = [];
  const groups = new Map();
  for (const m of matches) {
    // Ordinary matches, and ties already folded, pass through.
    if (!m.tie_id || m.tie_matches) {
      out.push(m);
      continue;
    }
    if (!groups.has(m.tie_id)) {
      groups.set(m.tie_id, []);
      out.push({ tie_id: m.tie_id, __tie: true });
    }
    groups.get(m.tie_id).push(m);
  }
  return out.map((row) => {
    if (!row.__tie) return row;
    const subs = groups.get(row.tie_id);
    const first = subs[0];
    const teamA = first.team_a_id;
    const teamB = first.team_b_id;
    let wa = 0;
    let wb = 0;
    let pa = 0;
    let pb = 0;
    let open = 0;
    let started = false;
    for (const m of subs) {
      const sameSide = m.team_a_id === teamA;
      if (m.status === 'completed') {
        if (m.winner_team_id === teamA) wa += 1;
        else if (m.winner_team_id === teamB) wb += 1;
        pa += (sameSide ? m.score_a : m.score_b) || 0;
        pb += (sameSide ? m.score_b : m.score_a) || 0;
      } else if (m.status !== 'canceled') {
        open += 1;
      }
      if (m.status === 'in_progress' || m.status === 'completed' || m.started_at) started = true;
    }
    // Best of 3 ends at two wins (the database cancels the match left over);
    // a round robin tie ends when all its matches are played.
    const decided = open === 0;
    const winner = !decided ? null : wa > wb ? teamA : wb > wa ? teamB : pa > pb ? teamA : pb > pa ? teamB : null;
    const code = tieCodeOf(first.match_code);
    return {
      ...first,
      id: row.tie_id,
      tie_id: row.tie_id,
      tie_slot: null,
      match_code: code,
      status: decided ? 'completed' : started ? 'in_progress' : 'scheduled',
      winner_team_id: winner,
      score_a: decided || started ? pa : null,
      score_b: decided || started ? pb : null,
      wins_a: wa,
      wins_b: wb,
      // When the meeting ended: its last match.
      finished_at: decided ? subs.reduce((last, m) => (m.finished_at && (!last || m.finished_at > last) ? m.finished_at : last), null) : null,
      result_type: 'played',
      tie_matches: subs,
    };
  });
}

export function slotLabel(slotKey) {
  return tieSlot(slotKey)?.label || '';
}

// Window titles: " — A1 · Men’s" for a Team Event match, " — A1-2" otherwise.
export function matchCodeSuffix(match) {
  if (!match?.match_code) return '';
  if (match.tie_slot) {
    const code = tieCodeOf(match.match_code);
    return ` — ${code} · ${slotLabel(match.tie_slot)}`;
  }
  return ` — ${match.match_code}`;
}
