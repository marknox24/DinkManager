// Random partner categories: players register alone and the organizer draws
// partners before play. Pure helpers shared by the organizer's draw, the TV
// Preview Screen and the public event page. The database side is
// save_partner_draw / public_partner_draw in supabase/add_random_partner.sql.
import { shuffle } from './randomizer.js';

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
// in balanced mode is the one with the closest ratings.
function separateClubs(pairs) {
  const out = pairs.map((p) => ({ ...p }));
  for (let i = 0; i < out.length; i++) {
    if (!sameClub(out[i].a, out[i].b)) continue;
    const order = out.map((_, j) => j).filter((j) => j !== i).sort((x, y) => Math.abs(x - i) - Math.abs(y - i));
    for (const j of order) {
      if (!sameClub(out[i].a, out[j].b) && !sameClub(out[j].a, out[i].b)) {
        [out[i].b, out[j].b] = [out[j].b, out[i].b];
        break;
      }
    }
  }
  return out;
}

// players: approved registrations ({ id, player_name, club_name,
// player_rating }). Needs an even count. Returns [{ a, b }] in reveal order.
// balance: pair the strongest with the weakest, 2nd with 2nd-weakest, ...
// (equal ratings are shuffled first so the draw isn't predictable; unrated
// players count as the middle rating). Otherwise fully random.
export function drawPartners(players, { balance = false, avoidSameClub = false } = {}) {
  if (players.length % 2 !== 0) throw new Error('An even number of players is needed to draw partners.');
  let pairs = [];
  if (balance) {
    const rated = players.map(ratingOf).filter((r) => r != null).sort((x, y) => x - y);
    const middle = rated.length ? rated[Math.floor(rated.length / 2)] : 0;
    const sorted = shuffle(players).sort((x, y) => (ratingOf(y) ?? middle) - (ratingOf(x) ?? middle));
    for (let i = 0; i < sorted.length / 2; i++) pairs.push({ a: sorted[i], b: sorted[sorted.length - 1 - i] });
  } else {
    const s = shuffle(players);
    for (let i = 0; i < s.length; i += 2) pairs.push({ a: s[i], b: s[i + 1] });
  }
  if (avoidSameClub) pairs = separateClubs(pairs);
  return shuffle(pairs);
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
      a: { id: r.a_id, player_name: r.a_name, club_name: r.a_club, player_rating: r.a_rating },
      b: { id: r.b_id, player_name: r.b_name, club_name: r.b_club, player_rating: r.b_rating },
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
