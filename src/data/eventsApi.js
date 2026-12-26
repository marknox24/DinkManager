import { supabase } from '../lib/supabaseClient';
import { compressImage, COVER_PHOTO, DOCUMENT_PHOTO, makeCoverThumb } from '../utils/imageCompress';
import { COVER_THUMB_QUALITY, COVER_THUMB_WIDTH, coverThumbPath } from '../utils/coverThumb';
import { fetchCachedJson } from '../lib/cachedFetch';
import { assertUploadSize } from '../utils/uploadLimits';

function slugify(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .slice(0, 60);
}

export async function generateUniqueSlug(name) {
  const base = slugify(name) || 'event';
  let candidate = base;
  let attempt = 0;
  // Keep trying until we find a slug that isn't taken.
  while (attempt < 20) {
    const { data, error } = await supabase.from('events').select('id').eq('slug', candidate).maybeSingle();
    if (error) throw error;
    if (!data) return candidate;
    attempt += 1;
    candidate = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return `${base}-${Date.now()}`;
}

// A slug that looks free to the browser can still be taken: RLS hides other
// organizers' unpublished events from the "is it free?" check above, and
// every new event starts as "Untitled Tournament" → untitled-tournament.
// So a write that hits events_slug_key retries with a short random suffix.
// (The database's events_unique_slug trigger, supabase/
// fix_event_slug_conflicts.sql, does the same server-side; this keeps
// creating and publishing events working either way.)
const isSlugTaken = (error) => error?.code === '23505' && /events_slug_key/.test(error.message || '');

async function withFreeSlug(slug, write) {
  let candidate = slug;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data, error } = await write(candidate);
    if (!error) return data;
    if (!isSlugTaken(error)) throw error;
    candidate = `${slug}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
  }
  throw new Error('Could not reserve a web address for this event. Please try again.');
}

// ---------------------------------------------------------------------------
// EVENTS
// ---------------------------------------------------------------------------
// Every event starts on Free Trial, full stop — never inherited from the
// organizer's account or from any other event they own (one payment = one
// event = one plan entitlement). The database sets that starting plan and
// entitlement snapshot itself (the events_force_free_entitlements trigger in
// schema.sql), so nothing here can choose it. A paid tier only ever arrives
// later, via a specific approved upgrade request for THIS event (see
// submitEventPlanUpgrade below + supabase/functions/approve-subscription-request).
export async function createEvent(organizerId, payload) {
  const slug = await generateUniqueSlug(payload.name || 'event');
  return withFreeSlug(slug, (candidate) =>
    supabase
      .from('events')
      .insert({ ...payload, organizer_id: organizerId, slug: candidate })
      .select()
      .single()
  );
}

// Copies only the descriptive/template fields of a completed (or any other)
// event into a brand-new draft — never its plan, payment, entitlements,
// categories, brackets, teams, registrations, or matches. The duplicate
// starts exactly like any other new event: Free Trial, unpublished, zero
// usage, requiring its own separate plan purchase (see rule "duplicating a
// completed event" — a new event is a new purchase, not a clone of the old
// one's paid status). num_courts is deliberately reset to null rather than
// copied — the source event's court count may have come from a paid tier
// this new (Free Trial) event hasn't purchased yet.
export async function duplicateEvent(eventId) {
  const source = await getEventById(eventId);
  const name = `Copy of ${source.name}`;
  const slug = await generateUniqueSlug(name);
  return withFreeSlug(slug, (candidate) =>
    supabase
      .from('events')
      .insert({
        organizer_id: source.organizer_id,
        name,
        slug: candidate,
        status: 'upcoming',
        is_published: false,
        visibility: 'public',
        share_token: null,
        location_address: source.location_address,
        description: source.description,
        rules: source.rules,
        venue_guidelines: source.venue_guidelines,
        schedule: source.schedule,
        faq: source.faq,
        court_type: source.court_type,
        contacts: source.contacts,
        currency: source.currency,
        cover_photo_path: source.cover_photo_path,
        organizer_name: source.organizer_name,
        prize_pool: source.prize_pool,
        cancellation_policy: source.cancellation_policy,
        refund_policy: source.refund_policy,
        randomizer_allow_same_club: source.randomizer_allow_same_club,
        show_public_roster: source.show_public_roster ?? true,
        match_duration_minutes: source.match_duration_minutes,
        daily_start_time: source.daily_start_time,
        // Registration settings (Settings > Registration).
        require_social_profile: source.require_social_profile ?? false,
        require_email: source.require_email ?? true,
        require_id_photo: source.require_id_photo ?? true,
        ask_shirt_size: source.ask_shirt_size ?? false,
        require_shirt_size: source.require_shirt_size ?? true,
        ...(source.shirt_sizes ? { shirt_sizes: source.shirt_sizes } : {}),
        shirt_photos: source.shirt_photos || [],
        duplicated_from: source.id,
      })
      .select()
      .single()
  );
}

export async function updateEvent(eventId, payload) {
  const write = (slug) =>
    supabase
      .from('events')
      .update({ ...payload, ...(slug ? { slug } : {}), updated_at: new Date().toISOString() })
      .eq('id', eventId)
      .select()
      .single();
  if (payload.slug) return withFreeSlug(payload.slug, write);
  const { data, error } = await write(null);
  if (error) throw error;
  return data;
}

export async function deleteEvent(eventId) {
  const { error } = await supabase.from('events').delete().eq('id', eventId);
  if (error) throw error;
}

// Includes a `player_count` per event (pending + approved registrations —
// same "active" definition as the public_category_counts view) and a
// `pending_plan_request` (the event's own unresolved upgrade request, if
// any) so the dashboard cards can show current registration numbers and
// "Payment Pending" state at a glance. There's no payment_status column on
// events (see schema.sql's "EVENT PLAN ENTITLEMENTS" comment) — a pending
// upgrade is derived purely from whether an unresolved subscription_requests
// row exists for that event, not stored redundantly on the event itself.
export async function listMyEvents(organizerId) {
  const { data: events, error } = await supabase
    .from('events')
    .select('*')
    .eq('organizer_id', organizerId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  if (events.length === 0) return events;

  const eventIds = events.map((e) => e.id);
  const [{ data: regs, error: regErr }, { data: pendingRequests, error: pendingErr }] = await Promise.all([
    supabase.from('registrations').select('event_id, status').in('event_id', eventIds),
    supabase.from('subscription_requests').select('id, event_id, plan').eq('status', 'pending').in('event_id', eventIds),
  ]);
  if (regErr) throw regErr;
  if (pendingErr) throw pendingErr;

  const counts = {};
  regs.forEach((r) => {
    if (r.status === 'pending' || r.status === 'approved') {
      counts[r.event_id] = (counts[r.event_id] || 0) + 1;
    }
  });
  const pendingByEvent = {};
  pendingRequests.forEach((r) => {
    pendingByEvent[r.event_id] = { id: r.id, plan: r.plan };
  });
  return events.map((e) => ({ ...e, player_count: counts[e.id] || 0, pending_plan_request: pendingByEvent[e.id] || null }));
}

// Events this user is helping with as staff (not the owner). Deliberately
// doesn't compute player_count the way listMyEvents does — a staffer
// without the Registrations toggle would get 0 rows back from that query,
// which would misleadingly render as "0 players" on the card.
export async function listStaffedEvents(userId) {
  const { data: staffRows, error: staffErr } = await supabase
    .from('event_staff')
    .select('*')
    .eq('user_id', userId)
    .order('invited_at', { ascending: false });
  if (staffErr) throw staffErr;
  if (staffRows.length === 0) return [];

  const { data: events, error } = await supabase
    .from('events')
    .select('*')
    .in(
      'id',
      staffRows.map((s) => s.event_id)
    );
  if (error) throw error;

  const eventsById = {};
  events.forEach((e) => {
    eventsById[e.id] = e;
  });
  return staffRows
    .filter((s) => eventsById[s.event_id])
    .map((s) => ({ ...eventsById[s.event_id], staff: s }));
}

export async function getEventById(eventId) {
  const { data, error } = await supabase.from('events').select('*').eq('id', eventId).single();
  if (error) throw error;
  return data;
}

export async function getPublicEventBySlug(slug) {
  const { data, error } = await supabase.from('events').select('*').eq('slug', slug).eq('is_published', true).eq('visibility', 'public').single();
  if (error) throw error;
  return data;
}

// Resolves a private event via its secret share link instead of its slug —
// visibility is irrelevant here since the token itself is the credential.
export async function getPublicEventByShareToken(token) {
  const { data, error } = await supabase.from('events').select('*').eq('share_token', token).eq('is_published', true).single();
  if (error) throw error;
  return data;
}

// Cross-organizer feed for the public /tournaments browse page. Anyone
// (anonymous) can call this — the same RLS policy that already lets anon
// read a single published event by slug lets this read the full public set.
// Excludes cancelled events (nothing to register for) but keeps finished
// ones visible, de-emphasized via StatusBadge rather than hidden outright.
// Also excludes events organized by a trial account (profiles.access_expires_at
// set) — a player/anonymous caller can't read another account's profile row
// directly, so that filter runs server-side via the public_published_events()
// security-definer function rather than a client-side join.
export async function getPublishedEvents() {
  const { data, error } = await supabase.rpc('public_published_events');
  if (error) throw error;
  return data;
}

// Public roster for the "Registered Players" tab — pending, approved, and
// waitlisted only (denied is excluded server-side by public_event_roster,
// never client-side). categoryId omitted/null returns every category.
// Paged, since PostgREST's 1000-row cap applies to set-returning functions.
export async function getPublicEventRoster(eventId, categoryId) {
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .rpc('public_event_roster', { p_event_id: eventId, p_category_id: categoryId || null })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

const rosterChangedKey = (eventId) => `dink-roster-changed:${eventId}`;

// Called after a player registers. The cached roster can be minutes old on a
// quiet day, and the next thing that player does is look for their own name,
// so this device reads the roster directly for the rest of the session.
export function noteRosterChanged(eventId) {
  try {
    sessionStorage.setItem(rosterChangedKey(eventId), '1');
  } catch {
    // Without storage they may see the cached copy for a moment, which is harmless.
  }
}

function rosterChangedHere(eventId) {
  try {
    return sessionStorage.getItem(rosterChangedKey(eventId)) === '1';
  } catch {
    return false;
  }
}

// The roster for the public event page: from the CDN (api/event-roster.js) so
// every visitor shares one query, or directly if that isn't available.
export async function loadPublicRoster(eventId) {
  if (!rosterChangedHere(eventId)) {
    const cached = await fetchCachedJson(`/api/event-roster?event=${eventId}`, Array.isArray);
    if (cached) return cached;
  }
  return getPublicEventRoster(eventId);
}

// Toggles an event public/private. Switching to private for the first time
// mints a share token (kept stable across later toggles so a link the
// organizer already sent out keeps working).
export async function setEventVisibility(eventId, visibility, existingToken) {
  const patch = { visibility };
  if (visibility === 'private' && !existingToken) {
    patch.share_token = crypto.randomUUID();
  }
  return updateEvent(eventId, patch);
}

// Rotates the share link, invalidating the old one immediately.
export async function regenerateShareToken(eventId) {
  return updateEvent(eventId, { share_token: crypto.randomUUID() });
}

// ---------------------------------------------------------------------------
// CATEGORIES
// ---------------------------------------------------------------------------
export async function listCategories(eventId) {
  const { data, error } = await supabase.from('categories').select('*').eq('event_id', eventId).order('order_index');
  if (error) throw error;
  return data;
}

export async function createCategory(eventId, payload, orderIndex) {
  const { data, error } = await supabase
    .from('categories')
    .insert({ ...payload, event_id: eventId, order_index: orderIndex })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateCategory(categoryId, payload) {
  const { data, error } = await supabase.from('categories').update(payload).eq('id', categoryId).select().single();
  if (error) throw error;
  return data;
}

export async function deleteCategory(categoryId) {
  const { error } = await supabase.from('categories').delete().eq('id', categoryId);
  if (error) throw error;
}

// One call for everything an anonymous visitor's page needs about an event.
// Tries the CDN-cached /api/public-event bundle first (one shared copy for
// the whole crowd); on any failure it runs the same direct queries the pages
// used to run themselves, so errors (e.g. a draft event) behave as before.
//   key:     { slug } | { token } | { id }
//   include: any of 'counts' | 'sponsors' | 'fields'
// `directFallback: false` is for background refreshes (see
// listScheduleMatchesPublic): when the CDN is slow, a page full of
// spectators polling must not all fall through to the database at once.
// It returns null instead, and the caller keeps what it already shows.
export async function loadPublicEventBundle(key, include = [], { directFallback = true } = {}) {
  const params = new URLSearchParams();
  Object.entries(key).forEach(([k, v]) => v && params.set(k, v));
  if (include.length) params.set('include', [...include].sort().join(','));
  const cached = await fetchCachedJson(`/api/public-event?${params}`, (b) => b && b.event?.id && Array.isArray(b.categories));
  if (cached) {
    return { event: cached.event, categories: cached.categories, counts: cached.counts ?? [], sponsors: cached.sponsors ?? [], fields: cached.fields ?? [] };
  }
  if (!directFallback) return null;
  const event = key.token ? await getPublicEventByShareToken(key.token) : key.slug ? await getPublicEventBySlug(key.slug) : await getEventById(key.id);
  const [categories, counts, sponsors, fields] = await Promise.all([
    listCategories(event.id),
    include.includes('counts') ? listCategoryCounts(event.id) : [],
    include.includes('sponsors') ? listSponsors(event.id) : [],
    include.includes('fields') ? listRegistrationFields(event.id) : [],
  ]);
  return { event, categories, counts, sponsors, fields };
}

export async function listCategoryCounts(eventId) {
  const { data, error } = await supabase.from('public_category_counts').select('*').eq('event_id', eventId);
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// REGISTRATION FIELDS (organizer-defined extra questions)
// ---------------------------------------------------------------------------
export async function listRegistrationFields(eventId) {
  const { data, error } = await supabase
    .from('registration_fields')
    .select('*')
    .eq('event_id', eventId)
    .order('order_index');
  if (error) throw error;
  return data;
}

export async function createRegistrationField(eventId, payload, orderIndex) {
  const { data, error } = await supabase
    .from('registration_fields')
    .insert({ ...payload, event_id: eventId, order_index: orderIndex })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateRegistrationField(fieldId, payload) {
  const { data, error } = await supabase.from('registration_fields').update(payload).eq('id', fieldId).select().single();
  if (error) throw error;
  return data;
}

export async function deleteRegistrationField(fieldId) {
  const { error } = await supabase.from('registration_fields').delete().eq('id', fieldId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// REGISTRATIONS (players)
// ---------------------------------------------------------------------------
export async function submitRegistration(payload) {
  // No .select() here: a genuinely anonymous submitter (no player_id, no
  // session) has no RLS select policy match on this table, and Postgres
  // requires an INSERT ... RETURNING row to satisfy one — asking for the
  // row back would make anonymous registration fail. The caller doesn't
  // use the inserted row, so we don't request it.
  const { error } = await supabase.from('registrations').insert(payload);
  if (error) throw error;
}

// Organizer-authenticated inserts (manual add + Excel import) — unlike
// submitRegistration, these can request the row back since the organizer
// satisfies the registrations_select_owner RLS policy.
export async function createRegistration(payload) {
  const { data, error } = await supabase
    .from('registrations')
    .insert({ status: 'approved', ...payload })
    .select('*, categories(name)')
    .single();
  if (error) throw error;
  return data;
}

export async function createRegistrationsBulk(payloads) {
  if (payloads.length === 0) return [];
  const { data, error } = await supabase
    .from('registrations')
    .insert(payloads.map((p) => ({ status: 'approved', ...p })))
    .select('*, categories(name)');
  if (error) throw error;
  return data;
}

export async function listRegistrations(eventId) {
  const { data, error } = await supabase
    .from('registrations')
    .select('*, categories(name)')
    .eq('event_id', eventId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

export async function updateRegistrationStatus(registrationId, status) {
  const { data, error } = await supabase.from('registrations').update({ status }).eq('id', registrationId).select().single();
  if (error) throw error;
  return data;
}

// Refunded = out of the category (frees the slot) but kept on record.
// Moving it back (Approve) keeps these fields as history.
export async function refundRegistration(registrationId, { amount = null, note = null } = {}) {
  const patch = { status: 'refunded', refund_amount: amount, refund_note: note, refunded_at: new Date().toISOString() };
  const { data, error } = await supabase.from('registrations').update(patch).eq('id', registrationId).select().single();
  if (error) throw error;
  return data;
}

// A player's own registration status by id (the private link they got
// after registering). Null when not found.
export async function getRegistrationStatus(registrationId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(registrationId || '')) return null;
  const { data, error } = await supabase.rpc('registration_status', { p_id: registrationId });
  if (error) throw error;
  return data?.[0] || null;
}

// Team Event: the captain changes the team's players from the private status
// link (see update_team_roster in schema.sql). Returns the saved roster.
export async function updateTeamRoster(registrationId, roster) {
  const { data, error } = await supabase.rpc('update_team_roster', { p_registration_id: registrationId, p_roster: roster });
  if (error) throw error;
  return Array.isArray(data) ? data : [];
}

// Player 1's (or a random partner player's) level, and player 2's in a pair.
const LEVEL_COLUMNS = ['player_level', 'player2_level'];

// Skill levels in a doubles category: how many players are on a level
// (any status), and moving all of them to another level (a rename, or a
// removed level). Names compare case-insensitively, like partnerLevels.js.
export async function countPlayersAtLevel(categoryId, level) {
  const counts = await Promise.all(
    LEVEL_COLUMNS.map(async (column) => {
      const { count, error } = await supabase
        .from('registrations')
        .select('id', { count: 'exact', head: true })
        .eq('category_id', categoryId)
        .ilike(column, level.replace(/[\\%_]/g, (c) => `\\${c}`));
      if (error) throw error;
      return count || 0;
    })
  );
  return counts.reduce((sum, n) => sum + n, 0);
}

export async function movePlayersToLevel(categoryId, fromLevel, toLevel) {
  for (const column of LEVEL_COLUMNS) {
    const { error } = await supabase
      .from('registrations')
      .update({ [column]: toLevel })
      .eq('category_id', categoryId)
      .ilike(column, fromLevel.replace(/[\\%_]/g, (c) => `\\${c}`));
    if (error) throw error;
  }
}

export async function updateRegistration(registrationId, patch) {
  const { data, error } = await supabase.from('registrations').update(patch).eq('id', registrationId).select('*, categories(name)').single();
  if (error) throw error;

  // Once a bracket is drawn, `teams.player1_name`/`player2_name` are their
  // own copy captured at draw time (see generateBrackets in bracketsApi.js)
  // rather than a live reference back to this registration — without this,
  // a post-draw name correction (a typo fix) would silently never reach
  // standings, the match list, live match cards, or printable score sheets.
  // No-ops harmlessly if no team was ever drawn for this registration.
  if ('player_name' in patch || 'player2_name' in patch) {
    const { error: teamErr } = await supabase.from('teams').update({ player1_name: data.player_name }).eq('registration_id', registrationId);
    if (teamErr) throw teamErr;
    // A drawn random partner pair takes player 2's name from the partner's
    // own registration (below), not from this row's empty player2_name.
    const { error: partnerErr } = await supabase
      .from('teams')
      .update({ player2_name: data.player2_name })
      .eq('registration_id', registrationId)
      .is('registration2_id', null);
    if (partnerErr) throw partnerErr;
    // Random partner pairs: this registration may be player 2 of a team.
    const { error: team2Err } = await supabase.from('teams').update({ player2_name: data.player_name }).eq('registration2_id', registrationId);
    if (team2Err) throw team2Err;
  }

  return data;
}

export async function deleteRegistration(registrationId) {
  const { error } = await supabase.from('registrations').delete().eq('id', registrationId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// CHECK-IN  (public, anonymous — QR scan -> pick category -> pick name)
// Reads go through the public_checkin_roster view (PII-free by design); the
// UPDATE below is only ever allowed to touch the two checked_in_at columns —
// see the RLS/column-grant comments in schema.sql. Because anon has no
// SELECT policy on the registrations base table, chaining .select() onto
// the update would come back empty (RETURNING is itself SELECT-gated) —
// re-fetching through the view afterward is what actually works.
// ---------------------------------------------------------------------------
// Paged: the whole-event roster passes PostgREST's 1000-row cap once an
// event has that many registrations.
async function listCheckinRosterDirect(eventId, categoryId) {
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let query = supabase.from('public_checkin_roster').select('*').eq('event_id', eventId);
    if (categoryId) query = query.eq('category_id', categoryId);
    const { data, error } = await query.order('id').range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

// Tries the CDN-cached /api/checkin-roster endpoint first — a crowd
// checking in at once shares one query instead of each hitting Supabase
// directly — falling back to the direct query on any failure.
export async function listCheckinRoster(eventId, categoryId) {
  const cached = await fetchCachedJson(`/api/checkin-roster?event=${eventId}&category=${categoryId}`, Array.isArray);
  return cached ?? listCheckinRosterDirect(eventId, categoryId);
}

// Every category's roster in one call, not just one — used to find a
// player's OTHER category registrations so check-in can prompt "also check
// them in there?" (src/utils/checkin.js). Same anon-safe view/cache as
// listCheckinRoster above, just without the category filter.
export async function listCheckinRosterForEvent(eventId) {
  const cached = await fetchCachedJson(`/api/checkin-roster?event=${eventId}`, Array.isArray);
  return cached ?? listCheckinRosterDirect(eventId);
}

export async function getCheckinRegistration(registrationId) {
  const { data, error } = await supabase.from('public_checkin_roster').select('*').eq('id', registrationId).maybeSingle();
  if (error) throw error;
  return data;
}

// The partner-wait poll. A crowd of doubles players can sit on that screen at
// once, each polling, so it reads the CDN-cached category roster (one database
// read per category every few seconds, however many phones) instead of asking
// the database directly. The cached copy can lag a few seconds behind, so it is
// only trusted when it isn't missing a check-in this phone already knows about
// (its own, just written); otherwise this falls back to the direct read.
export async function pollCheckinRegistration(known) {
  const cached = await fetchCachedJson(`/api/checkin-roster?event=${known.event_id}&category=${known.category_id}`, Array.isArray);
  const row = cached?.find((r) => r.id === known.id);
  const lagging = !row || (known.player1_checked_in_at && !row.player1_checked_in_at) || (known.player2_checked_in_at && !row.player2_checked_in_at);
  return lagging ? getCheckinRegistration(known.id) : row;
}

export async function checkInPlayer(registrationId, slot) {
  const patch = slot === 'player2' ? { player2_checked_in_at: new Date().toISOString() } : { player1_checked_in_at: new Date().toISOString() };
  const { error } = await supabase.from('registrations').update(patch).eq('id', registrationId);
  if (error) throw error;
  return getCheckinRegistration(registrationId);
}

// Un-checks a single slot — used when a lone doubles check-in's 5-minute
// partner wait times out, so the held spot is released instead of staying
// checked in with no partner.
export async function expireCheckin(registrationId, slot) {
  const patch = slot === 'player2' ? { player2_checked_in_at: null } : { player1_checked_in_at: null };
  const { error } = await supabase.from('registrations').update(patch).eq('id', registrationId);
  if (error) throw error;
}

// The same two for the public check-in page. They go through a database
// function because a direct update only works for visitors who aren't signed
// in; a player signed in to their own account would silently change nothing.
export async function selfCheckIn(registrationId, slot) {
  const { error } = await supabase.rpc('self_check_in', { p_registration_id: registrationId, p_slot: slot, p_in: true });
  if (error) throw error;
  return getCheckinRegistration(registrationId);
}

export async function releaseSelfCheckIn(registrationId, slot) {
  const { error } = await supabase.rpc('self_check_in', { p_registration_id: registrationId, p_slot: slot, p_in: false });
  if (error) throw error;
}

// T-shirts of an entry's checked-in players: [{ key, name, size, claimed_at }].
export async function getCheckinShirts(registrationId) {
  const { data, error } = await supabase.rpc('checkin_shirts', { p_registration_id: registrationId });
  if (error) throw error;
  return data || [];
}

// A player saying "I got my shirt". Only the organizer can undo it.
export async function claimCheckinShirts(registrationId, keys) {
  const { data, error } = await supabase.rpc('claim_checkin_shirts', { p_registration_id: registrationId, p_keys: keys });
  if (error) throw error;
  return data || [];
}

// Organizer / check-in staff. Returns the entry's shirts_claimed.
export async function setShirtClaimed(registrationId, key, claimed) {
  const { data, error } = await supabase.rpc('set_shirt_claimed', { p_registration_id: registrationId, p_key: key, p_claimed: claimed });
  if (error) throw error;
  return data || {};
}

// ---------------------------------------------------------------------------
// SPONSORS
// ---------------------------------------------------------------------------
export async function listSponsors(eventId) {
  const { data, error } = await supabase.from('sponsors').select('*').eq('event_id', eventId).order('order_index');
  if (error) throw error;
  return data;
}

export async function createSponsor(eventId, payload, orderIndex) {
  const { data, error } = await supabase
    .from('sponsors')
    .insert({ ...payload, event_id: eventId, order_index: orderIndex })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateSponsor(sponsorId, payload) {
  const { data, error } = await supabase.from('sponsors').update(payload).eq('id', sponsorId).select().single();
  if (error) throw error;
  return data;
}

export async function deleteSponsor(sponsorId) {
  const { error } = await supabase.from('sponsors').delete().eq('id', sponsorId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// ACCOUNTING — expenses, manual earnings, and registration-fee earnings
// (the latter computed on the fly, never stored, so it can't drift from the
// registrations it's derived from)
// ---------------------------------------------------------------------------
export async function listExpenses(eventId) {
  const { data, error } = await supabase
    .from('expenses')
    .select('*')
    .eq('event_id', eventId)
    .order('expense_date', { ascending: false });
  if (error) throw error;
  return data;
}

export async function createExpense(eventId, payload) {
  const { data, error } = await supabase
    .from('expenses')
    .insert({ ...payload, event_id: eventId })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateExpense(expenseId, payload) {
  const { data, error } = await supabase.from('expenses').update(payload).eq('id', expenseId).select().single();
  if (error) throw error;
  return data;
}

export async function deleteExpense(expenseId) {
  const { error } = await supabase.from('expenses').delete().eq('id', expenseId);
  if (error) throw error;
}

export async function listEarnings(eventId) {
  const { data, error } = await supabase
    .from('earnings')
    .select('*')
    .eq('event_id', eventId)
    .order('earning_date', { ascending: false });
  if (error) throw error;
  return data;
}

export async function createEarning(eventId, payload) {
  const { data, error } = await supabase
    .from('earnings')
    .insert({ ...payload, event_id: eventId })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateEarning(earningId, payload) {
  const { data, error } = await supabase.from('earnings').update(payload).eq('id', earningId).select().single();
  if (error) throw error;
  return data;
}

export async function deleteEarning(earningId) {
  const { error } = await supabase.from('earnings').delete().eq('id', earningId);
  if (error) throw error;
}

// Registration-fee revenue per category: approved registrations x that
// category's fee_amount. "Approved" (not pending/waitlisted/denied) is the
// conservative read of "earned" — a slot that was never confirmed shouldn't
// count as collected revenue.
export async function getRegistrationEarnings(eventId) {
  const [{ data: cats, error: catErr }, { data: regs, error: regErr }] = await Promise.all([
    supabase.from('categories').select('id, name, fee_amount, fee_currency').eq('event_id', eventId),
    supabase.from('registrations').select('category_id, status, refund_amount').eq('event_id', eventId),
  ]);
  if (catErr) throw catErr;
  if (regErr) throw regErr;

  const approvedCounts = {};
  const refunded = {};
  regs.forEach((r) => {
    if (r.status === 'approved') approvedCounts[r.category_id] = (approvedCounts[r.category_id] || 0) + 1;
    // Refunded players aren't revenue; shown separately for the record.
    if (r.status === 'refunded') {
      const x = (refunded[r.category_id] ||= { count: 0, amount: 0 });
      x.count += 1;
      x.amount += Number(r.refund_amount) || 0;
    }
  });

  return cats.map((c) => ({
    category_id: c.id,
    category_name: c.name,
    fee_amount: Number(c.fee_amount) || 0,
    fee_currency: c.fee_currency,
    approved_count: approvedCounts[c.id] || 0,
    total: (approvedCounts[c.id] || 0) * (Number(c.fee_amount) || 0),
    refunded_count: refunded[c.id]?.count || 0,
    refunded_amount: Math.round((refunded[c.id]?.amount || 0) * 100) / 100,
  }));
}

// ---------------------------------------------------------------------------
// UMPIRES
// ---------------------------------------------------------------------------
export async function listUmpires(eventId) {
  const { data, error } = await supabase.from('umpires').select('*').eq('event_id', eventId).order('created_at');
  if (error) throw error;
  return data;
}

export async function createUmpire(eventId, name) {
  const { data, error } = await supabase.from('umpires').insert({ event_id: eventId, name }).select().single();
  if (error) throw error;
  return data;
}

export async function updateUmpire(umpireId, name) {
  const { data, error } = await supabase.from('umpires').update({ name }).eq('id', umpireId).select().single();
  if (error) throw error;
  return data;
}

export async function deleteUmpire(umpireId) {
  const { error } = await supabase.from('umpires').delete().eq('id', umpireId);
  if (error) throw error;
}

// Games officiated per umpire name (see UMPIRE ROTATION in schema.sql).
export async function getUmpireWorkload(eventId) {
  const { data, error } = await supabase.rpc('event_umpire_workload', { p_event_id: eventId });
  if (error) throw error;
  return data;
}

// Start the game count again for these umpires (null = the whole pool).
// Matches are untouched; only games finished from now on count.
export async function resetUmpireGames(eventId, umpireIds = null) {
  const { data, error } = await supabase.rpc('reset_umpire_games', { p_event_id: eventId, p_umpire_ids: umpireIds });
  if (error) throw error;
  return data || [];
}

// ---------------------------------------------------------------------------
// ACTIVITY LOG
// ---------------------------------------------------------------------------
export async function listActivity(eventId, limit = 30) {
  const { data, error } = await supabase
    .from('activity_log')
    .select('*')
    .eq('event_id', eventId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// STORAGE
// ---------------------------------------------------------------------------
export async function uploadEventMedia(eventId, rawFile) {
  const file = await compressImage(rawFile, COVER_PHOTO);
  assertUploadSize(file);
  const path = `${eventId}/${Date.now()}-${slugify(file.name)}`;
  const { error } = await supabase.storage.from('event-media').upload(path, file, { upsert: true, cacheControl: '31536000' });
  if (error) throw error;
  const { data } = supabase.storage.from('event-media').getPublicUrl(path);
  return { path, publicUrl: data.publicUrl };
}

// The event poster: the full image plus a small card copy (coverThumb.js).
// The small copy is a bonus: if it fails, the poster is still saved and
// cards just load the full image.
export async function uploadCoverPhoto(eventId, rawFile) {
  const result = await uploadEventMedia(eventId, rawFile);
  await saveCoverThumb(result.path, rawFile);
  return result;
}

async function saveCoverThumb(path, source) {
  const thumbPath = coverThumbPath(path);
  if (!thumbPath) return false;
  try {
    const blob = await makeCoverThumb(source, { width: COVER_THUMB_WIDTH, quality: COVER_THUMB_QUALITY });
    if (!blob) return false;
    const { error } = await supabase.storage
      .from('event-media')
      .upload(thumbPath, blob, { contentType: blob.type, cacheControl: '31536000' });
    // Already there (another tab made it first) counts as done.
    if (error && !/exists|duplicate/i.test(error.message || '')) throw error;
    return true;
  } catch (e) {
    console.warn('Poster small copy not saved', e);
    return false;
  }
}

export function getEventThumbUrl(path) {
  const thumbPath = coverThumbPath(path);
  return thumbPath ? getEventMediaUrl(thumbPath) : getEventMediaUrl(path);
}

// Older posters were saved before small copies existed. When their organizer
// opens the dashboard, make the missing ones from the full poster, once.
export async function ensureCoverThumb(path) {
  const thumbPath = coverThumbPath(path);
  if (!thumbPath) return false;
  const head = await fetch(getEventMediaUrl(thumbPath), { method: 'HEAD', cache: 'no-store' }).catch(() => null);
  if (head?.ok) return true;
  const res = await fetch(getEventMediaUrl(path), { cache: 'force-cache' }).catch(() => null);
  if (!res?.ok) return false;
  const blob = await res.blob();
  return saveCoverThumb(path, new File([blob], 'poster', { type: blob.type || 'image/jpeg' }));
}

export async function uploadRegistrationFile(eventId, rawFile) {
  const file = await compressImage(rawFile, DOCUMENT_PHOTO);
  assertUploadSize(file);
  const path = `${eventId}/${Date.now()}-${slugify(file.name)}`;
  const { error } = await supabase.storage.from('registration-uploads').upload(path, file, { cacheControl: '31536000' });
  if (error) throw error;
  return { path };
}

export async function uploadExpenseReceipt(eventId, rawFile) {
  const file = await compressImage(rawFile, DOCUMENT_PHOTO);
  assertUploadSize(file);
  const path = `${eventId}/${Date.now()}-${slugify(file.name)}`;
  const { error } = await supabase.storage.from('event-receipts').upload(path, file, { cacheControl: '31536000' });
  if (error) throw error;
  return { path };
}

export async function getExpenseReceiptUrl(path) {
  const { data, error } = await supabase.storage.from('event-receipts').createSignedUrl(path, 60 * 10);
  if (error) throw error;
  return data.signedUrl;
}

export async function getRegistrationFileUrl(path) {
  const { data, error } = await supabase.storage.from('registration-uploads').createSignedUrl(path, 60 * 5);
  if (error) throw error;
  return data.signedUrl;
}

export function getEventMediaUrl(path) {
  if (!path) return null;
  const { data } = supabase.storage.from('event-media').getPublicUrl(path);
  return data.publicUrl;
}

// CSS object-position for an event's cover photo, from the focal point set
// in BannerFocalPointPicker. Defaults to center (50/50), matching how the
// photo already looked before the focal point existed.
export function getCoverPhotoObjectPosition(event) {
  return `${event?.cover_photo_focal_x ?? 50}% ${event?.cover_photo_focal_y ?? 50}%`;
}

// ---------------------------------------------------------------------------
// SUBSCRIPTION REQUESTS  (manual/QR payment flow — see supabase/schema.sql's
// "SUBSCRIPTION REQUESTS" section and supabase/functions/approve-subscription-request)
// ---------------------------------------------------------------------------
export async function uploadSubscriptionProof(rawFile) {
  const file = await compressImage(rawFile, DOCUMENT_PHOTO);
  assertUploadSize(file);
  const path = `${Date.now()}-${slugify(file.name)}`;
  const { error } = await supabase.storage.from('subscription-proofs').upload(path, file, { cacheControl: '31536000' });
  if (error) throw error;
  return { path };
}

export async function getSubscriptionProofUrl(path) {
  const { data, error } = await supabase.storage.from('subscription-proofs').createSignedUrl(path, 60 * 5);
  if (error) throw error;
  return data.signedUrl;
}

// A plan purchase for a new event, filed by the signed-in organizer under
// their own email (the pricing pop-up, PricingPromptModal.jsx — RLS
// requires a signed-in account and a matching email). No .select(): the
// caller doesn't use the inserted row.
export async function submitSubscriptionRequest({ email, plan, screenshotPath }) {
  const { error } = await supabase.from('subscription_requests').insert({ email, plan, screenshot_path: screenshotPath });
  if (error) throw error;
}

// The signed-in organizer's own plan requests still awaiting review — both
// website purchases and event upgrades (subscription_requests_select_own_email
// matches on their email). The dashboard stops showing the pricing pop-up
// while one is pending. Filtered by email here too, since an admin's RLS
// would otherwise return everyone's.
export async function listMyPendingPlanRequests(email) {
  const { data, error } = await supabase
    .from('subscription_requests')
    .select('id, plan, event_id, email, created_at')
    .eq('status', 'pending')
    .ilike('email', email);
  if (error) throw error;
  return data.filter((r) => r.email.toLowerCase() === email.toLowerCase());
}

// Event-scoped upgrade request — the organizer is already authenticated and
// owns eventId (enforced by subscription_requests_insert_public's RLS), so
// unlike submitSubscriptionRequest above this never touches account
// creation/invites. Approving this (see approve-subscription-request)
// writes the purchased plan onto THIS event alone, never onto the
// organizer's account or any other event they own. No .select() for the
// same reason as submitSubscriptionRequest — the caller doesn't need the
// inserted row back, and a non-admin has no SELECT policy on this table.
export async function submitEventPlanUpgrade({ eventId, plan, screenshotPath }) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { error } = await supabase
    .from('subscription_requests')
    .insert({ email: user?.email ?? '', plan, screenshot_path: screenshotPath, event_id: eventId });
  if (error) throw error;
}

// Single-event counterpart to listMyEvents' bulk pending_plan_request lookup
// — used by SettingsPage.jsx's Event Plan card, which only ever looks at
// one event at a time.
export async function getPendingPlanRequestForEvent(eventId) {
  const { data, error } = await supabase
    .from('subscription_requests')
    .select('id, plan')
    .eq('event_id', eventId)
    .eq('status', 'pending')
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function listSubscriptionRequests() {
  const { data, error } = await supabase
    .from('subscription_requests')
    // FK named explicitly: events.plan_payment_id also links these two
    // tables, and PostgREST refuses an ambiguous embed.
    .select('*, event:events!subscription_requests_event_id_fkey(id, name, organizer_id)')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

export async function rejectSubscriptionRequest(requestId, adminNote) {
  const { data, error } = await supabase
    .from('subscription_requests')
    .update({ status: 'rejected', admin_note: adminNote || null, resolved_at: new Date().toISOString() })
    .eq('id', requestId)
    .select('*, event:events!subscription_requests_event_id_fkey(id, name, organizer_id)')
    .single();
  if (error) throw error;
  return data;
}

// Rejected -> pending again (rejected by mistake, or the customer sent a
// corrected screenshot), so it can be approved normally. The admin_note is
// kept as a record of why it was rejected. RLS refuses this on approved rows.
export async function reopenSubscriptionRequest(requestId) {
  const { data, error } = await supabase
    .from('subscription_requests')
    .update({ status: 'pending', resolved_at: null })
    .eq('id', requestId)
    .eq('status', 'rejected')
    .select('*, event:events!subscription_requests_event_id_fkey(id, name, organizer_id)')
    .single();
  if (error) throw error;
  return data;
}

// Changes what plan a not-yet-approved request is for — e.g. the customer
// asked to switch from Starter to Pro before their screenshot is reviewed.
// Pending/rejected only: RLS's subscription_requests_update_admin policy
// excludes approved rows from every column, not just status, since an
// approved request's plan is already snapshotted onto the activated event
// (see activate_purchase() in schema.sql) — the .neq() below is defense in
// depth alongside that policy, same style as reopenSubscriptionRequest's
// .eq('status', 'rejected') guard.
export async function updateSubscriptionRequestPlan(requestId, plan) {
  const { data, error } = await supabase
    .from('subscription_requests')
    .update({ plan })
    .eq('id', requestId)
    .neq('status', 'approved')
    .select('*, event:events!subscription_requests_event_id_fkey(id, name, organizer_id)')
    .single();
  if (error) throw error;
  return data;
}

// Bumps an already-approved request's linked event onto a different paid
// plan — a second, already-resolved row shaped like an organizer's own
// upgrade request, leaving the original approved row untouched as the
// record of the first payment. See admin_upgrade_approved_plan() in
// schema.sql. amount defaults (server-side) to the new plan's full price
// when omitted; the UI always prefills it with the price difference.
export async function adminUpgradeApprovedEventPlan(requestId, { newPlan, amount, note }) {
  const { data, error } = await supabase.rpc('admin_upgrade_approved_plan', {
    p_request_id: requestId,
    p_new_plan: newPlan,
    p_amount: amount ?? null,
    p_note: note || null,
  });
  if (error) throw error;
  return data;
}

// Pending/rejected only — RLS refuses approved rows, which are the record of
// what was paid. The screenshot is removed after the row, best-effort: a
// leftover file in the private bucket is harmless, a leftover row isn't.
export async function deleteSubscriptionRequest(request) {
  const { data, error } = await supabase.from('subscription_requests').delete().eq('id', request.id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('This request could not be deleted — approved requests are kept as a payment record.');
  if (request.screenshot_path) {
    await supabase.storage.from('subscription-proofs').remove([request.screenshot_path]);
  }
}

// Blank query: events currently frozen by events_update_owner's with check
// in schema.sql (more than 48h past end_date) — the previous default view.
// Non-blank query: ANY event at all, matched by name or organizer email,
// locked or not — so a not-yet-ended event an organizer wants rescheduled
// can be found and updated before it ever locks. Either way,
// adminOverrideEventDates() below is what actually changes the row.
export async function adminSearchEvents(query = '') {
  const { data, error } = await supabase.rpc('admin_search_events', { p_query: query });
  if (error) throw error;
  return data;
}

// The path that changes an event's start_date/end_date/status on the
// organizer's behalf — security definer, gated on is_admin_user() inside the
// function itself rather than RLS, and unaffected by whether the event is
// currently locked. See "EVENT OVERRIDE" in schema.sql. (An admin editing
// their OWN event as its organizer doesn't need this — events_update_owner's
// freeze already lets them straight through on the normal edit path.)
export async function adminOverrideEventDates(eventId, { startDate, endDate, status }) {
  const { data, error } = await supabase.rpc('admin_override_event_dates', {
    p_event_id: eventId,
    p_start_date: startDate,
    p_end_date: endDate,
    p_status: status,
  });
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// APP SETTINGS  (platform-wide singleton row — currently just the one
// payment QR image shown on /subscribe/:plan)
// ---------------------------------------------------------------------------
export async function getAppSettings() {
  const { data, error } = await supabase.from('app_settings').select('*').eq('id', true).single();
  if (error) throw error;
  return data;
}

// Stored in the existing public event-media bucket under a reserved
// 'platform/' path (see the event_media_admin_write storage policy) rather
// than a new bucket, since it needs to be publicly viewable by anonymous
// visitors the same way event cover photos already are.
export async function uploadPaymentQr(file) {
  assertUploadSize(file);
  const path = `platform/${Date.now()}-${slugify(file.name)}`;
  const { error } = await supabase.storage.from('event-media').upload(path, file, { upsert: true, cacheControl: '31536000' });
  if (error) throw error;
  const { data, error: updateErr } = await supabase.from('app_settings').update({ payment_qr_path: path }).eq('id', true).select().single();
  if (updateErr) throw updateErr;
  return data;
}

// ---------------------------------------------------------------------------
// ONBOARDING
// ---------------------------------------------------------------------------
// Derives "getting started" progress from real account data instead of a
// separate tracked flag, so it always reflects what the organizer has
// actually done and needs no manual bookkeeping to stay in sync.
// `events` is the organizer's event list the caller already has in hand
// (from listMyEvents) — reusing it instead of re-querying skips a redundant
// round trip on every dashboard load.
export async function getOnboardingProgress(events) {
  const hasEvent = events.length > 0;
  const hasPublished = events.some((e) => e.is_published);
  if (!hasEvent) {
    return { hasEvent, hasCategory: false, hasPublished, hasApprovedRegistration: false, hasBracket: false };
  }

  const eventIds = events.map((e) => e.id);
  const [{ data: categories, error: catErr }, { data: approvedRegs, error: regErr }] = await Promise.all([
    supabase.from('categories').select('id').in('event_id', eventIds),
    supabase.from('registrations').select('id').in('event_id', eventIds).eq('status', 'approved').limit(1),
  ]);
  if (catErr) throw catErr;
  if (regErr) throw regErr;

  const hasCategory = categories.length > 0;
  const hasApprovedRegistration = approvedRegs.length > 0;

  let hasBracket = false;
  if (hasCategory) {
    const { data: brackets, error: bracketErr } = await supabase
      .from('brackets')
      .select('id')
      .in('category_id', categories.map((c) => c.id))
      .limit(1);
    if (bracketErr) throw bracketErr;
    hasBracket = brackets.length > 0;
  }

  return { hasEvent, hasCategory, hasPublished, hasApprovedRegistration, hasBracket };
}

// ---------------------------------------------------------------------------
// RANDOM PARTNER DRAW  (see supabase/add_random_partner.sql)
// ---------------------------------------------------------------------------

// pairs: [{ a, b }] (registration rows) in reveal order. reveal = start the
// pair-by-pair reveal on the TV and public page now.
export async function savePartnerDraw(categoryId, pairs, reveal) {
  const { data, error } = await supabase.rpc('save_partner_draw', {
    p_category_id: categoryId,
    p_pairs: pairs.map((p) => ({ a: p.a.id, b: p.b.id })),
    p_reveal: Boolean(reveal),
  });
  if (error) throw error;
  return data;
}

export async function revealPartnerDraw(categoryId) {
  const { data, error } = await supabase.rpc('reveal_partner_draw', { p_category_id: categoryId });
  if (error) throw error;
  return data;
}

export async function clearPartnerDraw(categoryId) {
  const { error } = await supabase.rpc('clear_partner_draw', { p_category_id: categoryId });
  if (error) throw error;
}

// Revealed pairs for the public event page / TV (rows from
// public_partner_draw; see pairsFromPublicRows in utils/partnerDraw.js).
export async function listPublicPartnerDraw(eventId, categoryId = null) {
  const { data, error } = await supabase.rpc('public_partner_draw', { p_event_id: eventId, p_category_id: categoryId });
  if (error) throw error;
  return data || [];
}
