// Skill levels inside a doubles category (e.g. Beginner, Novice) and
// the organizer's "can't be partners" rules between them. Players pick a
// level when they register (registrations.player_level); the organizer can
// move them. The draw (drawPartners in partnerDraw.js) keeps blocked level
// combinations apart wherever the numbers allow, and flags the pairs that
// can't be kept apart.
//
// Stored on the category:
//   partner_levels  [{ name, note }]  lowest level first; null/[] = off
//   partner_blocked [[levelA, levelB]] combinations that can't be partners
//                    (order doesn't matter; [x, x] = two players of level x)

export const MAX_LEVELS = 6;

export const LEVEL_PRESETS = [
  { key: 'two', label: 'Beginner · Novice', levels: ['Beginner', 'Novice'] },
  { key: 'three', label: 'Beginner · Novice · Intermediate', levels: ['Beginner', 'Novice', 'Intermediate'] },
];

// One fixed colour per position, used on every screen (registration cards,
// draw columns, pair cards, TV reveal), always next to the level's name.
export const LEVEL_TONES = [
  { dot: 'bg-sky-500', chip: 'bg-sky-50 text-sky-800 ring-sky-200', tv: 'bg-sky-500/20 text-sky-100 ring-sky-300/40' },
  { dot: 'bg-amber-500', chip: 'bg-amber-50 text-amber-800 ring-amber-200', tv: 'bg-amber-500/20 text-amber-100 ring-amber-300/40' },
  { dot: 'bg-violet-500', chip: 'bg-violet-50 text-violet-800 ring-violet-200', tv: 'bg-violet-500/20 text-violet-100 ring-violet-300/40' },
  { dot: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-800 ring-emerald-200', tv: 'bg-emerald-500/20 text-emerald-100 ring-emerald-300/40' },
  { dot: 'bg-rose-500', chip: 'bg-rose-50 text-rose-800 ring-rose-200', tv: 'bg-rose-500/20 text-rose-100 ring-rose-300/40' },
  { dot: 'bg-teal-500', chip: 'bg-teal-50 text-teal-800 ring-teal-200', tv: 'bg-teal-500/20 text-teal-100 ring-teal-300/40' },
];
export const NO_LEVEL_TONE = { dot: 'bg-ink-300', chip: 'bg-ink-50 text-ink-600 ring-ink-200', tv: 'bg-white/10 text-white/80 ring-white/20' };

const clean = (s) => String(s ?? '').trim();
const sameName = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

// The category's levels as [{ name, note }], dropping blanks and duplicates.
export function levelsOf(category) {
  const raw = Array.isArray(category?.partner_levels) ? category.partner_levels : [];
  const out = [];
  for (const l of raw) {
    const name = clean(typeof l === 'string' ? l : l?.name);
    if (!name || out.some((o) => sameName(o.name, name))) continue;
    out.push({ name, note: clean(typeof l === 'string' ? '' : l?.note) });
  }
  return out.slice(0, MAX_LEVELS);
}

export const hasLevels = (category) => levelsOf(category).length > 0;

// Doubles where the two players sign up together (no partner draw).
export const isPairCategory = (category) => /doubles/i.test(category?.match_type || '') && !category?.random_partner;

// The levels each player of an entry picks from. A pair category needs at
// least two: with one, everyone has the same level and asking says nothing.
export function entryLevels(category) {
  if (category?.random_partner) return levelsOf(category);
  if (!isPairCategory(category)) return [];
  const levels = levelsOf(category);
  return levels.length > 1 ? levels : [];
}

export function levelIndex(levels, name) {
  return levels.findIndex((l) => sameName(l.name, name));
}

export function toneFor(levels, name) {
  const i = levelIndex(levels, name);
  return i < 0 ? NO_LEVEL_TONE : LEVEL_TONES[i % LEVEL_TONES.length];
}

// A player's level as one of the category's level names (its stored
// spelling), or null when it has none or names a level that no longer exists.
export function playerLevel(player, levels) {
  const i = levelIndex(levels, player?.player_level);
  return i < 0 ? null : levels[i].name;
}

// The level of every player on one registration ('' when not set yet): one
// for a single player, two for a pair.
export function levelsOfEntry(reg, levels) {
  const first = playerLevel(reg, levels) ?? '';
  return reg?.player2_name ? [first, playerLevel({ player_level: reg.player2_level }, levels) ?? ''] : [first];
}

// The blocked combinations that still name two existing levels, each once,
// lower level first.
export function blockedOf(category, levels = levelsOf(category)) {
  const raw = Array.isArray(category?.partner_blocked) ? category.partner_blocked : [];
  const out = [];
  for (const pair of raw) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const i = levelIndex(levels, pair[0]);
    const j = levelIndex(levels, pair[1]);
    if (i < 0 || j < 0) continue;
    const [lo, hi] = i <= j ? [i, j] : [j, i];
    if (out.some(([a, b]) => sameName(a, levels[lo].name) && sameName(b, levels[hi].name))) continue;
    out.push([levels[lo].name, levels[hi].name]);
  }
  return out;
}

