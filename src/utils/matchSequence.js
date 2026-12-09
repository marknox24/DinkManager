// Custom round-robin match order. A sequence is the full list of a pool's
// matches in playing order, as pairs of team numbers ([[1, 2], [3, 4], …]),
// where a number is the team's position in its own bracket (Team 1 = the
// bracket's first team). It must be a complete round robin: every pair of
// teams exactly once, so no team can meet the same opponent twice.
//
// Stored by team count ({"5": [...], "6": [...]}) on the category
// (categories.match_sequences, what gets generated) and in the organizer's
// own library (profiles.match_sequences, offered for new categories).
import { generateRoundRobinRounds } from './scheduling.js';

export const MIN_TEAMS = 3;
export const MAX_TEAMS = 12;

// The organizer's sample sequences (5 and 6 teams).
export const SAMPLE_SEQUENCES = {
  5: [
    [1, 2],
    [3, 4],
    [5, 1],
    [2, 3],
    [4, 5],
    [1, 3],
    [2, 4],
    [3, 5],
    [1, 4],
    [2, 5],
  ],
  6: [
    [1, 2],
    [3, 4],
    [5, 6],
    [1, 3],
    [2, 5],
    [4, 6],
    [1, 5],
    [2, 4],
    [3, 6],
    [1, 4],
    [3, 5],
    [2, 6],
    [4, 5],
    [1, 6],
    [2, 3],
  ],
};

const key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

// The order the app generates when nothing is customised (circle method).
export function autoSequence(n) {
  const nums = Array.from({ length: n }, (_, i) => i + 1);
  return generateRoundRobinRounds(nums).flat();
}

export function allPairs(n) {
  const out = [];
  for (let a = 1; a <= n; a++) for (let b = a + 1; b <= n; b++) out.push([a, b]);
  return out;
}

// What's wrong with a sequence for an n-team pool:
//   invalid    rows naming a team the pool doesn't have, or a team vs itself
//   repeats    rows whose pair already appeared earlier (index of the repeat)
//   missing    pairs that never play
//   backToBack rows where a team also played the row before (a warning only)
// ok = no invalid rows, no repeats, nothing missing.
export function checkSequence(pairs, n) {
  const invalid = [];
  const repeats = [];
  const backToBack = [];
  const seen = new Set();
  (pairs || []).forEach(([a, b], i) => {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1 || a > n || b > n || a === b) {
      invalid.push(i);
      return;
    }
    const k = key(a, b);
    if (seen.has(k)) repeats.push(i);
    seen.add(k);
    const prev = pairs[i - 1];
    if (prev) {
      const shared = [a, b].filter((t) => prev.includes(t));
      shared.forEach((team) => backToBack.push({ index: i, team }));
    }
  });
  const missing = allPairs(n).filter(([a, b]) => !seen.has(key(a, b)));
  return { invalid, repeats, missing, backToBack, ok: invalid.length === 0 && repeats.length === 0 && missing.length === 0 };
}

export const isValidSequence = (pairs, n) => Array.isArray(pairs) && checkSequence(pairs, n).ok && pairs.length === (n * (n - 1)) / 2;

// The saved sequence for a pool of n teams, or null for the automatic order.
// Anything that isn't a complete, repeat-free round robin is ignored.
export function sequenceFor(sequences, n) {
  const pairs = sequences?.[String(n)];
  return isValidSequence(pairs, n) ? pairs : null;
}

// Splits a flat sequence into rounds of floor(n/2) matches, in order — so a
// category's brackets still interleave round by round (A's first matches,
// then B's…) the same way the automatic order does.
export function sequenceRounds(pairs, n) {
  const size = Math.max(1, Math.floor(n / 2));
  const rounds = [];
  for (let i = 0; i < pairs.length; i += size) rounds.push(pairs.slice(i, i + size));
  return rounds;
}
