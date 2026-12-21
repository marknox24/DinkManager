// Random partner categories: players register alone and the organizer draws
// partners before play. Pure helpers shared by the organizer's draw, the TV
// Preview Screen and the public event page. The database side is
// save_partner_draw / public_partner_draw in supabase/add_random_partner.sql.
import { shuffle } from './randomizer.js';
import { isBlockedCombo, pairBreaks, playerLevel } from './partnerLevels.js';

const clubKey = (p) => (p.club_name || '').trim().toLowerCase();
const sameClub = (a, b) => clubKey(a) !== '' && clubKey(a) === clubKey(b);

export function isRandomPartner(category) {
  return Boolean(category?.random_partner);
}

export function ratingOf(p) {
  const r = p?.player_rating;
  return r == null || r === '' || Number.isNaN(Number(r)) ? null : Number(r);
}

export function formatRating(r) {
  return r == null ? '' : Number(r).toFixed(2).replace(/0$/, '');
}

// Average of the two ratings (or the one that's known), for display.
export function pairRating(pair) {
  const rs = [ratingOf(pair.a), ratingOf(pair.b)].filter((r) => r != null);
  return rs.length === 0 ? null : rs.reduce((s, r) => s + r, 0) / rs.length;
}

export function pairLabel(pair) {
  return `${pair.a.player_name} & ${pair.b.player_name}`;
}

// Swaps partners between pairs so clubmates don't play together, where a
// swap fixes it without creating a new clash. Prefers the nearest pair, which
// in balanced mode is the one with the closest ratings. `allowed(x, y)` says
// whether two players may be partners under the level rules; a swap never
// breaks it.
function separateClubs(pairs, allowed = () => true) {
  const out = pairs.map((p) => ({ ...p }));
  for (let i = 0; i < out.length; i++) {
    if (!sameClub(out[i].a, out[i].b)) continue;
    const order = out.map((_, j) => j).filter((j) => j !== i).sort((x, y) => Math.abs(x - i) - Math.abs(y - i));
    for (const j of order) {
      if (sameClub(out[i].a, out[j].b) || sameClub(out[j].a, out[i].b)) continue;
      if (!allowed(out[i].a, out[j].b) || !allowed(out[j].a, out[i].b)) continue;
      [out[i].b, out[j].b] = [out[j].b, out[i].b];
      break;
    }
  }
  return out;
}

// players: approved registrations ({ id, player_name, club_name,
// player_rating, player_level }). Needs an even count. Returns [{ a, b }] in
// reveal order.
// balance: pair the strongest with the weakest, 2nd with 2nd-weakest, ...
// (equal ratings are shuffled first so the draw isn't predictable; unrated
// players count as the middle rating). Otherwise fully random.
// levels/blocked: the category's skill levels and "can't be partners"
// combinations (utils/partnerLevels.js). With rules, the players hardest to
// place go first; pairs the numbers force to break a rule come back with
// breaksRule: true.
export function drawPartners(players, { balance = false, avoidSameClub = false, levels = [], blocked = [] } = {}) {
  if (players.length % 2 !== 0) throw new Error('An even number of players is needed to draw partners.');
  let pairs = [];
  if (blocked.length && levels.length) {
    pairs = drawWithRules(players, { balance, levels, blocked });
  } else if (balance) {
    const middle = middleRating(players);
    const sorted = shuffle(players).sort((x, y) => (ratingOf(y) ?? middle) - (ratingOf(x) ?? middle));
    for (let i = 0; i < sorted.length / 2; i++) pairs.push({ a: sorted[i], b: sorted[sorted.length - 1 - i] });
  } else {
    const s = shuffle(players);
    for (let i = 0; i < s.length; i += 2) pairs.push({ a: s[i], b: s[i + 1] });
  }
  if (avoidSameClub) {
    const allowed = (x, y) => !isBlockedCombo(blocked, playerLevel(x, levels), playerLevel(y, levels));
    pairs = separateClubs(pairs, allowed);
  }
  return shuffle(pairs).map((p) => ({ a: p.a, b: p.b, ...(pairBreaks(p, levels, blocked) ? { breaksRule: true } : {}) }));
}