export function isBlockedCombo(blocked, a, b) {
  if (!a || !b) return false;
  return blocked.some(([x, y]) => (sameName(x, a) && sameName(y, b)) || (sameName(x, b) && sameName(y, a)));
}

export function toggleCombo(blocked, a, b) {
  return isBlockedCombo(blocked, a, b)
    ? blocked.filter(([x, y]) => !((sameName(x, a) && sameName(y, b)) || (sameName(x, b) && sameName(y, a))))
    : [...blocked, [a, b]];
}

// Every combination of the levels, same-level ones first: [[a, a], ...,
// [a, b], ...] — the chips/grid cells the organizer can block.
export function allCombos(levels) {
  const same = levels.map((l) => [l.name, l.name]);
  const mixed = [];
  for (let i = 0; i < levels.length; i++) for (let j = i + 1; j < levels.length; j++) mixed.push([levels[i].name, levels[j].name]);
  return { same, mixed };
}

export const RULE_PRESETS = [
  { key: 'all', label: 'Allow all' },
  { key: 'mix', label: 'Mix levels' },
  { key: 'top', label: 'Keep top level apart' },
];

export function presetBlocked(key, levels) {
  if (key === 'mix') return levels.map((l) => [l.name, l.name]);
  if (key === 'top') return levels.length ? [[levels.at(-1).name, levels.at(-1).name]] : [];
  return [];
}

export function matchingPreset(blocked, levels) {
  const key = (list) =>
    list
      .map(([a, b]) => [levelIndex(levels, a), levelIndex(levels, b)].sort((x, y) => x - y).join('-'))
      .sort()
      .join('|');
  const mine = key(blocked);
  return RULE_PRESETS.find((p) => key(presetBlocked(p.key, levels)) === mine)?.key || null;
}

const listWords = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

export function comboLabel([a, b]) {
  return `${a} + ${b}`;
}

// The sentence the organizer reads back to players, e.g. "Two Novices won't
// be partners. Every other pair is allowed." `pairs`: players sign up with
// their own partner instead of being drawn.
export function rulesSummary(blocked, levels, pairs = false) {
  if (levels.length === 0) return 'Players are paired from one pool.';
  if (blocked.length === 0) return 'Any two players can be partners.';
  const { same, mixed } = allCombos(levels);
  const total = same.length + mixed.length;
  if (blocked.length === total) return pairs ? 'Every combination is blocked, so no team can sign up.' : 'Every combination is blocked, so the draw can’t follow the rules.';
  const sameBlocked = blocked.filter(([a, b]) => sameName(a, b));
  const mixedBlocked = blocked.filter(([a, b]) => !sameName(a, b));
  const parts = [];
  if (sameBlocked.length === levels.length && levels.length > 1) {
    parts.push(pairs ? 'The two players must be from different levels.' : 'Players are always paired with someone from another level.');
    if (!mixedBlocked.length) return parts[0];
  }
  else if (sameBlocked.length) {
    const phrase = sameBlocked.map(([a]) => `two ${a} players`).join(' or ');
    parts.push(`${phrase[0].toUpperCase()}${phrase.slice(1)} won’t be partners.`);
  }
  if (mixedBlocked.length) parts.push(`${listWords(mixedBlocked.map(comboLabel))} won’t be paired.`);
  parts.push('Every other pair is allowed.');
  return parts.join(' ');
}

// Does this pair of players break the rules? Players without a level never
// break anything.
export function pairBreaks(pair, levels, blocked) {
  if (!blocked.length) return false;
  return isBlockedCombo(blocked, playerLevel(pair.a, levels), playerLevel(pair.b, levels));
}

// Why this pair can't sign up together, in words for the players, or ''.
export function blockedPairMessage(blocked, a, b) {
  if (!isBlockedCombo(blocked, a, b)) return '';
  return sameName(a, b) ? `Two ${a} players can’t be a team in this category.` : `${a} and ${b} players can’t be a team in this category.`;
}

// Players grouped by level, in level order, plus "No level" for anyone
// without one. [{ name, level (null for no level), players }]
export function groupByLevel(players, levels) {
  const groups = levels.map((l) => ({ name: l.name, level: l.name, players: [] }));
  const none = { name: 'No level', level: null, players: [] };
  for (const p of players) {
    const i = levelIndex(levels, p.player_level);
    (i < 0 ? none : groups[i]).players.push(p);
  }
  return none.players.length ? [...groups, none] : groups;
}
