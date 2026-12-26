// T-shirt size question on the registration form (see the Registration tab
// in event Settings). Sizes are asked per player: both players on a doubles
// entry get a shirt.
export const DEFAULT_SHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
export const ALL_SHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];
export const MAX_SHIRT_PHOTOS = 3;

// The sizes an event offers, in the standard order, falling back to the
// defaults for an event that predates the setting.
export function offeredShirtSizes(event) {
  const chosen = Array.isArray(event?.shirt_sizes) && event.shirt_sizes.length > 0 ? event.shirt_sizes : DEFAULT_SHIRT_SIZES;
  const known = ALL_SHIRT_SIZES.filter((s) => chosen.includes(s));
  return [...known, ...chosen.filter((s) => !ALL_SHIRT_SIZES.includes(s))];
}

// Shirts to order, by size: every player on every entry counted, skipping
// entries that were denied or refunded (they won't be playing).
export function tallyShirtSizes(registrations, sizes = ALL_SHIRT_SIZES) {
  const counts = new Map();
  let missing = 0;
  let claimed = 0;
  for (const r of registrations) {
    if (r.status === 'denied' || r.status === 'refunded') continue;
    // A Team Event entry lists a shirt on each player of its roster.
    const players = Array.isArray(r.roster) && r.roster.length
      ? r.roster.map((p) => p?.shirt || null)
      : r.player2_name ? [r.player1_shirt_size, r.player2_shirt_size] : [r.player1_shirt_size];
    for (const size of players) {
      if (size) counts.set(size, (counts.get(size) || 0) + 1);
      else missing += 1;
    }
    claimed += shirtItems(r).filter((x) => x.claimedAt).length;
  }
  const order = [...sizes, ...[...counts.keys()].filter((s) => !sizes.includes(s))];
  return {
    sizes: order.filter((s) => counts.has(s)).map((size) => ({ size, count: counts.get(size) })),
    total: [...counts.values()].reduce((a, b) => a + b, 0),
    missing,
    claimed,
  };
}

// "M" or "M · L" for a registration's players, or '' when none was given.
export function shirtSizeLine(r) {
  const sizes = Array.isArray(r.roster) && r.roster.length
    ? r.roster.map((p) => p?.shirt || null)
    : r.player2_name ? [r.player1_shirt_size, r.player2_shirt_size] : [r.player1_shirt_size];
  if (!sizes.some(Boolean)) return '';
  return sizes.map((s) => s || '—').join(' · ');
}

// The shirts of one entry, one per player, with when each was handed out:
// [{ key, name, size, claimedAt }]. Keys match registration_shirts in
// schema.sql: player1 / player2, or a Team Event player's name in lower case.
export function shirtItems(r, { team = Array.isArray(r.roster) && r.roster.length > 0 } = {}) {
  const claimed = r.shirts_claimed || {};
  const item = (key, name, size) => ({ key, name, size: size || null, claimedAt: claimed[key] || null });
  if (team) {
    return (r.roster || [])
      .filter((p) => String(p?.name || '').trim())
      .map((p) => item(String(p.name).trim().replace(/\s+/g, ' ').toLowerCase(), p.name, p.shirt));
  }
  return [item('player1', r.player_name, r.player1_shirt_size), ...(r.player2_name ? [item('player2', r.player2_name, r.player2_shirt_size)] : [])];
}