function middleRating(players) {
  const rated = players.map(ratingOf).filter((r) => r != null).sort((x, y) => x - y);
  return rated.length ? rated[Math.floor(rated.length / 2)] : 0;
}

// Greedy pairing under the level rules: repeatedly take the unpaired player
// with the fewest allowed partners left and pair them with an allowed
// partner — the one with the fewest options themselves (so nobody is
// stranded), or with balance the one with the furthest rating. Players with
// no allowed partner left are paired with each other at the end.
// `random: false` makes it deterministic (used to count, not to draw).
function drawWithRules(players, { balance, levels, blocked, random = true }) {
  const middle = middleRating(players);
  const rating = (p) => ratingOf(p) ?? middle;
  const level = new Map(players.map((p) => [p.id, playerLevel(p, levels)]));
  const ok = (x, y) => !isBlockedCombo(blocked, level.get(x.id), level.get(y.id));
  let pool = random ? shuffle(players) : [...players];
  const pairs = [];
  const stuck = [];
  const options = (p) => pool.reduce((n, q) => n + (q !== p && ok(p, q) ? 1 : 0), 0);
  while (pool.length) {
    let first = null;
    let firstOptions = Infinity;
    for (const p of pool) {
      const n = options(p);
      if (n < firstOptions) {
        first = p;
        firstOptions = n;
      }
    }
    pool = pool.filter((p) => p !== first);
    const candidates = pool.filter((q) => ok(first, q));
    if (!candidates.length) {
      stuck.push(first);
      continue;
    }
    let partner;
    if (balance) {
      partner = candidates.reduce((best, q) => (Math.abs(rating(q) - rating(first)) > Math.abs(rating(best) - rating(first)) ? q : best));
    } else {
      let fewest = Infinity;
      let tied = [];
      for (const q of candidates) {
        const n = options(q);
        if (n < fewest) {
          fewest = n;
          tied = [q];
        } else if (n === fewest) tied.push(q);
      }
      partner = tied[0];
    }
    pool = pool.filter((p) => p !== partner);
    pairs.push(rating(first) >= rating(partner) ? { a: first, b: partner } : { a: partner, b: first });
  }
  // Leftovers: pair them as well as possible (balanced: strong with weak).
  const rest = balance ? [...stuck].sort((x, y) => rating(y) - rating(x)) : stuck;
  if (balance) {
    for (let i = 0; i < rest.length / 2; i++) pairs.push({ a: rest[i], b: rest[rest.length - 1 - i] });
  } else {
    for (let i = 0; i < rest.length; i += 2) pairs.push({ a: rest[i], b: rest[i + 1] });
  }
  return pairs;
}

