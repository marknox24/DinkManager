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

export function setsEnabled(category) {
  return Number.isInteger(category?.brackets_at_once) && category.brackets_at_once > 0;
}

// [{ index, letters }] — one entry (every pool) when sets are off.
export function bracketSets(category, letters) {
  if (!letters.length) return [];
  if (!setsEnabled(category)) return [{ index: 0, letters: [...letters] }];
  const size = category.brackets_at_once;
  const sets = [];
  for (let i = 0; i < letters.length; i += size) sets.push({ index: sets.length, letters: letters.slice(i, i + size) });
  return sets;
}

// Which set a bracket plays in. Playoff matches (and anything not a pool)
// come after every set.
export function bracketSetOf(category, letter, letters) {
  const index = letters.indexOf(letter);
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
export function compareForPlay(category, letters) {
  const setOf = (m) => bracketSetOf(category, m.bracket_letter, letters);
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
  if (setsEnabled(category) && letters.length > category.brackets_at_once) {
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
