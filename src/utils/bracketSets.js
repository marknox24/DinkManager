// Play order for a category: which pools play together ("sets"), on which
// courts, from what time. Pure — the estimated Match Schedule
// (utils/timetable.js), the Match List and the score sheets all order
// matches with compareForPlay, so they can't disagree. Nothing is stored on
// the matches themselves: changing a category's play order (before or after
// the match list exists) just re-orders the queue.
//
// With brackets_at_once = 3 and pools A–H, the sets are A B C, then D E F,
// then G H. A set's pools play round by round on the category's courts, and
// the next set takes over as courts free up (see simulate in timetable.js).
//
// "One court per bracket" (categories.bracket_courts, set from the Match List
// Generate popup) gives every pool its own court instead. With more pools
// than courts a court plays one pool, then the next, so the sets become
// "waves": the first pool on each court, then the second, and so on. It
// replaces brackets_at_once while it's on.

import { compareMatchCode } from './match.js';
import { usableCourts } from './courts.js';

const PLAYOFF_LETTER = 'PO';

// "B" before "AA" (pools past Z), alphabetical otherwise.
const compareLetters = (a, b) => a.length - b.length || a.localeCompare(b);

// The category's pool letters, sorted, from matches ({ bracket_letter }),
// brackets ({ letter }) or plain letters. The playoff bracket is left out.
export function poolLetters(rows) {
  const letters = new Set();
  for (const r of rows || []) {
    const letter = typeof r === 'string' ? r : r?.bracket_letter ?? r?.letter;
    if (letter && letter !== PLAYOFF_LETTER) letters.add(letter);
  }
  return [...letters].sort(compareLetters);
}