// Before drawing: how many pairs the level counts force to break a rule,
// which combinations those are, and the one move (a player to another level)
// that helps most. { total, pairs, breaking, breakingCombos: [[a, b]],
// suggestion: { player, from, to } | null }
export function levelCheck(players, { levels = [], blocked = [] } = {}) {
  const total = players.length;
  const count = (list) => {
    if (!blocked.length || !levels.length || list.length < 2) return { breaking: 0, combos: [] };
    const even = list.length % 2 === 0 ? list : list.slice(0, -1);
    const pairs = drawWithRules(even, { balance: false, levels, blocked, random: false });
    const broken = pairs.filter((p) => pairBreaks(p, levels, blocked));
    const combos = [];
    for (const p of broken) {
      const combo = [playerLevel(p.a, levels), playerLevel(p.b, levels)].sort((x, y) => levels.findIndex((l) => l.name === x) - levels.findIndex((l) => l.name === y));
      if (!combos.some(([x, y]) => x === combo[0] && y === combo[1])) combos.push(combo);
    }
    return { breaking: broken.length, combos };
  };
  const base = count(players);
  let suggestion = null;
  if (base.breaking > 0) {
    let best = base.breaking;
    for (let i = 0; i < levels.length; i++) {
      const here = players.filter((p) => playerLevel(p, levels) === levels[i].name);
      if (!here.length) continue;
      for (let j = 0; j < levels.length; j++) {
        if (j === i) continue;
        // Moving down: the weakest of the level; moving up: the strongest.
        const byRating = [...here].sort((x, y) => (ratingOf(x) ?? 0) - (ratingOf(y) ?? 0) || x.player_name.localeCompare(y.player_name));
        const player = j < i ? byRating[0] : byRating.at(-1);
        const moved = players.map((p) => (p === player ? { ...p, player_level: levels[j].name } : p));
        const n = count(moved).breaking;
        // Prefer the biggest improvement, then the nearest level.
        if (n < best || (n === best && suggestion && n < base.breaking && Math.abs(j - i) < Math.abs(suggestion.toIndex - suggestion.fromIndex))) {
          best = n;
          suggestion = { player, from: levels[i].name, to: levels[j].name, fromIndex: i, toIndex: j, after: n };
        }
      }
    }
  }
  return { total, pairs: Math.floor(total / 2), breaking: base.breaking, breakingCombos: base.combos, suggestion };
}

// The best single swap that fixes pairs[index] without breaking any other
// pair (or putting clubmates together when avoidSameClub): trades one of its
// players with a player of another pair, closest ratings first. Returns the
// new pairs, or null when there is no clean swap.
export function bestFixSwap(pairs, index, { levels = [], blocked = [], avoidSameClub = false } = {}) {
  const target = pairs[index];
  if (!target || !pairBreaks(target, levels, blocked)) return null;
  const fine = (x, y) => !isBlockedCombo(blocked, playerLevel(x, levels), playerLevel(y, levels)) && !(avoidSameClub && sameClub(x, y));
  let best = null;
  for (let j = 0; j < pairs.length; j++) {
    if (j === index) continue;
    for (const mine of ['a', 'b']) {
      for (const theirs of ['a', 'b']) {
        const keep = mine === 'a' ? target.b : target.a;
        const other = theirs === 'a' ? pairs[j].b : pairs[j].a;
        const incoming = pairs[j][theirs];
        const outgoing = target[mine];
        if (!fine(keep, incoming) || !fine(other, outgoing)) continue;
        const cost = Math.abs((ratingOf(incoming) ?? 0) - (ratingOf(outgoing) ?? 0));
        if (!best || cost < best.cost) best = { cost, j, mine, theirs };
      }
    }
  }
  if (!best) return null;
  const out = pairs.map((p) => ({ ...p }));
  const tmp = out[index][best.mine];
  out[index][best.mine] = out[best.j][best.theirs];
  out[best.j][best.theirs] = tmp;
  return out.map((p) => {
    const { breaksRule: _drop, ...rest } = p;
    return pairBreaks(rest, levels, blocked) ? { ...rest, breaksRule: true } : rest;
  });
}

// Swaps two players between (or within) pairs — the organizer taps one
// player, then another. Returns a new array.
export function swapPlayers(pairs, first, second) {
  const out = pairs.map((p) => ({ ...p }));
  const at = (id) => {
    for (let i = 0; i < out.length; i++) {
      if (out[i].a.id === id) return [i, 'a'];
      if (out[i].b.id === id) return [i, 'b'];
    }
    return null;
  };
  const p = at(first);
  const q = at(second);
  if (!p || !q || (p[0] === q[0] && p[1] === q[1])) return out;
  const tmp = out[p[0]][p[1]];
  out[p[0]][p[1]] = out[q[0]][q[1]];
  out[q[0]][q[1]] = tmp;
  return out;
}

// Saved pairs from registrations (partner_registration_id + partner_order),
// in reveal order. The lower id is player 1, the same rule
// public_partner_draw uses, so every screen names a pair the same way.
export function pairsFromRegistrations(registrations) {
  const byId = new Map(registrations.map((r) => [r.id, r]));
  const pairs = [];
  for (const r of registrations) {
    if (r.partner_order == null || !r.partner_registration_id) continue;
    const partner = byId.get(r.partner_registration_id);
    // Both rows must point at each other (a moved player leaves the pair).
    if (!partner || partner.partner_registration_id !== r.id || r.id > partner.id) continue;
    pairs.push({ order: r.partner_order, a: r, b: partner });
  }
  return pairs.sort((x, y) => x.order - y.order);
}

// Rows from public_partner_draw → the same { order, a, b } shape.
export function pairsFromPublicRows(rows) {
  return (rows || [])
    .map((r) => ({
      order: r.partner_order,
      categoryId: r.category_id,
      drawnAt: r.drawn_at,
      a: { id: r.a_id, player_name: r.a_name, club_name: r.a_club, player_rating: r.a_rating, player_level: r.a_level ?? null },
      b: { id: r.b_id, player_name: r.b_name, club_name: r.b_club, player_rating: r.b_rating, player_level: r.b_level ?? null },
    }))
    .sort((x, y) => x.order - y.order);
}

// One entry per drawn pair, shaped like a doubles registration, so the
// bracket Randomizer and generateBrackets work on pairs unchanged.
export function pairsAsEntries(registrations) {
  return pairsFromRegistrations(registrations).map(({ a, b }) => ({
    ...a,
    player2_name: b.player_name,
    registration2_id: b.id,
    club_name: a.club_name && b.club_name && clubKey(a) !== clubKey(b) ? `${a.club_name} / ${b.club_name}` : a.club_name || b.club_name || null,
  }));
}

// The reveal is timed from drawn_at: a short lead-in, then one pair every
// REVEAL_STEP_MS. Every screen computes the same state from the same clock.
export const REVEAL_LEAD_MS = 2500;
export const REVEAL_STEP_MS = 2200;

export function revealDurationMs(count) {
  return REVEAL_LEAD_MS + count * REVEAL_STEP_MS;
}

// { shown: pairs revealed so far, current: index being revealed (or null),
//   done, started }.
export function revealState(count, drawnAt, now = Date.now()) {
  if (!drawnAt || count === 0) return { shown: 0, current: null, done: false, started: false };
  const elapsed = now - new Date(drawnAt).getTime();
  if (elapsed < 0) return { shown: 0, current: null, done: false, started: false };
  if (elapsed >= revealDurationMs(count)) return { shown: count, current: null, done: true, started: true };
  const shown = Math.max(0, Math.min(count, Math.floor((elapsed - REVEAL_LEAD_MS) / REVEAL_STEP_MS) + 1));
  return { shown, current: shown > 0 ? shown - 1 : null, done: false, started: true };
}

// Case-insensitive name search for "Find my partner".
export function findPartner(pairs, query) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return pairs.flatMap((pair) => {
    const hits = [];
    if (pair.a.player_name.toLowerCase().includes(q)) hits.push({ me: pair.a, partner: pair.b, pair });
    if (pair.b.player_name.toLowerCase().includes(q)) hits.push({ me: pair.b, partner: pair.a, pair });
    return hits;
  });
}

// Rating bands for the "coming up" screen: 3.0-3.49 → "3.0", unrated last.
export function ratingBands(players) {
  const bands = new Map();
  for (const p of players) {
    const r = ratingOf(p);
    const key = r == null ? 'Unrated' : (Math.floor(r * 2) / 2).toFixed(1);
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push(p);
  }
  for (const list of bands.values()) list.sort((x, y) => (ratingOf(y) ?? 0) - (ratingOf(x) ?? 0) || x.player_name.localeCompare(y.player_name));
  return [...bands.entries()].sort(([x], [y]) => (x === 'Unrated' ? 1 : y === 'Unrated' ? -1 : Number(y) - Number(x)));
}