export function courtPerBracket(category) {
  const v = category?.bracket_courts;
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function setsEnabled(category) {
  return !courtPerBracket(category) && Number.isInteger(category?.brackets_at_once) && category.brackets_at_once > 0;
}

// Letter → court for "one court per bracket". A pool keeps the court the
// organizer picked for it while that court is still one of the category's;
// every other pool goes to the court with the fewest pools so far (lowest
// number on a tie), so with no picks it's A→1st court, B→2nd, …, wrapping
// around. Empty when the setting is off.
export function bracketCourtMap(category, event, letters) {
  const map = new Map();
  if (!courtPerBracket(category)) return map;
  const courts = categoryCourts(category, event);
  const load = new Map(courts.map((c) => [c, 0]));
  const picks = category.bracket_courts;
  for (const l of letters) {
    const pick = picks[l];
    if (Number.isInteger(pick) && load.has(pick)) {
      map.set(l, pick);
      load.set(pick, load.get(pick) + 1);
    }
  }
  for (const l of letters) {
    if (map.has(l)) continue;
    const court = courts.reduce((best, c) => (load.get(c) < load.get(best) ? c : best), courts[0]);
    map.set(l, court);
    load.set(court, load.get(court) + 1);
  }
  return map;
}

// The court a pool plays on, or null (setting off, or not a pool).
export function bracketCourtOf(category, event, letter, letters) {
  return bracketCourtMap(category, event, letters).get(letter) ?? null;
}

// With one court per bracket: each pool's position among the pools sharing
// its court (A and D on Court 1 → 0 and 1).
function courtWaves(category, event, letters) {
  const map = bracketCourtMap(category, event, letters);
  const seen = new Map();
  const wave = new Map();
  for (const l of letters) {
    const court = map.get(l);
    wave.set(l, seen.get(court) || 0);
    seen.set(court, (seen.get(court) || 0) + 1);
  }
  return wave;
}

// [{ index, letters }] — one entry (every pool) when sets are off. `event`
// is needed for one court per bracket (which courts the category has).
export function bracketSets(category, letters, event) {
  if (!letters.length) return [];
  if (courtPerBracket(category)) {
    const wave = courtWaves(category, event, letters);
    const sets = [];
    for (const l of letters) {
      const i = wave.get(l);
      if (!sets[i]) sets[i] = { index: i, letters: [] };
      sets[i].letters.push(l);
    }
    return sets;
  }
  if (!setsEnabled(category)) return [{ index: 0, letters: [...letters] }];
  const size = category.brackets_at_once;
  const sets = [];
  for (let i = 0; i < letters.length; i += size) sets.push({ index: sets.length, letters: letters.slice(i, i + size) });
  return sets;
}

// Which set a bracket plays in. Playoff matches (and anything not a pool)
// come after every set.
export function bracketSetOf(category, letter, letters, event) {
  const index = letters.indexOf(letter);
  if (courtPerBracket(category)) {
    const wave = courtWaves(category, event, letters);
    return index === -1 ? Math.max(0, ...wave.values()) + 1 : wave.get(letter);
  }
  if (index === -1) return setsEnabled(category) ? Math.ceil(letters.length / category.brackets_at_once) : 1;
  return setsEnabled(category) ? Math.floor(index / category.brackets_at_once) : 0;
}

// The courts a category plays on (1-based, sorted): its own pick, minus any
// court the event no longer has. All the event's courts when none were
// picked or none are left.
export function categoryCourts(category, event) {
  const total = Math.max(1, usableCourts(event));
  const picked = [...new Set((category?.court_numbers || []).filter((n) => Number.isInteger(n) && n >= 1 && n <= total))].sort((a, b) => a - b);
  return picked.length ? picked : Array.from({ length: total }, (_, i) => i + 1);
}

export function hasOwnCourts(category, event) {
  return categoryCourts(category, event).length < Math.max(1, usableCourts(event));
}

// Set → round → bracket → match code, for one category's matches
// ({ bracket_letter, round_number, match_code }). With sets off this is the
// long-standing order (round → bracket → code).
export function compareForPlay(category, letters, event) {
  const waves = courtPerBracket(category) ? bracketSets(category, letters, event) : null;
  const setIndex = waves ? new Map(waves.flatMap((s) => s.letters.map((l) => [l, s.index]))) : null;
  const setOf = (m) => (setIndex ? setIndex.get(m.bracket_letter) ?? waves.length : bracketSetOf(category, m.bracket_letter, letters));
  return (a, b) =>
    setOf(a) - setOf(b) ||
    (a.round_number || 0) - (b.round_number || 0) ||
    (a.bracket_letter || '').localeCompare(b.bracket_letter || '') ||
    compareMatchCode(a.match_code, b.match_code);
}

// "Courts 1–3", "Courts 1, 3, 5", "Court 2".
export function courtsLabel(courts) {
  if (courts.length === 1) return `Court ${courts[0]}`;
  const consecutive = courts.every((c, i) => i === 0 || c === courts[i - 1] + 1);
  return consecutive ? `Courts ${courts[0]}–${courts[courts.length - 1]}` : `Courts ${courts.join(', ')}`;
}

// "A–C" for consecutive letters, "A, C" otherwise, "A" for one.
export function lettersLabel(letters) {
  if (letters.length <= 2) return letters.join(', ');
  return `${letters[0]}–${letters[letters.length - 1]}`;
}

// "08:00:00" -> "8:00 AM".
export function formatClock(time) {
  if (!time) return '';
  const [hh, mm] = time.split(':').map(Number);
  const suffix = hh >= 12 ? 'PM' : 'AM';
  const h = hh % 12 || 12;
  return `${h}:${String(mm || 0).padStart(2, '0')} ${suffix}`;
}

// One line for the organizer: "Set 1: A, B, C → Set 2: D, E, F · Courts 1–3
// · from 8:00 AM". Null when nothing is set beyond the defaults.
export function playOrderSummary(category, event, letters) {
  const parts = [];
  if (courtPerBracket(category)) {
    const map = bracketCourtMap(category, event, letters);
    parts.push(letters.length ? `One court per bracket: ${letters.map((l) => `${l}→${map.get(l)}`).join(', ')}` : 'One court per bracket');
  } else if (setsEnabled(category) && letters.length > category.brackets_at_once) {
    parts.push(
      bracketSets(category, letters)
        .map((s) => `Set ${s.index + 1}: ${s.letters.join(', ')}`)
        .join(' → ')
    );
  }
  if (hasOwnCourts(category, event)) parts.push(courtsLabel(categoryCourts(category, event)));
  if (category?.start_time) parts.push(`from ${formatClock(category.start_time)}`);
  return parts.length ? parts.join(' · ') : null;
}

// Court plan across several categories (Match List › Court plan). `groups`
// are [{ id, letters }] in category order; `courts` the event's courts.
// Each category gets its own block of courts, sized by how many brackets it
// has (at least one court each, never more courts than brackets), and its
// brackets take those courts in turn. With fewer courts than categories,
// every bracket simply takes the next court in turn. Returns
// { [categoryId]: { [letter]: court } }.
export function planCourtsAcrossCategories(groups, courts) {
  const plan = {};
  const active = groups.filter((g) => g.letters.length > 0);
  if (active.length === 0 || courts.length === 0) return plan;
  if (courts.length < active.length) {
    let i = 0;
    for (const g of active) {
      plan[g.id] = {};
      for (const l of g.letters) plan[g.id][l] = courts[i++ % courts.length];
    }
    return plan;
  }
  const total = active.reduce((sum, g) => sum + g.letters.length, 0);
  const shares = active.map((g) => ({ g, n: 1, want: (courts.length * g.letters.length) / total }));
  let left = courts.length - active.length;
  while (left > 0) {
    const open = shares.filter((s) => s.n < s.g.letters.length);
    if (open.length === 0) break; // more courts than brackets: the rest stay free
    open.sort((a, b) => b.want - b.n - (a.want - a.n));
    open[0].n += 1;
    left -= 1;
  }
  let next = 0;
  for (const s of shares) {
    const block = courts.slice(next, next + s.n);
    next += s.n;
    plan[s.g.id] = Object.fromEntries(s.g.letters.map((l, i) => [l, block[i % block.length]]));
  }
  return plan;
}
