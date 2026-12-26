-- ============================================================================
-- DinkManager platform schema
-- Run this once in the Supabase SQL editor (Project -> SQL Editor -> New query).
-- Safe to re-run: uses "create table if not exists" and drops/recreates policies.
-- ============================================================================

create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- PROFILES  (one row per organizer, mirrors auth.users)
-- ----------------------------------------------------------------------------
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  club_name text,
  role text not null default 'organizer' check (role in ('organizer', 'player')),
  is_admin boolean not null default false,
  -- Trial/temporary-access accounts issued via the admin panel. Both null
  -- (the default) means unrestricted, permanent access — every self-serve
  -- signup is untouched by these.
  access_expires_at timestamptz,
  max_events integer,
  created_at timestamptz not null default now()
);

-- Backfills existing rows with 'organizer' via the column default — no
-- behavior change for current organizer accounts.
alter table profiles add column if not exists role text not null default 'organizer' check (role in ('organizer', 'player'));
alter table profiles add column if not exists email text;
alter table profiles add column if not exists is_admin boolean not null default false;
alter table profiles add column if not exists access_expires_at timestamptz;
alter table profiles add column if not exists max_events integer;

alter table profiles enable row level security;

drop policy if exists "profiles_select_own" on profiles;
create policy "profiles_select_own" on profiles for select using (auth.uid() = id);

-- Lets an admin account (is_admin = true) list every profile, so the admin
-- panel can show issued trial accounts. Ordinary users still only see their
-- own row via profiles_select_own above (select policies are OR'd together).
--
-- The is_admin check has to go through a security-definer function rather
-- than a plain "exists (select ... from profiles)" subquery — a subquery
-- against profiles inside a profiles policy re-triggers every select policy
-- on profiles (including this one) for that inner query, causing Postgres
-- to report "infinite recursion detected in policy for relation profiles".
-- A security-definer function's body runs with RLS bypassed, so the inner
-- lookup never re-enters policy evaluation.
create or replace function is_admin_user()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce((select is_admin from profiles where id = auth.uid()), false);
$$;

drop policy if exists "profiles_select_admin" on profiles;
create policy "profiles_select_admin" on profiles for select
  using (is_admin_user());

drop policy if exists "profiles_upsert_own" on profiles;
create policy "profiles_upsert_own" on profiles for insert with check (auth.uid() = id);

-- with check pins is_admin/access_expires_at/max_events to their existing
-- values — without it, Postgres reuses "auth.uid() = id" as the check (same
-- gap as events_update_owner above), which places no restriction on WHICH
-- columns a self-update may change. Every signed-in user could otherwise set
-- is_admin = true on their own row via a raw client call and grant
-- themselves admin, or clear their own trial access_expires_at/max_events.
-- role is deliberately left updatable — it's already constrained to
-- 'organizer'/'player' by the column's own check constraint, and the OAuth
-- signup role-correction in AuthContext.jsx relies on being able to set it.
drop policy if exists "profiles_update_own" on profiles;
create policy "profiles_update_own" on profiles for update
  using (auth.uid() = id)
  with check (
    auth.uid() = id
    -- p2.id = profiles.id (not the bare "id") — an unqualified "id" here
    -- resolves to p2's own column (the subquery's nearest FROM-list table),
    -- turning the filter into "p2.id = p2.id" (always true). That made
    -- every one of these three subqueries return every row in the whole
    -- table instead of one, and Postgres errors "more than one row
    -- returned by a subquery used as an expression" on ANY profile update
    -- — this silently broke every profile save from the moment the
    -- previous (unqualified) version of this policy went live.
    and is_admin = (select p2.is_admin from profiles p2 where p2.id = profiles.id)
    and access_expires_at is not distinct from (select p2.access_expires_at from profiles p2 where p2.id = profiles.id)
    and max_events is not distinct from (select p2.max_events from profiles p2 where p2.id = profiles.id)
    -- plan is set only by approve-subscription-request (service role) —
    -- pinned here for the same reason as the three checks above, so a
    -- direct client-side update can't self-upgrade an account's tier.
    and plan = (select p2.plan from profiles p2 where p2.id = profiles.id)
  );

-- Auto-create a profile row whenever someone signs up. Role comes from
-- signUp's options.data.role; defaults to 'organizer' so existing organizer
-- signup calls (which never pass role) are unaffected.
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name, role)
  values (
    new.id,
    new.email,
    new.raw_user_meta_data ->> 'display_name',
    coalesce(new.raw_user_meta_data ->> 'role', 'organizer')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ----------------------------------------------------------------------------
-- EVENTS
-- ----------------------------------------------------------------------------
create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  organizer_id uuid not null references auth.users(id) on delete cascade,
  slug text not null unique,
  name text not null,
  status text not null default 'upcoming' check (status in ('upcoming', 'ongoing', 'finished', 'cancelled', 'rescheduled')),
  is_published boolean not null default false,
  location_address text,
  start_date date,
  end_date date,
  organizer_name text,
  contacts jsonb not null default '[]', -- [{type:'phone'|'email'|'website', value:text}]
  description text,
  rules text,
  venue_guidelines text,
  schedule text,
  faq text,
  -- General, tournament-wide info — distinct from categories.qualification,
  -- which is per-division eligibility criteria.
  registration_open_date date,
  registration_close_date date,
  prize_pool text,
  cancellation_policy text,
  refund_policy text,
  announcements text,
  num_courts integer,
  court_type text check (court_type in ('indoor', 'outdoor', 'mixed')) default null,
  match_duration_minutes integer not null default 18,
  payment_qr_path text,
  club_name text,
  cover_photo_path text,
  -- Display currency for Accounting/Sponsors money amounts (Intl.NumberFormat
  -- ISO code). Independent of categories.fee_currency, which is set per
  -- category on the registration form — this is a single event-wide default.
  currency text not null default 'USD',
  -- When true, the Accounting page's Total earnings figure folds in
  -- sponsors.amount alongside registration and manual earnings.
  include_sponsors_in_earnings boolean not null default false,
  -- 'private' hides the event from the public /tournaments browse list; it
  -- stays reachable at /e/:slug for a *public* event, or only via its
  -- share_token (/t/:token) once private — getPublicEventBySlug filters on
  -- visibility='public' so a private event's plain slug link cleanly
  -- 404s. This is an unlisted-link model (like a YouTube unlisted video),
  -- not per-user access control — RLS still grants any is_published=true
  -- row to anon regardless of visibility, since gating that too would mean
  -- touching every dependent table's policy (categories/registrations/
  -- brackets/teams/matches) for marginal extra protection.
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  -- Random (crypto.randomUUID()), generated client-side the first time an
  -- event is switched to private; stays stable across public<->private
  -- toggles so a previously-shared link keeps working, unless the organizer
  -- explicitly rotates it via "Generate new link".
  share_token text unique,
  -- Randomizer preference, set once in Settings rather than re-chosen on
  -- every draw: off means the Randomizer tries to spread players from the
  -- same club across different brackets (its long-standing default
  -- behavior); on lets clubmates land in the same bracket.
  randomizer_allow_same_club boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table events add column if not exists match_duration_minutes integer not null default 18;
-- Planned time of day the first match starts (local to the venue). Only used
-- to anchor the estimated Match Schedule; null = anchor to "now" instead.
alter table events add column if not exists daily_start_time time;
alter table events add column if not exists cover_photo_path text;
-- Focal point (percentage, 0-100, default 50/50 = center) for cover_photo_path.
-- The same cover photo renders at several different aspect ratios across the
-- app (dashboard card, discover card, the public event hero at different
-- ratios on mobile vs desktop) — a fixed crop rectangle only looks right at
-- one of those; a focal point lets every object-cover spot stay correct via
-- CSS object-position, with no image re-processing needed.
alter table events add column if not exists cover_photo_focal_x numeric not null default 50;
alter table events add column if not exists cover_photo_focal_y numeric not null default 50;
alter table events drop constraint if exists events_cover_photo_focal_x_check;
alter table events add constraint events_cover_photo_focal_x_check check (cover_photo_focal_x >= 0 and cover_photo_focal_x <= 100);
alter table events drop constraint if exists events_cover_photo_focal_y_check;
alter table events add constraint events_cover_photo_focal_y_check check (cover_photo_focal_y >= 0 and cover_photo_focal_y <= 100);
alter table events add column if not exists currency text not null default 'USD';
alter table events add column if not exists include_sponsors_in_earnings boolean not null default false;
alter table events add column if not exists visibility text not null default 'public';
alter table events drop constraint if exists events_visibility_check;
alter table events add constraint events_visibility_check check (visibility in ('public', 'private'));
alter table events add column if not exists share_token text unique;
alter table events add column if not exists randomizer_allow_same_club boolean not null default false;
alter table events add column if not exists court_type text;
alter table events drop constraint if exists events_court_type_check;
alter table events add constraint events_court_type_check check (court_type in ('indoor', 'outdoor', 'mixed'));
alter table events add column if not exists registration_open_date date;
alter table events add column if not exists registration_close_date date;
alter table events add column if not exists prize_pool text;
alter table events add column if not exists cancellation_policy text;
alter table events add column if not exists refund_policy text;
alter table events add column if not exists announcements text;
-- Per-event plan entitlement snapshot — see the "EVENT PLAN ENTITLEMENTS"
-- comment much further down for the full explanation. Added here (ahead of
-- events_update_owner below, which pins every one of these) rather than
-- next to that comment, since that section necessarily comes after
-- subscription_requests is created (plan_payment_id's FK target) — but the
-- COLUMNS themselves don't need subscription_requests to exist yet, only
-- the FK *constraint* does, so the column adds happen here and the FK gets
-- attached later once its target table exists.
alter table events add column if not exists entitlement_categories integer;
alter table events add column if not exists entitlement_players_per_category integer;
alter table events add column if not exists entitlement_courts integer;
alter table events add column if not exists entitlement_csv_import boolean;
alter table events add column if not exists plan_activated_at timestamptz;
alter table events add column if not exists plan_payment_id uuid;

-- Set only by lock_ended_events() below, when it auto-finishes an event
-- 48h past its end_date — records THAT it did, so admin_override_event_dates
-- can tell "the system finished this because nobody did" apart from "an
-- organizer/admin deliberately marked this finished", and clear it again
-- when an admin reopens the event (otherwise the next hourly run would
-- immediately re-finish it and silently undo the override).
alter table events add column if not exists auto_finished_at timestamptz;

-- ----------------------------------------------------------------------------
-- EVENT STAFF  ("table committee" helper accounts, invited by the organizer
-- and scoped to one event each with their own per-feature on/off toggles —
-- distinct from admin-issued trial accounts in profiles.access_expires_at.
-- Many-to-many by design: one person can be invited onto several events,
-- each with an independent permission set, via the (event_id, user_id)
-- unique pair below.
-- ----------------------------------------------------------------------------
create table if not exists event_staff (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  -- "Operational" toggles — default on, since a helper is presumed to need
  -- them to actually run the event day-to-day.
  can_overview boolean not null default true,
  can_registrations boolean not null default true,
  can_checkin boolean not null default true,
  can_brackets boolean not null default true,
  can_matchlist boolean not null default true,
  can_preview boolean not null default true,
  can_umpires boolean not null default true,
  -- "Sensitive" toggles — default off; the organizer opts a helper into
  -- these explicitly rather than having to opt them out.
  can_redraw_brackets boolean not null default false,
  can_sponsors boolean not null default false,
  can_accounting boolean not null default false,
  can_settings boolean not null default false,
  can_edit_event boolean not null default false,
  -- null = permanent access (matches profiles.access_expires_at's existing
  -- convention). Set when the organizer issues a temporary login; cleared
  -- back to null by a plain email invite or an explicit "Make permanent".
  access_expires_at timestamptz,
  invited_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (event_id, user_id)
);

alter table event_staff add column if not exists access_expires_at timestamptz;

create index if not exists event_staff_user_idx on event_staff (user_id);

alter table event_staff enable row level security;

-- Organizer manages their own event's staff list (invite/edit toggles/remove).
drop policy if exists "event_staff_owner_all" on event_staff;
create policy "event_staff_owner_all" on event_staff for all
  using (exists (select 1 from events e where e.id = event_staff.event_id and e.organizer_id = auth.uid()))
  with check (exists (select 1 from events e where e.id = event_staff.event_id and e.organizer_id = auth.uid()));

-- A staff member can read their own permission row (to know what they can
-- see) but never modify it — no with check, select only.
drop policy if exists "event_staff_select_self" on event_staff;
create policy "event_staff_select_self" on event_staff for select
  using (user_id = auth.uid());

-- Central permission check reused by every widened owner policy below.
-- 'member' just means "has some staff row on this event" (base access, e.g.
-- to see the event name/read categories) regardless of individual toggles.
--
-- This has to be security definer for the same reason is_admin_user() above
-- is: events' own select policy (right below) calls this function, and this
-- function reads event_staff, whose own owner-management policy (above)
-- reads events — that's a mutual cycle across two tables, which Postgres
-- rejects as recursive RLS evaluation exactly like a direct self-reference
-- would. A security-definer body reads event_staff with RLS bypassed,
-- breaking the cycle.
--
-- The access_expires_at check below is what actually enforces a temporary
-- login's validity window — every other table's RLS funnels through this
-- one function, so gating it here alone is sufficient everywhere (no other
-- policy needs to know about expiry). event_staff_owner_all/select_self are
-- deliberately NOT gated by this function — an expired helper still needs
-- to read their own row so the UI can explain why they're locked out.
create or replace function has_event_permission(p_event_id uuid, p_permission text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from event_staff s
    where s.event_id = p_event_id
      and s.user_id = auth.uid()
      and (s.access_expires_at is null or s.access_expires_at > now())
      and case p_permission
        when 'member' then true
        when 'overview' then s.can_overview
        when 'registrations' then s.can_registrations
        when 'checkin' then s.can_checkin
        when 'brackets' then s.can_brackets
        when 'redraw_brackets' then s.can_redraw_brackets
        when 'matchlist' then s.can_matchlist
        when 'preview' then s.can_preview
        when 'umpires' then s.can_umpires
        when 'sponsors' then s.can_sponsors
        when 'accounting' then s.can_accounting
        when 'settings' then s.can_settings
        when 'edit_event' then s.can_edit_event
        else false
      end
  );
$$;

revoke execute on function has_event_permission(uuid, text) from anon;

alter table events enable row level security;

-- is_admin_user() added so the admin panel's subscription-request list can
-- join through to an event's name (AdminCustomersPage.jsx) regardless of
-- that event's publish state — an admin reviewing a per-event upgrade
-- request needs to see which event it's for.
drop policy if exists "events_select_public_or_owner" on events;
create policy "events_select_public_or_owner" on events for select
  using (is_published = true or auth.uid() = organizer_id or has_event_permission(id, 'member') or is_admin_user());

-- Trial accounts (profiles.access_expires_at / max_events set by the admin
-- panel) are blocked from creating events past their expiry, or beyond
-- their event limit, at the database level — not just in the UI. Regular
-- accounts have both fields null, so the exists() below always matches for
-- them (no behavior change).
--
-- plan = 'free' pins every insert to the Free Trial tier — the only way an
-- event ever gets a paid plan is the approve-subscription-request edge
-- function's service-role update (which bypasses RLS entirely), never a
-- client-side insert. Without this, nothing stopped a raw client insert
-- from creating an event with plan: 'business' directly.
drop policy if exists "events_insert_owner" on events;
create policy "events_insert_owner" on events for insert
  with check (
    auth.uid() = organizer_id
    and plan = 'free'
    and exists (
      select 1 from profiles p
      where p.id = auth.uid()
        and (p.access_expires_at is null or p.access_expires_at > now())
        and (
          p.max_events is null
          or (select count(*) from events ev where ev.organizer_id = auth.uid()) < p.max_events
        )
    )
  );

-- with check pins organizer_id to its existing value on every update. Without
-- this, Postgres reuses the using clause as the check by default — and since
-- that clause is itself "auth.uid() = organizer_id", a staff account with
-- only 'settings' or 'edit_event' could set organizer_id to their own id in
-- the same UPDATE and trivially satisfy that check, hijacking ownership of
-- the event. No feature transfers ownership today, so organizer_id is simply
-- immutable via this policy — even for the real owner.
--
-- plan (and its entitlement_*/plan_activated_at/plan_payment_id snapshot
-- below) is pinned the same way, for the same class of reason as
-- profiles_update_own's plan check above: EventEditorPage.jsx's Plan field
-- and SettingsPage.jsx's Event Plan card are both read-only display — the
-- only writers of these columns are events_insert_owner (always 'free') and
-- the approve-subscription-request edge function (service role, bypasses
-- RLS). Without this pin, nothing in the database stopped a raw client
-- call from setting events.plan (or inflating entitlement_categories etc.
-- directly) to self-upgrade this event's category/court/player caps.
-- "is not distinct from", not "=", since these columns are null pre-
-- activation-in-progress and "null = null" is null (never true) in SQL —
-- same reasoning as access_expires_at's check on profiles_update_own.
drop policy if exists "events_update_owner" on events;
create policy "events_update_owner" on events for update
  using (auth.uid() = organizer_id or has_event_permission(id, 'settings') or has_event_permission(id, 'edit_event'))
  -- e2.id = events.id (not the bare "id") — see the identical note on
  -- profiles_update_own above; the unqualified form made this subquery
  -- return every row in the events table and broke every event update.
  with check (
    organizer_id = (select e2.organizer_id from events e2 where e2.id = events.id)
    and plan = (select e2.plan from events e2 where e2.id = events.id)
    and entitlement_categories is not distinct from (select e2.entitlement_categories from events e2 where e2.id = events.id)
    and entitlement_players_per_category is not distinct from (select e2.entitlement_players_per_category from events e2 where e2.id = events.id)
    and entitlement_courts is not distinct from (select e2.entitlement_courts from events e2 where e2.id = events.id)
    and entitlement_csv_import is not distinct from (select e2.entitlement_csv_import from events e2 where e2.id = events.id)
    and plan_activated_at is not distinct from (select e2.plan_activated_at from events e2 where e2.id = events.id)
    and plan_payment_id is not distinct from (select e2.plan_payment_id from events e2 where e2.id = events.id)
    -- 48h grace period after end_date, then start_date/end_date/status can
    -- never move again for an organizer/staff update — closes the loophole
    -- of editing dates or flipping status back out of 'finished' to reopen
    -- brackets/matches/registrations indefinitely (those all lock on
    -- status = 'finished', which is otherwise a plain, freely-reversible
    -- field). is_admin_user() is a full escape from the freeze itself (not
    -- from the `using` clause above) — the product owner is never locked
    -- out of editing dates/status on an event they can already reach this
    -- way (their own, or one they're staff on). For an event the admin
    -- ISN'T the organizer/staff of, this policy's `using` clause still
    -- doesn't let them touch the row at all — that's what the separate
    -- admin_override_event_dates()/admin_search_events() RPCs below are
    -- for, a security-definer path gated on is_admin_user() instead of RLS.
    and (
      is_admin_user()
      or (select e2.end_date from events e2 where e2.id = events.id) is null
      or now() <= (select e2.end_date from events e2 where e2.id = events.id)::timestamp + interval '48 hours'
      or (
        start_date is not distinct from (select e2.start_date from events e2 where e2.id = events.id)
        and end_date is not distinct from (select e2.end_date from events e2 where e2.id = events.id)
        and status is not distinct from (select e2.status from events e2 where e2.id = events.id)
      )
    )
  );

drop policy if exists "events_delete_owner" on events;
create policy "events_delete_owner" on events for delete
  using (auth.uid() = organizer_id);

-- ----------------------------------------------------------------------------
-- UMPIRES  (per-event officiating pool, organizer-managed)
-- ----------------------------------------------------------------------------
create table if not exists umpires (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

alter table umpires enable row level security;

drop policy if exists "umpires_owner_all" on umpires;
create policy "umpires_owner_all" on umpires for all
  using (exists (select 1 from events e where e.id = umpires.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'umpires'))))
  with check (exists (select 1 from events e where e.id = umpires.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'umpires'))));

-- ----------------------------------------------------------------------------
-- CATEGORIES
-- ----------------------------------------------------------------------------
create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  name text not null,
  match_type text not null default 'Singles',
  format text not null default 'Round Robin',
  fee_amount numeric(10, 2) not null default 0,
  fee_currency text not null default 'USD',
  max_slots integer,
  prize_champion text,
  prize_runner_up text,
  prize_second_runner_up text,
  description text,
  image_path text,
  estimated_match_minutes integer,
  order_index integer not null default 0,
  -- Per-division eligibility criteria, distinct from events.* (which is
  -- tournament-wide). qualification is an organizer-defined list of
  -- {label, value} rows (DUPR requirement, age, gender, club/location
  -- restriction, prior-podium restriction, partner/team requirement, etc.)
  -- rendered as a checklist on the player-facing category detail view.
  qualification jsonb not null default '[]',
  qualification_notes text,
  disqualification_notes text,
  created_at timestamptz not null default now()
);

-- Additive columns for installs that ran an earlier version of this schema.
alter table categories add column if not exists description text;
alter table categories add column if not exists image_path text;
alter table categories add column if not exists estimated_match_minutes integer;
alter table categories add column if not exists qualification jsonb not null default '[]';
alter table categories add column if not exists qualification_notes text;
alter table categories add column if not exists disqualification_notes text;
-- Which day of a multi-day event this category plays on. Null = unassigned,
-- meaning the estimated Match Schedule (utils/timetable.js) can queue its
-- matches continuously like every category did before this column existed.
-- Must fall within the event's start_date/end_date range (not enforced in
-- SQL — Settings only ever offers days inside that range as choices).
alter table categories add column if not exists scheduled_date date;
-- Play order (src/utils/bracketSets.js, read by the estimated Match
-- Schedule in src/utils/timetable.js; nothing is stored on matches).
-- start_time: the category's first match on its day (null = the event's
-- daily start time). court_numbers: the courts it uses (null = all).
-- brackets_at_once: play the pools in sets of this many — A, B, C, then
-- D, E, F — instead of every pool round by round (null = off).
alter table categories add column if not exists start_time time;
alter table categories add column if not exists court_numbers integer[];
alter table categories add column if not exists brackets_at_once integer;
alter table categories drop constraint if exists categories_brackets_at_once_check;
alter table categories add constraint categories_brackets_at_once_check check (brackets_at_once is null or brackets_at_once > 0);
-- Organizer switch on a category. Closed, new public sign-ups can still come
-- in but only onto the waiting list (no payment asked) — see
-- assign_registration_waitlist() further down.
alter table categories add column if not exists registration_closed boolean not null default false;

alter table categories enable row level security;

drop policy if exists "categories_select_public_or_owner" on categories;
create policy "categories_select_public_or_owner" on categories for select
  using (
    exists (
      select 1 from events e
      where e.id = categories.event_id
        and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

drop policy if exists "categories_write_owner" on categories;
create policy "categories_write_owner" on categories for all
  using (exists (select 1 from events e where e.id = categories.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event'))))
  with check (exists (select 1 from events e where e.id = categories.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event'))));

-- ----------------------------------------------------------------------------
-- PLAYOFF PLAN  (per category: how pool play feeds a knockout ladder)
-- Columns on categories, not a separate table — the plan is set at event-setup
-- time in the Categories step, so it inherits categories_write_owner's
-- 'edit_event' gate above, same as every other planning-time decision here.
-- No new RLS policies needed. Pool pairs are stored by LETTER, not bracket
-- id: the plan is written before any bracket row exists, and a Redraw
-- replaces every bracket id while pool letters stay stable.
-- ----------------------------------------------------------------------------
alter table categories add column if not exists playoff_enabled boolean not null default false;
alter table categories add column if not exists playoff_pool_count integer;
alter table categories add column if not exists playoff_advance_per_pool integer not null default 2;
alter table categories add column if not exists playoff_pool_pairs jsonb not null default '[]';
alter table categories add column if not exists playoff_third_place boolean not null default true;
-- Double Elimination: play a deciding reset match when the losers-bracket
-- champion wins the Grand Final (see src/utils/doubleElimination.js).
alter table categories add column if not exists elim_grand_final_reset boolean not null default true;
-- Double Elimination bracket style: 'classic', or 'split' (Round 1 places
-- teams into an Upper bracket for the title and a Lower bracket for its own
-- prize, named by elim_lower_prize). See supabase/add_de_split.sql.
alter table categories add column if not exists elim_style text not null default 'classic';
alter table categories drop constraint if exists categories_elim_style_check;
alter table categories add constraint categories_elim_style_check check (elim_style in ('classic', 'split'));
alter table categories add column if not exists elim_lower_prize text;
alter table categories drop constraint if exists categories_elim_lower_prize_length;
alter table categories add constraint categories_elim_lower_prize_length
  check (elim_lower_prize is null or char_length(elim_lower_prize) <= 40);
-- Split style: the Upper and Lower champions meet in a Grand Final (with
-- the reset above when it is on). See supabase/add_de_split_grand_final.sql.
alter table categories add column if not exists elim_split_grand_final boolean not null default true;
-- Semifinal matchups, used by any ladder that has a semifinal round:
-- 'crossover' (pool pairs as above, or bracket order when the semifinals
-- follow an earlier knockout round) or 'points' (the four semifinalists, the
-- qualifiers or the previous round's winners, reseeded by round-robin point
-- differential, ignoring wins and losses; see the POINTS-SYSTEM section of
-- src/utils/playoffLadder.js). Who qualifies is the same either way. The
-- Match List asks to confirm it (and can override it for that one
-- generation) every time the semifinals are generated. Pairing '1v4' = 1 vs 4 and 2 vs 3, '1v2' = 1 vs 2 and
-- 3 vs 4, '1v3' = 1 vs 3 and 2 vs 4. Metric 'total' = raw differential,
-- 'average' = per game played, so smaller pools aren't disadvantaged.
alter table categories add column if not exists playoff_semifinal_seeding text not null default 'crossover';
alter table categories add column if not exists playoff_semifinal_pairing text not null default '1v4';
alter table categories add column if not exists playoff_points_metric text not null default 'total';
alter table categories drop constraint if exists categories_playoff_semifinal_seeding_check;
alter table categories add constraint categories_playoff_semifinal_seeding_check check (playoff_semifinal_seeding in ('crossover', 'points'));
alter table categories drop constraint if exists categories_playoff_semifinal_pairing_check;
alter table categories add constraint categories_playoff_semifinal_pairing_check check (playoff_semifinal_pairing in ('1v4', '1v2', '1v3'));
alter table categories drop constraint if exists categories_playoff_points_metric_check;
alter table categories add constraint categories_playoff_points_metric_check check (playoff_points_metric in ('total', 'average'));

-- "PPL 3 brackets RR": a fixed knockout layout in place of pool pairs. Null
-- = the pool-crossover plan above. 'ppl_rr' with playoff_pool_count 3: the
-- top 2 of each group are seeded 1-6 across groups, seeds 3-6 play the
-- quarterfinals (3 v 5, 4 v 6) and seeds 1-2 wait in the semifinals. With 6:
-- the top 2 of each group plus the best four 3rd-place teams play a Round of
-- 16. The fixtures live in src/utils/pplPreset.js.
alter table categories add column if not exists playoff_preset text;
alter table categories drop constraint if exists categories_playoff_preset_check;
alter table categories add constraint categories_playoff_preset_check check (playoff_preset is null or playoff_preset = 'ppl_rr');

-- Semifinal crossover: which teams reaching the semifinals meet, when they
-- follow an earlier round and use bracket order. [["QF1","QF3"],["QF2","QF4"]]
-- = SF1 is QF1's winner v QF3's, SF2 QF2's v QF4's; "S1"/"S2" are seeds
-- waiting with a bye (PPL 3 brackets RR). Null = bracket order. The Match
-- List can change it for one generation without saving it.
alter table categories add column if not exists playoff_semifinal_pairs jsonb;

-- ----------------------------------------------------------------------------
-- BRACKETS, TEAMS & MATCHES  (drawn by the randomizer from approved players)
-- ----------------------------------------------------------------------------
create table if not exists brackets (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references categories(id) on delete cascade,
  letter text not null,
  order_index integer not null default 0,
  created_at timestamptz not null default now()
);

-- One extra 'playoff' bracket per category holds the whole knockout ladder
-- generated from the playoff plan above (letter='PO'). Pool brackets default
-- to kind='pool', so generateBrackets() (the Randomizer's save path) needs
-- no change at all.
alter table brackets add column if not exists kind text not null default 'pool';
alter table brackets drop constraint if exists brackets_kind_check;
alter table brackets add constraint brackets_kind_check check (kind in ('pool', 'playoff'));

alter table brackets enable row level security;

-- Deliberately gated on 'redraw_brackets', not 'brackets' — this is what
-- actually stops a staff account from redrawing: they can SELECT brackets
-- (via brackets_select_public_or_owner below, gated on plain membership)
-- but can never INSERT/DELETE here unless explicitly granted redraw rights.
-- Match-day scoring doesn't need this policy at all — it only writes to
-- matches, and the resulting win/loss/points update to teams happens via
-- apply_match_result()'s security-definer trigger, which bypasses RLS.
-- status <> 'finished' blocks writes on a locked/completed event (reads
-- still work — see brackets_select_public_or_owner just below, which is a
-- separate policy unaffected by this one).
drop policy if exists "brackets_owner_all" on brackets;
create policy "brackets_owner_all" on brackets for all
  using (exists (select 1 from categories c join events e on e.id = c.event_id where c.id = brackets.category_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'redraw_brackets')) and e.status <> 'finished'))
  with check (exists (select 1 from categories c join events e on e.id = c.event_id where c.id = brackets.category_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'redraw_brackets')) and e.status <> 'finished'));

-- Anyone can read brackets for a published event (players checking their
-- own bracket assignment) — mirrors categories_select_public_or_owner.
drop policy if exists "brackets_select_public_or_owner" on brackets;
create policy "brackets_select_public_or_owner" on brackets for select
  using (
    exists (
      select 1 from categories c join events e on e.id = c.event_id
      where c.id = brackets.category_id and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

create table if not exists teams (
  id uuid primary key default gen_random_uuid(),
  bracket_id uuid not null references brackets(id) on delete cascade,
  registration_id uuid references registrations(id) on delete set null,
  player1_name text not null,
  player2_name text,
  club_name text,
  wins integer not null default 0,
  losses integer not null default 0,
  points_for integer not null default 0,
  points_against integer not null default 0,
  created_at timestamptz not null default now()
);

-- A playoff-stage team row is a FRESH row (wins/losses start at 0, not
-- inherited from pool play) chained back to the pool (or prior-stage) team
-- it advanced from. registration_id stays null on these rows on purpose —
-- getBracketAssignmentsForEvent() and playerApi's player-facing queries key
-- off registration_id, and would otherwise overwrite a player's pool badge/
-- record with their knockout one.
alter table teams add column if not exists source_team_id uuid references teams(id) on delete set null;
alter table teams add column if not exists seed_label text;
-- Deliberately NOT a partial index (no "where source_team_id is not null") —
-- Postgres won't let an upsert's ON CONFLICT target infer a partial index,
-- so generateStageMatches()'s upsert would fail with "no unique or exclusion
-- constraint matching the ON CONFLICT specification". A plain unique index
-- is safe here regardless: standard SQL treats every NULL as distinct from
-- every other NULL, so the many pool-team rows that never set source_team_id
-- never collide with each other under this constraint.
create unique index if not exists teams_bracket_source_uniq
  on teams (bracket_id, source_team_id);

alter table teams enable row level security;

-- Same redraw gate as brackets_owner_all above — staff never get direct
-- write access to teams either way (apply_match_result() writes wins/
-- losses/points for them via security definer, see matches below).
-- status <> 'finished' blocks writes on a locked/completed event — reads
-- still work via teams_select_public_or_owner just below, unaffected.
drop policy if exists "teams_owner_all" on teams;
create policy "teams_owner_all" on teams for all
  using (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = teams.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'redraw_brackets')) and e.status <> 'finished'))
  with check (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = teams.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'redraw_brackets')) and e.status <> 'finished'));

-- Anyone can read teams for a published event (players checking their own
-- W/L record) — mirrors categories_select_public_or_owner.
drop policy if exists "teams_select_public_or_owner" on teams;
create policy "teams_select_public_or_owner" on teams for select
  using (
    exists (
      select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
      where b.id = teams.bracket_id and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

create table if not exists matches (
  id uuid primary key default gen_random_uuid(),
  bracket_id uuid not null references brackets(id) on delete cascade,
  team_a_id uuid not null references teams(id) on delete cascade,
  team_b_id uuid not null references teams(id) on delete cascade,
  score_a integer,
  score_b integer,
  winner_team_id uuid references teams(id) on delete set null,
  court integer,
  umpire_name text,
  duration_minutes integer,
  status text not null default 'completed' check (status in ('scheduled', 'in_progress', 'completed', 'canceled')),
  started_at timestamptz,
  running_since timestamptz,
  accumulated_seconds integer not null default 0,
  match_code text,
  round_number integer,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);

-- Additive columns + relaxed constraints for installs that ran an earlier
-- version of this schema, back when every match row was already-completed.
alter table matches add column if not exists status text not null default 'completed' check (status in ('scheduled', 'in_progress', 'completed', 'canceled'));
alter table matches add column if not exists started_at timestamptz;
alter table matches add column if not exists running_since timestamptz;
alter table matches add column if not exists accumulated_seconds integer not null default 0;
alter table matches add column if not exists match_code text;
alter table matches add column if not exists round_number integer;
-- Set on completion (finishMatch / recordScheduledMatchResult / recordMatch) so
-- the Preview Screen can order "recent winners" by actual completion time
-- instead of row-insertion time (created_at predates a scheduled match's play).
alter table matches add column if not exists finished_at timestamptz;

-- One row per match code in a bracket, and one bracket per letter in a
-- category. Knockout rows are created by whichever organizer's device acts
-- first, and two devices can both see "not created yet" at the same moment;
-- these make the second insert a no-op instead of a duplicate match or stage.
-- match_code stays nullable: null codes are always allowed to repeat.
create unique index if not exists matches_bracket_code_uniq on matches (bracket_id, match_code);
create unique index if not exists brackets_category_letter_uniq on brackets (category_id, letter);

-- ----------------------------------------------------------------------------
-- ADJUST STANDINGS
-- ----------------------------------------------------------------------------
-- An organizer's manual final order for one round-robin pool, for cases the
-- tie-breakers don't settle (a coin toss, a decision made on the day, a
-- protest). When set, the standings and playoff qualification follow it
-- (utils/standings.js applyManualOrder); null = the calculated order.
--   manual_order       team ids, best first
--   manual_order_note  the organizer's reason, shown with the standings
--   manual_order_base  the calculated order when it was saved, so the app
--                      can warn if results change afterwards
--   manual_order_at    when it was saved
-- Writes go through the existing brackets_owner_all policy (owner, or staff
-- with bracket permission, while the event isn't finished).
alter table brackets add column if not exists manual_order jsonb;
alter table brackets add column if not exists manual_order_note text;
alter table brackets add column if not exists manual_order_base jsonb;
alter table brackets add column if not exists manual_order_at timestamptz;

alter table brackets drop constraint if exists brackets_manual_order_array;
alter table brackets add constraint brackets_manual_order_array
  check (manual_order is null or jsonb_typeof(manual_order) = 'array');
alter table brackets drop constraint if exists brackets_manual_order_base_array;
alter table brackets add constraint brackets_manual_order_base_array
  check (manual_order_base is null or jsonb_typeof(manual_order_base) = 'array');
alter table brackets drop constraint if exists brackets_manual_order_note_length;
alter table brackets add constraint brackets_manual_order_note_length
  check (manual_order_note is null or char_length(manual_order_note) <= 300);

-- Which knockout level a match belongs to; null for every pool match.
alter table matches add column if not exists playoff_stage text;
alter table matches drop constraint if exists matches_playoff_stage_check;
alter table matches add constraint matches_playoff_stage_check
  check (playoff_stage is null or playoff_stage in ('round_of_32', 'round_of_16', 'quarterfinal', 'semifinal', 'third_place', 'final'));
-- Double Elimination: which side of the bracket a match is on and its round
-- there (for labels like "Losers Round 2"), and, on Round 1 rows, the seeding
-- the bracket was drawn with (src/utils/doubleElimination.js).
alter table matches add column if not exists elim_side text;
alter table matches add column if not exists elim_round integer;
alter table matches add column if not exists elim_meta jsonb;
alter table matches drop constraint if exists matches_elim_side_check;
alter table matches add constraint matches_elim_side_check
  check (elim_side is null or elim_side in (
    'winners', 'winners_final', 'losers', 'losers_final', 'grand_final', 'grand_final_reset',
    'placement', 'upper', 'upper_final', 'upper_third', 'lower', 'lower_final'
  ));
alter table matches alter column score_a drop not null;
alter table matches alter column score_b drop not null;

-- Widen the status check for installs that created this table before the
-- Match List feature (auto-generated matches start out 'scheduled').
alter table matches drop constraint if exists matches_status_check;
alter table matches add constraint matches_status_check check (status in ('scheduled', 'in_progress', 'completed', 'canceled'));

alter table matches enable row level security;

-- Not gated on 'redraw_brackets' like brackets/teams — scoring a live match
-- only ever writes here, and win/loss/points propagate to teams via the
-- apply_match_result() security-definer trigger below regardless of the
-- scorer's own teams RLS grants.
-- status <> 'finished' blocks writes (scoring/starting/editing matches) on
-- a locked/completed event. Reads still work via
-- matches_select_public_or_owner just below, unaffected — deliberately not
-- splitting this into separate select/write policies just to make that
-- more explicit, since the existing two-policy split (this one + the
-- public-read one) already achieves it.
drop policy if exists "matches_owner_all" on matches;
create policy "matches_owner_all" on matches for all
  using (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = matches.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist')) and e.status <> 'finished'))
  with check (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = matches.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist')) and e.status <> 'finished'));

-- Anyone can read matches for a published event (Preview Screen is a public
-- spectator display, viewable without signing in) — mirrors
-- teams_select_public_or_owner / brackets_select_public_or_owner.
drop policy if exists "matches_select_public_or_owner" on matches;
create policy "matches_select_public_or_owner" on matches for select
  using (
    exists (
      select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
      where b.id = matches.bracket_id and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

-- Keep team win/loss/points in sync with a match's current result. Reverses
-- the previously-applied result first whenever this row was already
-- 'completed' before this update — covers both editing an already-completed
-- score (e.g. via MatchListPage's Log Score edit flow) and reverting a
-- completed match back to a non-completed status — then (re-)applies the new
-- result if the row is completed now. Without the reversal step, editing a
-- completed score silently left stale wins/losses/points behind, which the
-- playoff knockout stages depend on being correct to advance the right teams.
create or replace function apply_match_result()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'completed' then
    update teams set
      wins = wins - case when id = old.winner_team_id then 1 else 0 end,
      losses = losses - case when id = old.winner_team_id then 0 else 1 end,
      points_for = points_for - case when id = old.team_a_id then old.score_a else old.score_b end,
      points_against = points_against - case when id = old.team_a_id then old.score_b else old.score_a end
    where id in (old.team_a_id, old.team_b_id);
  end if;

  if new.status <> 'completed' then
    return new;
  end if;

  update teams set
    wins = wins + case when id = new.winner_team_id then 1 else 0 end,
    losses = losses + case when id = new.winner_team_id then 0 else 1 end,
    points_for = points_for + case when id = new.team_a_id then new.score_a else new.score_b end,
    points_against = points_against + case when id = new.team_a_id then new.score_b else new.score_a end
  where id in (new.team_a_id, new.team_b_id);
  return new;
end;
$$;

-- Only for writes to the columns it reads: an update that sets nothing else
-- (an umpire rename, a timer pause) can't change the result, so it shouldn't
-- reverse and reapply both teams' stats, or lock their rows to do it.
drop trigger if exists on_match_recorded on matches;
create trigger on_match_recorded
  after insert or update of status, score_a, score_b, winner_team_id, team_a_id, team_b_id on matches
  for each row execute function apply_match_result();

-- ----------------------------------------------------------------------------
-- OFFLINE SYNC  (idempotent match-write RPCs for Match List's offline queue)
-- ----------------------------------------------------------------------------
-- A referee scoring matches with no signal queues writes locally and replays
-- them once back online. apply_match_result() above reverses-then-reapplies
-- team wins/losses/points on every completed-match write, so replaying the
-- same write twice (a flaky reconnect resending an unacknowledged sync) would
-- double-apply it. sync_operations is the dedup ledger that makes each
-- operation_id take effect at most once; it's revoked from anon/authenticated
-- entirely — the only way to write to it is through the RPCs below, and it
-- deliberately has no FK to matches (a cascade delete would wipe the very
-- dedup record that made the delete itself idempotent).
create table if not exists sync_operations (
  operation_id uuid primary key,
  device_id uuid not null,
  match_id uuid not null,
  operation_type text not null,
  -- Captured on the client the instant the action was taken (not when it
  -- happens to sync) — this is what lets sync_finish_match/sync_log_score
  -- below tell a genuinely newer correction from a stale replay when two
  -- devices score the same match while both were offline.
  client_ts timestamptz not null,
  applied_at timestamptz not null default now()
);
create index if not exists sync_operations_by_match on sync_operations (match_id, operation_type, client_ts desc);
revoke all on sync_operations from anon, authenticated;

-- Reproduces matches_owner_all's predicate exactly, including its
-- status <> 'finished' lock guard — every RPC below is security definer (it
-- has to be, to write sync_operations), which bypasses RLS entirely,
-- so without this explicit re-check any authenticated user could edit any
-- match on any event just by knowing its id, and a finished/locked event's
-- matches could still be scored through the offline-sync queue even though
-- the ordinary RLS path blocks it.
create or replace function can_edit_match(p_match_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from matches m
    join brackets b on b.id = m.bracket_id
    join categories c on c.id = b.category_id
    join events e on e.id = c.event_id
    where m.id = p_match_id
      and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist'))
      and e.status <> 'finished'
  );
$$;
revoke all on function can_edit_match(uuid) from public, anon;
grant execute on function can_edit_match(uuid) to authenticated;

-- Flips a scheduled match to live. Mirrors startScheduledMatch's write.
create or replace function sync_start_match(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz,
  p_court integer, p_umpire_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
  v_event uuid;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'start', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  -- Courts are picked from a list on each organizer's own screen, so two of
  -- them can choose the same free court at the same moment. The lock makes
  -- those two take turns, so the second one sees the first one's match.
  if p_court is not null then
    select c.event_id into v_event
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where m.id = p_match_id;

    perform pg_advisory_xact_lock(hashtextextended('court:' || v_event || ':' || p_court, 0));

    if exists (
      select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
      where c.event_id = v_event and m.court = p_court and m.status = 'in_progress' and m.id <> p_match_id
    ) then
      select * into v_match from matches where id = p_match_id;
      return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match), 'reason', 'Court ' || p_court || ' is already in use — pick another court.');
    end if;
  end if;

  update matches
  set status = 'in_progress', started_at = now(), running_since = now(), accumulated_seconds = 0,
      court = p_court, umpire_name = p_umpire_name
  where id = p_match_id and status = 'scheduled'
  returning * into v_match;

  if v_match.id is null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match));
  end if;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_start_match(uuid, uuid, uuid, timestamptz, integer, text) from public, anon;
grant execute on function sync_start_match(uuid, uuid, uuid, timestamptz, integer, text) to authenticated;

-- sync_log_score lives in the FORFEITS AND WITHDRAWALS section at the end of
-- this file, since it needs matches.result_type.

-- Pauses a live match's timer. Mirrors pauseMatch's write.
create or replace function sync_pause_match(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz, p_accumulated_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'pause', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  update matches set accumulated_seconds = p_accumulated_seconds, running_since = null
  where id = p_match_id and status = 'in_progress'
  returning * into v_match;

  if v_match.id is null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match));
  end if;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_pause_match(uuid, uuid, uuid, timestamptz, integer) from public, anon;
grant execute on function sync_pause_match(uuid, uuid, uuid, timestamptz, integer) to authenticated;

-- Resumes a paused live match's timer. Mirrors resumeMatch's write.
create or replace function sync_resume_match(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'resume', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  update matches set running_since = now()
  where id = p_match_id and status = 'in_progress'
  returning * into v_match;

  if v_match.id is null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match));
  end if;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_resume_match(uuid, uuid, uuid, timestamptz) from public, anon;
grant execute on function sync_resume_match(uuid, uuid, uuid, timestamptz) to authenticated;

-- Reverts a live match back to scheduled. Mirrors cancelLiveMatch's write.
create or replace function sync_cancel_match(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'cancel', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  update matches set status = 'scheduled', started_at = null, running_since = null, accumulated_seconds = 0
  where id = p_match_id and status = 'in_progress'
  returning * into v_match;

  if v_match.id is null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match));
  end if;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_cancel_match(uuid, uuid, uuid, timestamptz) from public, anon;
grant execute on function sync_cancel_match(uuid, uuid, uuid, timestamptz) to authenticated;

-- Why a finish, log_score or clear_result was refused as stale, given the
-- newer operation that was kept instead.
create or replace function stale_reason(p_newer_type text)
returns text
language sql
immutable
as $$
  select case when p_newer_type = 'clear_result'
    then 'This result was cleared on another device after it was saved here.'
    else 'A newer result from another device was kept' end
$$;

-- Completes a live match with a final score. Mirrors finishMatch's write.
-- Same newer-wins conflict handling as sync_log_score above, since both
-- write a match's completed result and either can race the other across
-- devices.
create or replace function sync_finish_match(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz,
  p_score_a integer, p_score_b integer, p_winner_team_id uuid, p_duration_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
  v_last_client_ts timestamptz;
  v_last_type text;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'finish', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  -- Two organizers can submit this match at the same moment. Taking the row
  -- first makes them take turns, so the check below sees the other's result
  -- and the newest one wins, whichever request happened to arrive last.
  perform 1 from matches where id = p_match_id for update;

  select client_ts, operation_type into v_last_client_ts, v_last_type
  from sync_operations
  where match_id = p_match_id and operation_type in ('finish', 'log_score', 'clear_result') and operation_id <> p_operation_id
  order by client_ts desc
  limit 1;

  if v_last_client_ts is not null and v_last_client_ts > p_client_ts then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_stale', 'match', to_jsonb(v_match), 'reason', stale_reason(v_last_type));
  end if;

  update matches
  set status = 'completed', result_type = 'played', auto_forfeit_team_id = null,
      score_a = p_score_a, score_b = p_score_b, winner_team_id = p_winner_team_id,
      duration_minutes = p_duration_minutes, running_since = null, finished_at = now()
  where id = p_match_id
  returning * into v_match;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_finish_match(uuid, uuid, uuid, timestamptz, integer, integer, uuid, integer) from public, anon;
grant execute on function sync_finish_match(uuid, uuid, uuid, timestamptz, integer, integer, uuid, integer) to authenticated;

-- Deletes a still-scheduled match row. Mirrors deleteMatch's write. No
-- FK/cascade concerns with sync_operations (deliberately not FK'd to
-- matches — see the table comment above), so the dedup record for this
-- operation_id survives the delete.
create or replace function sync_remove_match(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'remove', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    return jsonb_build_object('status', 'noop_replay');
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  delete from matches where id = p_match_id and status = 'scheduled';

  return jsonb_build_object('status', 'applied');
end;
$$;
revoke all on function sync_remove_match(uuid, uuid, uuid, timestamptz) from public, anon;
grant execute on function sync_remove_match(uuid, uuid, uuid, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- REGISTRATION FIELDS  (organizer-defined extra questions per event)
-- ----------------------------------------------------------------------------
create table if not exists registration_fields (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  label text not null,
  field_type text not null default 'text' check (field_type in ('text', 'url', 'file')),
  required boolean not null default false,
  order_index integer not null default 0
);

alter table registration_fields enable row level security;

drop policy if exists "reg_fields_select_public_or_owner" on registration_fields;
create policy "reg_fields_select_public_or_owner" on registration_fields for select
  using (
    exists (
      select 1 from events e
      where e.id = registration_fields.event_id
        and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

drop policy if exists "reg_fields_write_owner" on registration_fields;
create policy "reg_fields_write_owner" on registration_fields for all
  using (exists (select 1 from events e where e.id = registration_fields.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event'))))
  with check (exists (select 1 from events e where e.id = registration_fields.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event'))));

-- ----------------------------------------------------------------------------
-- REGISTRATIONS  (player sign-ups — contains PII, kept private to the owner)
-- ----------------------------------------------------------------------------
create table if not exists registrations (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  category_id uuid not null references categories(id) on delete cascade,
  player_name text not null,
  player2_name text, -- set when the category's match type is a doubles format
  player_email text,
  phone text,
  address text,
  club_name text,
  question_to_organizer text,
  custom_field_values jsonb not null default '{}',
  photo_path text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'waitlisted', 'refunded')),
  created_at timestamptz not null default now()
);

-- Additive columns for installs that ran an earlier version of this schema.
alter table registrations add column if not exists player2_name text;
alter table registrations add column if not exists phone text;
alter table registrations add column if not exists address text;
alter table registrations add column if not exists photo_path text;

-- Screenshot/photo the player attaches on the registration form's Payment
-- step as proof they paid the registration fee. Same registration-uploads
-- bucket and event-id-prefixed path as photo_path — no new storage policy
-- needed, its policies are keyed on the path prefix, not the column.
alter table registrations add column if not exists payment_proof_path text;

-- Doubles categories require an ID photo from EACH player, not one shared
-- photo — photo_path is player 1's, this is player 2's (null for singles).
alter table registrations add column if not exists player2_photo_path text;

-- Links a registration to the signed-in player who submitted it. Nullable —
-- anonymous registration remains fully supported; this only adds tracking
-- for players who choose to sign in.
alter table registrations add column if not exists player_id uuid references auth.users(id) on delete set null;

-- Event-day check-in (QR scan -> pick category -> pick name), set by an
-- anonymous player, not the organizer. Both null until scanned; a doubles
-- team needs both before it counts as "checked in".
alter table registrations add column if not exists player1_checked_in_at timestamptz;
alter table registrations add column if not exists player2_checked_in_at timestamptz;

-- Manual/bulk-imported registrations (organizer-entered) skip email for speed.
alter table registrations alter column player_email drop not null;

alter table registrations enable row level security;

-- Anyone can submit a registration to a published, open event. A signed-in
-- submitter may only attach their OWN id, never someone else's, and it
-- always lands as 'pending' or 'waitlisted' — only the organizer approves.
-- Without the status pin a player could insert themselves as 'approved' via
-- a raw API call, skipping the organizer entirely. Which of the two it is
-- isn't the client's call: assign_registration_waitlist() overwrites the
-- status before this check runs (WITH CHECK is evaluated after BEFORE
-- triggers).
drop policy if exists "registrations_insert_public" on registrations;
create policy "registrations_insert_public" on registrations for insert
  with check (
    exists (select 1 from events e where e.id = registrations.event_id and e.is_published = true and e.status <> 'finished')
    and (player_id is null or player_id = auth.uid())
    and status in ('pending', 'waitlisted')
  );

-- Lets the organizer insert registrations directly (manual add + Excel
-- import) regardless of is_published — additive alongside the policy above
-- (permissive insert policies OR together). status <> 'finished' blocks
-- this (owner) insert path the same way it now blocks the public
-- self-registration policy above — both closed once the event is done, so
-- a player can't slip in through a stale bookmarked/shared register link
-- and the organizer can't bulk-import onto a locked event either.
drop policy if exists "registrations_insert_owner" on registrations;
create policy "registrations_insert_owner" on registrations for insert
  with check (exists (select 1 from events e where e.id = registrations.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations')) and e.status <> 'finished'));

-- Only the organizer (or a staff member granted Registrations, Check-in, or
-- Brackets — Check-in needs the roster, Brackets reads it for the
-- randomizer) can read the player list (protects names/emails).
drop policy if exists "registrations_select_owner" on registrations;
create policy "registrations_select_owner" on registrations for select
  using (exists (select 1 from events e where e.id = registrations.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations') or has_event_permission(e.id, 'checkin') or has_event_permission(e.id, 'brackets'))));

-- A signed-in player can read their own registrations (player dashboard).
drop policy if exists "registrations_select_own_player" on registrations;
create policy "registrations_select_own_player" on registrations for select
  using (auth.uid() = player_id);

drop policy if exists "registrations_update_owner" on registrations;
create policy "registrations_update_owner" on registrations for update
  using (exists (select 1 from events e where e.id = registrations.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations') or has_event_permission(e.id, 'checkin')) and e.status <> 'finished'));

drop policy if exists "registrations_delete_owner" on registrations;
create policy "registrations_delete_owner" on registrations for delete
  using (exists (select 1 from events e where e.id = registrations.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations')) and e.status <> 'finished'));

-- Server-side cap on approved players/pairs per category, read from the
-- event's own entitlement snapshot. A trigger rather than an RLS policy
-- because: (1) permissive insert policies OR together, so a cap on
-- registrations_insert_owner alone could be sidestepped through any other
-- insert policy that happens to pass; (2) a trigger sees OLD vs NEW, so it
-- only fires on a transition INTO 'approved' (new approved row, pending ->
-- approved, or an approved player moved to a different category) — editing
-- an already-approved player's name in a full category isn't blocked; and
-- (3) a BEFORE ROW trigger's query sees rows inserted earlier in the same
-- statement, so one bulk Excel import can't sail 30 rows past a cap of 10
-- the way a stable, statement-snapshot count would let it. Security definer
-- so the count sees every row regardless of the caller's own RLS.
-- Random partner categories: two solo players make one entry, so the
-- cap counts heads at twice the plan's players/pairs number.
create or replace function enforce_player_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cap integer;
  v_approved integer;
begin
  if new.status <> 'approved' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'approved' and old.category_id = new.category_id then
    return new;
  end if;

  select entitlement_players_per_category into v_cap from events where id = new.event_id;
  if v_cap is null then
    return new;
  end if;
  if exists (select 1 from categories where id = new.category_id and random_partner) then
    v_cap := v_cap * 2;
  end if;

  select count(*) into v_approved
  from registrations
  where category_id = new.category_id and status = 'approved' and id <> new.id;

  if v_approved >= v_cap then
    raise exception 'Player limit reached: this event''s plan allows up to % players/pairs per category.', v_cap
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_player_entitlement on registrations;
create trigger enforce_player_entitlement
  before insert or update on registrations
  for each row execute function enforce_player_entitlement();

-- A player may register for as many DIFFERENT categories as they like,
-- just not twice for the SAME one — checked case-insensitively against
-- both player_name and player2_name on either side, since a doubles
-- partner shouldn't be able to double up either. Only counts non-denied
-- rows: a denied registration doesn't block trying again. Skips
-- re-validation on an UPDATE that doesn't touch name/category (so
-- approving/denying/checking in an existing row is never re-checked) —
-- the same convention enforce_player_entitlement uses above.
create or replace function check_registration_duplicate_player()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_name text;
  v_category_name text;
begin
  if tg_op = 'UPDATE' and new.player_name = old.player_name and coalesce(new.player2_name, '') = coalesce(old.player2_name, '') and new.category_id = old.category_id then
    return new;
  end if;

  select r.player_name into v_existing_name
  from registrations r
  where r.category_id = new.category_id
    and r.id <> new.id
    and r.status not in ('denied', 'refunded')
    and (
      lower(trim(r.player_name)) = lower(trim(new.player_name))
      or (new.player2_name is not null and lower(trim(r.player_name)) = lower(trim(new.player2_name)))
      or (r.player2_name is not null and lower(trim(r.player2_name)) = lower(trim(new.player_name)))
      or (new.player2_name is not null and r.player2_name is not null and lower(trim(r.player2_name)) = lower(trim(new.player2_name)))
    )
  limit 1;

  if v_existing_name is not null then
    select name into v_category_name from categories where id = new.category_id;
    raise exception 'A player named "%" is already registered for %.', v_existing_name, coalesce(v_category_name, 'this category')
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists registrations_check_duplicate_player on registrations;
create trigger registrations_check_duplicate_player
  before insert or update on registrations
  for each row execute function check_registration_duplicate_player();

-- A new pending/waitlisted row goes on the waiting list when its category is
-- closed (categories.registration_closed) or already holds max_slots
-- pending+approved entries (the same count public_category_counts shows);
-- otherwise it's pending. Organizer inserts ('approved' manual adds /
-- imports) are left alone. Security definer so the count sees every row,
-- not just what the anonymous caller can read.
create or replace function assign_registration_waitlist()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_closed boolean;
  v_max integer;
  v_active integer;
begin
  if new.status not in ('pending', 'waitlisted') then
    return new;
  end if;

  select registration_closed, max_slots into v_closed, v_max from categories where id = new.category_id;

  if coalesce(v_closed, false) then
    new.status := 'waitlisted';
    return new;
  end if;

  if v_max is not null then
    select count(*) into v_active
    from registrations
    where category_id = new.category_id and status in ('pending', 'approved');
    if v_active >= v_max then
      new.status := 'waitlisted';
      return new;
    end if;
  end if;

  new.status := 'pending';
  return new;
end;
$$;

drop trigger if exists registrations_assign_waitlist on registrations;
create trigger registrations_assign_waitlist
  before insert on registrations
  for each row execute function assign_registration_waitlist();

-- Public (anonymous) event-day check-in. RLS is row-level only — without
-- narrowing anon's UPDATE grant down to just these two columns first, this
-- policy would let a crafted request rewrite player_name/status/etc. on any
-- matching row. anon's default table-wide UPDATE grant (from Supabase's
-- schema-level defaults) is revoked and re-granted for only the two
-- checked_in_at columns; this doesn't touch the `authenticated` role, so the
-- organizer's own registrations_update_owner policy is unaffected.
revoke update on registrations from anon;
grant update (player1_checked_in_at, player2_checked_in_at) on registrations to anon;

-- Postgres RLS requires a row to also satisfy an applicable SELECT policy
-- before an UPDATE can find/target it — an UPDATE policy's own USING clause
-- isn't sufficient on its own (confirmed via EXPLAIN against the live DB:
-- without this, the check-in UPDATE silently matched zero rows). anon's
-- default table-wide SELECT grant (also from Supabase's schema-level
-- defaults) is narrowed to only the columns public_checkin_roster already
-- exposes — email/phone/address/photo_path/etc. stay completely
-- inaccessible to anon at the column-privilege level, so this new policy
-- can't be turned into a PII leak via a raw REST request.
revoke select on registrations from anon;
grant select (id, event_id, category_id, player_name, player2_name, status, player1_checked_in_at, player2_checked_in_at) on registrations to anon;

-- SECURITY: both policies below are scoped `to anon` deliberately — this
-- pair exists only for the anonymous, no-login player self-check-in flow
-- (CheckInPage.jsx). A Postgres RLS policy with no `to <role>` clause
-- defaults to PUBLIC, i.e. every role including `authenticated` — without
-- `to anon` here, ANY signed-in user on the entire platform (any player, or
-- any staffer/expired-temporary-staffer of a totally unrelated event) could
-- read or check in every approved registration's full PII for every
-- published event, completely bypassing has_event_permission() and the
-- organizer_id checks on registrations_select_owner/_update_owner above.
-- Authenticated staff never needed these two policies anyway — checkin
-- permission already grants full access via registrations_select_owner /
-- registrations_update_owner.
drop policy if exists "registrations_public_checkin_select" on registrations;
create policy "registrations_public_checkin_select" on registrations for select
  to anon
  using (
    status = 'approved'
    and exists (select 1 from events e where e.id = registrations.event_id and e.is_published = true)
  );

drop policy if exists "registrations_public_checkin_update" on registrations;
create policy "registrations_public_checkin_update" on registrations for update
  to anon
  using (
    status = 'approved'
    and exists (select 1 from events e where e.id = registrations.event_id and e.is_published = true)
  )
  with check (
    status = 'approved'
    and exists (select 1 from events e where e.id = registrations.event_id and e.is_published = true)
  );

-- Public, PII-free slot counts per category (used on the public event page).
create or replace view public_category_counts as
select
  c.id as category_id,
  c.event_id,
  count(*) filter (where r.status in ('pending', 'approved')) as active_count,
  count(*) filter (where r.status = 'approved') as approved_count
from categories c
left join registrations r on r.category_id = c.id
group by c.id, c.event_id;

grant select on public_category_counts to anon, authenticated;

-- Public, PII-free roster for the check-in page's name search — deliberately
-- excludes email/phone/address/photo/custom fields; only what's needed to
-- find yourself in a list and see check-in status.
create or replace view public_checkin_roster as
select
  r.id,
  r.event_id,
  r.category_id,
  r.player_name,
  r.player2_name,
  r.player1_checked_in_at,
  r.player2_checked_in_at
from registrations r
join events e on e.id = r.event_id
where e.is_published = true and r.status = 'approved';

grant select on public_checkin_roster to anon, authenticated;

-- Public roster for the event page's "Registered Players" tab. Unlike
-- public_checkin_roster (approved-only, check-in columns), this exposes
-- pending/approved/waitlisted registrations with status + club_name +
-- created_at — but never 'denied' ones, and never email/phone/address/
-- photo/custom_field_values. security definer, but the column list and
-- both the is_published and status filters are hard-coded in the query
-- body (not parameters), so a caller cannot widen either — same safety
-- shape as public_published_events() below. p_category_id null = all
-- categories (denied still excluded either way).
-- show_public_roster is the organizer's "Show registered players" switch
-- (event Settings > General). Off, this returns nothing at all, so names are
-- unreachable rather than just hidden by the page; the registration form's
-- early duplicate check then finds nothing, and the duplicate trigger above
-- still blocks a real duplicate at submit.
alter table events add column if not exists show_public_roster boolean not null default true;

create or replace function public_event_roster(p_event_id uuid, p_category_id uuid default null)
returns table (
  id uuid,
  category_id uuid,
  player_name text,
  player2_name text,
  club_name text,
  status text,
  created_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.category_id, r.player_name, r.player2_name, r.club_name, r.status, r.created_at
  from registrations r
  join events e on e.id = r.event_id
  where e.id = p_event_id
    and e.is_published = true
    and e.show_public_roster
    and r.status not in ('denied', 'refunded')
    and (p_category_id is null or r.category_id = p_category_id)
  order by r.created_at desc;
$$;

grant execute on function public_event_roster(uuid, uuid) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- ACTIVITY LOG  (organizer-facing feed; written by triggers, read by owner)
-- ----------------------------------------------------------------------------
create table if not exists activity_log (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  message text not null,
  created_at timestamptz not null default now()
);

alter table activity_log enable row level security;

drop policy if exists "activity_select_owner" on activity_log;
create policy "activity_select_owner" on activity_log for select
  using (exists (select 1 from events e where e.id = activity_log.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations'))));

create or replace function log_registration_activity()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  cat_name text;
begin
  select name into cat_name from categories where id = new.category_id;
  insert into activity_log (event_id, message)
  values (new.event_id, new.player_name || ' registered for ' || coalesce(cat_name, 'a category'));
  return new;
end;
$$;

drop trigger if exists on_registration_created on registrations;
create trigger on_registration_created
  after insert on registrations
  for each row execute function log_registration_activity();

-- Also writes a player-facing row into player_notifications below (when the
-- registration carries a real player_id) alongside the existing organizer-
-- facing activity_log row — two different audiences, same trigger, since
-- both need to fire on the exact same status transition.
create or replace function log_registration_status_change()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  cat_name text;
  ev_name text;
begin
  if new.status is distinct from old.status then
    insert into activity_log (event_id, message)
    values (new.event_id, new.player_name || ' was ' ||
      case new.status
        when 'approved' then 'approved'
        when 'denied' then 'denied'
        when 'waitlisted' then 'moved to the waiting list'
        when 'refunded' then 'refunded'
        else new.status
      end);

    if new.player_id is not null then
      select name into cat_name from categories where id = new.category_id;
      select name into ev_name from events where id = new.event_id;
      -- new_status is stored structured (not just embedded in the message)
      -- so the frontend's approval pop-up can filter for 'approved'
      -- directly, without parsing message text.
      insert into player_notifications (player_id, event_id, registration_id, kind, message, new_status)
      values (new.player_id, new.event_id, new.id, 'status_change',
        'Your registration for ' || coalesce(cat_name, 'a category') || ' in ' || coalesce(ev_name, 'the tournament') ||
        ' is now ' ||
        case new.status
          when 'approved' then 'confirmed'
          when 'denied' then 'rejected'
          when 'waitlisted' then 'waitlisted'
          when 'refunded' then 'refunded'
          else new.status
        end || '.',
        new.status);
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists on_registration_status_change on registrations;
create trigger on_registration_status_change
  after update on registrations
  for each row execute function log_registration_status_change();

-- ----------------------------------------------------------------------------
-- PLAYER NOTIFICATIONS  (player-facing feed: registration status changes and
-- event reschedule/cancellation/date changes for events they're registered
-- in — distinct from activity_log, which is organizer-facing only, and from
-- admin_activity, which is platform-admin-only. Read-only via RLS; every
-- write goes through the security-definer trigger functions below or the
-- mark_notifications_read() RPC, never a raw client insert/update.)
-- ----------------------------------------------------------------------------
create table if not exists player_notifications (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references auth.users(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  -- Nullable: an event-level cancel/reschedule notification is written once
  -- per affected player (see notify_players_of_event_change below), not once
  -- per registration row, so a player with 2+ categories in the same event
  -- doesn't get duplicate notifications for one organizer action.
  registration_id uuid references registrations(id) on delete set null,
  kind text not null check (kind in ('status_change', 'event_updated', 'event_cancelled')),
  message text not null,
  -- Only set for kind = 'status_change' (registrations.status's own values:
  -- pending/approved/denied/waitlisted) — lets the frontend's approval
  -- pop-up filter for 'approved' directly instead of parsing message text.
  new_status text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
alter table player_notifications add column if not exists new_status text;
alter table player_notifications enable row level security;
create index if not exists player_notifications_player_idx on player_notifications (player_id, created_at desc);

drop policy if exists "player_notifications_select_own" on player_notifications;
create policy "player_notifications_select_own" on player_notifications for select
  using (auth.uid() = player_id);

-- The player's only write path — marks their own unread notifications read.
-- No insert/update/delete RLS policy exists on this table at all; this
-- security-definer function is the sole legitimate write surface for a
-- client, with player_id = auth.uid() as the real ownership guard inside
-- the function body (not the RLS layer, which is bypassed by security
-- definer).
create or replace function mark_notifications_read(p_ids uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  update player_notifications
  set read_at = now()
  where id = any(p_ids) and player_id = auth.uid() and read_at is null;
$$;

revoke execute on function mark_notifications_read(uuid[]) from public, anon;
grant execute on function mark_notifications_read(uuid[]) to authenticated;

-- Notifies every registered (non-denied) player when an event they're in
-- gets cancelled, marked rescheduled, or has its dates actually move.
-- Deliberately ignores every other column edit (name/description/rules/etc)
-- via the is distinct from guards below, so an organizer tidying up copy
-- never spams players with irrelevant notifications.
create or replace function notify_players_of_event_change()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_message text;
  v_kind text;
begin
  -- Nothing to notify about for an event that was never, and still isn't,
  -- published (no player could have a real stake in it yet).
  if not (old.is_published or new.is_published) then
    return new;
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    v_kind := 'event_cancelled';
    v_message := '"' || new.name || '" has been cancelled.';
  elsif (new.status = 'rescheduled' and old.status is distinct from 'rescheduled')
     or new.start_date is distinct from old.start_date
     or new.end_date is distinct from old.end_date then
    v_kind := 'event_updated';
    v_message := '"' || new.name || '" dates changed to ' || coalesce(new.start_date::text, 'TBD') ||
      case when new.end_date is not null and new.end_date is distinct from new.start_date
        then ' – ' || new.end_date::text else '' end || '.';
  else
    return new;
  end if;

  -- One row per distinct player, not per registration — see the comment on
  -- player_notifications.registration_id above.
  insert into player_notifications (player_id, event_id, kind, message)
  select distinct r.player_id, new.id, v_kind, v_message
  from registrations r
  where r.event_id = new.id and r.player_id is not null and r.status not in ('denied', 'refunded');

  return new;
end;
$$;

drop trigger if exists on_event_player_notify on events;
create trigger on_event_player_notify
  after update on events
  for each row execute function notify_players_of_event_change();

-- ----------------------------------------------------------------------------
-- SPONSORS  (shown on the Preview Screen; organizer-managed, never public)
-- ----------------------------------------------------------------------------
create table if not exists sponsors (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  name text not null,
  tier text not null default 'bronze' check (tier in ('bronze', 'silver', 'gold', 'regular')),
  amount numeric(10, 2) not null default 0,
  logo_path text,
  order_index integer not null default 0,
  created_at timestamptz not null default now()
);

-- Widen the tier check for installs that created this table before "regular"
-- (a no-medal tier) was added, mirroring the matches_status_check pattern.
alter table sponsors drop constraint if exists sponsors_tier_check;
alter table sponsors add constraint sponsors_tier_check check (tier in ('bronze', 'silver', 'gold', 'regular'));

alter table sponsors enable row level security;

-- Write access is gated on the Sponsors toggle specifically; a separate
-- base-membership select policy below keeps sponsor logos visible to any
-- staff member (e.g. whoever runs Preview) even without that toggle — no
-- sponsor wants their branding to vanish because the person running
-- check-in isn't the one managing sponsor contracts.
drop policy if exists "sponsors_owner_all" on sponsors;
create policy "sponsors_owner_all" on sponsors for all
  using (exists (select 1 from events e where e.id = sponsors.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'sponsors'))))
  with check (exists (select 1 from events e where e.id = sponsors.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'sponsors'))));

drop policy if exists "sponsors_select_staff_member" on sponsors;
create policy "sponsors_select_staff_member" on sponsors for select
  using (exists (select 1 from events e where e.id = sponsors.event_id and has_event_permission(e.id, 'member')));

-- The Preview Screen (PreviewDisplayPage, /events/:eventId/preview/:categoryId)
-- is deliberately public — spectators and players land on it with no session
-- at all straight from a QR/check-in flow, same as the venue TV itself. The
-- two policies above only ever match a signed-in organizer/staff member, so
-- without this, sponsor logos silently never rendered for the actual anonymous
-- audience that page exists for. Scoped to published events only, matching
-- every other spectator-facing table (categories/registrations/brackets/etc).
drop policy if exists "sponsors_select_public" on sponsors;
create policy "sponsors_select_public" on sponsors for select
  using (exists (select 1 from events e where e.id = sponsors.event_id and e.is_published = true));

-- ----------------------------------------------------------------------------
-- ACCOUNTING  (expenses + manual earnings; registration-fee earnings are
-- computed on the fly from categories.fee_amount x approved registrations,
-- not stored here)
-- ----------------------------------------------------------------------------
create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  name text not null,
  category text,
  amount numeric(10, 2) not null default 0,
  expense_date date not null default current_date,
  receipt_path text,
  notes text,
  created_at timestamptz not null default now()
);

alter table expenses enable row level security;

drop policy if exists "expenses_owner_all" on expenses;
create policy "expenses_owner_all" on expenses for all
  using (exists (select 1 from events e where e.id = expenses.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'accounting'))))
  with check (exists (select 1 from events e where e.id = expenses.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'accounting'))));

create table if not exists earnings (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  name text not null,
  amount numeric(10, 2) not null default 0,
  earning_date date not null default current_date,
  notes text,
  created_at timestamptz not null default now()
);

alter table earnings enable row level security;

drop policy if exists "earnings_owner_all" on earnings;
create policy "earnings_owner_all" on earnings for all
  using (exists (select 1 from events e where e.id = earnings.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'accounting'))))
  with check (exists (select 1 from events e where e.id = earnings.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'accounting'))));

-- ----------------------------------------------------------------------------
-- STORAGE  (payment QR images + registration file uploads + receipts)
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('event-media', 'event-media', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('registration-uploads', 'registration-uploads', false)
on conflict (id) do nothing;

-- Expense receipts: financial documents, kept private (unlike event-media)
-- since there's no reason for anyone but the organizer to ever see them.
insert into storage.buckets (id, name, public)
values ('event-receipts', 'event-receipts', false)
on conflict (id) do nothing;

drop policy if exists "event_receipts_owner_all" on storage.objects;
create policy "event_receipts_owner_all" on storage.objects for all
  using (
    bucket_id = 'event-receipts'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'accounting'))
    )
  )
  with check (
    bucket_id = 'event-receipts'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'accounting'))
    )
  );

-- event-media: public read; only the owning organizer can write, keyed by
-- objects stored under `${event_id}/...`.
drop policy if exists "event_media_public_read" on storage.objects;
create policy "event_media_public_read" on storage.objects for select
  using (bucket_id = 'event-media');

drop policy if exists "event_media_owner_write" on storage.objects;
create policy "event_media_owner_write" on storage.objects for insert
  with check (
    bucket_id = 'event-media'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'sponsors') or has_event_permission(e.id, 'edit_event'))
    )
  );

drop policy if exists "event_media_owner_delete" on storage.objects;
create policy "event_media_owner_delete" on storage.objects for delete
  using (
    bucket_id = 'event-media'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'sponsors') or has_event_permission(e.id, 'edit_event'))
    )
  );

-- registration-uploads: anyone can upload (players attaching proof-of-payment
-- etc. during registration); only the owning organizer can read/delete.
drop policy if exists "reg_uploads_public_insert" on storage.objects;
create policy "reg_uploads_public_insert" on storage.objects for insert
  with check (
    bucket_id = 'registration-uploads'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and e.is_published = true
    )
  );

drop policy if exists "reg_uploads_owner_read" on storage.objects;
create policy "reg_uploads_owner_read" on storage.objects for select
  using (
    bucket_id = 'registration-uploads'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations'))
    )
  );

drop policy if exists "reg_uploads_owner_delete" on storage.objects;
create policy "reg_uploads_owner_delete" on storage.objects for delete
  using (
    bucket_id = 'registration-uploads'
    and exists (
      select 1 from events e
      where e.id::text = (storage.foldername(storage.objects.name))[1]
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'registrations'))
    )
  );

-- ----------------------------------------------------------------------------
-- EXPIRED TEMPORARY LOGIN CLEANUP
-- has_event_permission() already blocks an expired temporary helper from
-- doing anything the moment their window passes — this is purely about
-- reclaiming the storage afterward, on a schedule, rather than leaving
-- expired rows/accounts to accumulate forever.
-- ----------------------------------------------------------------------------
create extension if not exists pg_cron;

create or replace function cleanup_expired_event_staff()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- A temporary login is a single-purpose synthetic account (see
  -- generateUsername() client-side) — once its one event_staff row expires
  -- and it isn't an organizer or valid/staff anywhere else, deleting the
  -- auth.users row reclaims the whole account: profiles and every
  -- event_staff row for that user cascade-delete with it (both reference
  -- auth.users(id) on delete cascade).
  delete from auth.users u
  where exists (
    select 1 from event_staff s
    where s.user_id = u.id and s.access_expires_at is not null and s.access_expires_at < now()
  )
  and not exists (select 1 from events e where e.organizer_id = u.id)
  and not exists (
    select 1 from event_staff s2
    where s2.user_id = u.id and (s2.access_expires_at is null or s2.access_expires_at >= now())
  );

  -- Anyone who kept their account (an organizer, or still valid/staff
  -- elsewhere) just has the specific expired membership row dropped instead
  -- of their whole account.
  delete from event_staff where access_expires_at is not null and access_expires_at < now();
end;
$$;

select cron.unschedule('cleanup-expired-event-staff') where exists (select 1 from cron.job where jobname = 'cleanup-expired-event-staff');
select cron.schedule('cleanup-expired-event-staff', '0 * * * *', 'select cleanup_expired_event_staff();');

-- ----------------------------------------------------------------------------
-- AUTO-FINISH ENDED EVENTS
-- categories/brackets/teams/matches/registrations all lock their own writes
-- on events.status = 'finished' (see e.g. categories_write_owner, matches_
-- owner_all below) — but nothing ever SET that automatically, and status
-- was a plain, freely reversible field, so an organizer could toggle it
-- back out of 'finished' at will and those locks meant nothing. This closes
-- that gap: 48h after end_date, auto-finish the event (skipping anything
-- already finished/cancelled), and events_update_owner's with check above
-- then pins start_date/end_date/status for good. auto_finished_at records
-- that THIS job did it, so admin_override_event_dates() can clear it again
-- without the next hourly run silently re-finishing an event an admin just
-- reopened.
-- ----------------------------------------------------------------------------
create or replace function lock_ended_events()
returns void
language sql
security definer
set search_path = public
as $$
  update events
  set status = 'finished', auto_finished_at = now()
  where end_date is not null
    and now() > end_date::timestamp + interval '48 hours'
    and status not in ('finished', 'cancelled');
$$;

select cron.unschedule('lock-ended-events') where exists (select 1 from cron.job where jobname = 'lock-ended-events');
select cron.schedule('lock-ended-events', '0 * * * *', 'select lock_ended_events();');

-- ----------------------------------------------------------------------------
-- EVENT PLAN TIERS  (one payment = one event = one plan entitlement — plan
-- is scoped to the EVENT, never the organizer's account). Every event is
-- created on 'free' and stays there until a plan-upgrade payment for THAT
-- event is approved (see subscription_requests/approve-subscription-request
-- below, and events.entitlement_* further down). Set exactly once per
-- activation — free at event creation (eventsApi.js's createEvent/
-- duplicateEvent), a paid tier at approve-subscription-request's approval —
-- and otherwise immutable; events_update_owner's with check (below) pins
-- both plan and the entitlement_* snapshot so no client update can change
-- them outside those two paths. Keep these numbers hand-synced with
-- src/data/plans.js and the approve-subscription-request edge function's own
-- copy — Postgres/edge functions can't import a JS module.
-- ----------------------------------------------------------------------------
alter table events add column if not exists plan text not null default 'free';
alter table events drop constraint if exists events_plan_check;
alter table events add constraint events_plan_check check (plan in ('free', 'mini', 'starter', 'pro', 'business'));

-- ----------------------------------------------------------------------------
-- APP SETTINGS  (platform-wide, single row — currently just the one payment
-- QR image the product owner uploads once for the manual/QR subscription
-- flow below).
-- ----------------------------------------------------------------------------
create table if not exists app_settings (
  id boolean primary key default true,
  payment_qr_path text,
  updated_at timestamptz not null default now(),
  constraint app_settings_singleton check (id)
);

insert into app_settings (id) values (true) on conflict (id) do nothing;

alter table app_settings enable row level security;

drop policy if exists "app_settings_select_public" on app_settings;
create policy "app_settings_select_public" on app_settings for select using (true);

drop policy if exists "app_settings_update_admin" on app_settings;
create policy "app_settings_update_admin" on app_settings for update
  using (is_admin_user())
  with check (is_admin_user());

-- ----------------------------------------------------------------------------
-- SUBSCRIPTION REQUESTS  (manual/QR payment flow — no Stripe. A prospective
-- customer picks a plan, is shown the platform's one payment QR from
-- app_settings, and submits their email + a screenshot proving payment.
-- An admin reviews the screenshot from /admin/customers and approves/
-- rejects, via the approve-subscription-request edge function — see that
-- file. Two distinct flows share this one table, told apart by event_id:
--   - event_id set: an authenticated organizer upgrading ONE of their own
--     events (submitted from that event's Settings page). Approval writes
--     the requested plan + entitlement_* snapshot onto that event alone —
--     never onto profiles, never onto any other event.
--   - event_id null: the original anonymous pre-signup lead flow (no
--     account required yet). Approval only grants +1 to profiles.max_events
--     (event-creation room) and invites the email if it has none yet — it
--     no longer writes profiles.plan; every event, including that
--     organizer's first, still starts on 'free' and needs its own separate
--     event-scoped upgrade request to become a paid tier.
-- ----------------------------------------------------------------------------
create table if not exists subscription_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  plan text not null check (plan in ('mini', 'starter', 'pro', 'business')),
  screenshot_path text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

-- Nullable: legacy/anonymous pre-signup rows keep this null; every in-app
-- "Upgrade Event" request (SettingsPage.jsx's UpgradeEventModal) sets it.
alter table subscription_requests add column if not exists event_id uuid references events(id) on delete cascade;
-- "create table if not exists" leaves an existing database's check as it was.
alter table subscription_requests drop constraint if exists subscription_requests_plan_check;
alter table subscription_requests add constraint subscription_requests_plan_check check (plan in ('mini', 'starter', 'pro', 'business'));

alter table subscription_requests enable row level security;

-- Pinning status/resolved_at here stops a crafted anonymous insert from
-- self-approving or backdating resolution — same defensive spirit as
-- registrations_insert_public's WITH CHECK elsewhere in this file. When
-- event_id is supplied, the caller must actually own that event — otherwise
-- an authenticated organizer could submit a (harmless but confusing, and
-- eventually approvable) upgrade request against someone else's event.
--
-- A plan purchase for a new event (event_id null) now needs a signed-in
-- account, requesting under its own email — the landing page sends
-- visitors to sign up first and they choose/pay from the in-app pricing
-- pop-up (PricingPromptModal.jsx). This also stops anyone filing a request
-- under someone else's email.
drop policy if exists "subscription_requests_insert_public" on subscription_requests;
create policy "subscription_requests_insert_public" on subscription_requests for insert
  with check (
    status = 'pending'
    and resolved_at is null
    and (
      (
        event_id is null
        and auth.uid() is not null
        and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
      )
      or exists (select 1 from events e where e.id = subscription_requests.event_id and e.organizer_id = auth.uid())
    )
  );

drop policy if exists "subscription_requests_select_admin" on subscription_requests;
create policy "subscription_requests_select_admin" on subscription_requests for select
  using (is_admin_user());

-- An organizer can see the requests filed under their own email, so the
-- dashboard knows a plan purchase is already pending review and stops
-- showing the pricing pop-up.
drop policy if exists "subscription_requests_select_own_email" on subscription_requests;
create policy "subscription_requests_select_own_email" on subscription_requests for select
  using (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- Covers Reject and Reopen (plain client-side updates: pending -> rejected,
-- rejected -> pending); Approve goes through the service-role edge function
-- instead since it also has to touch auth.users/profiles/events, which this
-- policy alone can't do. An approved row is final from the client's side:
-- reopening one would let it be approved — and its plan/credit granted —
-- a second time.
drop policy if exists "subscription_requests_update_admin" on subscription_requests;
create policy "subscription_requests_update_admin" on subscription_requests for update
  using (is_admin_user() and status <> 'approved')
  with check (is_admin_user() and status <> 'approved');

-- Admin clean-up of pending/rejected requests (spam, duplicates, test
-- submissions). Approved rows stay: they're the record of what was paid —
-- the Admiral Dashboard's revenue, and the upgraded event's plan_payment_id.
drop policy if exists "subscription_requests_delete_admin" on subscription_requests;
create policy "subscription_requests_delete_admin" on subscription_requests for delete
  using (is_admin_user() and status <> 'approved');

-- ----------------------------------------------------------------------------
-- EVENT PLAN ENTITLEMENTS  (events.entitlement_*/plan_payment_id columns
-- were already added earlier in this file, right after events.plan — see
-- that comment block. plan_payment_id's foreign key has to wait until here
-- since it targets subscription_requests, which doesn't exist yet up there.
-- events_update_owner (also earlier in this file) already pins all 5 of
-- these columns, which only works because the COLUMNS exist by then even
-- though this constraint doesn't yet — a column's FK constraint isn't
-- required for a policy to reference the column itself.)
-- ----------------------------------------------------------------------------
alter table events drop constraint if exists events_plan_payment_id_fkey;
alter table events add constraint events_plan_payment_id_fkey foreign key (plan_payment_id) references subscription_requests(id) on delete set null;

-- The one database-side list of what each plan includes and costs. Read by
-- events_force_free_entitlements below (Free Trial snapshot) and by
-- activate_purchase() (a paid event's snapshot + the amount recorded as
-- paid). src/data/plans.js mirrors these values for the UI — keep the two in
-- sync. Readable by anyone (the numbers are public on the pricing page);
-- no client write policy.
create table if not exists plan_catalog (
  plan text primary key check (plan in ('free', 'mini', 'starter', 'pro', 'business')),
  label text not null,
  price numeric(10, 2) not null,
  categories integer, -- null = unlimited
  players_per_category integer not null,
  courts integer not null,
  csv_import boolean not null
);

alter table plan_catalog drop constraint if exists plan_catalog_plan_check;
alter table plan_catalog add constraint plan_catalog_plan_check check (plan in ('free', 'mini', 'starter', 'pro', 'business'));

insert into plan_catalog (plan, label, price, categories, players_per_category, courts, csv_import) values
  ('free', 'Free Trial', 0, 1, 10, 1, false),
  ('mini', 'Mini Tournament', 399, 3, 20, 3, true),
  ('starter', 'Starter', 699, 5, 30, 4, true),
  ('pro', 'Pro', 899, 10, 64, 8, true),
  ('business', 'Business', 1099, null, 128, 16, true)
on conflict (plan) do update set
  label = excluded.label, price = excluded.price, categories = excluded.categories,
  players_per_category = excluded.players_per_category, courts = excluded.courts, csv_import = excluded.csv_import;

alter table plan_catalog enable row level security;

drop policy if exists "plan_catalog_select_public" on plan_catalog;
create policy "plan_catalog_select_public" on plan_catalog for select using (true);

-- One Free Trial event per account, ever. Set the first time an account
-- creates an event from the app; deleting that event doesn't give the
-- trial back. Backfilled from each organizer's first event — every event
-- that existed before this was created from the app, i.e. as a trial.
alter table profiles add column if not exists free_trial_used_at timestamptz;

update profiles p
set free_trial_used_at = first_event.created_at
from (select organizer_id, min(created_at) as created_at from events group by organizer_id) first_event
where first_event.organizer_id = p.id and p.free_trial_used_at is null;

-- 'trial' = created from the app (Create event / Duplicate) as the account's
-- Free Trial; 'purchase' = created by activate_purchase() for an approved
-- website purchase, already on the plan that was paid for.
alter table events add column if not exists origin text not null default 'trial';
alter table events drop constraint if exists events_origin_check;
alter table events add constraint events_origin_check check (origin in ('trial', 'purchase'));

-- Decides what a new event's plan snapshot is — never the client.
--   - App inserts (auth.role() authenticated/anon — createEvent,
--     duplicateEvent, or a raw client call): always Free Trial, and only if
--     the account hasn't used its one Free Trial yet. Without this, a client
--     insert could pick its own entitlement_* values (events_insert_owner
--     only pins plan = 'free'), and Create/Duplicate could mint unlimited
--     free events. RLS WITH CHECK runs after BEFORE triggers, so the row
--     this produces is also what satisfies the plan = 'free' pin.
--   - Trusted server inserts (service role / SQL editor): an insert carrying
--     plan_payment_id is activate_purchase() creating a paid event, and its
--     values stand. Anything else still gets the Free snapshot, just without
--     the trial check.
-- Security definer so it can read-lock and stamp profiles regardless of
-- the caller's RLS; auth.role() still reports the original caller.
create or replace function events_force_free_entitlements()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_is_client boolean := coalesce(auth.role(), '') in ('authenticated', 'anon');
  v_free plan_catalog%rowtype;
  v_trial_used timestamptz;
begin
  if not v_is_client and new.plan_payment_id is not null then
    new.origin := 'purchase';
    return new;
  end if;

  select * into v_free from plan_catalog where plan = 'free';
  new.plan := 'free';
  new.entitlement_categories := v_free.categories;
  new.entitlement_players_per_category := v_free.players_per_category;
  new.entitlement_courts := v_free.courts;
  new.entitlement_csv_import := v_free.csv_import;
  new.plan_activated_at := now();
  new.plan_payment_id := null;
  new.origin := 'trial';

  if v_is_client then
    -- for update: serializes two concurrent creates (a double click, React
    -- StrictMode's double effect) so only one of them can use the trial.
    select free_trial_used_at into v_trial_used from profiles where id = new.organizer_id for update;
    if v_trial_used is not null then
      raise exception 'Free Trial already used — each account gets one Free Trial event. Choose a plan to create another event.'
        using errcode = 'check_violation';
    end if;
    update profiles set free_trial_used_at = now() where id = new.organizer_id;
  end if;

  -- Court cap at creation; the UPDATE-side equivalent is
  -- events_enforce_court_entitlement below.
  if new.num_courts is not null and new.num_courts > new.entitlement_courts then
    raise exception 'Court limit reached — this event''s plan allows up to % court%.', new.entitlement_courts,
      case when new.entitlement_courts = 1 then '' else 's' end
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists events_force_free_entitlements on events;
create trigger events_force_free_entitlements
  before insert on events
  for each row execute function events_force_free_entitlements();

-- Event slugs are made unique here, not in the browser: the app's own
-- "is this slug free?" SELECT can't see other organizers' unpublished
-- events (RLS), so every new "Untitled Tournament" collided with someone's
-- hidden untitled-tournament draft (events_slug_key). Runs as the table
-- owner and appends a short random suffix when the slug is taken.
-- (Same as supabase/fix_event_slug_conflicts.sql.)
create or replace function events_unique_slug()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_base text := coalesce(nullif(new.slug, ''), 'event');
  v_try int := 0;
begin
  new.slug := v_base;
  while exists (select 1 from events where slug = new.slug and id <> new.id) loop
    v_try := v_try + 1;
    new.slug := v_base || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, case when v_try < 10 then 4 else 8 end);
  end loop;
  return new;
end;
$$;

drop trigger if exists events_unique_slug on events;
create trigger events_unique_slug
  before insert or update of slug on events
  for each row execute function events_unique_slug();

-- Court cap on the event's configured court count. Only fires when
-- num_courts actually changes, so an event already over its cap from
-- before this existed can still have its other fields edited (and can
-- always be lowered). The approve-subscription-request upgrade never
-- touches num_courts, so it's unaffected.
create or replace function events_enforce_court_entitlement()
returns trigger
language plpgsql
as $$
begin
  if new.num_courts is distinct from old.num_courts
     and new.num_courts is not null
     and new.entitlement_courts is not null
     and new.num_courts > new.entitlement_courts then
    raise exception 'Court limit reached — this event''s plan allows up to % court%.', new.entitlement_courts,
      case when new.entitlement_courts = 1 then '' else 's' end
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists events_enforce_court_entitlement on events;
create trigger events_enforce_court_entitlement
  before update on events
  for each row execute function events_enforce_court_entitlement();

-- Court cap on actual play: a match can't be put on a court number the
-- event's plan doesn't include. This is the check that matters in
-- practice — num_courts is only a setting, but this is what stops a Free
-- Trial event running matches on courts 2, 3 and 4. A trigger rather than
-- RLS because match writes mostly go through the security-definer sync_*
-- RPCs, which bypass RLS but not triggers. Only fires when a court is
-- newly assigned or changed, so matches already played on over-cap courts
-- (and their later score edits) are untouched. Security definer so the
-- bracket -> category -> event lookup isn't subject to the caller's RLS.
create or replace function enforce_match_court_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cap integer;
begin
  if new.court is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.court is not distinct from old.court then
    return new;
  end if;

  select e.entitlement_courts into v_cap
  from brackets b
  join categories c on c.id = b.category_id
  join events e on e.id = c.event_id
  where b.id = new.bracket_id;

  if v_cap is not null and new.court > v_cap then
    raise exception 'Court limit reached — this event''s plan allows up to % court%.', v_cap,
      case when v_cap = 1 then '' else 's' end
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists enforce_match_court_entitlement on matches;
create trigger enforce_match_court_entitlement
  before insert or update on matches
  for each row execute function enforce_match_court_entitlement();

-- Backfill for events that existed before these columns did. Idempotent —
-- only touches rows whose snapshot was never set.
update events set
  entitlement_categories = case plan when 'free' then 1 when 'starter' then 5 when 'pro' then 10 else null end,
  entitlement_players_per_category = case plan when 'free' then 10 when 'starter' then 30 when 'pro' then 64 when 'business' then 128 end,
  entitlement_courts = case plan when 'free' then 1 when 'starter' then 4 when 'pro' then 8 when 'business' then 16 end,
  plan_activated_at = coalesce(plan_activated_at, created_at)
where entitlement_players_per_category is null;

update events set entitlement_csv_import = (plan <> 'free') where entitlement_csv_import is null;

-- ----------------------------------------------------------------------------
-- STORAGE  (subscription payment proofs + the platform payment QR)
-- ----------------------------------------------------------------------------

-- subscription-proofs: anonymous visitors upload their payment screenshot
-- when submitting a subscription request; only an admin can read it back.
-- Mirrors registration-uploads' public-insert/owner-read shape, but "owner"
-- here means is_admin_user() instead of the event's organizer, and there's
-- no event to scope the insert against (any visitor filling out the
-- subscribe form may upload one proof file to any path).
insert into storage.buckets (id, name, public)
values ('subscription-proofs', 'subscription-proofs', false)
on conflict (id) do nothing;

drop policy if exists "subscription_proofs_public_insert" on storage.objects;
create policy "subscription_proofs_public_insert" on storage.objects for insert
  with check (bucket_id = 'subscription-proofs');

drop policy if exists "subscription_proofs_admin_read" on storage.objects;
create policy "subscription_proofs_admin_read" on storage.objects for select
  using (bucket_id = 'subscription-proofs' and is_admin_user());

drop policy if exists "subscription_proofs_admin_delete" on storage.objects;
create policy "subscription_proofs_admin_delete" on storage.objects for delete
  using (bucket_id = 'subscription-proofs' and is_admin_user());

-- The platform payment QR lives in the existing public event-media bucket
-- (under a reserved 'platform/' path) so it's viewable by anonymous visitors
-- via the same event_media_public_read policy already in place — it just
-- needs its own admin-only write policy, since event_media_owner_write is
-- scoped to a real event's organizer/staff and 'platform' isn't a real event.
drop policy if exists "event_media_admin_write" on storage.objects;
create policy "event_media_admin_write" on storage.objects for insert
  with check (
    bucket_id = 'event-media'
    and (storage.foldername(storage.objects.name))[1] = 'platform'
    and is_admin_user()
  );

-- ----------------------------------------------------------------------------
-- CATEGORY CAP PER EVENT PLAN  (defense-in-depth, mirroring how
-- events_insert_owner above already enforces max_events at the DB level,
-- not just in the UI). categories_write_owner was a single "for all" policy
-- — Postgres OR's multiple permissive policies for the same command
-- together, so a second "for insert" policy alongside it would do nothing;
-- the original's WITH CHECK (which knows nothing about the cap) would still
-- let the insert through on its own. It has to be split into per-command
-- policies instead, the same way events_insert_owner/_update_owner/
-- _delete_owner already are split for the identical reason.
-- ----------------------------------------------------------------------------
drop policy if exists "categories_write_owner" on categories;

-- A raw "select count(*) from categories" inside a categories policy makes
-- Postgres re-evaluate categories' own SELECT policy while the INSERT policy
-- is still being evaluated, which Postgres's RLS planner always rejects as
-- "infinite recursion detected in policy for relation categories" — even
-- though the count query itself doesn't actually recurse. The fix is the
-- same one is_admin_user()/has_event_permission() already use elsewhere in
-- this file: do the self-referencing count in a security-definer function,
-- which runs with RLS bypassed and so never re-triggers categories' policies.
create or replace function category_count_for_event(p_event_id uuid)
returns integer
language sql
security definer
set search_path = public
stable
as $$
  select count(*)::integer from categories where event_id = p_event_id;
$$;

-- Reads events.entitlement_categories directly (the snapshot captured at
-- this event's plan-activation time) instead of a hand-duplicated CASE over
-- plan names — closes the "keep hand-synced with plans.js" liability the
-- CASE used to require. Also blocks inserts on a finished (locked) event —
-- see the status <> 'finished' guards throughout this file's write policies.
drop policy if exists "categories_insert_owner" on categories;
create policy "categories_insert_owner" on categories for insert
  with check (
    exists (
      select 1 from events e
      where e.id = categories.event_id
        and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event'))
        and e.status <> 'finished'
        and (
          e.entitlement_categories is null
          or category_count_for_event(e.id) < e.entitlement_categories
        )
    )
  );

drop policy if exists "categories_update_owner" on categories;
create policy "categories_update_owner" on categories for update
  using (exists (select 1 from events e where e.id = categories.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event')) and e.status <> 'finished'))
  with check (exists (select 1 from events e where e.id = categories.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event')) and e.status <> 'finished'));

drop policy if exists "categories_delete_owner" on categories;
create policy "categories_delete_owner" on categories for delete
  using (exists (select 1 from events e where e.id = categories.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'edit_event')) and e.status <> 'finished'));

-- ----------------------------------------------------------------------------
-- PUBLIC EVENT DISCOVERY  (excludes trial-account organizers, so the public
-- "Browse tournaments" page and a player's dashboard only ever surface real
-- organizers' events, not test events created during an admin-issued trial).
-- events_select_published above already lets anyone SELECT a published
-- event row — this is a further narrowing on top of that, not a visibility
-- grant — but it needs profiles.access_expires_at, which a player/anonymous
-- visitor can't read directly (profiles_select_own restricts that table to
-- the row's own owner or an admin). A plain client-side join is therefore
-- impossible for non-admin callers; this has to run server-side as a
-- security-definer function, same reason as is_admin_user()/
-- has_event_permission() above.
-- ----------------------------------------------------------------------------
-- Postgres won't let create or replace function change a function's OUT
-- parameter list (the columns added for the focal point below), so this has
-- to be dropped and recreated rather than replaced in place.
drop function if exists public_published_events();

create function public_published_events()
returns table (
  id uuid,
  slug text,
  name text,
  status text,
  cover_photo_path text,
  cover_photo_focal_x numeric,
  cover_photo_focal_y numeric,
  location_address text,
  start_date date,
  end_date date
)
language sql
security definer
set search_path = public
stable
as $$
  select e.id, e.slug, e.name, e.status, e.cover_photo_path, e.cover_photo_focal_x, e.cover_photo_focal_y, e.location_address, e.start_date, e.end_date
  from events e
  join profiles p on p.id = e.organizer_id
  where e.is_published = true
    and e.visibility = 'public'
    and e.status <> 'cancelled'
    and p.access_expires_at is null
  order by e.start_date asc nulls last;
$$;

grant execute on function public_published_events() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- ORGANIZER SUBSCRIBED PLAN  (what an organizer is currently subscribed to,
-- set by approve-subscription-request on approval — see that file). Distinct
-- from events.plan: this is the account-level "current tier," while
-- events.plan is a per-event snapshot of this value taken at event-creation
-- time in src/data/eventsApi.js's createEvent(). Same enum as events.plan.
-- ----------------------------------------------------------------------------
alter table profiles add column if not exists plan text not null default 'free';
alter table profiles drop constraint if exists profiles_plan_check;
alter table profiles add constraint profiles_plan_check check (plan in ('free', 'mini', 'starter', 'pro', 'business'));

-- ----------------------------------------------------------------------------
-- ADMIRAL DASHBOARD  (/admin — the platform owner's business overview; see
-- src/pages/admin/AdminDashboardPage.jsx). Everything the page shows comes
-- from the one admin_dashboard() RPC at the bottom of this section.
-- ----------------------------------------------------------------------------

-- What was actually charged, snapshotted by approve-subscription-request at
-- approval time (null while pending/rejected), so revenue doesn't drift if
-- plan prices change later. The backfill covers requests approved before
-- this column existed, at the prices in effect then.
alter table subscription_requests add column if not exists amount numeric(10, 2);

update subscription_requests
set amount = case plan when 'starter' then 699 when 'pro' then 899 when 'business' then 1099 end
where status = 'approved' and amount is null;

-- Set by duplicateEvent() in src/data/eventsApi.js. Only used for the
-- activity feed below.
alter table events add column if not exists duplicated_from uuid references events(id) on delete set null;

-- Platform-wide activity feed. Distinct from activity_log (per event,
-- organizer-facing): this one spans every organizer and is admin-only.
-- Written only by the security-definer triggers below — no insert policy.
create table if not exists admin_activity (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  event_id uuid references events(id) on delete set null,
  message text not null,
  created_at timestamptz not null default now()
);

-- Added for the request-engine/admin-override activity trail (below and in
-- admin_override_event_dates()) — every earlier trigger-written row simply
-- has these null, which is fine: they were never attributable to one actor
-- the way a request/override action always is.
alter table admin_activity add column if not exists actor_id uuid references auth.users(id) on delete set null;
alter table admin_activity add column if not exists actor_email text;
alter table admin_activity add column if not exists details jsonb;

-- credit_granted: pre-activate_purchase approvals of website purchases
-- (kept for those old rows); purchase_activated replaces it.
alter table admin_activity drop constraint if exists admin_activity_kind_check;
alter table admin_activity add constraint admin_activity_kind_check check (kind in (
  'payment_received', 'plan_upgraded', 'credit_granted', 'purchase_activated',
  'event_duplicated', 'player_added', 'event_completed',
  'change_request_submitted', 'change_request_message', 'change_request_info_requested',
  'change_request_approved', 'change_request_rejected', 'admin_event_override'
));

create index if not exists admin_activity_created_at_idx on admin_activity (created_at desc);

alter table admin_activity enable row level security;

drop policy if exists "admin_activity_select_admin" on admin_activity;
create policy "admin_activity_select_admin" on admin_activity for select
  using (is_admin_user());

create or replace function log_admin_subscription_activity()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_event_name text;
  v_plan_label text := initcap(new.plan);
begin
  select name into v_event_name from events where id = new.event_id;
  if tg_op = 'INSERT' then
    insert into admin_activity (kind, event_id, message)
    values ('payment_received', new.event_id,
      'Payment submitted: ' || v_plan_label ||
      coalesce(' for "' || v_event_name || '"', ' (account credit)') || ' by ' || new.email);
  elsif new.status = 'approved' and old.status is distinct from 'approved' then
    if old.event_id is null and new.event_id is not null then
      -- A website purchase: activate_purchase() created this event and
      -- linked it to the request in the same update.
      insert into admin_activity (kind, event_id, message)
      values ('purchase_activated', new.event_id, 'New ' || v_plan_label || ' event created for ' || new.email);
    elsif new.event_id is not null then
      insert into admin_activity (kind, event_id, message)
      values ('plan_upgraded', new.event_id, coalesce('"' || v_event_name || '"', 'An event') || ' upgraded to ' || v_plan_label);
    else
      insert into admin_activity (kind, event_id, message)
      values ('credit_granted', null, new.email || ' granted an event credit (' || v_plan_label || ')');
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists on_subscription_request_admin_activity on subscription_requests;
create trigger on_subscription_request_admin_activity
  after insert or update on subscription_requests
  for each row execute function log_admin_subscription_activity();

create or replace function log_admin_event_activity()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_source_name text;
begin
  if tg_op = 'INSERT' then
    if new.duplicated_from is not null then
      select name into v_source_name from events where id = new.duplicated_from;
      insert into admin_activity (kind, event_id, message)
      values ('event_duplicated', new.id, '"' || new.name || '" duplicated from "' || coalesce(v_source_name, 'a deleted event') || '"');
    end if;
  elsif new.status = 'finished' and old.status is distinct from 'finished' then
    insert into admin_activity (kind, event_id, message)
    values ('event_completed', new.id, '"' || new.name || '" completed');
  end if;
  return new;
end;
$$;

drop trigger if exists on_event_admin_activity on events;
create trigger on_event_admin_activity
  after insert or update on events
  for each row execute function log_admin_event_activity();

-- Organizer-entered players (Add player / Excel import) are inserted
-- already approved; public self-registrations arrive pending.
create or replace function log_admin_registration_activity()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_event_name text;
begin
  select name into v_event_name from events where id = new.event_id;
  insert into admin_activity (kind, event_id, message)
  values ('player_added', new.event_id,
    new.player_name || case when new.status = 'approved' then ' added to "' else ' registered for "' end ||
    coalesce(v_event_name, 'an event') || '"');
  return new;
end;
$$;

drop trigger if exists on_registration_admin_activity on registrations;
create trigger on_registration_admin_activity
  after insert on registrations
  for each row execute function log_admin_registration_activity();

-- One-time seed so the feed isn't empty on day one: the last 30 days of
-- payments and registrations. Guarded on the table being empty, so re-running
-- this file never duplicates it.
do $$
begin
  if not exists (select 1 from admin_activity) then
    insert into admin_activity (kind, event_id, message, created_at)
    select 'payment_received', sr.event_id,
      'Payment submitted: ' || initcap(sr.plan) || coalesce(' for "' || e.name || '"', ' (account credit)') || ' by ' || sr.email,
      sr.created_at
    from subscription_requests sr left join events e on e.id = sr.event_id
    where sr.created_at > now() - interval '30 days';

    insert into admin_activity (kind, event_id, message, created_at)
    select case when sr.event_id is not null then 'plan_upgraded' else 'credit_granted' end, sr.event_id,
      case when sr.event_id is not null
        then coalesce('"' || e.name || '"', 'An event') || ' upgraded to ' || initcap(sr.plan)
        else sr.email || ' granted an event credit (' || initcap(sr.plan) || ')' end,
      sr.resolved_at
    from subscription_requests sr left join events e on e.id = sr.event_id
    where sr.status = 'approved' and sr.resolved_at > now() - interval '30 days';

    insert into admin_activity (kind, event_id, message, created_at)
    select 'player_added', r.event_id,
      r.player_name || case when r.status = 'approved' then ' added to "' else ' registered for "' end || e.name || '"',
      r.created_at
    from registrations r join events e on e.id = r.event_id
    where r.created_at > now() - interval '30 days';
  end if;
end $$;

-- Everything /admin shows, in one round trip. Security definer because the
-- admin can't read other organizers' registrations etc. under RLS — the
-- is_admin_user() check on the first line is the gate instead. All "today"
-- and "this month" boundaries are Philippine time.
create or replace function admin_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_result jsonb;
begin
  if not is_admin_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'revenue_today', (
      select coalesce(sum(amount), 0) from subscription_requests
      where status = 'approved' and (resolved_at at time zone 'Asia/Manila')::date = v_today),
    'revenue_mtd', (
      select coalesce(sum(amount), 0) from subscription_requests
      where status = 'approved' and (resolved_at at time zone 'Asia/Manila')::date >= date_trunc('month', v_today::timestamp)::date),
    'paid_events', (select count(*) from events where plan <> 'free'),
    'active_events', (
      select count(*) from events
      where is_published and status in ('upcoming', 'ongoing', 'rescheduled')),
    'attention', jsonb_build_object(
      'payment_approvals', (
        select count(*) from subscription_requests sr left join events e on e.id = sr.event_id
        where sr.status = 'pending' and (sr.event_id is null or e.plan = 'free')),
      'upgrade_requests', (
        select count(*) from subscription_requests sr join events e on e.id = sr.event_id
        where sr.status = 'pending' and e.plan <> 'free'),
      'upcoming_events', (
        select count(*) from events
        where status not in ('cancelled', 'finished') and start_date between v_today and v_today + 7)
    ),
    'recent_purchases', coalesce((
      select jsonb_agg(row_to_json(x) order by x.created_at desc) from (
        select sr.id, sr.plan, sr.status, sr.amount, sr.created_at, sr.email,
          e.name as event_name,
          coalesce(nullif(p.display_name, ''), nullif(e.organizer_name, ''), sr.email) as organizer
        from subscription_requests sr
        left join events e on e.id = sr.event_id
        left join profiles p on p.id = coalesce(e.organizer_id, (select id from profiles where email = sr.email limit 1))
        order by sr.created_at desc
        limit 5
      ) x), '[]'::jsonb),
    'upcoming_events', coalesce((
      select jsonb_agg(row_to_json(x) order by x.start_date) from (
        select e.id, e.name, e.slug, e.is_published, e.status, e.start_date, e.plan,
          coalesce(nullif(p.display_name, ''), nullif(e.organizer_name, ''), p.email) as organizer
        from events e
        left join profiles p on p.id = e.organizer_id
        where e.status not in ('cancelled', 'finished') and e.start_date >= v_today
        order by e.start_date
        limit 5
      ) x), '[]'::jsonb),
    'revenue_trend', (
      select jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'total', coalesce(t.total, 0)) order by m)
      from generate_series(date_trunc('month', v_today::timestamp) - interval '5 months', date_trunc('month', v_today::timestamp), interval '1 month') m
      left join (
        select date_trunc('month', resolved_at at time zone 'Asia/Manila') as month, sum(amount) as total
        from subscription_requests
        where status = 'approved'
        group by 1
      ) t on t.month = m),
    -- A bulk Excel import writes one player_added row per player, which
    -- would fill the feed. Each consecutive run of player_added rows for the
    -- same event and verb (added vs self-registered) is folded into one item
    -- carrying a count (gaps-and-islands: the two row_numbers differ by a
    -- constant within a run). Every other kind stays one item per row.
    'recent_activity', coalesce((
      select jsonb_agg(row_to_json(x) order by x.created_at desc) from (
        select min(r.id::text) as id, r.kind, r.event_id, max(r.event_name) as event_name, r.verb,
          (array_agg(r.message order by r.created_at desc))[1] as message,
          max(r.created_at) as created_at, count(*) as count
        from (
          select a.id, a.kind, a.event_id, e.name as event_name, a.message, a.created_at,
            case when a.kind <> 'player_added' then null
                 when a.message like '% registered for "%' then 'registered for'
                 else 'added to' end as verb,
            row_number() over (order by a.created_at desc, a.id)
              - row_number() over (
                  partition by a.kind, a.event_id, a.message like '% registered for "%'
                  order by a.created_at desc, a.id) as island
          from (select * from admin_activity order by created_at desc limit 1000) a
          left join events e on e.id = a.event_id
        ) r
        group by r.kind, r.event_id, r.verb, r.island, case when r.kind = 'player_added' then null else r.id end
        order by max(r.created_at) desc
        limit 10
      ) x), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke execute on function admin_dashboard() from public, anon;
grant execute on function admin_dashboard() to authenticated;

-- ----------------------------------------------------------------------------
-- EVENT OVERRIDE  (product-owner path for updating ANY event's dates/status
-- on the organizer's behalf — a locked event past the 48h freeze above, or a
-- perfectly ordinary one an organizer has simply asked to be rescheduled).
-- Deliberately NOT implemented by loosening RLS on events, or by letting an
-- admin into the organizer's own /events/:id/edit workspace — EventAccess-
-- Context/EventRoute only ever check isOwner/event_staff, and widening that
-- would light up every nav tab (brackets, registrations, accounting...) for
-- an admin who should only ever touch a target event's dates/status. Instead:
-- a narrow, admin-only surface (Admiral Dashboard's event override card)
-- backed by these two functions. (An admin editing their OWN event, as its
-- organizer, doesn't need this at all — events_update_owner's freeze clause
-- above already lets is_admin_user() straight through on that path.)
-- ----------------------------------------------------------------------------
create or replace function admin_search_events(p_query text default '')
returns table (
  id uuid, name text, slug text, organizer_email text,
  start_date date, end_date date, status text, auto_finished_at timestamptz, is_locked boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select e.id, e.name, e.slug, p.email, e.start_date, e.end_date, e.status, e.auto_finished_at,
    (e.end_date is not null and now() > e.end_date::timestamp + interval '48 hours') as is_locked
  from events e
  join profiles p on p.id = e.organizer_id
  where is_admin_user()
    and (
      -- Blank query: the previous default view, events already locked.
      (trim(p_query) = '' and e.end_date is not null and now() > e.end_date::timestamp + interval '48 hours')
      -- Non-blank query: any event at all, locked or not, matched by name
      -- or organizer email — so a not-yet-ended event an organizer wants
      -- rescheduled can still be found and edited before it ever locks.
      or (trim(p_query) <> '' and (e.name ilike '%' || trim(p_query) || '%' or p.email ilike '%' || trim(p_query) || '%'))
    )
  order by e.end_date desc nulls last
  limit 50;
$$;

revoke execute on function admin_search_events(text) from public, anon;
grant execute on function admin_search_events(text) to authenticated;

-- security definer so it bypasses events_update_owner's freeze entirely;
-- is_admin_user() here is the real access control, not the table's RLS.
-- Clears auto_finished_at unless the admin is keeping status = 'finished',
-- so lock_ended_events()'s next hourly run won't immediately re-finish an
-- event the admin just deliberately reopened.
create or replace function admin_override_event_dates(p_event_id uuid, p_start_date date, p_end_date date, p_status text)
returns events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_before events;
  v_event events;
begin
  if not is_admin_user() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_status not in ('upcoming', 'ongoing', 'finished', 'cancelled', 'rescheduled') then
    raise exception 'Invalid status: %', p_status;
  end if;

  select * into v_before from events where id = p_event_id;
  if v_before.id is null then
    raise exception 'Event not found';
  end if;

  update events
  set start_date = p_start_date,
      end_date = p_end_date,
      status = p_status,
      auto_finished_at = case when p_status = 'finished' then auto_finished_at else null end
  where id = p_event_id
  returning * into v_event;

  -- Every direct admin override gets its own activity row — previously this
  -- RPC changed real data with no audit trail at all beyond the row's own
  -- new values.
  insert into admin_activity (kind, event_id, message, actor_id, actor_email, details)
  values (
    'admin_event_override',
    p_event_id,
    format('Admin overrode "%s": %s %s -> %s %s', v_event.name,
      coalesce(v_before.start_date::text, '—'), coalesce(v_before.end_date::text, '—'),
      coalesce(v_event.start_date::text, '—'), coalesce(v_event.end_date::text, '—')),
    auth.uid(),
    (select email from profiles where id = auth.uid()),
    jsonb_build_object(
      'before', jsonb_build_object('start_date', v_before.start_date, 'end_date', v_before.end_date, 'status', v_before.status),
      'after', jsonb_build_object('start_date', v_event.start_date, 'end_date', v_event.end_date, 'status', v_event.status)
    )
  );

  return v_event;
end;
$$;

revoke execute on function admin_override_event_dates(uuid, date, date, text) from public, anon;
grant execute on function admin_override_event_dates(uuid, date, date, text) to authenticated;

-- ----------------------------------------------------------------------------
-- EVENT CHANGE REQUESTS  (Admin Control Center Phase 1 — the organizer-
-- facing "Request a Change"/"Contact Admin" flow, and the admin's review
-- queue. A request is filed by the event's organizer, carries a real
-- conversation (event_change_request_messages), and its lifecycle is driven
-- entirely by the RPCs below rather than raw client writes — the same
-- reasoning as subscription_requests/activate_purchase(): state transitions
-- here have side effects (an approved date change actually moves the
-- event's dates, via admin_override_event_dates() above) that must never
-- happen as a side-effect-free field flip.
-- ----------------------------------------------------------------------------
create table if not exists event_change_requests (
  id uuid primary key default gen_random_uuid(),
  request_number text unique not null,
  organizer_id uuid not null references auth.users(id) on delete cascade,
  -- Null for an account-level topic with no single event (billing,
  -- technical, other) — every date-related type always carries one.
  event_id uuid references events(id) on delete cascade,
  request_type text not null check (request_type in (
    'start_date', 'end_date', 'both_dates', 'extend_registration',
    'event_info', 'plan_upgrade', 'billing', 'technical', 'other'
  )),
  status text not null default 'pending' check (status in (
    'pending', 'under_review', 'waiting_for_organizer', 'approved', 'rejected', 'completed'
  )),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  -- Snapshotted at submission time, so the request always shows what was
  -- true when it was filed even if the event's dates move again later.
  current_start_date date,
  current_end_date date,
  requested_start_date date,
  requested_end_date date,
  reason text not null,
  additional_info text,
  admin_resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists event_change_requests_organizer_idx on event_change_requests (organizer_id);
create index if not exists event_change_requests_event_idx on event_change_requests (event_id);
create index if not exists event_change_requests_status_idx on event_change_requests (status);

create sequence if not exists event_change_request_seq;

create or replace function set_change_request_number()
returns trigger
language plpgsql
as $$
begin
  if new.request_number is null then
    new.request_number := 'REQ-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('event_change_request_seq')::text, 4, '0');
  end if;
  return new;
end;
$$;

drop trigger if exists set_change_request_number_trigger on event_change_requests;
create trigger set_change_request_number_trigger
  before insert on event_change_requests
  for each row execute function set_change_request_number();

alter table event_change_requests enable row level security;

drop policy if exists "event_change_requests_select" on event_change_requests;
create policy "event_change_requests_select" on event_change_requests for select
  using (organizer_id = auth.uid() or is_admin_user());

-- The organizer's own insert exists for completeness/defense in depth — in
-- practice every insert goes through submit_event_change_request() below,
-- which also snapshots current_start_date/current_end_date and writes the
-- first message + activity row, none of which a raw insert would do.
drop policy if exists "event_change_requests_insert_owner" on event_change_requests;
create policy "event_change_requests_insert_owner" on event_change_requests for insert
  with check (organizer_id = auth.uid());

-- No organizer update policy at all — every status transition is an admin
-- action (or the organizer's admin_mark_request_under_review-adjacent reply,
-- which only ever touches event_change_request_messages, never this table
-- directly, except via add_change_request_message()'s security-definer path).
drop policy if exists "event_change_requests_update_admin" on event_change_requests;
create policy "event_change_requests_update_admin" on event_change_requests for update
  using (is_admin_user())
  with check (is_admin_user());

create table if not exists event_change_request_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references event_change_requests(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  sender_role text not null check (sender_role in ('organizer', 'admin')),
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists event_change_request_messages_request_idx on event_change_request_messages (request_id, created_at);

alter table event_change_request_messages enable row level security;

drop policy if exists "event_change_request_messages_select" on event_change_request_messages;
create policy "event_change_request_messages_select" on event_change_request_messages for select
  using (
    exists (
      select 1 from event_change_requests r
      where r.id = event_change_request_messages.request_id
        and (r.organizer_id = auth.uid() or is_admin_user())
    )
  );

-- Defense in depth alongside add_change_request_message()'s security-
-- definer path, which is the only path the app actually uses (it derives
-- sender_role from is_admin_user() server-side rather than trusting it here).
drop policy if exists "event_change_request_messages_insert" on event_change_request_messages;
create policy "event_change_request_messages_insert" on event_change_request_messages for insert
  with check (
    sender_id = auth.uid()
    and exists (
      select 1 from event_change_requests r
      where r.id = event_change_request_messages.request_id
        and (r.organizer_id = auth.uid() or is_admin_user())
    )
  );

-- Files a request on the organizer's own event (owner only — an invited
-- staffer with edit_event isn't allowed to open a request in the owner's
-- name, same boundary as buying/upgrading a plan). Snapshots the event's
-- current dates, posts the reason as the first conversation message, and
-- logs it — one round trip instead of four separate client writes that
-- could partially fail.
create or replace function submit_event_change_request(
  p_event_id uuid,
  p_request_type text,
  p_requested_start_date date,
  p_requested_end_date date,
  p_reason text,
  p_additional_info text default null
)
returns event_change_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events;
  v_request event_change_requests;
begin
  if p_request_type not in (
    'start_date', 'end_date', 'both_dates', 'extend_registration',
    'event_info', 'plan_upgrade', 'billing', 'technical', 'other'
  ) then
    raise exception 'Invalid request type: %', p_request_type;
  end if;
  if trim(coalesce(p_reason, '')) = '' then
    raise exception 'A reason is required';
  end if;

  if p_event_id is not null then
    select * into v_event from events where id = p_event_id;
    if v_event.id is null then
      raise exception 'Event not found';
    end if;
    if v_event.organizer_id <> auth.uid() then
      raise exception 'You do not own this event' using errcode = '42501';
    end if;
  end if;

  insert into event_change_requests (
    organizer_id, event_id, request_type,
    current_start_date, current_end_date, requested_start_date, requested_end_date,
    reason, additional_info
  ) values (
    auth.uid(), p_event_id, p_request_type,
    v_event.start_date, v_event.end_date, p_requested_start_date, p_requested_end_date,
    p_reason, p_additional_info
  )
  returning * into v_request;

  insert into event_change_request_messages (request_id, sender_id, sender_role, message)
  values (v_request.id, auth.uid(), 'organizer', p_reason);

  insert into admin_activity (kind, event_id, message, actor_id, actor_email, details)
  values (
    'change_request_submitted',
    p_event_id,
    format('%s submitted %s (%s)', coalesce((select email from profiles where id = auth.uid()), 'An organizer'), v_request.request_number, p_request_type),
    auth.uid(),
    (select email from profiles where id = auth.uid()),
    jsonb_build_object('request_id', v_request.id, 'request_number', v_request.request_number, 'request_type', p_request_type)
  );

  return v_request;
end;
$$;

revoke execute on function submit_event_change_request(uuid, text, date, date, text, text) from public, anon;
grant execute on function submit_event_change_request(uuid, text, date, date, text, text) to authenticated;

-- Either side of the conversation posts through here — sender_role is
-- always derived from is_admin_user() server-side, never taken from the
-- client, so a message can't be spoofed as coming from "admin". An
-- organizer reply while the request is waiting_for_organizer moves it back
-- to under_review automatically, since that's exactly what a reply means.
create or replace function add_change_request_message(p_request_id uuid, p_message text)
returns event_change_request_messages
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request event_change_requests;
  v_is_admin boolean;
  v_role text;
  v_message event_change_request_messages;
begin
  select * into v_request from event_change_requests where id = p_request_id;
  if v_request.id is null then
    raise exception 'Request not found';
  end if;

  v_is_admin := is_admin_user();
  if not v_is_admin and v_request.organizer_id <> auth.uid() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if trim(coalesce(p_message, '')) = '' then
    raise exception 'Message cannot be empty';
  end if;

  v_role := case when v_is_admin then 'admin' else 'organizer' end;

  insert into event_change_request_messages (request_id, sender_id, sender_role, message)
  values (p_request_id, auth.uid(), v_role, p_message)
  returning * into v_message;

  update event_change_requests
  set status = case when v_role = 'organizer' and status = 'waiting_for_organizer' then 'under_review' else status end,
      updated_at = now()
  where id = p_request_id;

  insert into admin_activity (kind, event_id, message, actor_id, actor_email, details)
  values (
    'change_request_message',
    v_request.event_id,
    format('%s message on %s', initcap(v_role), v_request.request_number),
    auth.uid(),
    (select email from profiles where id = auth.uid()),
    jsonb_build_object('request_id', p_request_id, 'request_number', v_request.request_number)
  );

  return v_message;
end;
$$;

revoke execute on function add_change_request_message(uuid, text) from public, anon;
grant execute on function add_change_request_message(uuid, text) to authenticated;

-- Fire-once side effect: opening a still-pending request in the admin
-- detail page marks it seen. A no-op (updates zero rows) once it's already
-- moved past 'pending', so it's safe to call unconditionally on page load.
create or replace function admin_mark_request_under_review(p_request_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update event_change_requests
  set status = 'under_review', updated_at = now()
  where id = p_request_id and status = 'pending' and is_admin_user();
$$;

revoke execute on function admin_mark_request_under_review(uuid) from public, anon;
grant execute on function admin_mark_request_under_review(uuid) to authenticated;

-- Everything AdminRequestDetailPage.jsx needs in one round trip, joined the
-- same way admin_list_change_requests is, plus the fire-once "opening it
-- marks it seen" side effect (admin_mark_request_under_review's logic,
-- inlined here so the page doesn't need two round trips with a gap between
-- them where the status could be stale).
create or replace function admin_get_change_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request event_change_requests;
  v_event events;
begin
  if not is_admin_user() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  update event_change_requests
  set status = 'under_review', updated_at = now()
  where id = p_request_id and status = 'pending';

  select * into v_request from event_change_requests where id = p_request_id;
  if v_request.id is null then
    raise exception 'Request not found';
  end if;

  if v_request.event_id is not null then
    select * into v_event from events where id = v_request.event_id;
  end if;

  return jsonb_build_object(
    'request', to_jsonb(v_request),
    'organizer_email', (select email from profiles where id = v_request.organizer_id),
    'event_name', v_event.name,
    'event_status', v_event.status
  );
end;
$$;

revoke execute on function admin_get_change_request(uuid) from public, anon;
grant execute on function admin_get_change_request(uuid) to authenticated;

-- The three admin actions from the request detail page. Approving a
-- start_date/end_date/both_dates request calls straight through to
-- admin_override_event_dates() above with the request's own requested
-- dates (leaving status untouched) rather than duplicating that update
-- logic — so there is exactly one place that ever moves an event's dates
-- as an admin action. Approving any other request type has no automatic
-- effect (Phase 1 has no automation for a plan upgrade/billing/technical/
-- other topic) — it just records the resolution.
create or replace function admin_review_change_request(p_request_id uuid, p_action text, p_note text default null)
returns event_change_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request event_change_requests;
  v_event events;
  v_new_status text;
begin
  if not is_admin_user() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_action not in ('request_info', 'approve', 'reject') then
    raise exception 'Invalid action: %', p_action;
  end if;

  select * into v_request from event_change_requests where id = p_request_id;
  if v_request.id is null then
    raise exception 'Request not found';
  end if;
  if v_request.status in ('approved', 'rejected', 'completed') then
    raise exception 'This request is already resolved';
  end if;

  if p_action = 'request_info' then
    if trim(coalesce(p_note, '')) = '' then
      raise exception 'A message is required';
    end if;
    update event_change_requests set status = 'waiting_for_organizer', updated_at = now() where id = p_request_id returning * into v_request;
    insert into event_change_request_messages (request_id, sender_id, sender_role, message) values (p_request_id, auth.uid(), 'admin', p_note);
    insert into admin_activity (kind, event_id, message, actor_id, actor_email, details)
    values ('change_request_info_requested', v_request.event_id, format('Admin requested more info on %s', v_request.request_number),
      auth.uid(), (select email from profiles where id = auth.uid()), jsonb_build_object('request_id', p_request_id));

  elsif p_action = 'reject' then
    if trim(coalesce(p_note, '')) = '' then
      raise exception 'A reason is required';
    end if;
    update event_change_requests
    set status = 'rejected', admin_resolution_note = p_note, resolved_at = now(), updated_at = now()
    where id = p_request_id
    returning * into v_request;
    insert into event_change_request_messages (request_id, sender_id, sender_role, message) values (p_request_id, auth.uid(), 'admin', p_note);
    insert into admin_activity (kind, event_id, message, actor_id, actor_email, details)
    values ('change_request_rejected', v_request.event_id, format('Admin rejected %s', v_request.request_number),
      auth.uid(), (select email from profiles where id = auth.uid()), jsonb_build_object('request_id', p_request_id, 'reason', p_note));

  else -- approve
    if v_request.request_type in ('start_date', 'end_date', 'both_dates') then
      select * into v_event from events where id = v_request.event_id;
      if v_event.id is null then
        raise exception 'Event not found';
      end if;
      perform admin_override_event_dates(
        v_request.event_id,
        coalesce(v_request.requested_start_date, v_event.start_date),
        coalesce(v_request.requested_end_date, v_event.end_date),
        v_event.status
      );
      v_new_status := 'completed';
    else
      v_new_status := 'approved';
    end if;

    update event_change_requests
    set status = v_new_status, admin_resolution_note = p_note, resolved_at = now(), updated_at = now()
    where id = p_request_id
    returning * into v_request;
    if trim(coalesce(p_note, '')) <> '' then
      insert into event_change_request_messages (request_id, sender_id, sender_role, message) values (p_request_id, auth.uid(), 'admin', p_note);
    end if;
    insert into admin_activity (kind, event_id, message, actor_id, actor_email, details)
    values ('change_request_approved', v_request.event_id, format('Admin approved %s', v_request.request_number),
      auth.uid(), (select email from profiles where id = auth.uid()), jsonb_build_object('request_id', p_request_id));
  end if;

  return v_request;
end;
$$;

revoke execute on function admin_review_change_request(uuid, text, text) from public, anon;
grant execute on function admin_review_change_request(uuid, text, text) to authenticated;

-- The admin's Support Requests list (src/pages/admin/AdminSupportRequestsPage.jsx).
create or replace function admin_list_change_requests(p_status text default null)
returns table (
  id uuid, request_number text, organizer_id uuid, organizer_email text,
  event_id uuid, event_name text, request_type text, status text, priority text,
  created_at timestamptz, updated_at timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.request_number, r.organizer_id, p.email, r.event_id, e.name, r.request_type, r.status, r.priority, r.created_at, r.updated_at
  from event_change_requests r
  join profiles p on p.id = r.organizer_id
  left join events e on e.id = r.event_id
  where is_admin_user()
    and (p_status is null or r.status = p_status)
  order by r.created_at desc
  limit 200;
$$;

revoke execute on function admin_list_change_requests(text) from public, anon;
grant execute on function admin_list_change_requests(text) to authenticated;

-- ----------------------------------------------------------------------------
-- PURCHASE ACTIVATION  (one purchase -> one approval -> one event -> one
-- plan). The single place a paid plan is ever activated, for every plan
-- tier; called only by the approve-subscription-request edge function
-- (service role), after it has invited or linked the organizer's account.
--   - Website purchase (request.event_id null): creates a NEW event for
--     p_organizer_id, already on the purchased plan with that plan's
--     entitlement snapshot, and links the request to it. It doesn't use up
--     a slot on an account with an event limit (max_events + 1, unless the
--     account is unlimited).
--   - In-app "Upgrade event" (request.event_id set): upgrades that event.
-- Either way the request ends approved with the amount charged, all in one
-- transaction — a failure leaves the request pending and nothing half-done.
-- ----------------------------------------------------------------------------
create or replace function activate_purchase(p_request_id uuid, p_organizer_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req subscription_requests%rowtype;
  v_cat plan_catalog%rowtype;
  v_event_id uuid;
  v_event_name text;
  v_slug text;
  v_created boolean := false;
begin
  select * into v_req from subscription_requests where id = p_request_id for update;
  if not found then
    raise exception 'Purchase request not found';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'This request is already %', v_req.status;
  end if;

  select * into v_cat from plan_catalog where plan = v_req.plan;
  if not found or v_cat.plan = 'free' then
    raise exception 'Unknown paid plan: %', v_req.plan;
  end if;

  if v_req.event_id is not null then
    update events set
      plan = v_cat.plan,
      entitlement_categories = v_cat.categories,
      entitlement_players_per_category = v_cat.players_per_category,
      entitlement_courts = v_cat.courts,
      entitlement_csv_import = v_cat.csv_import,
      plan_activated_at = now(),
      plan_payment_id = v_req.id
    where id = v_req.event_id
    returning id, name into v_event_id, v_event_name;
    if v_event_id is null then
      raise exception 'Event not found — it may have been deleted.';
    end if;
  else
    if p_organizer_id is null then
      raise exception 'No organizer account to create the event for';
    end if;
    loop
      v_slug := 'untitled-tournament-' || substr(md5(random()::text), 1, 6);
      exit when not exists (select 1 from events where slug = v_slug);
    end loop;
    insert into events (
      organizer_id, name, slug, status, is_published,
      plan, entitlement_categories, entitlement_players_per_category, entitlement_courts, entitlement_csv_import,
      plan_activated_at, plan_payment_id
    ) values (
      p_organizer_id, 'Untitled Tournament', v_slug, 'upcoming', false,
      v_cat.plan, v_cat.categories, v_cat.players_per_category, v_cat.courts, v_cat.csv_import,
      now(), v_req.id
    )
    returning id, name into v_event_id, v_event_name;
    update profiles set max_events = max_events + 1 where id = p_organizer_id and max_events is not null;
    v_created := true;
  end if;

  update subscription_requests
  set status = 'approved', resolved_at = now(), amount = v_cat.price, event_id = v_event_id
  where id = v_req.id;

  return jsonb_build_object('event_id', v_event_id, 'event_name', v_event_name, 'plan', v_cat.plan, 'created', v_created);
end;
$$;

revoke execute on function activate_purchase(uuid, uuid) from public, anon, authenticated;
grant execute on function activate_purchase(uuid, uuid) to service_role;

-- ----------------------------------------------------------------------------
-- ADMIN QUICK PLAN UPGRADE  (an already-approved request's plan can't
-- normally change again — that row is the record of what was paid, and
-- events_update_owner pins plan/entitlement_* just as hard on the events
-- side. This is the admin's fast path for "organizer already asked me to
-- upgrade their event, they'll pay/paid the difference" without making the
-- organizer submit their own upgrade request through UpgradeEventModal.jsx
-- first. Deliberately NOT done by granting authenticated execute on
-- activate_purchase() above — that function's OTHER branch creates brand-
-- new events and invites accounts, a much bigger surface than this needs.
-- Instead: insert a second subscription_requests row shaped exactly like an
-- organizer's own upgrade request once approved (screenshot_path is a fixed
-- sentinel — there's no real uploaded file for this shortcut), and apply
-- the same plan/entitlement update activate_purchase()'s upgrade branch
-- does. The original approved row is never touched, so it stays the correct
-- historical record of the first payment; the new row makes this show up
-- in revenue reporting and the existing plan_upgraded admin_activity
-- trigger fires on its own (that trigger only looks at old/new status, not
-- who approved it) — no new admin_activity kind needed.
-- ----------------------------------------------------------------------------
create or replace function admin_upgrade_approved_plan(p_request_id uuid, p_new_plan text, p_amount numeric default null, p_note text default null)
returns subscription_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_req subscription_requests%rowtype;
  v_cat plan_catalog%rowtype;
  v_event events%rowtype;
  v_new_req subscription_requests%rowtype;
begin
  if not is_admin_user() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  select * into v_old_req from subscription_requests where id = p_request_id;
  if v_old_req.id is null then
    raise exception 'Request not found';
  end if;
  if v_old_req.status <> 'approved' then
    raise exception 'Only an approved request can be upgraded this way';
  end if;
  if v_old_req.event_id is null then
    raise exception 'This request has no linked event to change';
  end if;

  select * into v_cat from plan_catalog where plan = p_new_plan;
  if not found or v_cat.plan = 'free' then
    raise exception 'Unknown paid plan: %', p_new_plan;
  end if;

  select * into v_event from events where id = v_old_req.event_id;
  if v_event.id is null then
    raise exception 'Event not found';
  end if;
  if v_event.plan = p_new_plan then
    raise exception 'Event is already on this plan';
  end if;

  -- Insert as 'pending' first (not directly 'approved') so the subsequent
  -- update to 'approved' below is a genuine status TRANSITION —
  -- log_admin_subscription_activity()'s trigger only fires its
  -- plan_upgraded branch on old.status is distinct from 'approved' and
  -- new.status = 'approved'; inserting straight into 'approved' would only
  -- ever hit the trigger's INSERT/payment_received branch instead.
  insert into subscription_requests (email, plan, screenshot_path, event_id, status)
  values (v_old_req.email, p_new_plan, 'admin-manual-upgrade', v_old_req.event_id, 'pending')
  returning * into v_new_req;

  update events set
    plan = v_cat.plan,
    entitlement_categories = v_cat.categories,
    entitlement_players_per_category = v_cat.players_per_category,
    entitlement_courts = v_cat.courts,
    entitlement_csv_import = v_cat.csv_import,
    plan_activated_at = now(),
    plan_payment_id = v_new_req.id
  where id = v_old_req.event_id;

  update subscription_requests
  set status = 'approved', resolved_at = now(), amount = coalesce(p_amount, v_cat.price), admin_note = p_note
  where id = v_new_req.id
  returning * into v_new_req;

  return v_new_req;
end;
$$;

revoke execute on function admin_upgrade_approved_plan(uuid, text, numeric, text) from public, anon;
grant execute on function admin_upgrade_approved_plan(uuid, text, numeric, text) to authenticated;

-- ----------------------------------------------------------------------------
-- BRACKET BALANCING  (Brackets page: move teams between a category's pool
-- brackets after the Randomizer, balance them, and a per-category max size).
-- The Randomizer gives the first distribution; these RPCs let the organizer
-- (or staff with redraw_brackets) fine-tune it. Every rule is enforced here,
-- not just in the UI. A move only ever changes teams.bracket_id — a team row
-- is one singles player or one whole doubles pair, so partners can never be
-- split — and never touches registrations, matches, scores or courts: the
-- existing matchlist stays as-is until the organizer regenerates it.
-- ----------------------------------------------------------------------------

-- null = no limit. Pre-filled by record_bracket_randomization() with the
-- even size (22 teams / 4 brackets -> 6), editable via set_bracket_capacity().
alter table categories add column if not exists max_teams_per_bracket integer;

create table if not exists bracket_changes (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  category_id uuid not null references categories(id) on delete cascade,
  team_id uuid references teams(id) on delete set null,
  team_label text,
  from_bracket text,
  to_bracket text,
  action text not null check (action in ('moved', 'balanced', 'randomized', 'randomized_again', 'capacity_changed')),
  details text,
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  created_at timestamptz not null default now()
);

create index if not exists bracket_changes_category_idx on bracket_changes (category_id, created_at desc);

alter table bracket_changes enable row level security;

-- Written only by the security-definer functions below — no insert policy.
drop policy if exists "bracket_changes_select_owner" on bracket_changes;
create policy "bracket_changes_select_owner" on bracket_changes for select
  using (exists (
    select 1 from events e
    where e.id = bracket_changes.event_id
      and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'redraw_brackets'))
  ));

-- Shared gate for the functions below: the category's event, if the caller
-- may edit its brackets and the event isn't finished. Raises otherwise.
create or replace function bracket_edit_event(p_category_id uuid)
returns events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
begin
  select e.* into v_event from categories c join events e on e.id = c.event_id where c.id = p_category_id;
  if not found then
    raise exception 'Category not found';
  end if;
  if not (v_event.organizer_id = auth.uid() or has_event_permission(v_event.id, 'redraw_brackets')) then
    raise exception 'You don''t have permission to change brackets for this event' using errcode = '42501';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished and locked — brackets can no longer be edited.' using errcode = 'check_violation';
  end if;
  return v_event;
end;
$$;

revoke execute on function bracket_edit_event(uuid) from public, anon, authenticated;

-- Moves one or more teams to other pool brackets of the same category, as
-- one all-or-nothing batch (a single Move, or every move of Balance
-- Brackets). p_moves: [{"team_id": ..., "to_bracket_id": ...}, ...].
-- Capacity is checked after the whole batch is applied, so a batch can swap
-- teams between two full brackets.
create or replace function move_bracket_teams(p_category_id uuid, p_moves jsonb, p_action text default 'moved')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_cap integer;
  v_move jsonb;
  v_team teams%rowtype;
  v_from brackets%rowtype;
  v_to brackets%rowtype;
  v_reg registrations%rowtype;
  v_label text;
  v_dest uuid[] := '{}';
  v_count integer;
  v_letter text;
  v_email text := (select email from auth.users where id = auth.uid());
begin
  if p_action not in ('moved', 'balanced') then
    raise exception 'Unknown action: %', p_action;
  end if;
  if p_moves is null or jsonb_typeof(p_moves) <> 'array' or jsonb_array_length(p_moves) = 0 then
    raise exception 'Nothing to move';
  end if;

  v_event := bracket_edit_event(p_category_id);
  select max_teams_per_bracket into v_cap from categories where id = p_category_id;

  for v_move in select * from jsonb_array_elements(p_moves) loop
    select * into v_team from teams where id = (v_move->>'team_id')::uuid for update;
    if not found then
      raise exception 'Team not found';
    end if;
    v_label := v_team.player1_name || coalesce(' & ' || v_team.player2_name, '');

    select * into v_from from brackets where id = v_team.bracket_id;
    if v_from.category_id <> p_category_id or v_from.kind <> 'pool' then
      raise exception '% isn''t in a pool bracket of this category', v_label;
    end if;

    if v_team.registration_id is null then
      raise exception '% has no registration — only registered players/teams can be moved', v_label;
    end if;
    select * into v_reg from registrations where id = v_team.registration_id;
    if not found or v_reg.status <> 'approved' or v_reg.event_id <> v_event.id or v_reg.category_id <> p_category_id then
      raise exception '% isn''t an approved registration in this category', v_label;
    end if;
    if (select count(*) from teams t join brackets b on b.id = t.bracket_id
        where b.category_id = p_category_id and t.registration_id = v_team.registration_id) <> 1 then
      raise exception '% is assigned to more than one bracket — fix that before moving', v_label;
    end if;

    select * into v_to from brackets where id = (v_move->>'to_bracket_id')::uuid;
    if not found or v_to.category_id <> p_category_id then
      raise exception 'Players/teams can only move to another bracket in the same category';
    end if;
    if v_to.kind <> 'pool' then
      raise exception 'Players/teams can only move between pool brackets';
    end if;
    if v_to.id = v_from.id then
      raise exception '% is already in Bracket %', v_label, v_to.letter;
    end if;

    if exists (select 1 from matches where status = 'in_progress' and (team_a_id = v_team.id or team_b_id = v_team.id)) then
      raise exception '% is playing right now — finish or cancel that match first', v_label;
    end if;

    update teams set bracket_id = v_to.id where id = v_team.id;
    v_dest := array_append(v_dest, v_to.id);

    insert into bracket_changes (event_id, category_id, team_id, team_label, from_bracket, to_bracket, action, actor_id, actor_email)
    values (v_event.id, p_category_id, v_team.id, v_label, v_from.letter, v_to.letter, p_action, auth.uid(), v_email);
  end loop;

  if v_cap is not null then
    for v_letter, v_count in
      select b.letter, count(t.id) from brackets b left join teams t on t.bracket_id = b.id
      where b.id = any(v_dest) group by b.letter
    loop
      if v_count > v_cap then
        raise exception 'Bracket % is full (max % teams per bracket).', v_letter, v_cap using errcode = 'check_violation';
      end if;
    end loop;
  end if;

  return (
    select jsonb_object_agg(b.letter, (select count(*) from teams t where t.bracket_id = b.id))
    from brackets b where b.category_id = p_category_id and b.kind = 'pool'
  );
end;
$$;

revoke execute on function move_bracket_teams(uuid, jsonb, text) from public, anon;
grant execute on function move_bracket_teams(uuid, jsonb, text) to authenticated;

-- Called right after the Randomizer draws a category: pre-fills the max
-- bracket size with the even size and logs the draw.
create or replace function record_bracket_randomization(p_category_id uuid, p_again boolean)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_brackets integer;
  v_teams integer;
  v_cap integer;
begin
  v_event := bracket_edit_event(p_category_id);
  select count(*) into v_brackets from brackets where category_id = p_category_id and kind = 'pool';
  select count(*) into v_teams from teams t join brackets b on b.id = t.bracket_id where b.category_id = p_category_id and b.kind = 'pool';
  v_cap := case when v_brackets > 0 then ceil(v_teams::numeric / v_brackets)::integer end;

  update categories set max_teams_per_bracket = v_cap where id = p_category_id;

  insert into bracket_changes (event_id, category_id, action, details, actor_id, actor_email)
  values (v_event.id, p_category_id, case when p_again then 'randomized_again' else 'randomized' end,
    v_teams || ' teams into ' || v_brackets || ' brackets', auth.uid(), (select email from auth.users where id = auth.uid()));
  return v_cap;
end;
$$;

revoke execute on function record_bracket_randomization(uuid, boolean) from public, anon;
grant execute on function record_bracket_randomization(uuid, boolean) to authenticated;

create or replace function set_bracket_capacity(p_category_id uuid, p_max integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
begin
  v_event := bracket_edit_event(p_category_id);
  if p_max is not null and p_max < 1 then
    raise exception 'Max teams per bracket must be at least 1';
  end if;
  update categories set max_teams_per_bracket = p_max where id = p_category_id;
  insert into bracket_changes (event_id, category_id, action, details, actor_id, actor_email)
  values (v_event.id, p_category_id, 'capacity_changed', 'Max teams per bracket: ' || coalesce(p_max::text, 'no limit'),
    auth.uid(), (select email from auth.users where id = auth.uid()));
end;
$$;

revoke execute on function set_bracket_capacity(uuid, integer) from public, anon;
grant execute on function set_bracket_capacity(uuid, integer) to authenticated;

-- Regenerate-after-move clean-up: deletes a category's scheduled matches
-- that no longer make sense because a team moved out of that bracket — but
-- ONLY ones never started or scored (no court, no start, no score). Played,
-- live and scored matches are never touched; they stay as history. Returns
-- how many were removed. Security definer so staff allowed to redraw
-- brackets can do this even without the matchlist permission.
create or replace function prune_stale_scheduled_matches(p_category_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  perform bracket_edit_event(p_category_id);
  delete from matches m
  using brackets b
  where b.id = m.bracket_id
    and b.category_id = p_category_id
    and b.kind = 'pool'
    and m.status = 'scheduled'
    and m.score_a is null and m.score_b is null
    and m.court is null and m.started_at is null
    and (
      not exists (select 1 from teams t where t.id = m.team_a_id and t.bracket_id = m.bracket_id)
      or not exists (select 1 from teams t where t.id = m.team_b_id and t.bracket_id = m.bracket_id)
    );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function prune_stale_scheduled_matches(uuid) from public, anon;
grant execute on function prune_stale_scheduled_matches(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- GAMES PER TEAM  (custom round robin: each team plays a target number of
-- games instead of every other team — for tight venue time/courts). Round
-- Robin categories only. null = Full Round Robin (the default). The
-- category value is the default for its brackets (and survives Randomize
-- Again, which recreates them); a bracket's own value overrides it. The
-- balanced schedule itself is built client-side (planCustomRounds /
-- planCustomAdjust in src/utils/scheduling.js) — never a repeat matchup,
-- every team at the target or, when teams × target is odd, one team at +1.
-- ----------------------------------------------------------------------------
alter table categories add column if not exists games_per_team integer;
alter table brackets add column if not exists games_per_team integer;

alter table bracket_changes drop constraint if exists bracket_changes_action_check;
alter table bracket_changes add constraint bracket_changes_action_check check (action in (
  'moved', 'balanced', 'randomized', 'randomized_again', 'capacity_changed', 'games_changed'
));

-- p_bracket_id null = the category default for all its brackets (clears
-- per-bracket overrides); otherwise that one bracket. p_games null or 0 =
-- Full Round Robin — on a bracket, null means "use the category default"
-- and 0 means "Full Round Robin even though the category default is
-- custom".
create or replace function set_games_per_team(p_category_id uuid, p_bracket_id uuid, p_games integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_format text;
  v_letter text;
begin
  v_event := bracket_edit_event(p_category_id);
  select format into v_format from categories where id = p_category_id;
  if v_format is null or (v_format !~* 'round robin' and v_format !~* '^RR:') or v_format ~* 'double round robin' then
    raise exception 'Games per team can only be customized for Round Robin or match-template categories';
  end if;
  if p_games is not null and p_games < 0 then
    raise exception 'Games per team can''t be negative';
  end if;

  if p_bracket_id is null then
    update categories set games_per_team = p_games where id = p_category_id;
    update brackets set games_per_team = null where category_id = p_category_id;
  else
    select letter into v_letter from brackets where id = p_bracket_id and category_id = p_category_id and kind = 'pool';
    if not found then
      raise exception 'That bracket isn''t a pool bracket of this category';
    end if;
    update brackets set games_per_team = p_games where id = p_bracket_id;
  end if;

  insert into bracket_changes (event_id, category_id, action, details, actor_id, actor_email)
  values (v_event.id, p_category_id, 'games_changed',
    coalesce('Bracket ' || v_letter, 'All brackets') || ': ' ||
      case when p_games is null and v_letter is not null then 'same as category'
           when coalesce(p_games, 0) = 0 then 'Full Round Robin'
           else p_games || ' games/team' end,
    auth.uid(), (select email from auth.users where id = auth.uid()));
end;
$$;

revoke execute on function set_games_per_team(uuid, uuid, integer) from public, anon;
grant execute on function set_games_per_team(uuid, uuid, integer) to authenticated;

-- Lowering games per team, at Regenerate: deletes the listed matches, but
-- only ones in this category's pool brackets that were never played (no
-- score, no court, not started) — anything else in the list is skipped, so
-- a recorded result can never be removed this way. Returns how many went.
create or replace function remove_unplayed_matches(p_category_id uuid, p_match_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  perform bracket_edit_event(p_category_id);
  delete from matches m
  using brackets b
  where m.id = any(p_match_ids)
    and b.id = m.bracket_id
    and b.category_id = p_category_id
    and b.kind = 'pool'
    and m.status = 'scheduled'
    and m.score_a is null and m.score_b is null
    and m.court is null and m.started_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function remove_unplayed_matches(uuid, uuid[]) from public, anon;
grant execute on function remove_unplayed_matches(uuid, uuid[]) to authenticated;

-- ----------------------------------------------------------------------------
-- PREVIEW SCREEN SNAPSHOT  (one round trip for the public/organizer live
-- display's poll, instead of the ~7 separate queries listBracketsForCategory
-- + listTeamsForCategory + listMatchesForCategory + listLiveMatchesForEvent
-- make between them — see PreviewDisplayPage.jsx's loadLive())
-- ----------------------------------------------------------------------------
-- security invoker (the default for a plain "language sql" function, named
-- here for clarity) is deliberate: it runs with the CALLER's own row
-- visibility, so a signed-out visitor gets exactly what
-- brackets_select_public_or_owner / teams_select_public_or_owner /
-- matches_select_public_or_owner already allow them — empty arrays for an
-- unpublished event, never a bypass of those policies. Nothing new is
-- exposed versus the equivalent direct queries.
create or replace function preview_live_snapshot(p_event_id uuid, p_category_id uuid)
returns jsonb
language sql
security invoker
stable
as $$
  with cat_brackets as (
    select *
    from brackets
    where category_id = p_category_id
  ),
  cat_teams as (
    select t.*
    from teams t
    join cat_brackets b on b.id = t.bracket_id
  ),
  cat_matches as (
    select
      m.*,
      b.letter as bracket_letter,
      jsonb_build_object('id', ta.id, 'player1_name', ta.player1_name, 'player2_name', ta.player2_name, 'club_name', ta.club_name) as team_a,
      jsonb_build_object('id', tb.id, 'player1_name', tb.player1_name, 'player2_name', tb.player2_name, 'club_name', tb.club_name) as team_b
    from matches m
    join cat_brackets b on b.id = m.bracket_id
    left join teams ta on ta.id = m.team_a_id
    left join teams tb on tb.id = m.team_b_id
  ),
  event_categories as (
    select id, name from categories where event_id = p_event_id
  ),
  event_brackets as (
    select br.id, br.letter, br.category_id
    from brackets br
    join event_categories c on c.id = br.category_id
  ),
  live_matches as (
    select
      m.*,
      eb.letter as bracket_letter,
      ec.name as category_name,
      jsonb_build_object('id', ta.id, 'player1_name', ta.player1_name, 'player2_name', ta.player2_name, 'club_name', ta.club_name) as team_a,
      jsonb_build_object('id', tb.id, 'player1_name', tb.player1_name, 'player2_name', tb.player2_name, 'club_name', tb.club_name) as team_b
    from matches m
    join event_brackets eb on eb.id = m.bracket_id
    join event_categories ec on ec.id = eb.category_id
    left join teams ta on ta.id = m.team_a_id
    left join teams tb on tb.id = m.team_b_id
    where m.status = 'in_progress'
    order by m.created_at
  )
  select jsonb_build_object(
    'brackets', coalesce((select jsonb_agg(to_jsonb(cb.*) order by cb.letter) from cat_brackets cb), '[]'::jsonb),
    'teams', coalesce((select jsonb_agg(to_jsonb(ct.*)) from cat_teams ct), '[]'::jsonb),
    'matches', coalesce((select jsonb_agg(to_jsonb(cm.*)) from cat_matches cm), '[]'::jsonb),
    'live', coalesce((select jsonb_agg(to_jsonb(lm.*)) from live_matches lm), '[]'::jsonb)
  );
$$;

grant execute on function preview_live_snapshot(uuid, uuid) to anon, authenticated;

-- See supabase/optimize_indexes.sql for query-performance indexes (run once in the SQL editor).
-- See supabase/optimize_preview_snapshot.sql for a security-definer rewrite of
-- preview_live_snapshot above (fixes a per-row RLS cost and a cross-event
-- data leak; run once in the SQL editor).

-- ----------------------------------------------------------------------------
-- FORFEITS AND WITHDRAWALS
-- ----------------------------------------------------------------------------
-- Closes matches nobody will play, so a no-show can't stop a stage finishing.
-- status stays 'completed' for all of these, so everything that counts
-- finished matches works unchanged. apply_match_result() needs no special
-- case either: a null winner already gives both teams a loss and no win, and
-- a double forfeit's 0-0 adds no points.
--
-- A withdrawal keeps every played result exactly as scored; only the
-- player's remaining matches become forfeits.
alter table matches add column if not exists result_type text not null default 'played';
alter table matches drop constraint if exists matches_result_type_check;
alter table matches add constraint matches_result_type_check check (result_type in ('played', 'forfeit', 'double_forfeit'));
-- No matching "forfeit needs a winner" check: winner_team_id is on delete set
-- null, so deleting a team would violate it. sync_log_score validates that.
alter table matches drop constraint if exists matches_double_forfeit_no_winner_check;
alter table matches add constraint matches_double_forfeit_no_winner_check check (result_type <> 'double_forfeit' or winner_team_id is null);
-- The withdrawn team that caused this forfeit, which is how reinstate_team
-- tells it apart from a result an organizer entered by hand.
alter table matches add column if not exists auto_forfeit_team_id uuid references teams(id) on delete set null;
create index if not exists matches_auto_forfeit_team_id on matches (auto_forfeit_team_id) where auto_forfeit_team_id is not null;

alter table teams add column if not exists withdrawn_at timestamptz;

-- Mirrored by FORFEIT_POINTS in src/utils/forfeit.js.
create or replace function forfeit_points()
returns integer
language sql
immutable
as $$ select 11 $$;

-- Completes a scheduled match directly (Match List's "Log score" button), or
-- corrects an already-completed one (the edit-score pencil, same handler
-- online). Since this can legitimately re-complete an already-completed row,
-- it can't rely on a simple status guard the way start/pause/resume/cancel
-- do — instead it compares client_ts against the last finish/log_score
-- applied for this match: a newer edit from another device is accepted as a
-- correction, a stale/older one is rejected rather than clobbering a newer
-- result.
--
-- Also records forfeits, so they get the same offline replay and conflict
-- handling. A forfeit's score is set here rather than trusted from the
-- client. It can close a live match too, hence clearing running_since.
drop function if exists sync_log_score(uuid, uuid, uuid, timestamptz, integer, integer, uuid, text);
create or replace function sync_log_score(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz,
  p_score_a integer, p_score_b integer, p_winner_team_id uuid, p_umpire_name text,
  p_result_type text default 'played'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
  v_last_client_ts timestamptz;
  v_last_type text;
  v_score_a integer := p_score_a;
  v_score_b integer := p_score_b;
  v_winner uuid := p_winner_team_id;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'log_score', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  -- Two organizers can submit this match at the same moment. Taking the row
  -- first makes them take turns, so the check below sees the other's result
  -- and the newest one wins, whichever request happened to arrive last.
  perform 1 from matches where id = p_match_id for update;

  select client_ts, operation_type into v_last_client_ts, v_last_type
  from sync_operations
  where match_id = p_match_id and operation_type in ('finish', 'log_score', 'clear_result') and operation_id <> p_operation_id
  order by client_ts desc
  limit 1;

  if v_last_client_ts is not null and v_last_client_ts > p_client_ts then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_stale', 'match', to_jsonb(v_match), 'reason', stale_reason(v_last_type));
  end if;

  select * into v_match from matches where id = p_match_id;
  if p_result_type = 'forfeit' then
    if p_winner_team_id is null or p_winner_team_id not in (v_match.team_a_id, v_match.team_b_id) then
      raise exception 'A forfeit needs one of the two teams as its winner' using errcode = 'check_violation';
    end if;
    v_score_a := case when p_winner_team_id = v_match.team_a_id then forfeit_points() else 0 end;
    v_score_b := case when p_winner_team_id = v_match.team_b_id then forfeit_points() else 0 end;
  elsif p_result_type = 'double_forfeit' then
    v_score_a := 0;
    v_score_b := 0;
    v_winner := null;
  elsif p_result_type <> 'played' then
    raise exception 'Unknown result type' using errcode = 'check_violation';
  end if;

  update matches
  set status = 'completed', result_type = p_result_type, auto_forfeit_team_id = null,
      score_a = v_score_a, score_b = v_score_b, winner_team_id = v_winner,
      umpire_name = coalesce(p_umpire_name, umpire_name), running_since = null, finished_at = now()
  where id = p_match_id
  returning * into v_match;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_log_score(uuid, uuid, uuid, timestamptz, integer, integer, uuid, text, text) from public, anon;
grant execute on function sync_log_score(uuid, uuid, uuid, timestamptz, integer, integer, uuid, text, text) to authenticated;

-- Same predicate as can_edit_match, for a team rather than a match.
create or replace function can_edit_team(p_team_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from teams t
    join brackets b on b.id = t.bracket_id
    join categories c on c.id = b.category_id
    join events e on e.id = c.event_id
    where t.id = p_team_id
      and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist'))
      and e.status <> 'finished'
  );
$$;
revoke all on function can_edit_team(uuid) from public, anon;
grant execute on function can_edit_team(uuid) to authenticated;

-- A team's pool row and its playoff copy (teams.source_team_id) are the same
-- player, so withdrawing or reinstating always acts on both.
create or replace function linked_team_ids(p_team_id uuid)
returns uuid[]
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(array_agg(t.id), '{}')
  from teams t
  join teams root on root.id = p_team_id
  where t.id = coalesce(root.source_team_id, root.id) or t.source_team_id = coalesce(root.source_team_id, root.id);
$$;
revoke all on function linked_team_ids(uuid) from public, anon;
grant execute on function linked_team_ids(uuid) to authenticated;

-- Takes a player out of the tournament: marks them withdrawn and closes every
-- match they haven't finished as a forfeit to the opponent, or a double
-- forfeit if the opponent has withdrawn too. Returns the affected brackets so
-- the client can advance any Single Elimination bracket these results
-- unlocked. Online-only: this is a bulk action, not something to replay from
-- the offline queue.
create or replace function withdraw_team(p_team_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_match matches;
  v_opponent uuid;
  v_winner uuid;
  v_closed integer := 0;
  v_brackets uuid[] := '{}';
begin
  if not can_edit_team(p_team_id) then
    raise exception 'You don''t have permission to withdraw this player' using errcode = '42501';
  end if;

  v_ids := linked_team_ids(p_team_id);
  update teams set withdrawn_at = now() where id = any(v_ids) and withdrawn_at is null;

  for v_match in
    select * from matches
    where status in ('scheduled', 'in_progress') and (team_a_id = any(v_ids) or team_b_id = any(v_ids))
    for update
  loop
    v_opponent := case when v_match.team_a_id = any(v_ids) then v_match.team_b_id else v_match.team_a_id end;
    select case when withdrawn_at is null then id end into v_winner from teams where id = v_opponent;

    update matches
    set status = 'completed',
        result_type = case when v_winner is null then 'double_forfeit' else 'forfeit' end,
        score_a = case when v_winner = team_a_id then forfeit_points() else 0 end,
        score_b = case when v_winner = team_b_id then forfeit_points() else 0 end,
        winner_team_id = v_winner,
        auto_forfeit_team_id = case when team_a_id = any(v_ids) then team_a_id else team_b_id end,
        running_since = null,
        finished_at = now()
    where id = v_match.id;

    v_closed := v_closed + 1;
    v_brackets := array_append(v_brackets, v_match.bracket_id);
  end loop;

  -- A bye recipient has no open match, but their bracket still needs advancing.
  select v_brackets || coalesce(array_agg(t.bracket_id), '{}') into v_brackets from teams t where t.id = any(v_ids);

  return jsonb_build_object('closed', v_closed, 'bracket_ids', to_jsonb(v_brackets));
end;
$$;
revoke all on function withdraw_team(uuid) from public, anon;
grant execute on function withdraw_team(uuid) to authenticated;

-- Undoes a mistaken withdrawal. Only touches forfeits withdraw_team created
-- (hand-entered results stay), and refuses once later results depend on the
-- withdrawal: playoffs seeded without this player, or a knockout round built
-- from their forfeit.
create or replace function reinstate_team(p_team_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_category uuid;
  v_match matches;
  v_self uuid;
  v_opponent uuid;
  v_opponent_withdrawn boolean;
  v_reopened integer := 0;
begin
  if not can_edit_team(p_team_id) then
    raise exception 'You don''t have permission to reinstate this player' using errcode = '42501';
  end if;

  v_ids := linked_team_ids(p_team_id);
  select b.category_id into v_category from teams t join brackets b on b.id = t.bracket_id where t.id = p_team_id;

  -- transferred_out_at is added by the PLAYER TRANSFERS section further down.
  if exists (select 1 from teams where id = any(v_ids) and transferred_out_at is not null) then
    raise exception 'This player was transferred to another category, so they can''t be reinstated here.' using errcode = 'check_violation';
  end if;

  if exists (select 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = v_category and b.kind = 'playoff')
    and (
      not exists (select 1 from teams t join brackets b on b.id = t.bracket_id where t.id = any(v_ids) and b.kind = 'playoff')
      or exists (select 1 from matches m join brackets b on b.id = m.bracket_id where m.auto_forfeit_team_id = any(v_ids) and b.kind = 'pool')
    ) then
    raise exception 'Playoffs have already been drawn from these results, so this player can''t be reinstated.' using errcode = 'check_violation';
  end if;

  if exists (
    select 1 from matches m
    join brackets b on b.id = m.bracket_id
    join categories c on c.id = b.category_id
    where m.auto_forfeit_team_id = any(v_ids)
      and (b.kind = 'playoff' or c.format ilike '%elimination%')
      and exists (
        select 1 from matches later
        where later.bracket_id = m.bracket_id and later.round_number > m.round_number
          and (later.team_a_id in (m.team_a_id, m.team_b_id) or later.team_b_id in (m.team_a_id, m.team_b_id))
      )
  ) then
    raise exception 'A later round has already been built from this player''s forfeit, so they can''t be reinstated.' using errcode = 'check_violation';
  end if;

  update teams set withdrawn_at = null where id = any(v_ids);

  for v_match in select * from matches where auto_forfeit_team_id = any(v_ids) for update
  loop
    v_self := v_match.auto_forfeit_team_id;
    v_opponent := case when v_match.team_a_id = v_self then v_match.team_b_id else v_match.team_a_id end;
    select withdrawn_at is not null into v_opponent_withdrawn from teams where id = v_opponent;

    if v_opponent_withdrawn then
      -- The opponent left too, so this match still can't be played.
      update matches
      set result_type = 'forfeit',
          score_a = case when team_a_id = v_self then forfeit_points() else 0 end,
          score_b = case when team_b_id = v_self then forfeit_points() else 0 end,
          winner_team_id = v_self,
          auto_forfeit_team_id = v_opponent
      where id = v_match.id;
    else
      update matches
      set status = 'scheduled', result_type = 'played', auto_forfeit_team_id = null,
          score_a = null, score_b = null, winner_team_id = null, finished_at = null,
          court = null, umpire_name = null, started_at = null, running_since = null, accumulated_seconds = 0
      where id = v_match.id;
    end if;
    v_reopened := v_reopened + 1;
  end loop;

  return jsonb_build_object('reopened', v_reopened);
end;
$$;
revoke all on function reinstate_team(uuid) from public, anon;
grant execute on function reinstate_team(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- UMPIRE ROTATION
-- ----------------------------------------------------------------------------
-- How many games each umpire has officiated, counted from the matches every
-- time rather than kept in a counter: a reopened match, an edited result or a
-- replacement umpire then needs nothing undone. A game counts once it's
-- completed and was actually played, credited to the umpire on the match at
-- that point. Forfeits keep the starting umpire's name but nobody officiated
-- a game, so they don't count. Mirrored by workloadFromMatches in
-- src/utils/umpireRotation.js, which the Match List uses offline.
-- games_reset_at: the organizer reset this umpire's count, so only games
-- finished after it count.
alter table umpires add column if not exists games_reset_at timestamptz;

create or replace function event_umpire_workload(p_event_id uuid)
returns table (umpire_name text, completed_count integer, last_finished_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  select m.umpire_name, count(*)::integer, max(m.finished_at)
  from matches m
  join brackets b on b.id = m.bracket_id
  join categories c on c.id = b.category_id
  where c.event_id = p_event_id
    and m.status = 'completed'
    and m.result_type = 'played'
    and m.umpire_name is not null
    and not exists (
      select 1 from umpires u
      where u.event_id = p_event_id and u.name = m.umpire_name and u.games_reset_at is not null
        and (m.finished_at is null or m.finished_at <= u.games_reset_at))
  group by m.umpire_name
$$;
revoke all on function event_umpire_workload(uuid) from public, anon;
grant execute on function event_umpire_workload(uuid) to authenticated;

-- Reset counts (Umpires page): count again from now for some umpires
-- (p_umpire_ids) or the whole pool (null). Matches are untouched. Database
-- time, so it lines up with finished_at from any device. Security invoker:
-- the umpires table's own policy decides who may do it.
create or replace function reset_umpire_games(p_event_id uuid, p_umpire_ids uuid[])
returns setof umpires
language sql
security invoker
set search_path = public
as $$
  update umpires
  set games_reset_at = now()
  where event_id = p_event_id
    and (p_umpire_ids is null or id = any(p_umpire_ids))
  returning *;
$$;
revoke all on function reset_umpire_games(uuid, uuid[]) from public, anon;
grant execute on function reset_umpire_games(uuid, uuid[]) to authenticated;

-- Matches store the umpire's name, so renaming an umpire carries their games
-- over to the new name instead of leaving them under one nobody has any more.
create or replace function rename_umpire_on_matches()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update matches m
  set umpire_name = new.name
  from brackets b
  join categories c on c.id = b.category_id
  where b.id = m.bracket_id
    and c.event_id = new.event_id
    and m.umpire_name = old.name;
  return new;
end;
$$;

drop trigger if exists umpires_rename_matches on umpires;
create trigger umpires_rename_matches
  after update of name on umpires
  for each row
  when (old.name is distinct from new.name)
  execute function rename_umpire_on_matches();

-- ----------------------------------------------------------------------------
-- CLEAR A RESULT
-- ----------------------------------------------------------------------------
-- Undoes a score logged by mistake: the match goes back to scheduled as if it
-- had never been played, and apply_match_result() takes the result back out of
-- both teams' standings. Edit score can't do this, since a result needs a
-- winner.
--
-- Takes part in the same newer-wins handling as sync_finish_match and
-- sync_log_score: an older result replayed from an offline device can't bring
-- back a match that was cleared after it, and an older clear can't wipe a
-- newer result.
--
-- Refused when something was already built on this result:
-- - a later knockout round drawn from it (Single or Double Elimination, or a playoff
--   stage);
-- - playoffs drawn from the pool it belongs to;
-- - a forfeit created by a withdrawal, which reinstate_team undoes instead.
create or replace function sync_clear_result(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row_count int;
  v_match matches;
  v_bracket brackets;
  v_format text;
  v_last_client_ts timestamptz;
  v_last_type text;
  v_reason text;
begin
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, p_device_id, p_match_id, 'clear_result', p_client_ts)
  on conflict (operation_id) do nothing;
  get diagnostics v_row_count = row_count;
  if v_row_count = 0 then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'noop_replay', 'match', to_jsonb(v_match));
  end if;

  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;

  select * into v_match from matches where id = p_match_id for update;

  select client_ts, operation_type into v_last_client_ts, v_last_type
  from sync_operations
  where match_id = p_match_id and operation_type in ('finish', 'log_score', 'clear_result') and operation_id <> p_operation_id
  order by client_ts desc
  limit 1;

  if v_last_client_ts is not null and v_last_client_ts > p_client_ts then
    return jsonb_build_object('status', 'rejected_stale', 'match', to_jsonb(v_match), 'reason', stale_reason(v_last_type));
  end if;

  select * into v_bracket from brackets where id = v_match.bracket_id;
  select format into v_format from categories where id = v_bracket.category_id;

  if v_match.status <> 'completed' then
    v_reason := 'This match has no result to clear.';
  elsif v_match.auto_forfeit_team_id is not null then
    v_reason := 'This forfeit came from a withdrawal. Reinstate the player on the Brackets page to undo it.';
  elsif (v_bracket.kind = 'playoff' or v_format ilike '%elimination%')
    and exists (
      select 1 from matches o
      where o.bracket_id = v_match.bracket_id and o.id <> v_match.id
        and coalesce(o.round_number, 0) > coalesce(v_match.round_number, 0)
        and (o.team_a_id in (v_match.team_a_id, v_match.team_b_id) or o.team_b_id in (v_match.team_a_id, v_match.team_b_id))
    ) then
    v_reason := 'A later round was already drawn from this result.';
  elsif v_bracket.kind = 'pool' and v_format not ilike '%elimination%'
    and exists (
      select 1 from matches o join brackets ob on ob.id = o.bracket_id
      where ob.category_id = v_bracket.category_id and ob.kind = 'playoff'
    ) then
    v_reason := 'Playoffs were already drawn from these pool results.';
  end if;

  if v_reason is not null then
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match), 'reason', v_reason);
  end if;

  update matches
  set status = 'scheduled', result_type = 'played', auto_forfeit_team_id = null,
      score_a = null, score_b = null, winner_team_id = null, finished_at = null, duration_minutes = null,
      court = null, umpire_name = null, started_at = null, running_since = null, accumulated_seconds = 0
  where id = p_match_id
  returning * into v_match;

  return jsonb_build_object('status', 'applied', 'match', to_jsonb(v_match));
end;
$$;
revoke all on function sync_clear_result(uuid, uuid, uuid, timestamptz) from public, anon;
grant execute on function sync_clear_result(uuid, uuid, uuid, timestamptz) to authenticated;

-- ----------------------------------------------------------------------------
-- SOCIAL PROFILE LINKS
-- ----------------------------------------------------------------------------
-- Each player's Facebook or other social media profile, so the organizer can
-- look into a player's history. Private like the rest of a registration:
-- public_event_roster() never returns them. player2_social_url is null for
-- singles. src/utils/socialProfile.js tidies and checks them on the form.
alter table registrations add column if not exists player_social_url text;
alter table registrations add column if not exists player2_social_url text;

-- Refunded: the organizer paid the player back and they're out of the
-- category, but the row is kept (own tab on the Registrations page) instead
-- of being removed. Treated like 'denied' by the roster, duplicate check and
-- slot count. The refund details are organizer-only: anon's column grant
-- on registrations doesn't include them.
alter table registrations drop constraint if exists registrations_status_check;
alter table registrations add constraint registrations_status_check
  check (status in ('pending', 'approved', 'denied', 'waitlisted', 'refunded'));
alter table registrations add column if not exists refund_amount numeric(10,2);
alter table registrations add column if not exists refunded_at timestamptz;
alter table registrations add column if not exists refund_note text;

-- A player's own status, by registration id, for the "Check your status"
-- link shown after registering (guests have no account to sign in with).
-- The id is a random UUID only the registrant was given, so it works as
-- the secret; this returns that one row's names/category/status and
-- nothing else (no email, phone, photo or refund amount), and works even
-- when the public player list is turned off. One primary-key lookup.
-- registration_status(p_id) is defined in the RANDOM PARTNER section at the
-- end of this file (it reads the partner columns added there).
alter table registrations drop constraint if exists registrations_social_url_length;
alter table registrations add constraint registrations_social_url_length
  check (char_length(coalesce(player_social_url, '')) <= 500 and char_length(coalesce(player2_social_url, '')) <= 500);
-- Only web links: the organizer opens these, and a javascript: or data: link
-- would run in their signed-in session.
alter table registrations drop constraint if exists registrations_social_url_web;
alter table registrations add constraint registrations_social_url_web
  check ((player_social_url is null or player_social_url ~* '^https?://') and (player2_social_url is null or player2_social_url ~* '^https?://'));

-- Event setting: players must give a link for every player on the entry.
alter table events add column if not exists require_social_profile boolean not null default false;

-- The form enforces the setting too, but it can be working from a cached copy
-- of the event that predates the switch, so this is the real gate for player
-- sign-ups. Organizers and registration staff adding entries themselves (manual
-- add, Excel import) aren't held to it: they may not have the links.
create or replace function enforce_social_profile_requirement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from events e
    where e.id = new.event_id and e.require_social_profile
      and e.organizer_id is distinct from auth.uid()
      and not has_event_permission(e.id, 'registrations')
  ) and (
    nullif(btrim(new.player_social_url), '') is null
    or (nullif(btrim(new.player2_name), '') is not null and nullif(btrim(new.player2_social_url), '') is null)
  ) then
    raise exception 'This event asks for a public Facebook or social media profile link for each player.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists registrations_require_social_profile on registrations;
create trigger registrations_require_social_profile
  before insert on registrations
  for each row execute function enforce_social_profile_requirement();

-- ----------------------------------------------------------------------------
-- PLAYER TRANSFERS
-- ----------------------------------------------------------------------------
-- Moves an approved registration (a singles player or a doubles pair) to
-- another category on event day, typically a sandbagger found after the
-- brackets and matchlist exist. The organizer always picks the destination
-- category; only the bracket inside it may be random (picked client-side and
-- shown before confirming).
--
-- Nothing already scheduled is rebuilt: the old pool team is withdrawn
-- (withdraw_team: unplayed matches become walkovers, finished ones keep their
-- scores), and only the transferred player's own matches are appended to the
-- destination bracket, with codes after its highest one and rounds after the
-- category's last round. One function call, one transaction: a failure
-- anywhere leaves nothing half-moved.
-- ----------------------------------------------------------------------------
create table if not exists team_transfers (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  registration_id uuid references registrations(id) on delete set null,
  player_label text not null,
  from_category_id uuid references categories(id) on delete set null,
  from_category text,
  from_bracket text,
  from_team_id uuid references teams(id) on delete set null,
  to_category_id uuid references categories(id) on delete set null,
  to_category text,
  to_bracket text,
  to_team_id uuid references teams(id) on delete set null,
  assignment text not null check (assignment in ('manual', 'random', 'undrawn')),
  walkovers integer not null default 0,
  reason text,
  sheet_status text not null default 'pending' check (sheet_status in ('pending', 'prepared', 'ready')),
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  created_at timestamptz not null default now()
);

create index if not exists team_transfers_event_idx on team_transfers (event_id, created_at desc);

alter table team_transfers enable row level security;

-- Written only by the security-definer functions below — no write policies.
drop policy if exists "team_transfers_select_staff" on team_transfers;
create policy "team_transfers_select_staff" on team_transfers for select
  using (exists (
    select 1 from events e
    where e.id = team_transfers.event_id
      and (e.organizer_id = (select auth.uid())
        or has_event_permission(e.id, 'registrations')
        or has_event_permission(e.id, 'brackets')
        or has_event_permission(e.id, 'matchlist'))
  ));

-- The TRANSFERRED badge. transferred_from / transferred_to are display text
-- ("Men's Beginner · Bracket A"), so the badge survives category renames.
alter table teams add column if not exists transferred_in_at timestamptz;
alter table teams add column if not exists transferred_from text;
alter table teams add column if not exists transferred_out_at timestamptz;
alter table teams add column if not exists transferred_to text;

-- Set on the matches a transfer added, which need hand-made score sheets.
alter table matches add column if not exists transfer_id uuid references team_transfers(id) on delete set null;
create index if not exists matches_transfer_idx on matches (transfer_id) where transfer_id is not null;

-- p_to_bracket_id: required when the destination has pool brackets, null when
-- it hasn't been drawn yet (the player then simply joins the draw).
-- p_assignment: 'manual' or 'random', for the log only.
-- p_fixtures: [{"opponent_team_id": ..., "side": "a"|"b"}], the new team's
-- matches as planned client-side (planTransferFixtures). Ignored while the
-- destination has no matchlist yet: generating it later includes them.
create or replace function transfer_registration(
  p_registration_id uuid,
  p_to_category_id uuid,
  p_to_bracket_id uuid default null,
  p_assignment text default 'manual',
  p_fixtures jsonb default '[]'::jsonb,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg registrations%rowtype;
  v_from_cat categories%rowtype;
  v_to_cat categories%rowtype;
  v_event events%rowtype;
  v_label text;
  v_old teams%rowtype;
  v_old_letter text;
  v_old_count integer;
  v_to brackets%rowtype;
  v_has_pools boolean;
  v_generated boolean;
  v_active integer;
  v_transfer uuid;
  v_team uuid;
  v_from_text text;
  v_to_text text;
  v_walkovers text[] := '{}';
  v_withdraw jsonb := jsonb_build_object('bracket_ids', '[]'::jsonb);
  v_new_codes text[] := '{}';
  v_fixture jsonb;
  v_opp teams%rowtype;
  v_next_code integer;
  v_round integer;
  v_max_per_opponent integer;
  v_code text;
  v_side text;
  v_email text := (select email from auth.users where id = auth.uid());
begin
  if p_assignment not in ('manual', 'random') then
    raise exception 'Unknown bracket assignment: %', p_assignment;
  end if;
  if p_fixtures is not null and jsonb_typeof(p_fixtures) <> 'array' then
    raise exception 'Fixtures must be a list';
  end if;

  select * into v_reg from registrations where id = p_registration_id for update;
  if not found then
    raise exception 'Registration not found';
  end if;
  v_label := v_reg.player_name || coalesce(' & ' || nullif(btrim(v_reg.player2_name), ''), '');
  if v_reg.status <> 'approved' then
    raise exception 'Only approved players can be transferred. Edit the registration to move % instead.', v_label using errcode = 'check_violation';
  end if;
  if v_reg.category_id = p_to_category_id then
    raise exception '% is already in this category', v_label using errcode = 'check_violation';
  end if;

  select * into v_from_cat from categories where id = v_reg.category_id;
  select * into v_to_cat from categories where id = p_to_category_id;
  if not found or v_to_cat.event_id <> v_reg.event_id then
    raise exception 'The destination category must be in the same event' using errcode = 'check_violation';
  end if;
  if v_to_cat.match_type is distinct from v_from_cat.match_type then
    raise exception 'A % entry can only move to another % category.', lower(coalesce(v_from_cat.match_type, 'singles')), lower(coalesce(v_from_cat.match_type, 'singles'))
      using errcode = 'check_violation';
  end if;

  v_event := bracket_edit_event(v_from_cat.id);
  perform bracket_edit_event(v_to_cat.id);

  -- The player's current pool team, if the old category has been drawn.
  select count(*) into v_old_count
  from teams t join brackets b on b.id = t.bracket_id
  where t.registration_id = v_reg.id and b.category_id = v_from_cat.id and b.kind = 'pool';
  if v_old_count > 1 then
    raise exception '% is in more than one bracket. Fix that before transferring.', v_label using errcode = 'check_violation';
  end if;
  if v_old_count = 1 then
    select t.* into v_old
    from teams t join brackets b on b.id = t.bracket_id
    where t.registration_id = v_reg.id and b.category_id = v_from_cat.id and b.kind = 'pool'
    for update of t;
    select letter into v_old_letter from brackets where id = v_old.bracket_id;

    if v_old.withdrawn_at is not null then
      raise exception '% has withdrawn. Reinstate them first if they''re still playing.', v_label using errcode = 'check_violation';
    end if;
    if exists (select 1 from teams where source_team_id = v_old.id) then
      raise exception '% is already in the % playoffs and can''t be transferred.', v_label, v_from_cat.name using errcode = 'check_violation';
    end if;
    if exists (select 1 from matches where status = 'in_progress' and (team_a_id = v_old.id or team_b_id = v_old.id)) then
      raise exception '% is on court right now. Finish or cancel that match first.', v_label using errcode = 'check_violation';
    end if;
  end if;

  -- Destination checks.
  v_has_pools := exists (select 1 from brackets where category_id = v_to_cat.id and kind = 'pool');
  if v_has_pools then
    if p_to_bracket_id is null then
      raise exception 'Pick a bracket in %', v_to_cat.name using errcode = 'check_violation';
    end if;
    select * into v_to from brackets where id = p_to_bracket_id;
    if not found or v_to.category_id <> v_to_cat.id or v_to.kind <> 'pool' then
      raise exception 'Pick a pool bracket in %', v_to_cat.name using errcode = 'check_violation';
    end if;
    if coalesce(v_to_cat.format, '') !~* 'round robin' then
      raise exception 'Transfers into a drawn bracket work for Round Robin categories only. % uses %.', v_to_cat.name, coalesce(v_to_cat.format, 'another format')
        using errcode = 'check_violation';
    end if;
    if exists (select 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = v_to_cat.id and b.kind = 'playoff') then
      raise exception 'Playoffs have already started in %, so no one can join its brackets now.', v_to_cat.name using errcode = 'check_violation';
    end if;
    select count(*) into v_active from teams where bracket_id = v_to.id and withdrawn_at is null;
    if v_to_cat.max_teams_per_bracket is not null and v_active >= v_to_cat.max_teams_per_bracket then
      raise exception 'Bracket % is full (max % teams per bracket).', v_to.letter, v_to_cat.max_teams_per_bracket using errcode = 'check_violation';
    end if;
    v_generated := exists (select 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = v_to_cat.id and b.kind = 'pool');
  elsif p_to_bracket_id is not null then
    raise exception '% hasn''t been drawn yet, so there''s no bracket to pick.', v_to_cat.name using errcode = 'check_violation';
  end if;

  v_from_text := v_from_cat.name || coalesce(' · Bracket ' || v_old_letter, '');
  v_to_text := v_to_cat.name || case when v_has_pools then ' · Bracket ' || v_to.letter else '' end;

  -- Leave the old pool: unplayed matches become walkovers, finished ones stay.
  if v_old_count = 1 then
    select coalesce(array_agg(match_code order by round_number, match_code), '{}') into v_walkovers
    from matches where status = 'scheduled' and (team_a_id = v_old.id or team_b_id = v_old.id);
    v_withdraw := withdraw_team(v_old.id);
    update teams
    set transferred_out_at = now(), transferred_to = v_to_text, registration_id = null
    where id = v_old.id;
  end if;

  -- Fires the duplicate-name and plan-limit triggers for the destination.
  update registrations set category_id = v_to_cat.id where id = v_reg.id;

  insert into team_transfers (
    event_id, registration_id, player_label,
    from_category_id, from_category, from_bracket, from_team_id,
    to_category_id, to_category, to_bracket,
    assignment, walkovers, reason, actor_id, actor_email
  ) values (
    v_event.id, v_reg.id, v_label,
    v_from_cat.id, v_from_cat.name, v_old_letter, v_old.id,
    v_to_cat.id, v_to_cat.name, case when v_has_pools then v_to.letter end,
    case when v_has_pools then p_assignment else 'undrawn' end,
    coalesce(array_length(v_walkovers, 1), 0), nullif(btrim(p_reason), ''), auth.uid(), v_email
  ) returning id into v_transfer;

  if v_has_pools then
    -- created_at now(): last in the bracket's team order (Team N+1).
    insert into teams (bracket_id, registration_id, player1_name, player2_name, club_name, transferred_in_at, transferred_from)
    values (v_to.id, v_reg.id, v_reg.player_name, nullif(btrim(v_reg.player2_name), ''), v_reg.club_name, now(), v_from_text)
    returning id into v_team;
    update team_transfers set to_team_id = v_team where id = v_transfer;

    if v_generated then
      select coalesce(max(nullif(regexp_replace(coalesce(match_code, ''), '\D', '', 'g'), '')::integer), 0) into v_next_code
      from matches where bracket_id = v_to.id;
      select coalesce(max(m.round_number), 0) into v_round
      from matches m join brackets b on b.id = m.bracket_id
      where b.category_id = v_to_cat.id and b.kind = 'pool';
      v_max_per_opponent := case when v_to_cat.format ~* 'double round robin' then 2 else 1 end;

      for v_fixture in select * from jsonb_array_elements(coalesce(p_fixtures, '[]'::jsonb)) loop
        select * into v_opp from teams where id = nullif(v_fixture->>'opponent_team_id', '')::uuid;
        if not found or v_opp.bracket_id <> v_to.id or v_opp.withdrawn_at is not null or v_opp.id = v_team then
          raise exception 'New matches can only be against active players in Bracket %. Reload and try again.', v_to.letter using errcode = 'check_violation';
        end if;
        if (select count(*) from matches where transfer_id = v_transfer and (team_a_id = v_opp.id or team_b_id = v_opp.id)) >= v_max_per_opponent then
          raise exception 'Too many new matches against %', v_opp.player1_name || coalesce(' & ' || v_opp.player2_name, '') using errcode = 'check_violation';
        end if;
        v_side := coalesce(v_fixture->>'side', 'a');
        v_next_code := v_next_code + 1;
        v_round := v_round + 1;
        v_code := v_to.letter || v_next_code;
        insert into matches (bracket_id, team_a_id, team_b_id, status, round_number, match_code, transfer_id)
        values (
          v_to.id,
          case when v_side = 'b' then v_opp.id else v_team end,
          case when v_side = 'b' then v_team else v_opp.id end,
          'scheduled', v_round, v_code, v_transfer
        );
        v_new_codes := array_append(v_new_codes, v_code);
      end loop;
    end if;
  end if;

  insert into activity_log (event_id, message)
  values (v_event.id, v_label || ' was transferred from ' || v_from_text || ' to ' || v_to_text);

  return jsonb_build_object(
    'transfer_id', v_transfer,
    'team_id', v_team,
    'new_codes', to_jsonb(v_new_codes),
    'walkover_codes', to_jsonb(v_walkovers),
    'bracket_ids', coalesce(v_withdraw->'bracket_ids', '[]'::jsonb)
  );
end;
$$;

revoke all on function transfer_registration(uuid, uuid, uuid, text, jsonb, text) from public, anon;
grant execute on function transfer_registration(uuid, uuid, uuid, text, jsonb, text) to authenticated;

-- Score sheet preparation status on the Transfers page.
create or replace function set_transfer_sheet_status(p_transfer_id uuid, p_status text)
returns team_transfers
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_row team_transfers%rowtype;
begin
  if p_status not in ('pending', 'prepared', 'ready') then
    raise exception 'Unknown score sheet status: %', p_status;
  end if;
  select e.* into v_event from team_transfers tt join events e on e.id = tt.event_id where tt.id = p_transfer_id;
  if not found then
    raise exception 'Transfer not found';
  end if;
  if not (v_event.organizer_id = auth.uid() or has_event_permission(v_event.id, 'brackets') or has_event_permission(v_event.id, 'matchlist')) then
    raise exception 'You don''t have permission to update score sheets for this event' using errcode = '42501';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished and locked.' using errcode = 'check_violation';
  end if;
  update team_transfers set sheet_status = p_status where id = p_transfer_id returning * into v_row;
  return v_row;
end;
$$;

revoke all on function set_transfer_sheet_status(uuid, text) from public, anon;
grant execute on function set_transfer_sheet_status(uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- REGISTRATION NOTES
-- ----------------------------------------------------------------------------
-- Private organizer/staff notes on a registration ("₱200 balance remaining",
-- "ID looks expired"), kept as a running list with author and time. A table
-- of its own rather than a column on registrations, because a signed-in
-- player can read their own registration row (registrations_select_own_player)
-- and these must never reach the player. Append-only: a wrong note is deleted
-- and re-added, so nobody's earlier note is silently rewritten.
create table if not exists registration_notes (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  registration_id uuid not null references registrations(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  author_id uuid references auth.users(id) on delete set null,
  author_name text,
  created_at timestamptz not null default now()
);

create index if not exists registration_notes_registration_idx on registration_notes (registration_id, created_at desc);
create index if not exists registration_notes_event_idx on registration_notes (event_id);

alter table registration_notes enable row level security;

-- The client never decides which event a note belongs to or who wrote it:
-- event_id comes from the registration and the author from the session.
-- Runs before the insert policy is checked, so the policy sees the real event.
create or replace function stamp_registration_note()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select event_id into new.event_id from registrations where id = new.registration_id;
  new.author_id := auth.uid();
  new.author_name := coalesce(
    (select nullif(btrim(display_name), '') from profiles where id = auth.uid()),
    (select email from auth.users where id = auth.uid())
  );
  new.body := btrim(new.body);
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists registration_notes_stamp on registration_notes;
create trigger registration_notes_stamp
  before insert on registration_notes
  for each row execute function stamp_registration_note();

-- Read and add: the organizer and staff who work with players (Registrations
-- or Check-in — a balance is often collected at the check-in desk).
drop policy if exists "registration_notes_select_staff" on registration_notes;
create policy "registration_notes_select_staff" on registration_notes for select
  using (exists (
    select 1 from events e
    where e.id = registration_notes.event_id
      and (e.organizer_id = (select auth.uid())
        or has_event_permission(e.id, 'registrations')
        or has_event_permission(e.id, 'checkin'))
  ));

drop policy if exists "registration_notes_insert_staff" on registration_notes;
create policy "registration_notes_insert_staff" on registration_notes for insert
  with check (exists (
    select 1 from events e
    where e.id = registration_notes.event_id
      and (e.organizer_id = (select auth.uid())
        or has_event_permission(e.id, 'registrations')
        or has_event_permission(e.id, 'checkin'))
  ));

-- Delete: the event owner, or the note's own author while they still have
-- access to the event. No update policy.
drop policy if exists "registration_notes_delete_author_or_owner" on registration_notes;
create policy "registration_notes_delete_author_or_owner" on registration_notes for delete
  using (exists (
    select 1 from events e
    where e.id = registration_notes.event_id
      and (e.organizer_id = (select auth.uid())
        or (registration_notes.author_id = (select auth.uid())
          and (has_event_permission(e.id, 'registrations') or has_event_permission(e.id, 'checkin'))))
  ));

-- ----------------------------------------------------------------------------
-- REGISTRATION SETTINGS
-- ----------------------------------------------------------------------------
-- What the public registration form asks for. Email and ID photos default
-- to required, as they always were; the organizer can make them optional.
alter table events add column if not exists require_email boolean not null default true;
alter table events add column if not exists require_id_photo boolean not null default true;

-- Optional T-shirt size question, asked for each player on the entry.
-- shirt_photos are event-media paths (the design, a size chart), at most 3.
alter table events add column if not exists ask_shirt_size boolean not null default false;
alter table events add column if not exists require_shirt_size boolean not null default true;
alter table events add column if not exists shirt_sizes text[] not null default '{XS,S,M,L,XL,2XL,3XL}';
alter table events add column if not exists shirt_photos text[] not null default '{}';

alter table events drop constraint if exists events_shirt_photos_max;
alter table events add constraint events_shirt_photos_max check (cardinality(shirt_photos) <= 3);
alter table events drop constraint if exists events_shirt_sizes_max;
alter table events add constraint events_shirt_sizes_max check (cardinality(shirt_sizes) <= 12);

alter table registrations add column if not exists player1_shirt_size text;
alter table registrations add column if not exists player2_shirt_size text;
alter table registrations drop constraint if exists registrations_shirt_size_length;
alter table registrations add constraint registrations_shirt_size_length
  check (coalesce(length(player1_shirt_size), 0) <= 20 and coalesce(length(player2_shirt_size), 0) <= 20);

-- ----------------------------------------------------------------------------
-- UPLOAD SIZE LIMIT
-- ----------------------------------------------------------------------------
-- Every upload is capped at 2 MB by Storage itself, whatever sends it. The
-- app shrinks large photos before uploading, so this only refuses files that
-- are still too big (e.g. a large PDF). Files already stored are unaffected.
update storage.buckets
set file_size_limit = 2097152
where id in ('event-media', 'registration-uploads', 'event-receipts', 'subscription-proofs');

-- ----------------------------------------------------------------------------
-- BRACKET COURTS
-- ----------------------------------------------------------------------------
-- "One court per bracket" for a category's pools. Null = off (pools share the
-- category's courts). An object = on: {} assigns courts in turn (A→1st court,
-- B→2nd, …, wrapping around), {"A": 1, "D": 3} pins those letters. Queue
-- order only (utils/bracketSets.js): nothing is stored on the matches.
alter table categories add column if not exists bracket_courts jsonb;
alter table categories drop constraint if exists categories_bracket_courts_object;
alter table categories add constraint categories_bracket_courts_object
  check (bracket_courts is null or jsonb_typeof(bracket_courts) = 'object');

-- "Start over" on the Match List: deletes a category's whole match list (and
-- its playoff bracket's teams) so it can be generated fresh. Only while no
-- match in the category has been started or scored; one transaction, so a
-- match started by another organizer meanwhile makes it refuse rather than
-- half-delete. Returns how many matches were deleted.
create or replace function reset_category_matchlist(p_category_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_count integer;
begin
  select e.* into v_event from categories c join events e on e.id = c.event_id where c.id = p_category_id;
  if not found then
    raise exception 'Category not found';
  end if;
  if not (v_event.organizer_id = auth.uid() or has_event_permission(v_event.id, 'brackets') or has_event_permission(v_event.id, 'matchlist')) then
    raise exception 'You don''t have permission to change this match list' using errcode = '42501';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished and locked.' using errcode = 'check_violation';
  end if;

  perform 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = p_category_id for update of m;
  if exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id
    where b.category_id = p_category_id
      and (m.started_at is not null or m.score_a is not null or m.score_b is not null or m.status = 'in_progress')
  ) then
    raise exception 'Some matches in this category have already been started or scored, so the match list can''t be started over. Use Update match list instead.'
      using errcode = 'check_violation';
  end if;

  delete from matches m using brackets b where b.id = m.bracket_id and b.category_id = p_category_id;
  get diagnostics v_count = row_count;
  delete from teams t using brackets b where b.id = t.bracket_id and b.category_id = p_category_id and b.kind = 'playoff';
  return v_count;
end;
$$;

revoke all on function reset_category_matchlist(uuid) from public, anon;
grant execute on function reset_category_matchlist(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- TIE-BREAKERS AND MATCH ORDER
-- ----------------------------------------------------------------------------
-- categories.tie_breakers: the round-robin tie-breakers after matches won,
-- in order, as an array of keys (utils/standings.js TIE_BREAKERS). Null =
-- the standard order used before this setting existed (fewest losses, point
-- differential, points scored), so existing categories rank exactly as
-- before.
alter table categories add column if not exists tie_breakers jsonb;
alter table categories drop constraint if exists categories_tie_breakers_array;
alter table categories add constraint categories_tie_breakers_array
  check (tie_breakers is null or jsonb_typeof(tie_breakers) = 'array');

-- categories.match_sequences: the round-robin match order used for this
-- category's pools, by team count: {"5": [[1,2],[3,4],...]} where numbers
-- are a team's position in its own bracket. Null / a missing team count =
-- the automatic order. Saved when the match list is generated, so "Start
-- over" regenerates the same order.
alter table categories add column if not exists match_sequences jsonb;
alter table categories drop constraint if exists categories_match_sequences_object;
alter table categories add constraint categories_match_sequences_object
  check (match_sequences is null or jsonb_typeof(match_sequences) = 'object');

-- profiles.match_sequences: the organizer's own library of match orders, by
-- team count (same shape), offered for every new category. Only the owner
-- reads/writes it (existing profiles policies).
alter table profiles add column if not exists match_sequences jsonb;
alter table profiles drop constraint if exists profiles_match_sequences_object;
alter table profiles add constraint profiles_match_sequences_object
  check (match_sequences is null or jsonb_typeof(match_sequences) = 'object');

-- ----------------------------------------------------------------------------
-- UMPIRE PHONES
-- ----------------------------------------------------------------------------

-- One phone link per umpire. The token in the link is long and random; the
-- PIN is a second check in case a photo of the QR code gets around. Wrong
-- PINs lock the link for 10 minutes after 5 tries. The token and PIN are
-- kept so the organizer can show them again (an umpire who forgot the PIN);
-- clients never read this table directly, only through the RPCs below.
create table if not exists umpire_access (
  umpire_id uuid primary key references umpires(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  token text not null unique,
  pin text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);
alter table umpire_access enable row level security;
revoke all on umpire_access from anon, authenticated;

-- A signed-in phone. Only the sha256 of the session key is stored.
create table if not exists umpire_sessions (
  session_hash text primary key,
  umpire_id uuid not null references umpires(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists umpire_sessions_by_umpire on umpire_sessions (umpire_id);
alter table umpire_sessions enable row level security;
revoke all on umpire_sessions from anon, authenticated;

-- matches: which phone umpire has it, where that phone is in its flow
-- (sent = waiting for the umpire to start, scoring = points coming in), the
-- latest live score from the phone ({a, b, call, server, seq}; seq only ever
-- goes up, so a late, out-of-order update is ignored) and who closed it.
alter table matches add column if not exists umpire_id uuid references umpires(id) on delete set null;
alter table matches add column if not exists umpire_stage text;
alter table matches drop constraint if exists matches_umpire_stage_check;
alter table matches add constraint matches_umpire_stage_check check (umpire_stage is null or umpire_stage in ('sent', 'scoring'));
alter table matches add column if not exists live_score jsonb;
alter table matches add column if not exists live_updated_at timestamptz;
alter table matches add column if not exists finished_by text;
alter table matches drop constraint if exists matches_finished_by_check;
alter table matches add constraint matches_finished_by_check check (finished_by is null or finished_by in ('organizer', 'umpire'));
create index if not exists matches_live_umpire on matches (umpire_id) where umpire_stage is not null;

-- The winner's signature, as a PNG data URL (small: a few KB to ~60 KB).
create table if not exists match_signatures (
  match_id uuid not null references matches(id) on delete cascade,
  team_id uuid references teams(id) on delete set null,
  signer_name text not null,
  signature_png text not null check (length(signature_png) <= 300000),
  signed_at timestamptz not null default now(),
  primary key (match_id)
);
alter table match_signatures enable row level security;
revoke insert, update, delete on match_signatures from anon, authenticated;
drop policy if exists "match_signatures_event_read" on match_signatures;
create policy "match_signatures_event_read" on match_signatures for select to authenticated
  using (exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id join events e on e.id = c.event_id
    where m.id = match_signatures.match_id and (e.organizer_id = (select auth.uid()) or has_event_permission(e.id, 'member'))
  ));

-- Every rally of a phone-scored match, for disputes and serve stats.
create table if not exists match_score_logs (
  match_id uuid primary key references matches(id) on delete cascade,
  setup jsonb not null,
  rally_log jsonb not null,
  created_at timestamptz not null default now()
);
alter table match_score_logs enable row level security;
revoke insert, update, delete on match_score_logs from anon, authenticated;
drop policy if exists "match_score_logs_event_read" on match_score_logs;
create policy "match_score_logs_event_read" on match_score_logs for select to authenticated
  using (exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id join events e on e.id = c.event_id
    where m.id = match_score_logs.match_id and (e.organizer_id = (select auth.uid()) or has_event_permission(e.id, 'member'))
  ));

-- A match leaving the court (finished, canceled, sent back) is no longer the
-- phone's to score; a result being cleared also drops its signature + log.
create or replace function matches_umpire_flow_reset()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'in_progress' and new.status <> 'in_progress' then
    new.umpire_stage := null;
    new.live_score := null;
  end if;
  if new.status <> 'completed' then
    new.finished_by := null;
  elsif old.finished_by = 'umpire' and new.finished_by = 'umpire'
        and (new.score_a, new.score_b, new.winner_team_id) is distinct from (old.score_a, old.score_b, old.winner_team_id) then
    -- The organizer corrected a phone result: it's theirs now, and the
    -- winner's signature (for the old score) no longer vouches for it.
    new.finished_by := 'organizer';
  end if;
  return new;
end;
$$;
drop trigger if exists matches_umpire_flow_reset on matches;
create trigger matches_umpire_flow_reset before update of status, score_a, score_b, winner_team_id on matches
  for each row execute function matches_umpire_flow_reset();

create or replace function matches_drop_signoff_on_reset()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status = 'completed' and new.status <> 'completed' then
    delete from match_signatures where match_id = new.id;
    delete from match_score_logs where match_id = new.id;
  elsif old.finished_by = 'umpire' and new.finished_by = 'organizer' then
    -- Score corrected by the organizer: the signature was for the old one.
    delete from match_signatures where match_id = new.id;
  end if;
  return null;
end;
$$;
drop trigger if exists matches_drop_signoff_on_reset on matches;
create trigger matches_drop_signoff_on_reset after update of status, score_a, score_b, winner_team_id on matches
  for each row execute function matches_drop_signoff_on_reset();

-- Organizer finishes through sync_finish_match / sync_log_score mark nothing;
-- null finished_by on a completed match means "the organizer's devices".

-- ---- helpers ---------------------------------------------------------------

create or replace function can_manage_umpires(p_event_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (select 1 from events e where e.id = p_event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'umpires')));
$$;
revoke all on function can_manage_umpires(uuid) from public, anon;
grant execute on function can_manage_umpires(uuid) to authenticated;

-- The umpire a phone's session belongs to, or null when the session is
-- unknown/expired, the link was turned off, or the event is finished.
create or replace function umpire_from_session(p_session text)
returns uuid
language sql
security definer
set search_path = public, extensions
stable
as $$
  select s.umpire_id
  from umpire_sessions s
  join umpire_access a on a.umpire_id = s.umpire_id
  join events e on e.id = a.event_id
  where s.session_hash = encode(extensions.digest(coalesce(p_session, ''), 'sha256'), 'hex')
    and s.expires_at > now()
    and e.status <> 'finished';
$$;
revoke all on function umpire_from_session(text) from public, anon, authenticated;

-- ---- organizer side --------------------------------------------------------

-- Returns the umpire's phone link token + PIN, creating them the first time.
-- p_reset: 'pin' = new PIN (signed-in phones stay in), 'link' = new link and
-- PIN (every phone on the old link is signed out).
create or replace function get_umpire_access(p_umpire_id uuid, p_reset text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_event uuid;
  v_row umpire_access;
  v_pin text := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 10000))::text, 4, '0');
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  select event_id into v_event from umpires where id = p_umpire_id;
  if v_event is null or not can_manage_umpires(v_event) then
    raise exception 'not authorized';
  end if;

  if p_reset = 'link' then
    delete from umpire_push_subscriptions where umpire_id = p_umpire_id;
    delete from umpire_sessions where umpire_id = p_umpire_id;
    delete from umpire_access where umpire_id = p_umpire_id;
  end if;

  insert into umpire_access (umpire_id, event_id, token, pin)
  values (p_umpire_id, v_event, v_token, v_pin)
  on conflict (umpire_id) do update
    set pin = case when p_reset = 'pin' then excluded.pin else umpire_access.pin end,
        failed_attempts = case when p_reset = 'pin' then 0 else umpire_access.failed_attempts end,
        locked_until = case when p_reset = 'pin' then null else umpire_access.locked_until end
  returning * into v_row;

  return jsonb_build_object('token', v_row.token, 'pin', v_row.pin, 'last_seen_at', v_row.last_seen_at);
end;
$$;
revoke all on function get_umpire_access(uuid, text) from public, anon;
grant execute on function get_umpire_access(uuid, text) to authenticated;

create or replace function revoke_umpire_access(p_umpire_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
begin
  select event_id into v_event from umpires where id = p_umpire_id;
  if v_event is null or not can_manage_umpires(v_event) then
    raise exception 'not authorized';
  end if;
  delete from umpire_push_subscriptions where umpire_id = p_umpire_id;
  delete from umpire_sessions where umpire_id = p_umpire_id;
  delete from umpire_access where umpire_id = p_umpire_id;
end;
$$;
revoke all on function revoke_umpire_access(uuid) from public, anon;
grant execute on function revoke_umpire_access(uuid) to authenticated;

-- Which umpires have a phone link (and when each phone last checked in), for
-- the Umpires page and the Start match popup. Readable by anyone who can see
-- the match list, since that's who sends matches to phones.
create or replace function list_umpire_phones(p_event_id uuid)
returns table (umpire_id uuid, last_seen_at timestamptz)
language sql
security definer
set search_path = public
stable
as $$
  select a.umpire_id, a.last_seen_at
  from umpire_access a
  where a.event_id = p_event_id
    and exists (select 1 from events e where e.id = p_event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'member')));
$$;
revoke all on function list_umpire_phones(uuid) from public, anon;
grant execute on function list_umpire_phones(uuid) to authenticated;

-- Starts a match on a court and hands it to an umpire's phone. Same checks
-- and court lock as sync_start_match (which it calls), plus: the umpire has
-- a phone link and isn't already scoring another match.
create or replace function send_match_to_umpire(
  p_operation_id uuid, p_device_id uuid, p_match_id uuid, p_client_ts timestamptz,
  p_court integer, p_umpire_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
  v_umpire umpires;
  v_busy matches;
  v_result jsonb;
  v_match matches;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  select c.event_id into v_event
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
  where m.id = p_match_id;

  select * into v_umpire from umpires where id = p_umpire_id and event_id = v_event;
  if v_umpire.id is null or not exists (select 1 from umpire_access where umpire_id = p_umpire_id) then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match), 'reason', 'This umpire has no phone link yet. Set one up on the Umpires page.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('umpire:' || p_umpire_id, 0));
  if v_umpire.away_since is not null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match),
      'reason', v_umpire.name || ' is on a break (' || upper(v_umpire.away_reason) || '). End their break on the Umpires page first.');
  end if;
  select * into v_busy from matches where umpire_id = p_umpire_id and umpire_stage is not null and status = 'in_progress' and id <> p_match_id limit 1;
  if v_busy.id is not null then
    select * into v_match from matches where id = p_match_id;
    return jsonb_build_object('status', 'rejected_invalid_state', 'match', to_jsonb(v_match),
      'reason', v_umpire.name || ' is still scoring Court ' || coalesce(v_busy.court::text, '?') || '.');
  end if;

  v_result := sync_start_match(p_operation_id, p_device_id, p_match_id, p_client_ts, p_court, v_umpire.name);
  if v_result->>'status' = 'applied' then
    update matches set umpire_id = p_umpire_id, umpire_stage = 'sent', live_score = null, live_updated_at = null
    where id = p_match_id
    returning * into v_match;
    perform on_deck_repick(d.id, p_umpire_id) from umpire_on_deck d
    where d.umpire_id = p_umpire_id and d.status = 'waiting' and d.match_id <> p_match_id;
    v_result := jsonb_set(v_result, '{match}', to_jsonb(v_match));
  end if;
  return v_result;
end;
$$;
revoke all on function send_match_to_umpire(uuid, uuid, uuid, timestamptz, integer, uuid) from public, anon;
grant execute on function send_match_to_umpire(uuid, uuid, uuid, timestamptz, integer, uuid) to authenticated;

-- ---- umpire phone (no account: anon + session key) -------------------------

-- Never raises for a wrong PIN: the attempt counter has to survive, and a
-- raised error would roll it back.
create or replace function umpire_sign_in(p_token text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_access umpire_access;
  v_session text := encode(extensions.gen_random_bytes(32), 'hex');
  v_umpire_name text;
  v_event events;
begin
  select * into v_access from umpire_access where token = coalesce(p_token, '') for update;
  if v_access.umpire_id is null then
    return jsonb_build_object('ok', false, 'error', 'This umpire link is no longer active. Ask the organizer for a new one.');
  end if;
  select * into v_event from events where id = v_access.event_id;
  if v_event.status = 'finished' then
    return jsonb_build_object('ok', false, 'error', 'This event has finished.');
  end if;
  if v_access.locked_until is not null and v_access.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'Too many wrong PINs. Try again in ' || ceil(extract(epoch from v_access.locked_until - now()) / 60)::int || ' min, or ask the organizer.');
  end if;
  if coalesce(p_pin, '') <> v_access.pin then
    update umpire_access
    set failed_attempts = case when failed_attempts + 1 >= 5 then 0 else failed_attempts + 1 end,
        locked_until = case when failed_attempts + 1 >= 5 then now() + interval '10 minutes' else null end
    where umpire_id = v_access.umpire_id;
    return jsonb_build_object('ok', false, 'error',
      case when v_access.failed_attempts + 1 >= 5 then 'Too many wrong PINs. Try again in 10 min, or ask the organizer.'
           else 'Wrong PIN. ' || (5 - v_access.failed_attempts - 1) || case when v_access.failed_attempts = 3 then ' try left.' else ' tries left.' end end);
  end if;

  update umpire_access set failed_attempts = 0, locked_until = null, last_seen_at = now() where umpire_id = v_access.umpire_id;
  delete from umpire_sessions where umpire_id = v_access.umpire_id and expires_at < now();
  insert into umpire_sessions (session_hash, umpire_id, expires_at)
  values (encode(extensions.digest(v_session, 'sha256'), 'hex'), v_access.umpire_id, now() + interval '3 days');
  select name into v_umpire_name from umpires where id = v_access.umpire_id;

  return jsonb_build_object('ok', true, 'session', v_session, 'umpire_name', v_umpire_name, 'event_name', v_event.name);
end;
$$;
revoke all on function umpire_sign_in(text, text) from public;
grant execute on function umpire_sign_in(text, text) to anon, authenticated;

-- umpire_current_match (what the phone shows): see "umpire phone alerts" at the end.

-- The phone's latest point score. Returns closed = true when the match is no
-- longer this phone's (organizer finished/canceled it), so the phone stops.
create or replace function umpire_push_live(p_session text, p_match_id uuid, p_live jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_count int;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if p_live is null or jsonb_typeof(p_live) <> 'object' or length(p_live::text) > 2000 then
    return jsonb_build_object('ok', false, 'error', 'bad_score');
  end if;
  if not exists (select 1 from matches where id = p_match_id and umpire_id = v_umpire and umpire_stage is not null and status = 'in_progress') then
    return jsonb_build_object('ok', true, 'closed', true);
  end if;
  -- A score push is also a sign of life for the organizer's "no signal" badge.
  update umpire_access set last_seen_at = now()
  where umpire_id = v_umpire and (last_seen_at is null or last_seen_at < now() - interval '15 seconds');
  update matches
  set live_score = p_live, live_updated_at = now(), umpire_stage = 'scoring'
  where id = p_match_id
    and coalesce((live_score->>'seq')::bigint, -1) < coalesce((p_live->>'seq')::bigint, 0);
  get diagnostics v_count = row_count;
  -- Two points from game point (9 of 11): line up the next umpire for this
  -- court (see AUTO-ASSIGN below; a no-op when it's off or already done).
  if v_count > 0 and greatest(coalesce((p_live->>'a')::int, 0), coalesce((p_live->>'b')::int, 0))
       >= coalesce(nullif(p_live->>'target', '')::int, 11) - 2 then
    perform line_up_next_umpire(p_match_id, v_umpire);
  end if;
  return jsonb_build_object('ok', true, 'closed', false, 'applied', v_count > 0);
end;
$$;
revoke all on function umpire_push_live(text, uuid, jsonb) from public;
grant execute on function umpire_push_live(text, uuid, jsonb) to anon, authenticated;

-- Game over: the winner has signed. Completes the match exactly as an
-- organizer finish does (same columns, same sync_operations ledger so an
-- older offline organizer write can't overwrite it), stores the signature
-- and rally log, and marks it finished_by = 'umpire' so organizer screens
-- can announce it. Safe to resend: the same operation id is a no-op.
create or replace function umpire_submit_result(
  p_session text, p_match_id uuid, p_operation_id uuid, p_client_ts timestamptz,
  p_score_a integer, p_score_b integer, p_signer_name text, p_signature_png text,
  p_setup jsonb, p_rally_log jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_match matches;
  v_winner uuid;
  v_last_client_ts timestamptz;
  v_seconds int;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if exists (select 1 from sync_operations where operation_id = p_operation_id) then
    return jsonb_build_object('ok', true, 'replay', true);
  end if;
  if p_score_a is null or p_score_b is null or p_score_a < 0 or p_score_b < 0 or p_score_a = p_score_b or greatest(p_score_a, p_score_b) > 99 then
    return jsonb_build_object('ok', false, 'error', 'The score must have a winner.');
  end if;
  if coalesce(trim(p_signer_name), '') = '' or length(p_signer_name) > 120 then
    return jsonb_build_object('ok', false, 'error', 'Pick who is signing.');
  end if;
  if p_signature_png is null or p_signature_png not like 'data:image/png;base64,%' or length(p_signature_png) > 300000 then
    return jsonb_build_object('ok', false, 'error', 'The signature is missing. Please sign again.');
  end if;
  if length(coalesce(p_rally_log, '[]'::jsonb)::text) > 200000 or length(coalesce(p_setup, '{}'::jsonb)::text) > 10000 then
    return jsonb_build_object('ok', false, 'error', 'Score log too large.');
  end if;

  select * into v_match from matches where id = p_match_id for update;
  if v_match.id is null or v_match.umpire_id is distinct from v_umpire or v_match.umpire_stage is null or v_match.status <> 'in_progress' then
    return jsonb_build_object('ok', false, 'closed', true, 'error', 'This match was already closed by the organizer.');
  end if;

  select client_ts into v_last_client_ts from sync_operations
  where match_id = p_match_id and operation_type in ('finish', 'log_score', 'clear_result')
  order by client_ts desc limit 1;
  if v_last_client_ts is not null and v_last_client_ts > p_client_ts then
    return jsonb_build_object('ok', false, 'closed', true, 'error', 'A newer result for this match was already saved.');
  end if;

  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (p_operation_id, v_umpire, p_match_id, 'finish', p_client_ts);

  v_winner := case when p_score_a > p_score_b then v_match.team_a_id else v_match.team_b_id end;
  v_seconds := coalesce(v_match.accumulated_seconds, 0)
    + coalesce(extract(epoch from now() - v_match.running_since)::int, 0);

  insert into match_signatures (match_id, team_id, signer_name, signature_png)
  values (p_match_id, v_winner, trim(p_signer_name), p_signature_png)
  on conflict (match_id) do update set team_id = excluded.team_id, signer_name = excluded.signer_name, signature_png = excluded.signature_png, signed_at = now();
  insert into match_score_logs (match_id, setup, rally_log)
  values (p_match_id, coalesce(p_setup, '{}'::jsonb), coalesce(p_rally_log, '[]'::jsonb))
  on conflict (match_id) do update set setup = excluded.setup, rally_log = excluded.rally_log, created_at = now();

  update matches
  set status = 'completed', result_type = 'played', auto_forfeit_team_id = null,
      score_a = p_score_a, score_b = p_score_b, winner_team_id = v_winner,
      duration_minutes = greatest(1, ceil(v_seconds / 60.0)::int), running_since = null, finished_at = now(),
      finished_by = 'umpire'
  where id = p_match_id
  returning * into v_match;

  return jsonb_build_object('ok', true, 'match_id', v_match.id);
end;
$$;
revoke all on function umpire_submit_result(text, uuid, uuid, timestamptz, integer, integer, text, text, jsonb, jsonb) from public;
grant execute on function umpire_submit_result(text, uuid, uuid, timestamptz, integer, integer, text, text, jsonb, jsonb) to anon, authenticated;

-- ---- match settings per category + phone notifications ---------------------

-- What the umpire's phone plays to, set by the organizer per category:
-- {"pool": {"target": 11, "timeouts": 2}, "knockout": {"target": 15, "timeouts": 2}}
-- (always win by 2). Null / a missing part = game to 11, 2 timeouts. Single
-- elimination categories use "knockout" for every match.
alter table categories add column if not exists umpire_settings jsonb;
alter table categories drop constraint if exists categories_umpire_settings_object;
alter table categories add constraint categories_umpire_settings_object
  check (umpire_settings is null or jsonb_typeof(umpire_settings) = 'object');

-- A phone's notification subscription (Web Push), so a new match reaches an
-- umpire who switched to another app. One row per phone/browser.
create table if not exists umpire_push_subscriptions (
  endpoint text primary key,
  umpire_id uuid not null references umpires(id) on delete cascade,
  subscription jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists umpire_push_by_umpire on umpire_push_subscriptions (umpire_id);
alter table umpire_push_subscriptions enable row level security;
revoke all on umpire_push_subscriptions from anon, authenticated;

-- umpire_save_push: see "umpire phone alerts" at the end.

-- For /api/notify-umpire, called with the organizer's own login right after
-- sending a match: where to send the notification and what it says. Only
-- someone who can edit the match gets anything back.
create or replace function umpire_push_targets(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v jsonb;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  select jsonb_build_object(
    'token', a.token,
    'court', m.court,
    'category_name', c.name,
    'team_a', coalesce(ta.player1_name || coalesce(' / ' || ta.player2_name, ''), 'Team A'),
    'team_b', coalesce(tb.player1_name || coalesce(' / ' || tb.player2_name, ''), 'Team B'),
    'subscriptions', coalesce((select jsonb_agg(ps.subscription) from umpire_push_subscriptions ps where ps.umpire_id = m.umpire_id), '[]'::jsonb))
  into v
  from matches m
  join brackets b on b.id = m.bracket_id
  join categories c on c.id = b.category_id
  join umpire_access a on a.umpire_id = m.umpire_id
  left join teams ta on ta.id = m.team_a_id
  left join teams tb on tb.id = m.team_b_id
  where m.id = p_match_id and m.umpire_stage is not null and m.status = 'in_progress';
  return v;
end;
$$;
revoke all on function umpire_push_targets(uuid) from public, anon;
grant execute on function umpire_push_targets(uuid) to authenticated;

-- A subscription the push service says is gone (phone unsubscribed).
create or replace function forget_umpire_push(p_match_id uuid, p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  delete from umpire_push_subscriptions ps
  using matches m
  where m.id = p_match_id and ps.umpire_id = m.umpire_id and ps.endpoint = p_endpoint;
end;
$$;
revoke all on function forget_umpire_push(uuid, text) from public, anon;
grant execute on function forget_umpire_push(uuid, text) to authenticated;

-- ---- umpire breaks (BRB / CR / Break / Lunch / Other) ----------------------

-- An umpire's current break, set from their phone or by the organizer. While
-- it is set the umpire can't be sent a match. Each break is also kept in
-- umpire_breaks so the organizer can see how many and how long.
alter table umpires add column if not exists away_reason text;
alter table umpires add column if not exists away_note text;
alter table umpires add column if not exists away_since timestamptz;
alter table umpires add column if not exists away_planned_minutes integer;
alter table umpires add column if not exists away_set_by text;
alter table umpires drop constraint if exists umpires_away_valid;
alter table umpires add constraint umpires_away_valid check (
  (away_reason is null and away_since is null)
  or (away_reason in ('brb', 'cr', 'break', 'lunch', 'other') and away_since is not null
      and coalesce(away_planned_minutes, 0) between 0 and 240
      and coalesce(away_set_by, 'organizer') in ('umpire', 'organizer')
      and length(coalesce(away_note, '')) <= 60));

create table if not exists umpire_breaks (
  id uuid primary key default gen_random_uuid(),
  umpire_id uuid not null references umpires(id) on delete cascade,
  event_id uuid not null references events(id) on delete cascade,
  reason text not null,
  note text,
  planned_minutes integer,
  started_at timestamptz not null,
  started_by text,
  ended_at timestamptz,
  ended_by text
);
create index if not exists umpire_breaks_by_event on umpire_breaks (event_id, started_at desc);
create unique index if not exists umpire_breaks_one_open on umpire_breaks (umpire_id) where ended_at is null;
alter table umpire_breaks enable row level security;
revoke all on umpire_breaks from anon;
revoke insert, update, delete on umpire_breaks from authenticated;
drop policy if exists "umpire_breaks_read" on umpire_breaks;
create policy "umpire_breaks_read" on umpire_breaks for select
  using (exists (select 1 from events e where e.id = umpire_breaks.event_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'umpires'))));
grant select on umpire_breaks to authenticated;

-- Keeps the log in step with umpires.away_*, whoever changes it. The phone
-- RPCs set dm.away_actor = 'umpire'; anything else counts as the organizer.
create or replace function umpires_log_breaks()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := coalesce(nullif(current_setting('dm.away_actor', true), ''), 'organizer');
begin
  if new.away_since is distinct from old.away_since then
    if old.away_since is not null then
      update umpire_breaks set ended_at = now(), ended_by = v_actor
      where umpire_id = old.id and ended_at is null;
    end if;
    if new.away_since is not null then
      new.away_set_by := v_actor;
      insert into umpire_breaks (umpire_id, event_id, reason, note, planned_minutes, started_at, started_by)
      values (new.id, new.event_id, new.away_reason, new.away_note, new.away_planned_minutes, new.away_since, v_actor);
    end if;
  elsif new.away_since is not null and (new.away_reason, new.away_note, new.away_planned_minutes) is distinct from (old.away_reason, old.away_note, old.away_planned_minutes) then
    update umpire_breaks set reason = new.away_reason, note = new.away_note, planned_minutes = new.away_planned_minutes
    where umpire_id = new.id and ended_at is null;
  end if;
  return new;
end;
$$;
drop trigger if exists umpires_log_breaks on umpires;
create trigger umpires_log_breaks
  before update of away_reason, away_note, away_since, away_planned_minutes on umpires
  for each row execute function umpires_log_breaks();

create or replace function umpire_away_json(p_umpire_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when u.away_since is null then null else jsonb_build_object(
    'reason', u.away_reason, 'note', u.away_note, 'since', u.away_since,
    'planned_minutes', u.away_planned_minutes, 'set_by', u.away_set_by) end
  from umpires u where u.id = p_umpire_id;
$$;
revoke all on function umpire_away_json(uuid) from public, anon, authenticated;

-- Phone: "I'm taking a break". Not while the umpire has a match open.
create or replace function umpire_set_away(p_session text, p_reason text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_minutes integer;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  v_minutes := case p_reason when 'brb' then 5 when 'cr' then 5 when 'break' then 15 when 'lunch' then 30 when 'other' then 10 end;
  if v_minutes is null then
    return jsonb_build_object('ok', false, 'error', 'bad_reason');
  end if;
  if exists (select 1 from matches where umpire_id = v_umpire and umpire_stage is not null and status = 'in_progress') then
    return jsonb_build_object('ok', false, 'error', 'busy', 'message', 'Finish your match first.');
  end if;
  perform set_config('dm.away_actor', 'umpire', true);
  update umpires set away_reason = p_reason, away_note = nullif(left(btrim(coalesce(p_note, '')), 60), ''),
    away_since = case when away_since is null then now() else away_since end,
    away_planned_minutes = v_minutes
  where id = v_umpire;
  perform set_config('dm.away_actor', '', true);
  return jsonb_build_object('ok', true, 'away', umpire_away_json(v_umpire), 'server_now', now());
end;
$$;
revoke all on function umpire_set_away(text, text, text) from public;
grant execute on function umpire_set_away(text, text, text) to anon, authenticated;

create or replace function umpire_end_away(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  perform set_config('dm.away_actor', 'umpire', true);
  update umpires set away_reason = null, away_note = null, away_since = null, away_planned_minutes = null, away_set_by = null
  where id = v_umpire and away_since is not null;
  perform set_config('dm.away_actor', '', true);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_end_away(text) from public;
grant execute on function umpire_end_away(text) to anon, authenticated;

-- ---- help requests + medical timeouts ---------------------------------------

-- An umpire calls the head umpire / organizer from the phone ("assist", with
-- a topic), or starts a medical timeout (15 min, for one team) during a
-- match. Organizer + staff with the Match List or Umpires permission see
-- them on every event page, mark "On my way" and "Resolved".
create table if not exists umpire_requests (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  umpire_id uuid not null references umpires(id) on delete cascade,
  match_id uuid references matches(id) on delete set null,
  court integer,
  kind text not null check (kind in ('assist', 'medical')),
  topic text check (topic is null or topic in ('rules', 'dispute', 'conduct', 'equipment', 'other')),
  team text check (team is null or team in ('A', 'B')),
  team_name text,
  note text check (note is null or length(note) <= 120),
  minutes integer,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by text,
  resolved_at timestamptz,
  resolved_by text,
  cancelled boolean not null default false
);
create index if not exists umpire_requests_by_event on umpire_requests (event_id, created_at desc);
create unique index if not exists umpire_requests_one_open on umpire_requests (umpire_id, kind) where resolved_at is null;
alter table umpire_requests enable row level security;
revoke all on umpire_requests from anon, authenticated;

create or replace function can_handle_umpire_requests(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from events e where e.id = p_event_id
    and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'matchlist') or has_event_permission(e.id, 'umpires')));
$$;
revoke all on function can_handle_umpire_requests(uuid) from public, anon;
grant execute on function can_handle_umpire_requests(uuid) to authenticated;

create or replace function umpire_request_json(r umpire_requests)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  -- Plus the match it happened in (teams and the live score), so whoever
  -- responds knows the situation before walking over.
  select to_jsonb(r) || jsonb_build_object(
    'umpire_name', (select name from umpires where id = r.umpire_id),
    'team_a_name', (select coalesce(t.player1_name || coalesce(' / ' || t.player2_name, ''), 'Team A') from matches m join teams t on t.id = m.team_a_id where m.id = r.match_id),
    'team_b_name', (select coalesce(t.player1_name || coalesce(' / ' || t.player2_name, ''), 'Team B') from matches m join teams t on t.id = m.team_b_id where m.id = r.match_id),
    'live_score', (select m.live_score from matches m where m.id = r.match_id and m.status = 'in_progress'),
    'category_name', (select c.name from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id where m.id = r.match_id));
$$;
revoke all on function umpire_request_json(umpire_requests) from public, anon, authenticated;

-- Phone: ask for help / start a medical timeout. One open request of each
-- kind per umpire; asking again returns the open one.
-- p_started_at: when the phone started it (server time), for a call queued
-- while the phone had no signal; trusted only within the last 30 minutes.
drop function if exists umpire_request_help(text, text, text, text, text);
create or replace function umpire_request_help(p_session text, p_kind text, p_topic text default null, p_team text default null, p_note text default null, p_started_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_event uuid;
  v_match matches;
  v_req umpire_requests;
  v_team_name text;
  v_minutes int;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if p_kind not in ('assist', 'medical') then
    return jsonb_build_object('ok', false, 'error', 'bad_kind');
  end if;
  select event_id into v_event from umpires where id = v_umpire;
  select * into v_match from matches
  where umpire_id = v_umpire and umpire_stage is not null and status = 'in_progress'
  order by started_at desc limit 1;
  if p_kind = 'medical' then
    if v_match.id is null then
      return jsonb_build_object('ok', false, 'error', 'no_match', 'message', 'A medical timeout needs a match in progress.');
    end if;
    if p_team not in ('A', 'B') then
      return jsonb_build_object('ok', false, 'error', 'bad_team');
    end if;
    select coalesce(t.player1_name || coalesce(' / ' || t.player2_name, ''), 'Team ' || p_team) into v_team_name
    from teams t where t.id = case p_team when 'A' then v_match.team_a_id else v_match.team_b_id end;
    select case when c.umpire_settings->>'medical_minutes' in ('5', '10', '15') then (c.umpire_settings->>'medical_minutes')::int end
    into v_minutes
    from brackets b join categories c on c.id = b.category_id where b.id = v_match.bracket_id;
  elsif p_topic is null or p_topic not in ('rules', 'dispute', 'conduct', 'equipment', 'other') then
    return jsonb_build_object('ok', false, 'error', 'bad_topic');
  end if;

  select * into v_req from umpire_requests where umpire_id = v_umpire and kind = p_kind and resolved_at is null;
  if v_req.id is null then
    insert into umpire_requests (event_id, umpire_id, match_id, court, kind, topic, team, team_name, note, minutes, created_at)
    values (v_event, v_umpire, v_match.id, v_match.court, p_kind,
      case when p_kind = 'assist' then p_topic end,
      case when p_kind = 'medical' then p_team end,
      v_team_name,
      nullif(left(btrim(coalesce(p_note, '')), 120), ''),
      case when p_kind = 'medical' then coalesce(v_minutes, 15) end,
      least(now(), greatest(coalesce(p_started_at, now()), now() - interval '30 minutes')))
    returning * into v_req;
  end if;
  return jsonb_build_object('ok', true, 'request', umpire_request_json(v_req), 'server_now', now());
end;
$$;
revoke all on function umpire_request_help(text, text, text, text, text, timestamptz) from public;
grant execute on function umpire_request_help(text, text, text, text, text, timestamptz) to anon, authenticated;

-- Phone: cancel a help call, or end a medical timeout (play resumes).
create or replace function umpire_close_request(p_session text, p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  update umpire_requests
  set resolved_at = now(), resolved_by = 'umpire', cancelled = (kind = 'assist' and acknowledged_at is null)
  where id = p_request_id and umpire_id = v_umpire and resolved_at is null;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_close_request(text, uuid) from public;
grant execute on function umpire_close_request(text, uuid) to anon, authenticated;

-- list_umpire_requests (organizer screens): see "umpire phone alerts" at the end.

-- Organizer: "On my way" (ack) or "Resolved" (resolve). The name shown to
-- the umpire is the signed-in person's display name or email.
create or replace function respond_umpire_request(p_request_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req umpire_requests;
  v_name text;
begin
  select * into v_req from umpire_requests where id = p_request_id;
  if v_req.id is null or not can_handle_umpire_requests(v_req.event_id) then
    raise exception 'not authorized for this request';
  end if;
  select coalesce(nullif(p.display_name, ''), split_part(p.email, '@', 1), 'Organizer') into v_name from profiles p where p.id = auth.uid();
  v_name := coalesce(v_name, 'Organizer');
  if p_action = 'ack' then
    update umpire_requests set acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by = coalesce(acknowledged_by, v_name)
    where id = p_request_id and resolved_at is null returning * into v_req;
  elsif p_action = 'resolve' then
    update umpire_requests set resolved_at = now(), resolved_by = v_name,
      acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by = coalesce(acknowledged_by, v_name)
    where id = p_request_id and resolved_at is null returning * into v_req;
  else
    raise exception 'unknown action';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function respond_umpire_request(uuid, text) from public, anon;
grant execute on function respond_umpire_request(uuid, text) to authenticated;

-- ---- auto-assign the next umpire -------------------------------------------

-- With events.auto_assign_umpires on, a phone-scored game that reaches two
-- points from game point (9 of 11, 13 of 15, 19 of 21) lines up a free
-- umpire for that court's next match: their phone shows "You're up next"
-- and the organizer gets an alert. When the game ends the next match goes to
-- that umpire's phone automatically. Organizer + staff with the Match List
-- or Umpires permission turn it on and off during the event.
alter table events add column if not exists auto_assign_umpires boolean not null default false;

-- One row per court hand-over: from_match (the game being played) -> match
-- (the next one on that court) for umpire_id.
--   waiting   umpire lined up, the game is still on
--   no_umpire nobody free yet (retried on every score and when it ends)
--   sent      the next match went to the umpire's phone
--   cancelled turned off, the game was reset, or the organizer stepped in
create table if not exists umpire_on_deck (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  from_match_id uuid not null references matches(id) on delete cascade,
  match_id uuid not null references matches(id) on delete cascade,
  umpire_id uuid references umpires(id) on delete set null,
  court integer,
  status text not null check (status in ('waiting', 'no_umpire', 'sent', 'cancelled')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  pushed_at timestamptz,
  sent_pushed_at timestamptz,
  check (status <> 'waiting' or umpire_id is not null)
);
create unique index if not exists umpire_on_deck_one_per_from on umpire_on_deck (from_match_id) where status in ('waiting', 'no_umpire');
create unique index if not exists umpire_on_deck_one_per_match on umpire_on_deck (match_id) where status in ('waiting', 'no_umpire');
create unique index if not exists umpire_on_deck_one_per_umpire on umpire_on_deck (umpire_id) where status = 'waiting';
create index if not exists umpire_on_deck_by_event on umpire_on_deck (event_id, updated_at desc);
alter table umpire_on_deck enable row level security;
revoke all on umpire_on_deck from anon, authenticated;

-- "Smith / Cruz" for a team id.
create or replace function team_label(p_team_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select t.player1_name || coalesce(' / ' || t.player2_name, '') from teams t where t.id = p_team_id), 'TBD');
$$;
revoke all on function team_label(uuid) from public, anon, authenticated;

-- The court's next match after p_from, in the order the Match List plays
-- them: pool play before knockout, then round -> bracket -> match code. With
-- one court per bracket the same bracket comes first, and another court's
-- bracket (playing, or already lined up there) is never taken. Teams still
-- on another court are skipped.
create or replace function on_deck_next_match(p_from uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  with f as (
    select m.id, m.bracket_id, b.category_id, c.event_id,
      (c.bracket_courts is not null and jsonb_typeof(c.bracket_courts) = 'object') as per_bracket
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where m.id = p_from
  )
  select m.id
  from f
  join brackets b on b.category_id = f.category_id
  join matches m on m.bracket_id = b.id
  where m.status = 'scheduled' and m.id <> f.id
    and m.team_a_id is not null and m.team_b_id is not null
    and not exists (select 1 from umpire_on_deck d where d.match_id = m.id and d.status in ('waiting', 'no_umpire'))
    and not exists (
      select 1 from matches x join brackets xb on xb.id = x.bracket_id join categories xc on xc.id = xb.category_id
      where xc.event_id = f.event_id and x.status = 'in_progress' and x.id <> f.id
        and (x.team_a_id in (m.team_a_id, m.team_b_id) or x.team_b_id in (m.team_a_id, m.team_b_id)))
    and (not f.per_bracket or m.bracket_id = f.bracket_id or (
      not exists (select 1 from matches x where x.bracket_id = m.bracket_id and x.status = 'in_progress' and x.id <> f.id)
      and not exists (select 1 from umpire_on_deck d join matches dm on dm.id = d.match_id
        where dm.bracket_id = m.bracket_id and d.status in ('waiting', 'no_umpire') and d.from_match_id <> f.id)))
  order by (m.playoff_stage is not null), (f.per_bracket and m.bracket_id <> f.bracket_id),
    -- A9 before A10: the number part as a number, like the Match List.
    m.round_number nulls last, b.letter,
    coalesce(nullif(substring(m.match_code from '[0-9]+$'), '')::int, 0), m.match_code
  limit 1;
$$;
revoke all on function on_deck_next_match(uuid) from public, anon, authenticated;

-- A free umpire with a phone link: not on a break, not on a court, not lined
-- up elsewhere. Fewest games first, then the one who finished longest ago
-- (same order as the Match List's umpire picker).
create or replace function on_deck_pick_umpire(p_event uuid, p_exclude uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select u.id
  from umpires u
  join umpire_access a on a.umpire_id = u.id
  left join lateral (
    select count(*) as n, max(m.finished_at) as last_at
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where c.event_id = p_event and m.status = 'completed' and m.result_type = 'played' and m.umpire_name = u.name
      and (u.games_reset_at is null or m.finished_at > u.games_reset_at)
  ) w on true
  where u.event_id = p_event and u.away_since is null and u.id is distinct from p_exclude
    and not exists (
      select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
      where c.event_id = p_event and m.status = 'in_progress' and (m.umpire_id = u.id or m.umpire_name = u.name))
    and not exists (select 1 from umpire_on_deck d where d.umpire_id = u.id and d.status = 'waiting')
  order by w.n, w.last_at nulls first, u.created_at
  limit 1;
$$;
revoke all on function on_deck_pick_umpire(uuid, uuid) from public, anon, authenticated;

-- Hand a lined-up court to someone else (the umpire took a break, was sent
-- another match, or the organizer asked). Nobody free -> no_umpire.
create or replace function on_deck_repick(p_id uuid, p_exclude uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_new uuid;
begin
  select * into v_row from umpire_on_deck where id = p_id and status in ('waiting', 'no_umpire') for update;
  if v_row.id is null then
    return null;
  end if;
  v_new := on_deck_pick_umpire(v_row.event_id, p_exclude);
  update umpire_on_deck
  set umpire_id = v_new, status = case when v_new is null then 'no_umpire' else 'waiting' end,
      pushed_at = case when v_new is distinct from umpire_id then null else pushed_at end, updated_at = now()
  where id = p_id;
  return v_new;
end;
$$;
revoke all on function on_deck_repick(uuid, uuid) from public, anon, authenticated;

-- Line up the next umpire for p_from's court (no-op when auto-assign is off
-- or someone is already lined up). p_exclude: the umpire scoring p_from.
create or replace function line_up_next_umpire(p_from uuid, p_exclude uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from matches;
  v_event uuid;
  v_auto boolean;
  v_row umpire_on_deck;
  v_next uuid;
  v_umpire uuid;
begin
  select * into v_from from matches where id = p_from;
  select c.event_id, e.auto_assign_umpires into v_event, v_auto
  from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
  where b.id = v_from.bracket_id;
  if not coalesce(v_auto, false) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ondeck:' || v_event, 0));
  select * into v_row from umpire_on_deck where from_match_id = p_from and status in ('waiting', 'no_umpire');
  if v_row.status = 'waiting' then
    return;
  end if;
  if v_row.id is not null then
    perform on_deck_repick(v_row.id, p_exclude);
    return;
  end if;
  v_next := on_deck_next_match(p_from);
  if v_next is null then
    return;
  end if;
  v_umpire := on_deck_pick_umpire(v_event, p_exclude);
  insert into umpire_on_deck (event_id, from_match_id, match_id, umpire_id, court, status)
  values (v_event, p_from, v_next, v_umpire, v_from.court, case when v_umpire is null then 'no_umpire' else 'waiting' end);
end;
$$;
revoke all on function line_up_next_umpire(uuid, uuid) from public, anon, authenticated;

-- The game on p_from's court just ended: send the next match to whoever is
-- lined up (lining someone up now if nobody was -- the umpire who just
-- finished counts as free). Starts it exactly as Start match does.
create or replace function send_on_deck_match(p_from uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_umpire umpires;
begin
  perform line_up_next_umpire(p_from, null);
  select * into v_row from umpire_on_deck where from_match_id = p_from and status in ('waiting', 'no_umpire') for update;
  if v_row.id is null or v_row.status <> 'waiting' then
    return;
  end if;

  select * into v_umpire from umpires where id = v_row.umpire_id;
  if v_umpire.away_since is not null or not exists (select 1 from umpire_access where umpire_id = v_umpire.id) or exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where c.event_id = v_row.event_id and m.status = 'in_progress' and (m.umpire_id = v_umpire.id or m.umpire_name = v_umpire.name)
  ) then
    if on_deck_repick(v_row.id, v_umpire.id) is null then
      return;
    end if;
    select * into v_row from umpire_on_deck where id = v_row.id;
    select * into v_umpire from umpires where id = v_row.umpire_id;
  end if;

  if v_row.court is not null then
    perform pg_advisory_xact_lock(hashtextextended('court:' || v_row.event_id || ':' || v_row.court, 0));
    if exists (
      select 1 from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
      where c.event_id = v_row.event_id and m.court = v_row.court and m.status = 'in_progress'
    ) then
      update umpire_on_deck set status = 'cancelled', note = 'court_busy', updated_at = now() where id = v_row.id;
      return;
    end if;
  end if;

  update umpire_on_deck set status = 'sent', updated_at = now() where id = v_row.id;
  insert into sync_operations (operation_id, device_id, match_id, operation_type, client_ts)
  values (gen_random_uuid(), v_row.id, v_row.match_id, 'start', now());
  update matches
  set status = 'in_progress', started_at = now(), running_since = now(), accumulated_seconds = 0,
      court = v_row.court, umpire_name = v_umpire.name, umpire_id = v_umpire.id, umpire_stage = 'sent',
      live_score = null, live_updated_at = null
  where id = v_row.match_id and status = 'scheduled';
  if not found then
    update umpire_on_deck set status = 'cancelled', note = 'match_gone', updated_at = now() where id = v_row.id;
  end if;
end;
$$;
revoke all on function send_on_deck_match(uuid) from public, anon, authenticated;

-- Game ended -> send the next match; game reset/canceled -> drop its line-up;
-- a lined-up match started some other way -> drop that line-up.
create or replace function matches_on_deck_flow()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status = 'in_progress' and new.status = 'completed' then
    perform send_on_deck_match(new.id);
  elsif old.status = 'in_progress' then
    update umpire_on_deck set status = 'cancelled', note = 'match_reset', updated_at = now()
    where from_match_id = new.id and status in ('waiting', 'no_umpire');
  end if;
  if old.status = 'scheduled' then
    update umpire_on_deck set status = 'cancelled', note = 'started_elsewhere', updated_at = now()
    where match_id = new.id and status in ('waiting', 'no_umpire');
  end if;
  return null;
end;
$$;
drop trigger if exists matches_on_deck_flow on matches;
create trigger matches_on_deck_flow after update of status on matches
  for each row when (old.status is distinct from new.status) execute function matches_on_deck_flow();

-- A lined-up umpire who goes on a break hands the court to someone else.
create or replace function umpires_on_deck_away()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if old.away_since is null and new.away_since is not null then
    for v_id in select id from umpire_on_deck where umpire_id = new.id and status = 'waiting' loop
      perform on_deck_repick(v_id, new.id);
    end loop;
  end if;
  return null;
end;
$$;
drop trigger if exists umpires_on_deck_away on umpires;
create trigger umpires_on_deck_away after update of away_since on umpires
  for each row execute function umpires_on_deck_away();

-- What phones and organizer screens show for a line-up.
create or replace function umpire_on_deck_json(d umpire_on_deck)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(d) || jsonb_build_object(
    'umpire_name', (select name from umpires where id = d.umpire_id),
    'match_code', m.match_code,
    'category_name', c.name,
    'team_a_name', team_label(m.team_a_id),
    'team_b_name', team_label(m.team_b_id),
    'from_score', (select f.live_score from matches f where f.id = d.from_match_id and f.status = 'in_progress'))
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
  where m.id = d.match_id;
$$;
revoke all on function umpire_on_deck_json(umpire_on_deck) from public, anon, authenticated;

-- Organizer: the on/off switch. Turning it off drops every pending line-up.
create or replace function set_auto_assign_umpires(p_event_id uuid, p_on boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_handle_umpire_requests(p_event_id) then
    raise exception 'not authorized for this event';
  end if;
  update events set auto_assign_umpires = coalesce(p_on, false) where id = p_event_id;
  if not coalesce(p_on, false) then
    update umpire_on_deck set status = 'cancelled', note = 'turned_off', updated_at = now()
    where event_id = p_event_id and status in ('waiting', 'no_umpire');
  end if;
  return coalesce(p_on, false);
end;
$$;
revoke all on function set_auto_assign_umpires(uuid, boolean) from public, anon;
grant execute on function set_auto_assign_umpires(uuid, boolean) to authenticated;

-- Organizer: "Pick another" (someone else, or nobody free) or "Cancel".
create or replace function respond_on_deck(p_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_new uuid;
begin
  select * into v_row from umpire_on_deck where id = p_id;
  if v_row.id is null or not can_handle_umpire_requests(v_row.event_id) then
    raise exception 'not authorized for this line-up';
  end if;
  if v_row.status not in ('waiting', 'no_umpire') then
    return jsonb_build_object('ok', false, 'error', 'This line-up is already closed.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ondeck:' || v_row.event_id, 0));
  if p_action = 'cancel' then
    update umpire_on_deck set status = 'cancelled', note = 'organizer', updated_at = now() where id = p_id;
    return jsonb_build_object('ok', true);
  elsif p_action = 'reassign' then
    v_new := on_deck_pick_umpire(v_row.event_id, v_row.umpire_id);
    if v_new is null then
      return jsonb_build_object('ok', false, 'error', 'No other umpire is free right now.');
    end if;
    update umpire_on_deck set umpire_id = v_new, status = 'waiting', pushed_at = null, updated_at = now() where id = p_id;
    return jsonb_build_object('ok', true, 'umpire_name', (select name from umpires where id = v_new));
  end if;
  raise exception 'unknown action';
end;
$$;
revoke all on function respond_on_deck(uuid, text) from public, anon;
grant execute on function respond_on_deck(uuid, text) to authenticated;

-- Push notification for a line-up, claimed once so several organizer
-- screens don't all send it: "You're up next" while waiting, "New match"
-- once sent. Null when there's nothing (left) to send.
create or replace function on_deck_push_targets(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
  v_kind text;
begin
  select * into v_row from umpire_on_deck where id = p_id for update;
  if v_row.id is null or not can_handle_umpire_requests(v_row.event_id) then
    raise exception 'not authorized for this line-up';
  end if;
  if v_row.status = 'waiting' and v_row.pushed_at is null then
    update umpire_on_deck set pushed_at = now() where id = p_id;
    v_kind := 'next';
  elsif v_row.status = 'sent' and v_row.sent_pushed_at is null and v_row.updated_at > now() - interval '10 minutes' then
    update umpire_on_deck set sent_pushed_at = now() where id = p_id;
    v_kind := 'sent';
  else
    return null;
  end if;
  return umpire_on_deck_json(v_row) || jsonb_build_object(
    'kind', v_kind,
    'token', (select token from umpire_access where umpire_id = v_row.umpire_id),
    'subscriptions', coalesce((select jsonb_agg(ps.subscription) from umpire_push_subscriptions ps where ps.umpire_id = v_row.umpire_id), '[]'::jsonb));
end;
$$;
revoke all on function on_deck_push_targets(uuid) from public, anon;
grant execute on function on_deck_push_targets(uuid) to authenticated;

create or replace function forget_on_deck_push(p_id uuid, p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row umpire_on_deck;
begin
  select * into v_row from umpire_on_deck where id = p_id;
  if v_row.id is null or not can_handle_umpire_requests(v_row.event_id) then
    raise exception 'not authorized for this line-up';
  end if;
  delete from umpire_push_subscriptions where umpire_id = v_row.umpire_id and endpoint = p_endpoint;
end;
$$;
revoke all on function forget_on_deck_push(uuid, text) from public, anon;
grant execute on function forget_on_deck_push(uuid, text) to authenticated;

-- ----------------------------------------------------------------------------
-- PURCHASE ALERTS  (also in supabase/add_purchase_alerts.sql)
-- ----------------------------------------------------------------------------
-- Email the site owner when a plan purchase is submitted. The database calls
-- the notify-purchase edge function with the new request's id; pg_net sends it
-- after the insert commits, so it never slows or blocks a purchase.
alter table subscription_requests add column if not exists admin_notified_at timestamptz;

create extension if not exists pg_net;

create or replace function notify_plan_purchase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.admin_notified_at := null;
  -- The admin's own quick upgrade is not a purchase to be told about.
  if new.screenshot_path = 'admin-manual-upgrade' then
    return new;
  end if;
  begin
    perform net.http_post(
      url := 'https://dypycavkxxamhamhauca.supabase.co/functions/v1/notify-purchase',
      body := jsonb_build_object('requestId', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb
    );
  exception when others then
    raise warning 'notify_plan_purchase could not queue the alert: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists on_plan_purchase_notify on subscription_requests;
create trigger on_plan_purchase_notify
  before insert on subscription_requests
  for each row execute function notify_plan_purchase();

-- ----------------------------------------------------------------------------
-- umpire phone alerts
-- ----------------------------------------------------------------------------
-- Umpire phone alerts sent by the server, with reminders until the umpire
-- responds. Same as supabase/add_umpire_alerts.sql.
--
-- How it works:
--   * A match sent to (or moved to) an umpire's phone gets a row in
--     umpire_alerts, due right away, and the database calls the umpire-push
--     edge function (pg_net, after the transaction commits).
--   * pg_cron checks every 10 seconds for sends that are due and calls the
--     function again only when there are some.
--   * The function claims due alerts (claim_umpire_pushes moves each one's
--     next send time in the same statement, with SKIP LOCKED, so two calls at
--     once never send the same reminder) and pushes them to every phone the
--     umpire turned alerts on for.
--   * A new match buzzes the phone 5 times, 3 seconds apart, so a phone in
--     a pocket is noticed (burst_left). The edge function stays up for the
--     burst and sends each one when it is due; the 10 s cron check picks a
--     burst up again if that call is cut off. Then reminders: 1 minute
--     after the burst, then every 2 minutes, until the event's reminder
--     window (events.umpire_reminder_minutes, default 10) runs out. Off =
--     the burst only. They stop when the umpire acknowledges or opens the match, or
--     when the match is finished, reset, moved to another umpire, taken back
--     by the organizer, or the organizer stops them.
-- Nothing here changes how a match is sent, scored or finished: the triggers
-- only write to umpire_alerts, and their errors are caught.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ---- settings ---------------------------------------------------------------

-- Where the database sends "something is due". One row; a local test stack
-- points it at its own function runtime.
create table if not exists umpire_push_config (
  id boolean primary key default true check (id),
  function_url text not null
);
insert into umpire_push_config (function_url)
values ('https://dypycavkxxamhamhauca.supabase.co/functions/v1/umpire-push')
on conflict (id) do nothing;
alter table umpire_push_config enable row level security;
revoke all on umpire_push_config from anon, authenticated;

-- How long reminders keep coming: 0 (first alert only), 5, 10 or 15 minutes.
alter table events add column if not exists umpire_reminder_minutes integer not null default 10;
alter table events drop constraint if exists events_umpire_reminder_minutes_check;
alter table events add constraint events_umpire_reminder_minutes_check check (umpire_reminder_minutes in (0, 5, 10, 15));

-- Per device: when an alert last reached it / last failed, and a short label
-- ("Android - Chrome") for the organizer.
alter table umpire_push_subscriptions add column if not exists last_ok_at timestamptz;
alter table umpire_push_subscriptions add column if not exists last_error_at timestamptz;
alter table umpire_push_subscriptions add column if not exists device_label text;

-- ---- alerts -----------------------------------------------------------------

--   kind match  a match on the umpire's phone (reminders until answered)
--   kind next   "You're up next" from auto-assign (sent once)
--   kind test   the umpire's own test button (sent once)
create table if not exists umpire_alerts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  match_id uuid references matches(id) on delete cascade,
  umpire_id uuid not null references umpires(id) on delete cascade,
  kind text not null check (kind in ('match', 'next', 'test')),
  -- Lets the notification's own "Acknowledge" button answer without a login.
  ack_code text not null default encode(extensions.gen_random_bytes(12), 'hex'),
  created_at timestamptz not null default now(),
  next_at timestamptz,
  remind_until timestamptz not null default now(),
  sent_count integer not null default 0,
  delivered_count integer not null default 0,
  last_sent_at timestamptz,
  -- sending | sent | failed | no_devices
  last_result text,
  acknowledged_at timestamptz,
  -- screen (match on screen) | button | notification | opened
  ack_via text check (ack_via is null or ack_via in ('screen', 'button', 'notification', 'opened')),
  opened_at timestamptz,
  stopped_at timestamptz,
  ended_at timestamptz,
  end_reason text check (end_reason is null or end_reason in ('reassigned', 'cancelled', 'completed', 'superseded', 'delivered')),
  check (kind = 'test' or match_id is not null)
);
-- Sends left in the quick burst at the start of a match alert (5 = a new
-- match: buzz, then 4 more 3 seconds apart).
alter table umpire_alerts add column if not exists burst_left smallint not null default 0;
create unique index if not exists umpire_alerts_one_open on umpire_alerts (match_id, kind)
  where ended_at is null and kind in ('match', 'next');
create index if not exists umpire_alerts_due on umpire_alerts (next_at) where ended_at is null and next_at is not null;
create index if not exists umpire_alerts_by_match on umpire_alerts (match_id, created_at desc);
create index if not exists umpire_alerts_by_umpire on umpire_alerts (umpire_id, created_at desc);
alter table umpire_alerts enable row level security;
revoke all on umpire_alerts from anon, authenticated;

-- What phones and organizer screens see of an alert (never the ack code).
create or replace function umpire_alert_json(a umpire_alerts)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'match_id', a.match_id, 'umpire_id', a.umpire_id,
    'created_at', a.created_at, 'sent_count', a.sent_count, 'delivered_count', a.delivered_count,
    'last_sent_at', a.last_sent_at, 'last_result', a.last_result,
    'acknowledged_at', a.acknowledged_at, 'ack_via', a.ack_via, 'opened_at', a.opened_at,
    'stopped_at', a.stopped_at, 'reminding', a.next_at is not null, 'remind_until', a.remind_until,
    'ended_at', a.ended_at, 'end_reason', a.end_reason);
$$;
revoke all on function umpire_alert_json(umpire_alerts) from public, anon, authenticated;

-- ---- sending ----------------------------------------------------------------

-- Ask the edge function to send whatever is due. Never raises: a missing
-- function or network problem must not stop a match being sent.
create or replace function umpire_push_kick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
begin
  select function_url into v_url from umpire_push_config where id;
  if v_url is null then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 90000
  );
exception when others then
  raise warning 'umpire_push_kick: %', sqlerrm;
end;
$$;
revoke all on function umpire_push_kick() from public, anon, authenticated;

-- pg_cron, every 10 s: one cheap check, and a call only when a send is due.
create or replace function umpire_push_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from umpire_alerts where ended_at is null and next_at <= now()) then
    perform umpire_push_kick();
  end if;
end;
$$;
revoke all on function umpire_push_tick() from public, anon, authenticated;

-- The notification for one alert, plus the devices to send it to.
create or replace function umpire_alert_push_json(a umpire_alerts)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_court integer;
  v_code text;
  v_category text;
  v_token text;
  v_lines text;
  v_title text;
  v_body text;
  v_url text;
begin
  select token into v_token from umpire_access where umpire_id = a.umpire_id;
  if a.match_id is not null then
    select m.court, m.match_code, c.name into v_court, v_code, v_category
    from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
    where m.id = a.match_id;
  end if;
  -- A lined-up match has no court yet: it gets the line-up's court.
  if a.kind = 'next' and v_court is null then
    select d.court into v_court from umpire_on_deck d
    where d.match_id = a.match_id and d.umpire_id = a.umpire_id order by d.created_at desc limit 1;
  end if;
  v_lines := concat_ws(E'\n',
    case when v_court is not null then 'COURT ' || v_court end,
    case when nullif(v_code, '') is not null then 'MATCH #' || v_code end,
    v_category);
  if a.kind = 'match' then
    if a.sent_count <= 5 then
      v_title := 'NEW MATCH FOUND!';
      v_body := concat_ws(E'\n', 'You have been assigned a new match.', nullif(v_lines, ''));
    else
      v_title := 'REMINDER: NEW MATCH WAITING';
      v_body := concat_ws(E'\n', 'Please acknowledge your match.', nullif(v_lines, ''));
    end if;
    v_url := '/u/' || coalesce(v_token, '') || '?m=' || a.match_id;
  elsif a.kind = 'next' then
    v_title := 'YOU''RE UP NEXT';
    v_body := concat_ws(E'\n', nullif(v_lines, ''), 'Head to the court. The match opens when the current game ends.');
    v_url := '/u/' || coalesce(v_token, '');
  else
    v_title := 'TEST NOTIFICATION';
    v_body := 'Match alerts work on this device. Your next match will arrive like this.';
    v_url := '/u/' || coalesce(v_token, '');
  end if;
  return jsonb_build_object(
    'id', a.id, 'kind', a.kind, 'match_id', a.match_id, 'ack_code', a.ack_code,
    'title', v_title, 'body', v_body, 'url', v_url,
    -- A reminder replaces the notification already on screen (and buzzes
    -- again) instead of stacking; the push service's Topic replaces one
    -- that hasn't reached the phone yet.
    'tag', case a.kind when 'match' then 'match-' || a.match_id when 'next' then 'next-' || a.match_id else 'test-' || a.umpire_id end,
    'topic', case when a.kind = 'match' then replace(a.match_id::text, '-', '') end,
    'ttl', case when a.kind = 'test' then 120 else 600 end,
    'reminder', a.kind = 'match' and a.sent_count > 1,
    -- When this alert's next send is due (ms from now), so the edge function
    -- can wait for the rest of a burst instead of leaving it to the cron.
    'next_in_ms', case when a.next_at is null then null else greatest(0, (extract(epoch from a.next_at - now()) * 1000)::integer) end,
    'devices', coalesce((select jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'subscription', s.subscription))
      from umpire_push_subscriptions s where s.umpire_id = a.umpire_id), '[]'::jsonb));
end;
$$;
revoke all on function umpire_alert_push_json(umpire_alerts) from public, anon, authenticated;

-- Edge function only (service role). Claims what is due and schedules the
-- next reminder in the same statement. p_bursts_only: just the next buzz of
-- bursts already under way (a call that has run long finishes those, and
-- leaves new alerts to their own call).
drop function if exists claim_umpire_pushes(integer);
create or replace function claim_umpire_pushes(p_limit integer default 50, p_bursts_only boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
begin
  -- Safety net: an alert whose match is no longer on that umpire's phone, or
  -- whose line-up has moved on, stops here even if a trigger missed it.
  update umpire_alerts a
  set ended_at = now(), next_at = null,
      end_reason = case when exists (select 1 from matches m where m.id = a.match_id and m.status = 'completed') then 'completed' else 'cancelled' end
  where a.kind = 'match' and a.ended_at is null
    and not exists (select 1 from matches m where m.id = a.match_id and m.umpire_id = a.umpire_id
                    and m.status = 'in_progress' and m.umpire_stage is not null);
  update umpire_alerts a
  set ended_at = now(), next_at = null, end_reason = 'cancelled'
  where a.kind = 'next' and a.ended_at is null
    and not exists (select 1 from umpire_on_deck d where d.match_id = a.match_id and d.umpire_id = a.umpire_id and d.status = 'waiting');

  with due as (
    select id from umpire_alerts
    where ended_at is null and next_at <= now()
      and (not coalesce(p_bursts_only, false) or (sent_count > 0 and burst_left > 0))
    order by next_at
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  ), upd as (
    update umpire_alerts a
    set sent_count = a.sent_count + 1,
        last_sent_at = now(),
        last_result = case when exists (select 1 from umpire_push_subscriptions s where s.umpire_id = a.umpire_id) then 'sending' else 'no_devices' end,
        -- The burst always finishes (unless the umpire answers); reminders
        -- after it only while the reminder window lasts.
        burst_left = greatest(a.burst_left - 1, 0),
        next_at = case
          when a.kind <> 'match' then null
          when a.burst_left > 1 then now() + interval '3 seconds'
          when now() + case when a.burst_left = 1 then interval '1 minute' else interval '2 minutes' end > a.remind_until then null
          else now() + case when a.burst_left = 1 then interval '1 minute' else interval '2 minutes' end
        end,
        ended_at = case when a.kind = 'match' then null else now() end,
        end_reason = case when a.kind = 'match' then null else 'delivered' end
    from due
    where a.id = due.id
    returning a.*
  )
  select coalesce(jsonb_agg(umpire_alert_push_json(u)), '[]'::jsonb) into v from upd u;
  return v;
end;
$$;
revoke all on function claim_umpire_pushes(integer, boolean) from public, anon, authenticated;
grant execute on function claim_umpire_pushes(integer, boolean) to service_role;

-- Edge function only: how each push went ([{alert_id, endpoint, status}]).
-- 404/410 = the browser dropped that subscription, so the device is removed.
create or replace function record_umpire_push_results(p_results jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_results is null or jsonb_typeof(p_results) <> 'array' then
    return;
  end if;
  update umpire_push_subscriptions s
  set last_ok_at = now()
  from jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
  where s.endpoint = r.endpoint and r.status between 200 and 299;
  update umpire_push_subscriptions s
  set last_error_at = now()
  from jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
  where s.endpoint = r.endpoint and not (r.status between 200 and 299) and r.status not in (404, 410);
  delete from umpire_push_subscriptions s
  using jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
  where s.endpoint = r.endpoint and r.status in (404, 410);

  update umpire_alerts a
  set delivered_count = a.delivered_count + case when x.ok > 0 then 1 else 0 end,
      last_result = case when x.ok > 0 then 'sent' else 'failed' end
  from (
    select r.alert_id, count(*) filter (where r.status between 200 and 299) as ok
    from jsonb_to_recordset(p_results) as r(alert_id uuid, endpoint text, status integer)
    group by r.alert_id
  ) x
  where a.id = x.alert_id;
end;
$$;
revoke all on function record_umpire_push_results(jsonb) from public, anon, authenticated;
grant execute on function record_umpire_push_results(jsonb) to service_role;

-- Edge function only: the "Acknowledge" button on the notification itself.
create or replace function ack_umpire_alert_by_code(p_alert_id uuid, p_code text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update umpire_alerts
  set acknowledged_at = coalesce(acknowledged_at, now()),
      ack_via = case when ack_via is null or ack_via = 'screen' then 'notification' else ack_via end,
      next_at = null
  where id = p_alert_id and ack_code = coalesce(p_code, '') and kind = 'match' and ended_at is null;
  return found;
end;
$$;
revoke all on function ack_umpire_alert_by_code(uuid, text) from public, anon, authenticated;
grant execute on function ack_umpire_alert_by_code(uuid, text) to service_role;

-- A valid Web Push subscription (what the browser's PushSubscription.toJSON gives).
create or replace function is_push_subscription(p jsonb)
returns boolean
language sql
immutable
as $$
  select p is not null and jsonb_typeof(p) = 'object'
    and coalesce(p->>'endpoint', '') like 'https://%'
    and length(p::text) <= 4000
    and p->'keys'->>'p256dh' is not null and p->'keys'->>'auth' is not null;
$$;

-- Edge function only: the browser renewed a phone's subscription
-- (pushsubscriptionchange). Knowing the old endpoint -- an unguessable URL --
-- is what proves it's the same phone.
create or replace function rotate_umpire_push(p_old_endpoint text, p_subscription jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old umpire_push_subscriptions;
begin
  if not is_push_subscription(p_subscription) then
    return false;
  end if;
  delete from umpire_push_subscriptions where endpoint = coalesce(p_old_endpoint, '') returning * into v_old;
  if v_old.endpoint is null then
    return false;
  end if;
  insert into umpire_push_subscriptions (endpoint, umpire_id, subscription, device_label)
  values (p_subscription->>'endpoint', v_old.umpire_id, p_subscription, v_old.device_label)
  on conflict (endpoint) do update set umpire_id = excluded.umpire_id, subscription = excluded.subscription, created_at = now();
  return true;
end;
$$;
revoke all on function rotate_umpire_push(text, jsonb) from public, anon, authenticated;
grant execute on function rotate_umpire_push(text, jsonb) to service_role;

-- ---- when to alert ------------------------------------------------------------

-- A new alert for the match now on p_umpire's phone, replacing any open one.
create or replace function umpire_alert_start(p_match_id uuid, p_umpire_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update umpire_alerts
  set ended_at = now(), next_at = null,
      end_reason = case when umpire_id is distinct from p_umpire_id then 'reassigned' else 'superseded' end
  where match_id = p_match_id and kind in ('match', 'next') and ended_at is null;
  insert into umpire_alerts (event_id, match_id, umpire_id, kind, next_at, remind_until, burst_left)
  select c.event_id, p_match_id, p_umpire_id, 'match', now(), now() + make_interval(mins => coalesce(e.umpire_reminder_minutes, 10)), 5
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id join events e on e.id = c.event_id
  where m.id = p_match_id;
  perform umpire_push_kick();
end;
$$;
revoke all on function umpire_alert_start(uuid, uuid) from public, anon, authenticated;

create or replace function matches_umpire_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    -- Off the phone: finished, reset/canceled, or taken back by the organizer.
    if old.umpire_stage is not null and (new.status <> 'in_progress' or new.umpire_stage is null) then
      update umpire_alerts
      set ended_at = now(), next_at = null, end_reason = case when new.status = 'completed' then 'completed' else 'cancelled' end
      where match_id = new.id and kind = 'match' and ended_at is null;
    end if;
    -- Sent to a phone, or moved to another umpire's phone.
    if new.status = 'in_progress' and new.umpire_stage is not null and new.umpire_id is not null
       and (old.umpire_stage is null or old.status is distinct from 'in_progress' or old.umpire_id is distinct from new.umpire_id) then
      perform umpire_alert_start(new.id, new.umpire_id);
    end if;
    -- The phone started scoring it: opened for sure.
    if old.umpire_stage = 'sent' and new.umpire_stage = 'scoring' then
      update umpire_alerts
      set opened_at = coalesce(opened_at, now()), acknowledged_at = coalesce(acknowledged_at, now()),
          ack_via = coalesce(ack_via, 'opened'), next_at = null
      where match_id = new.id and kind = 'match' and ended_at is null and umpire_id = new.umpire_id;
    end if;
  exception when others then
    raise warning 'matches_umpire_alerts: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists matches_umpire_alerts on matches;
create trigger matches_umpire_alerts after update of status, umpire_id, umpire_stage on matches
  for each row
  when (old.status is distinct from new.status or old.umpire_id is distinct from new.umpire_id or old.umpire_stage is distinct from new.umpire_stage)
  execute function matches_umpire_alerts();

-- Auto-assign lined someone up: "You're up next", once.
create or replace function umpire_on_deck_alerts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if tg_op = 'UPDATE' and old.status = 'waiting'
       and (new.status <> 'waiting' or new.umpire_id is distinct from old.umpire_id) then
      update umpire_alerts set ended_at = now(), next_at = null, end_reason = 'cancelled'
      where kind = 'next' and match_id = new.match_id and umpire_id = old.umpire_id and ended_at is null;
    end if;
    if new.status = 'waiting' and new.umpire_id is not null
       and (tg_op = 'INSERT' or old.status is distinct from 'waiting' or old.umpire_id is distinct from new.umpire_id) then
      insert into umpire_alerts (event_id, match_id, umpire_id, kind, next_at, remind_until)
      values (new.event_id, new.match_id, new.umpire_id, 'next', now(), now())
      on conflict do nothing;
      perform umpire_push_kick();
    end if;
  exception when others then
    raise warning 'umpire_on_deck_alerts: %', sqlerrm;
  end;
  return null;
end;
$$;
drop trigger if exists umpire_on_deck_alerts on umpire_on_deck;
create trigger umpire_on_deck_alerts after insert or update of status, umpire_id on umpire_on_deck
  for each row execute function umpire_on_deck_alerts();

-- ---- umpire phone (no account: anon + session key) -------------------------

-- p_label: a short device name for the organizer ("Android - Chrome").
drop function if exists umpire_save_push(text, jsonb);
create or replace function umpire_save_push(p_session text, p_subscription jsonb, p_label text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_endpoint text := p_subscription->>'endpoint';
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if not is_push_subscription(p_subscription) then
    return jsonb_build_object('ok', false, 'error', 'bad_subscription');
  end if;
  insert into umpire_push_subscriptions (endpoint, umpire_id, subscription, device_label)
  values (v_endpoint, v_umpire, p_subscription, left(nullif(trim(p_label), ''), 60))
  on conflict (endpoint) do update
    set umpire_id = excluded.umpire_id, subscription = excluded.subscription, created_at = now(),
        device_label = coalesce(excluded.device_label, umpire_push_subscriptions.device_label);
  -- A phone keeps at most a handful of old subscriptions around.
  delete from umpire_push_subscriptions
  where umpire_id = v_umpire and endpoint not in (
    select endpoint from umpire_push_subscriptions where umpire_id = v_umpire order by created_at desc limit 5);
  return jsonb_build_object('ok', true,
    'devices', (select count(*) from umpire_push_subscriptions where umpire_id = v_umpire));
end;
$$;
revoke all on function umpire_save_push(text, jsonb, text) from public;
grant execute on function umpire_save_push(text, jsonb, text) to anon, authenticated;

-- Sign out on a phone: it stops getting this umpire's alerts (a phone handed
-- to someone else, or put away at the end of a shift).
create or replace function umpire_forget_push(p_session text, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  delete from umpire_push_subscriptions where umpire_id = v_umpire and endpoint = coalesce(p_endpoint, '');
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function umpire_forget_push(text, text) from public;
grant execute on function umpire_forget_push(text, text) to anon, authenticated;

-- The phone answered a match: the match is on screen (screen), the umpire
-- tapped Acknowledge (button) or Open digital scoring (opened). Reminders
-- stop on any of them; opened is also kept as its own time.
create or replace function umpire_ack_match(p_session text, p_match_id uuid, p_via text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_alert umpire_alerts;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if p_via is null or p_via not in ('screen', 'button', 'opened') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  update umpire_alerts
  set acknowledged_at = coalesce(acknowledged_at, now()),
      ack_via = case when p_via = 'button' then 'button' else coalesce(ack_via, p_via) end,
      opened_at = case when p_via = 'opened' then coalesce(opened_at, now()) else opened_at end,
      next_at = null
  where match_id = p_match_id and umpire_id = v_umpire and kind = 'match' and ended_at is null
  returning * into v_alert;
  return jsonb_build_object('ok', true, 'alert', case when v_alert.id is null then null else umpire_alert_json(v_alert) end);
end;
$$;
revoke all on function umpire_ack_match(text, uuid, text) from public;
grant execute on function umpire_ack_match(text, uuid, text) to anon, authenticated;

-- A notification tapped after the fact: is that match still this phone's?
--   yours | reassigned | completed | cancelled | unknown
create or replace function umpire_match_status(p_session text, p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_reason text;
  v_status text;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  if exists (select 1 from matches where id = p_match_id and umpire_id = v_umpire and status = 'in_progress' and umpire_stage is not null) then
    return jsonb_build_object('ok', true, 'status', 'yours');
  end if;
  select end_reason into v_reason from umpire_alerts
  where match_id = p_match_id and umpire_id = v_umpire and kind = 'match'
  order by created_at desc limit 1;
  select status into v_status from matches where id = p_match_id;
  return jsonb_build_object('ok', true, 'status',
    case when v_reason = 'reassigned' then 'reassigned'
         when v_status = 'completed' then 'completed'
         when v_reason is not null or v_status is not null then 'cancelled'
         else 'unknown' end);
end;
$$;
revoke all on function umpire_match_status(text, uuid) from public;
grant execute on function umpire_match_status(text, uuid) to anon, authenticated;

-- "Send test notification" on the waiting screen, at most every 30 s.
create or replace function umpire_test_push(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_devices integer;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  select count(*) into v_devices from umpire_push_subscriptions where umpire_id = v_umpire;
  if v_devices = 0 then
    return jsonb_build_object('ok', false, 'error', 'no_devices');
  end if;
  if exists (select 1 from umpire_alerts where umpire_id = v_umpire and kind = 'test' and created_at > now() - interval '30 seconds') then
    return jsonb_build_object('ok', false, 'error', 'too_soon');
  end if;
  insert into umpire_alerts (event_id, umpire_id, kind, next_at, remind_until)
  select u.event_id, u.id, 'test', now(), now() from umpires u where u.id = v_umpire;
  perform umpire_push_kick();
  return jsonb_build_object('ok', true, 'devices', v_devices);
end;
$$;
revoke all on function umpire_test_push(text) from public;
grant execute on function umpire_test_push(text) to anon, authenticated;

-- What the phone shows (now also its alert devices, the current match's
-- alert, and a match just moved away from it).
create or replace function umpire_current_match(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_umpire uuid := umpire_from_session(p_session);
  v_match jsonb;
begin
  if v_umpire is null then
    return jsonb_build_object('ok', false, 'error', 'signed_out');
  end if;
  update umpire_access set last_seen_at = now()
  where umpire_id = v_umpire and (last_seen_at is null or last_seen_at < now() - interval '30 seconds');

  select to_jsonb(m) - 'live_score'
    || jsonb_build_object(
      'live_score', m.live_score,
      'team_a', (select to_jsonb(t) from teams t where t.id = m.team_a_id),
      'team_b', (select to_jsonb(t) from teams t where t.id = m.team_b_id),
      'category_name', c.name,
      'category_format', c.format,
      'umpire_settings', c.umpire_settings,
      'bracket_letter', b.letter, 'bracket_kind', b.kind,
      'alert', (select umpire_alert_json(a) from umpire_alerts a
                where a.match_id = m.id and a.umpire_id = v_umpire and a.kind = 'match' and a.ended_at is null limit 1))
  into v_match
  from matches m join brackets b on b.id = m.bracket_id join categories c on c.id = b.category_id
  where m.umpire_id = v_umpire and m.umpire_stage is not null and m.status = 'in_progress'
  order by m.started_at desc
  limit 1;

  return jsonb_build_object('ok', true, 'umpire_name', (select name from umpires where id = v_umpire),
    'event_name', (select e.name from umpires u join events e on e.id = u.event_id where u.id = v_umpire),
    'match', v_match,
    'away', (select case when u.away_since is null then null else jsonb_build_object(
      'reason', u.away_reason, 'note', u.away_note, 'since', u.away_since,
      'planned_minutes', u.away_planned_minutes, 'set_by', u.away_set_by) end from umpires u where u.id = v_umpire),
    'on_deck', (select umpire_on_deck_json(d) from umpire_on_deck d where d.umpire_id = v_umpire and d.status = 'waiting' limit 1),
    'requests', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from umpire_requests r
      where r.umpire_id = v_umpire and (r.resolved_at is null or r.resolved_at > now() - interval '2 minutes')), '[]'::jsonb),
    'devices', (select count(*) from umpire_push_subscriptions where umpire_id = v_umpire),
    -- A match taken off this phone in the last 10 minutes, so it can say why.
    'last_ended', (select jsonb_build_object('match_id', a.match_id, 'reason', a.end_reason, 'ended_at', a.ended_at)
      from umpire_alerts a
      where a.umpire_id = v_umpire and a.kind = 'match' and a.end_reason in ('reassigned', 'cancelled')
        and a.ended_at > now() - interval '10 minutes'
      order by a.ended_at desc limit 1),
    'server_now', now());
end;
$$;
revoke all on function umpire_current_match(text) from public;
grant execute on function umpire_current_match(text) to anon, authenticated;

-- ---- organizer --------------------------------------------------------------

-- "Resend alert": push again now; when not acknowledged yet, reminders start over.
create or replace function resend_umpire_alert(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match matches;
  v_alert umpire_alerts;
  v_minutes integer;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  select * into v_match from matches where id = p_match_id;
  if v_match.status is distinct from 'in_progress' or v_match.umpire_stage is null or v_match.umpire_id is null then
    return jsonb_build_object('ok', false, 'error', 'This match is not on an umpire''s phone.');
  end if;
  select * into v_alert from umpire_alerts where match_id = p_match_id and kind = 'match' and ended_at is null for update;
  if v_alert.id is null then
    perform umpire_alert_start(p_match_id, v_match.umpire_id);
  else
    if v_alert.burst_left > 0 and v_alert.next_at is not null then
      return jsonb_build_object('ok', false, 'error', 'Their phone is still buzzing for this match. Try again when it stops.');
    end if;
    if v_alert.last_sent_at > now() - interval '15 seconds' then
      return jsonb_build_object('ok', false, 'error', 'Just sent. Try again in a few seconds.');
    end if;
    select e.umpire_reminder_minutes into v_minutes
    from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
    where b.id = v_match.bracket_id;
    update umpire_alerts
    set next_at = now(), stopped_at = null, burst_left = 5,
        remind_until = case when acknowledged_at is null then now() + make_interval(mins => coalesce(v_minutes, 10)) else now() end
    where id = v_alert.id;
    perform umpire_push_kick();
  end if;
  return jsonb_build_object('ok', true,
    'devices', (select count(*) from umpire_push_subscriptions where umpire_id = v_match.umpire_id));
end;
$$;
revoke all on function resend_umpire_alert(uuid) from public, anon;
grant execute on function resend_umpire_alert(uuid) to authenticated;

-- "Stop reminders" (the umpire answered some other way).
create or replace function stop_umpire_alert(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  update umpire_alerts set next_at = null, stopped_at = now()
  where match_id = p_match_id and kind = 'match' and ended_at is null;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function stop_umpire_alert(uuid) from public, anon;
grant execute on function stop_umpire_alert(uuid) to authenticated;

-- "Change umpire": move a match on a phone to another umpire's phone. Same
-- checks as send_match_to_umpire. The old phone's score (if it started) is
-- dropped; the new umpire starts the game fresh. The alerts trigger ends the
-- old umpire's reminders and alerts the new one.
create or replace function reassign_umpire_match(p_match_id uuid, p_umpire_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event uuid;
  v_match matches;
  v_umpire umpires;
  v_busy matches;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  -- Same lock order as send_match_to_umpire: the umpire, then the match.
  perform pg_advisory_xact_lock(hashtextextended('umpire:' || p_umpire_id, 0));
  select * into v_match from matches where id = p_match_id for update;
  if v_match.status is distinct from 'in_progress' or v_match.umpire_stage is null then
    return jsonb_build_object('ok', false, 'error', 'This match is no longer on an umpire''s phone.');
  end if;
  if v_match.umpire_id = p_umpire_id then
    return jsonb_build_object('ok', false, 'error', 'That umpire already has this match.');
  end if;
  select c.event_id into v_event from brackets b join categories c on c.id = b.category_id where b.id = v_match.bracket_id;
  select * into v_umpire from umpires where id = p_umpire_id and event_id = v_event;
  if v_umpire.id is null or not exists (select 1 from umpire_access where umpire_id = p_umpire_id) then
    return jsonb_build_object('ok', false, 'error', 'This umpire has no phone link yet. Set one up on the Umpires page.');
  end if;
  if v_umpire.away_since is not null then
    return jsonb_build_object('ok', false, 'error', v_umpire.name || ' is on a break (' || upper(v_umpire.away_reason) || '). End their break on the Umpires page first.');
  end if;
  select * into v_busy from matches where umpire_id = p_umpire_id and umpire_stage is not null and status = 'in_progress' and id <> p_match_id limit 1;
  if v_busy.id is not null then
    return jsonb_build_object('ok', false, 'error', v_umpire.name || ' is still scoring Court ' || coalesce(v_busy.court::text, '?') || '.');
  end if;

  update matches
  set umpire_id = p_umpire_id, umpire_name = v_umpire.name, umpire_stage = 'sent', live_score = null, live_updated_at = null
  where id = p_match_id
  returning * into v_match;
  perform on_deck_repick(d.id, p_umpire_id) from umpire_on_deck d
  where d.umpire_id = p_umpire_id and d.status = 'waiting' and d.match_id <> p_match_id;
  return jsonb_build_object('ok', true, 'match', to_jsonb(v_match));
end;
$$;
revoke all on function reassign_umpire_match(uuid, uuid) from public, anon;
grant execute on function reassign_umpire_match(uuid, uuid) to authenticated;

-- "Take back from phone": the match stays live and the organizer scores it
-- here. The phone stops (its next check says the match is gone).
create or replace function recall_umpire_match(p_match_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match matches;
begin
  if not can_edit_match(p_match_id) then
    raise exception 'not authorized to edit this match';
  end if;
  update matches
  set umpire_stage = null, umpire_id = null, live_score = null, live_updated_at = null
  where id = p_match_id and status = 'in_progress' and umpire_stage is not null
  returning * into v_match;
  if v_match.id is null then
    return jsonb_build_object('ok', false, 'error', 'This match is no longer on an umpire''s phone.');
  end if;
  return jsonb_build_object('ok', true, 'match', to_jsonb(v_match));
end;
$$;
revoke all on function recall_umpire_match(uuid) from public, anon;
grant execute on function recall_umpire_match(uuid) to authenticated;

-- "Remind until seen: Off / 5 / 10 / 15 min". Open reminders follow the new
-- setting at once.
create or replace function set_umpire_reminder_minutes(p_event_id uuid, p_minutes integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
begin
  if not can_handle_umpire_requests(p_event_id) then
    raise exception 'not authorized for this event';
  end if;
  if p_minutes is null or p_minutes not in (0, 5, 10, 15) then
    raise exception 'reminder minutes must be 0, 5, 10 or 15';
  end if;
  update events set umpire_reminder_minutes = p_minutes where id = p_event_id;
  -- A burst already under way still finishes (Off = the burst only).
  update umpire_alerts
  set remind_until = created_at + make_interval(mins => p_minutes),
      next_at = case when burst_left = 0 and next_at > created_at + make_interval(mins => p_minutes) then null else next_at end
  where event_id = p_event_id and kind = 'match' and ended_at is null and acknowledged_at is null and stopped_at is null
    and sent_count > 0;
  return p_minutes;
end;
$$;
revoke all on function set_umpire_reminder_minutes(uuid, integer) from public, anon;
grant execute on function set_umpire_reminder_minutes(uuid, integer) to authenticated;

-- Organizer screens (polled): now with each phone match's alert, the
-- reminder setting, and each umpire's alert devices.
create or replace function list_umpire_requests(p_event_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not can_handle_umpire_requests(p_event_id) then
    raise exception 'not authorized for this event';
  end if;
  return jsonb_build_object('server_now', now(),
    -- Does this event use umpire phones at all? Screens of events that
    -- don't check far less often.
    'active', exists (select 1 from umpire_access where event_id = p_event_id),
    'auto_assign', (select auto_assign_umpires from events where id = p_event_id),
    'reminder_minutes', (select umpire_reminder_minutes from events where id = p_event_id),
    -- Phones scoring a live match and when each last checked in, for the
    -- "No signal from the phone" badge on the court card, plus its alert.
    'phones', coalesce((
      select jsonb_agg(jsonb_build_object('match_id', m.id, 'umpire_id', m.umpire_id, 'last_seen_at', a.last_seen_at,
        'alert', (select umpire_alert_json(al) from umpire_alerts al
                  where al.match_id = m.id and al.kind = 'match' and al.ended_at is null limit 1),
        'devices', (select count(*) from umpire_push_subscriptions s where s.umpire_id = m.umpire_id)))
      from matches m
      join brackets b on b.id = m.bracket_id
      join categories c on c.id = b.category_id
      join umpire_access a on a.umpire_id = m.umpire_id
      where c.event_id = p_event_id and m.status = 'in_progress' and m.umpire_stage is not null), '[]'::jsonb),
    -- Phones with alerts turned on, per umpire.
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object('umpire_id', s.umpire_id, 'count', s.n, 'last_ok_at', s.last_ok_at,
        'last_error_at', s.last_error_at, 'labels', s.labels))
      from (
        select ps.umpire_id, count(*) as n, max(ps.last_ok_at) as last_ok_at, max(ps.last_error_at) as last_error_at,
          jsonb_agg(ps.device_label order by ps.created_at desc) filter (where ps.device_label is not null) as labels
        from umpire_push_subscriptions ps join umpires u on u.id = ps.umpire_id
        where u.event_id = p_event_id
        group by ps.umpire_id
      ) s), '[]'::jsonb),
    'on_deck', coalesce((
      select jsonb_agg(umpire_on_deck_json(d) order by d.created_at desc)
      from umpire_on_deck d
      where d.event_id = p_event_id and (d.status in ('waiting', 'no_umpire') or d.updated_at > now() - interval '10 minutes')), '[]'::jsonb),
    'requests', coalesce((
    select jsonb_agg(umpire_request_json(r) order by r.created_at desc)
    from umpire_requests r
    where r.event_id = p_event_id and (r.resolved_at is null or r.resolved_at > now() - interval '10 minutes')), '[]'::jsonb));
end;
$$;
revoke all on function list_umpire_requests(uuid) from public, anon;
grant execute on function list_umpire_requests(uuid) to authenticated;

-- ---- schedule ---------------------------------------------------------------

select cron.unschedule('umpire-push-reminders') where exists (select 1 from cron.job where jobname = 'umpire-push-reminders');
select cron.schedule('umpire-push-reminders', '10 seconds', 'select umpire_push_tick();');

-- The send check runs every 10 s, so keep pg_cron's run history short.
select cron.unschedule('purge-cron-history') where exists (select 1 from cron.job where jobname = 'purge-cron-history');
select cron.schedule('purge-cron-history', '17 3 * * *', $cron$delete from cron.job_run_details where end_time < now() - interval '7 days'$cron$);

-- ===========================================================================
-- RANDOM PARTNER (see add_random_partner.sql)
-- ===========================================================================
-- Category settings.
alter table categories add column if not exists random_partner boolean not null default false;
alter table categories add column if not exists partner_balance boolean not null default false;
alter table categories add column if not exists ask_rating text not null default 'off';
alter table categories drop constraint if exists categories_ask_rating_check;
alter table categories add constraint categories_ask_rating_check check (ask_rating in ('off', 'optional', 'required'));
-- When the draw is shown on screens. The TV and the public page time the
-- pair-by-pair reveal from this, so every screen shows the same pair at the
-- same moment. Null = not revealed (or not drawn).
alter table categories add column if not exists partner_drawn_at timestamptz;

-- Per-player rating (e.g. 3.25) and the drawn partner, with the pair's
-- number in the reveal. Both rows of a pair point at each other.
alter table registrations add column if not exists player_rating numeric(4, 2);
alter table registrations drop constraint if exists registrations_player_rating_range;
alter table registrations add constraint registrations_player_rating_range
  check (player_rating is null or (player_rating >= 0 and player_rating <= 10));
alter table registrations add column if not exists partner_registration_id uuid references registrations(id) on delete set null;
alter table registrations add column if not exists partner_order integer;
create index if not exists registrations_partner_idx on registrations (partner_registration_id);

-- The second player of a drawn pair (registration_id stays player 1).
alter table teams add column if not exists registration2_id uuid references registrations(id) on delete set null;
create index if not exists teams_registration2_idx on teams (registration2_id);

-- Players signing up can't set a partner themselves: only the organizer's
-- draw (save_partner_draw, security definer) writes these two columns.
create or replace function guard_partner_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('dink.partner_draw', true) = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' or new.category_id is distinct from old.category_id then
    -- New sign-ups have no partner, and a player moved to another level
    -- leaves their drawn pair (the partner is redrawn there).
    new.partner_registration_id := null;
    new.partner_order := null;
  -- Clearing is allowed (a deleted partner's row sets this to null).
  elsif (new.partner_registration_id is not null and new.partner_registration_id is distinct from old.partner_registration_id)
     or (new.partner_order is not null and new.partner_order is distinct from old.partner_order) then
    new.partner_registration_id := old.partner_registration_id;
    new.partner_order := old.partner_order;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_partner_columns on registrations;
create trigger guard_partner_columns
  before insert or update on registrations
  for each row execute function guard_partner_columns();

-- Saves a partner draw. p_pairs: [{"a": registration id, "b": registration
-- id}, ...] in reveal order. Replaces any earlier draw for the category.
-- Players left out (e.g. not checked in) stay without a partner.
create or replace function save_partner_draw(p_category_id uuid, p_pairs jsonb, p_reveal boolean default false)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_cat categories%rowtype;
  v_pair jsonb;
  v_a uuid;
  v_b uuid;
  v_ids uuid[] := '{}';
  v_order integer := 0;
  v_bad text;
begin
  v_event := bracket_edit_event(p_category_id);
  select * into v_cat from categories where id = p_category_id for update;
  if not v_cat.random_partner then
    raise exception 'This category isn''t a random partner category' using errcode = 'check_violation';
  end if;
  if exists (select 1 from brackets where category_id = p_category_id) then
    raise exception 'Brackets are already drawn for this category. Reset the brackets first, then redraw partners.' using errcode = 'check_violation';
  end if;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' or jsonb_array_length(p_pairs) = 0 then
    raise exception 'No pairs to save' using errcode = 'check_violation';
  end if;

  for v_pair in select * from jsonb_array_elements(p_pairs) loop
    v_a := (v_pair->>'a')::uuid;
    v_b := (v_pair->>'b')::uuid;
    if v_a is null or v_b is null or v_a = v_b then
      raise exception 'Every pair needs two different players' using errcode = 'check_violation';
    end if;
    v_ids := v_ids || v_a || v_b;
  end loop;
  if (select count(distinct x) from unnest(v_ids) x) <> array_length(v_ids, 1) then
    raise exception 'A player is in more than one pair' using errcode = 'check_violation';
  end if;

  select r.player_name into v_bad
  from unnest(v_ids) x
  left join registrations r on r.id = x
  where r.id is null or r.category_id <> p_category_id or r.status <> 'approved'
  limit 1;
  if found then
    raise exception '% isn''t an approved player in this category', coalesce(v_bad, 'A player') using errcode = 'check_violation';
  end if;

  perform set_config('dink.partner_draw', 'on', true);
  update registrations set partner_registration_id = null, partner_order = null
  where category_id = p_category_id and (partner_registration_id is not null or partner_order is not null);

  for v_pair in select * from jsonb_array_elements(p_pairs) loop
    v_order := v_order + 1;
    v_a := (v_pair->>'a')::uuid;
    v_b := (v_pair->>'b')::uuid;
    update registrations set partner_registration_id = v_b, partner_order = v_order where id = v_a;
    update registrations set partner_registration_id = v_a, partner_order = v_order where id = v_b;
  end loop;
  perform set_config('dink.partner_draw', 'off', true);

  update categories set partner_drawn_at = case when p_reveal then now() else null end where id = p_category_id;
  return v_order;
end;
$$;

revoke all on function save_partner_draw(uuid, jsonb, boolean) from public, anon;
grant execute on function save_partner_draw(uuid, jsonb, boolean) to authenticated;

-- Shows an already-saved draw on screens (starts the reveal now).
create or replace function reveal_partner_draw(p_category_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_at timestamptz := now();
begin
  v_event := bracket_edit_event(p_category_id);
  if not exists (select 1 from registrations where category_id = p_category_id and partner_order is not null) then
    raise exception 'Draw partners first' using errcode = 'check_violation';
  end if;
  update categories set partner_drawn_at = v_at where id = p_category_id;
  return v_at;
end;
$$;

revoke all on function reveal_partner_draw(uuid) from public, anon;
grant execute on function reveal_partner_draw(uuid) to authenticated;

-- Undoes the draw (Redraw). Only before brackets are drawn.
create or replace function clear_partner_draw(p_category_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
begin
  v_event := bracket_edit_event(p_category_id);
  if exists (select 1 from brackets where category_id = p_category_id) then
    raise exception 'Brackets are already drawn for this category. Reset the brackets first, then redraw partners.' using errcode = 'check_violation';
  end if;
  perform set_config('dink.partner_draw', 'on', true);
  update registrations set partner_registration_id = null, partner_order = null where category_id = p_category_id;
  perform set_config('dink.partner_draw', 'off', true);
  update categories set partner_drawn_at = null where id = p_category_id;
end;
$$;

revoke all on function clear_partner_draw(uuid) from public, anon;
grant execute on function clear_partner_draw(uuid) to authenticated;

-- SKILL LEVELS (see add_partner_levels.sql): levels inside a random partner
-- category and the "can't be partners" rules between them.
-- [{"name": "Beginner", "note": "New to tournaments"}, ...], lowest first.
-- Null = no levels.
alter table categories add column if not exists partner_levels jsonb;
alter table categories drop constraint if exists categories_partner_levels_check;
alter table categories add constraint categories_partner_levels_check
  check (partner_levels is null or jsonb_typeof(partner_levels) = 'array');

-- [["Novice", "Novice"], ["Beginner", "Intermediate"], ...]: level
-- combinations that can't be partners.
alter table categories add column if not exists partner_blocked jsonb;
alter table categories drop constraint if exists categories_partner_blocked_check;
alter table categories add constraint categories_partner_blocked_check
  check (partner_blocked is null or jsonb_typeof(partner_blocked) = 'array');

-- The level the player picked (or the organizer moved them to).
alter table registrations add column if not exists player_level text;
alter table registrations drop constraint if exists registrations_player_level_length;
alter table registrations add constraint registrations_player_level_length
  check (player_level is null or char_length(player_level) <= 60);
-- Doubles where players bring their own partner: player 2's level
-- (player_level is player 1's). See add_pair_levels.sql.
alter table registrations add column if not exists player2_level text;
alter table registrations drop constraint if exists registrations_player2_level_length;
alter table registrations add constraint registrations_player2_level_length
  check (player2_level is null or char_length(player2_level) <= 60);

-- The revealed pairs, for the public event page and the TV screen. Only
-- once the organizer has revealed the draw; names, club, rating and level only.
drop function if exists public_partner_draw(uuid, uuid);
create or replace function public_partner_draw(p_event_id uuid, p_category_id uuid default null)
returns table (
  category_id uuid,
  partner_order integer,
  drawn_at timestamptz,
  a_id uuid,
  a_name text,
  a_club text,
  a_rating numeric,
  b_id uuid,
  b_name text,
  b_club text,
  b_rating numeric,
  a_level text,
  b_level text
)
language sql
security definer
set search_path = public
stable
as $$
  select c.id, a.partner_order, c.partner_drawn_at,
         a.id, a.player_name, a.club_name, a.player_rating,
         b.id, b.player_name, b.club_name, b.player_rating,
         a.player_level, b.player_level
  from categories c
  join events e on e.id = c.event_id
  join registrations a on a.category_id = c.id and a.partner_order is not null
  join registrations b on b.id = a.partner_registration_id and b.category_id = c.id and b.partner_registration_id = a.id
  where e.id = p_event_id
    -- Public once the event is published; the organizer's own screens (and
    -- staff with Preview) see it before that too.
    and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'preview'))
    and c.random_partner
    and c.partner_drawn_at is not null
    and (p_category_id is null or c.id = p_category_id)
    and a.id < b.id
  order by c.id, a.partner_order;
$$;

grant execute on function public_partner_draw(uuid, uuid) to anon, authenticated;


-- The status link shows the drawn partner too (once revealed).
drop function if exists registration_status(uuid);
create or replace function registration_status(p_id uuid)
returns table (
  id uuid,
  player_name text,
  player2_name text,
  category_name text,
  event_name text,
  event_slug text,
  status text,
  created_at timestamptz,
  refunded_at timestamptz,
  partner_name text,
  player_level text
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.player_name, r.player2_name, c.name, e.name, e.slug, r.status, r.created_at, r.refunded_at,
         case when c.partner_drawn_at is not null then p.player_name end,
         r.player_level
  from registrations r
  join events e on e.id = r.event_id
  left join categories c on c.id = r.category_id
  left join registrations p on p.id = r.partner_registration_id
  where r.id = p_id and e.is_published = true;
$$;

revoke all on function registration_status(uuid) from public;
grant execute on function registration_status(uuid) to anon, authenticated;


-- Team Event, part 1: team rosters. Safe to run more than once. ASCII only.
--
-- A Team Event entry signs up under a team name (registrations.player_name)
-- with 4 to 6 players, each a man (M) or a woman (F), kept in
-- registrations.roster as [{"name": "...", "gender": "M"|"F"}, ...]
-- (an optional "shirt" size when the event asks for one).
-- categories.team_roster_max: players allowed per team, 4 to 6.
-- The captain can fill in or change the roster later from the private
-- status link (update_team_roster) until the team's first match starts;
-- the organizer edits it like any other registration field.

alter table categories add column if not exists team_roster_max smallint not null default 6;
alter table categories drop constraint if exists categories_team_roster_max_range;
alter table categories add constraint categories_team_roster_max_range check (team_roster_max between 4 and 6);

alter table registrations add column if not exists roster jsonb;

-- Shape only: an array of at most 6 {name, gender[, shirt]} objects.
-- Whether the team has 2 men and 2 women is shown as a warning, not
-- enforced, so a captain can save a roster that's still being filled in.
create or replace function roster_is_valid(p jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p is null or (
    jsonb_typeof(p) = 'array'
    and jsonb_array_length(p) <= 6
    and not exists (
      select 1 from jsonb_array_elements(p) e
      where jsonb_typeof(e) <> 'object'
         or jsonb_typeof(e -> 'name') is distinct from 'string'
         or length(btrim(e ->> 'name')) not between 1 and 80
         or coalesce(e ->> 'gender', '') not in ('M', 'F')
         or (e ? 'shirt' and jsonb_typeof(e -> 'shirt') not in ('string', 'null'))
         or (e ? 'shirt' and length(coalesce(e ->> 'shirt', '')) > 20)
    )
  );
$$;

alter table registrations drop constraint if exists registrations_roster_valid;
alter table registrations add constraint registrations_roster_valid check (roster_is_valid(roster));

-- The captain's roster edit from the private status link (same trust as
-- registration_status: whoever has the link). Only Team Event entries of a
-- published, unfinished event, and only until the team's first match starts.
create or replace function update_team_roster(p_registration_id uuid, p_roster jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg registrations%rowtype;
  v_cat categories%rowtype;
  v_event events%rowtype;
  v_clean jsonb;
begin
  select * into v_reg from registrations where id = p_registration_id;
  if not found then
    raise exception 'Registration not found.' using errcode = 'no_data_found';
  end if;
  select * into v_event from events where id = v_reg.event_id;
  select * into v_cat from categories where id = v_reg.category_id;
  if not coalesce(v_event.is_published, false) or v_cat.id is null or v_cat.match_type <> 'Team Event' then
    raise exception 'Registration not found.' using errcode = 'no_data_found';
  end if;
  if v_event.status = 'finished' or v_reg.status in ('denied', 'refunded') then
    raise exception 'This team can no longer be changed.' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from matches m
    join teams t on t.id in (m.team_a_id, m.team_b_id)
    where t.registration_id = v_reg.id
      and (m.status in ('in_progress', 'completed') or m.started_at is not null)
  ) then
    raise exception 'Your team has started playing. Ask the organizer to change players.' using errcode = 'check_violation';
  end if;

  -- Trim names, keep only rows with a name.
  select coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'name', regexp_replace(btrim(e ->> 'name'), '\s+', ' ', 'g'),
             'gender', e ->> 'gender',
             'shirt', nullif(btrim(coalesce(e ->> 'shirt', '')), '')
           )) order by ord), '[]'::jsonb)
    into v_clean
  from jsonb_array_elements(coalesce(p_roster, '[]'::jsonb)) with ordinality as x(e, ord)
  where jsonb_typeof(e) = 'object' and btrim(coalesce(e ->> 'name', '')) <> '';

  if jsonb_array_length(v_clean) > v_cat.team_roster_max then
    raise exception 'A team can have at most % players.', v_cat.team_roster_max using errcode = 'check_violation';
  end if;
  if not roster_is_valid(v_clean) then
    raise exception 'Give every player a name and mark them as a man or a woman.' using errcode = 'check_violation';
  end if;

  update registrations set roster = v_clean where id = v_reg.id;
  return v_clean;
end;
$$;

revoke all on function update_team_roster(uuid, jsonb) from public;
grant execute on function update_team_roster(uuid, jsonb) to anon, authenticated;

-- The status link also shows the team's roster and whether it can still be
-- changed there.
drop function if exists registration_status(uuid);
create or replace function registration_status(p_id uuid)
returns table (
  id uuid,
  player_name text,
  player2_name text,
  category_name text,
  event_name text,
  event_slug text,
  status text,
  created_at timestamptz,
  refunded_at timestamptz,
  partner_name text,
  player_level text,
  is_team boolean,
  roster jsonb,
  roster_max smallint,
  roster_locked boolean
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id, r.player_name, r.player2_name, c.name, e.name, e.slug, r.status, r.created_at, r.refunded_at,
         case when c.partner_drawn_at is not null then p.player_name end,
         r.player_level,
         coalesce(c.match_type = 'Team Event', false),
         case when c.match_type = 'Team Event' then coalesce(r.roster, '[]'::jsonb) end,
         c.team_roster_max,
         (e.status = 'finished' or r.status in ('denied', 'refunded') or exists (
           select 1 from matches m
           join teams t on t.id in (m.team_a_id, m.team_b_id)
           where t.registration_id = r.id
             and (m.status in ('in_progress', 'completed') or m.started_at is not null)
         ))
  from registrations r
  join events e on e.id = r.event_id
  left join categories c on c.id = r.category_id
  left join registrations p on p.id = r.partner_registration_id
  where r.id = p_id and e.is_published = true;
$$;

revoke all on function registration_status(uuid) from public;
grant execute on function registration_status(uuid) to anon, authenticated;


-- Team Event, part 2: ties. Safe to run more than once. ASCII only.
--
-- A tie is one meeting of two Team Event teams. It is played as three
-- ordinary matches rows (tie_slot womens / mens / mixed, match codes
-- <tie code>-1, -2, -3), so starting, umpire phones, live scoring and score
-- entry all work as for any match. lineup_a / lineup_b hold the two players
-- each team sent out for that match, as ["Ana Cruz", "Bea Reyes"].
--
-- Results:
--  * each match adds its points to the teams (points for / against), but
--    no win or loss (apply_match_result);
--  * the tie adds the win and the loss (recompute_tie), once it's decided:
--      best_of 1 = all three matches are played (round robin): decided when
--                  all are done, by matches won, then points;
--      best_of 3 = first to win two (semifinals and final): the match not
--                  needed any more is set to canceled, and set back to
--                  scheduled if a corrected score makes it needed again.
-- So teams.wins counts ties won and points_for counts every point played,
-- which is what the round robin standings rank by.

create table if not exists ties (
  id uuid primary key default gen_random_uuid(),
  bracket_id uuid not null references brackets(id) on delete cascade,
  team_a_id uuid references teams(id) on delete cascade,
  team_b_id uuid references teams(id) on delete cascade,
  match_code text not null,
  round_number integer,
  playoff_stage text,
  best_of smallint not null default 1,
  wins_a smallint not null default 0,
  wins_b smallint not null default 0,
  points_a integer not null default 0,
  points_b integer not null default 0,
  winner_team_id uuid references teams(id) on delete set null,
  status text not null default 'scheduled',
  created_at timestamptz not null default now()
);
alter table ties drop constraint if exists ties_best_of_check;
alter table ties add constraint ties_best_of_check check (best_of in (1, 3));
alter table ties drop constraint if exists ties_status_check;
alter table ties add constraint ties_status_check check (status in ('scheduled', 'in_progress', 'completed'));
create unique index if not exists ties_bracket_code on ties (bracket_id, match_code);
create index if not exists ties_team_a on ties (team_a_id);
create index if not exists ties_team_b on ties (team_b_id);

alter table matches add column if not exists tie_id uuid references ties(id) on delete cascade;
alter table matches add column if not exists tie_slot text;
alter table matches add column if not exists lineup_a jsonb;
alter table matches add column if not exists lineup_b jsonb;
alter table matches drop constraint if exists matches_tie_slot_check;
alter table matches add constraint matches_tie_slot_check check (tie_slot is null or tie_slot in ('womens', 'mens', 'mixed'));
alter table matches drop constraint if exists matches_lineup_shape;
alter table matches add constraint matches_lineup_shape check (
  (lineup_a is null or (jsonb_typeof(lineup_a) = 'array' and jsonb_array_length(lineup_a) <= 2))
  and (lineup_b is null or (jsonb_typeof(lineup_b) = 'array' and jsonb_array_length(lineup_b) <= 2))
);
create index if not exists matches_tie on matches (tie_id) where tie_id is not null;

alter table ties enable row level security;

drop policy if exists "ties_owner_all" on ties;
create policy "ties_owner_all" on ties for all
  using (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = ties.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist')) and e.status <> 'finished'))
  with check (exists (select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id where b.id = ties.bracket_id and (e.organizer_id = auth.uid() or has_event_permission(e.id, 'brackets') or has_event_permission(e.id, 'matchlist')) and e.status <> 'finished'));

drop policy if exists "ties_select_public_or_owner" on ties;
create policy "ties_select_public_or_owner" on ties for select
  using (
    exists (
      select 1 from brackets b join categories c on c.id = b.category_id join events e on e.id = c.event_id
      where b.id = ties.bracket_id and (e.is_published = true or e.organizer_id = auth.uid() or has_event_permission(e.id, 'member'))
    )
  );

grant select on ties to anon, authenticated;
grant insert, update, delete on ties to authenticated;

-- A match of a tie adds points only; the tie adds the win and the loss.
create or replace function apply_match_result()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'completed' then
    update teams set
      wins = wins - case when old.tie_id is null and id = old.winner_team_id then 1 else 0 end,
      losses = losses - case when old.tie_id is null and id is distinct from old.winner_team_id then 1 else 0 end,
      points_for = points_for - case when id = old.team_a_id then old.score_a else old.score_b end,
      points_against = points_against - case when id = old.team_a_id then old.score_b else old.score_a end
    where id in (old.team_a_id, old.team_b_id);
  end if;

  if new.status <> 'completed' then
    return new;
  end if;

  update teams set
    wins = wins + case when new.tie_id is null and id = new.winner_team_id then 1 else 0 end,
    losses = losses + case when new.tie_id is null and id is distinct from new.winner_team_id then 1 else 0 end,
    points_for = points_for + case when id = new.team_a_id then new.score_a else new.score_b end,
    points_against = points_against + case when id = new.team_a_id then new.score_b else new.score_a end
  where id in (new.team_a_id, new.team_b_id);
  return new;
end;
$$;

-- Recounts one tie from its matches and moves the tie's win and loss on the
-- teams when its result changes. Safe to call any number of times.
create or replace function recompute_tie(p_tie_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  t ties%rowtype;
  v_wa integer;
  v_wb integer;
  v_pa integer;
  v_pb integer;
  v_open integer;
  v_started integer;
  v_total integer;
  v_winner uuid;
  v_status text;
begin
  select * into t from ties where id = p_tie_id for update;
  if not found then
    return;
  end if;

  select count(*) into v_total from matches where tie_id = t.id;
  if v_total = 0 then
    -- Its matches were removed (Start over, a team moved): the tie goes too.
    if t.status = 'completed' and t.winner_team_id is not null then
      update teams set wins = wins - 1 where id = t.winner_team_id;
      update teams set losses = losses - 1
      where id = case when t.winner_team_id = t.team_a_id then t.team_b_id else t.team_a_id end;
    end if;
    delete from ties where id = t.id;
    return;
  end if;

  -- Best of 3: once a team has won two, the match left over isn't needed.
  -- A corrected score that makes it needed again puts it back.
  if t.best_of = 3 then
    select count(*) filter (where status = 'completed' and winner_team_id = t.team_a_id),
           count(*) filter (where status = 'completed' and winner_team_id = t.team_b_id)
      into v_wa, v_wb
    from matches where tie_id = t.id;
    if greatest(v_wa, v_wb) >= 2 then
      update matches set status = 'canceled'
      where tie_id = t.id and status = 'scheduled' and started_at is null;
    else
      update matches set status = 'scheduled'
      where tie_id = t.id and status = 'canceled' and score_a is null and score_b is null;
    end if;
    -- The updates above can run this function again; read the tie afresh.
    select * into t from ties where id = p_tie_id for update;
    if not found then
      return;
    end if;
  end if;

  select
    count(*) filter (where status = 'completed' and winner_team_id = t.team_a_id),
    count(*) filter (where status = 'completed' and winner_team_id = t.team_b_id),
    coalesce(sum(case when status <> 'completed' then 0 when team_a_id = t.team_a_id then coalesce(score_a, 0) else coalesce(score_b, 0) end), 0),
    coalesce(sum(case when status <> 'completed' then 0 when team_a_id = t.team_a_id then coalesce(score_b, 0) else coalesce(score_a, 0) end), 0),
    count(*) filter (where status not in ('completed', 'canceled')),
    count(*) filter (where status in ('in_progress', 'completed') or started_at is not null)
    into v_wa, v_wb, v_pa, v_pb, v_open, v_started
  from matches where tie_id = t.id;

  if (t.best_of = 3 and greatest(v_wa, v_wb) >= 2) or v_open = 0 then
    v_status := 'completed';
    v_winner := case
      when v_wa > v_wb then t.team_a_id
      when v_wb > v_wa then t.team_b_id
      when v_pa > v_pb then t.team_a_id
      when v_pb > v_pa then t.team_b_id
      else null
    end;
  else
    v_status := case when v_started > 0 then 'in_progress' else 'scheduled' end;
    v_winner := null;
  end if;

  -- Move the tie's win/loss only when the decided result changes.
  if (t.status = 'completed') is distinct from (v_status = 'completed') or t.winner_team_id is distinct from v_winner then
    if t.status = 'completed' and t.winner_team_id is not null then
      update teams set wins = wins - 1 where id = t.winner_team_id;
      update teams set losses = losses - 1
      where id = case when t.winner_team_id = t.team_a_id then t.team_b_id else t.team_a_id end;
    end if;
    if v_status = 'completed' and v_winner is not null then
      update teams set wins = wins + 1 where id = v_winner;
      update teams set losses = losses + 1
      where id = case when v_winner = t.team_a_id then t.team_b_id else t.team_a_id end;
    end if;
  end if;

  update ties set wins_a = v_wa, wins_b = v_wb, points_a = v_pa, points_b = v_pb,
         winner_team_id = v_winner, status = v_status
  where id = t.id
    and (wins_a, wins_b, points_a, points_b, winner_team_id, status)
        is distinct from (v_wa, v_wb, v_pa, v_pb, v_winner, v_status);
end;
$$;

revoke all on function recompute_tie(uuid) from public, anon, authenticated;

create or replace function matches_tie_sync()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.tie_id is not null then
    perform recompute_tie(old.tie_id);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.tie_id is not null
     and (tg_op = 'INSERT' or new.tie_id is distinct from old.tie_id) then
    perform recompute_tie(new.tie_id);
  end if;
  return null;
end;
$$;

drop trigger if exists matches_tie_sync on matches;
create trigger matches_tie_sync
  after insert or update of status, score_a, score_b, winner_team_id, tie_id, started_at or delete on matches
  for each row execute function matches_tie_sync();

-- Start over also clears the category's ties (their matches go with them).
create or replace function reset_category_matchlist(p_category_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events%rowtype;
  v_count integer;
begin
  select e.* into v_event from categories c join events e on e.id = c.event_id where c.id = p_category_id;
  if not found then
    raise exception 'Category not found';
  end if;
  if not (v_event.organizer_id = auth.uid() or has_event_permission(v_event.id, 'brackets') or has_event_permission(v_event.id, 'matchlist')) then
    raise exception 'You don''t have permission to change this match list' using errcode = '42501';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished and locked.' using errcode = 'check_violation';
  end if;

  perform 1 from matches m join brackets b on b.id = m.bracket_id where b.category_id = p_category_id for update of m;
  if exists (
    select 1 from matches m join brackets b on b.id = m.bracket_id
    where b.category_id = p_category_id
      and (m.started_at is not null or m.score_a is not null or m.score_b is not null or m.status = 'in_progress')
  ) then
    raise exception 'Some matches in this category have already been started or scored, so the match list can''t be started over. Use Update match list instead.'
      using errcode = 'check_violation';
  end if;

  delete from matches m using brackets b where b.id = m.bracket_id and b.category_id = p_category_id;
  get diagnostics v_count = row_count;
  delete from ties t using brackets b where b.id = t.bracket_id and b.category_id = p_category_id;
  delete from teams t using brackets b where b.id = t.bracket_id and b.category_id = p_category_id and b.kind = 'playoff';
  return v_count;
end;
$$;

revoke all on function reset_category_matchlist(uuid) from public, anon;
grant execute on function reset_category_matchlist(uuid) to authenticated;



-- T-shirt claiming at check-in. Safe to run more than once. ASCII only.
--
-- registrations.shirts_claimed: which shirts of an entry were handed out, as
-- { "<key>": "<time claimed>" }. The key is player1 / player2, or for a Team
-- Event entry the player's name in lower case (one shirt per player).
--
-- Players claim on the public check-in page through claim_checkin_shirts,
-- after checking in. They can't take a claim back: only the organizer (or
-- staff with check-in access) can, through set_shirt_claimed. anon has no
-- access to the column itself (column grants on registrations).

alter table registrations add column if not exists shirts_claimed jsonb not null default '{}'::jsonb;
alter table registrations drop constraint if exists registrations_shirts_claimed_object;
alter table registrations add constraint registrations_shirts_claimed_object
  check (jsonb_typeof(shirts_claimed) = 'object');

-- The shirts of one entry: [{ key, name, size, checked_in, claimed_at }].
create or replace function registration_shirts(p_reg registrations)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'key', s.key, 'name', s.name, 'size', s.size,
           'checked_in', s.checked_in, 'claimed_at', p_reg.shirts_claimed ->> s.key
         ) order by s.ord), '[]'::jsonb)
  from (
    select lower(regexp_replace(btrim(m ->> 'name'), '\s+', ' ', 'g')) as key,
           m ->> 'name' as name,
           nullif(m ->> 'shirt', '') as size,
           p_reg.player1_checked_in_at is not null as checked_in,
           ord
    from jsonb_array_elements(case when jsonb_typeof(p_reg.roster) = 'array' then p_reg.roster else '[]'::jsonb end)
         with ordinality as x(m, ord)
    where btrim(coalesce(m ->> 'name', '')) <> ''
    union all
    select 'player1', p_reg.player_name, nullif(p_reg.player1_shirt_size, ''), p_reg.player1_checked_in_at is not null, 1
    where not exists (select 1 from categories c where c.id = p_reg.category_id and c.match_type = 'Team Event')
    union all
    select 'player2', p_reg.player2_name, nullif(p_reg.player2_shirt_size, ''), p_reg.player2_checked_in_at is not null, 2
    where coalesce(p_reg.player2_name, '') <> ''
      and not exists (select 1 from categories c where c.id = p_reg.category_id and c.match_type = 'Team Event')
  ) s;
$$;

revoke all on function registration_shirts(registrations) from public, anon;
grant execute on function registration_shirts(registrations) to authenticated;

-- Public: the shirts of an entry's checked-in players, or [] when the event
-- doesn't ask for shirts (or the entry isn't approved / published).
create or replace function checkin_shirts(p_registration_id uuid)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select coalesce((
    select jsonb_agg(s order by ord)
    from registrations r
    join events e on e.id = r.event_id
    cross join lateral jsonb_array_elements(registration_shirts(r)) with ordinality as x(s, ord)
    where r.id = p_registration_id and r.status = 'approved'
      and e.is_published = true and e.ask_shirt_size = true
      and (s ->> 'checked_in')::boolean
  ), '[]'::jsonb);
$$;

revoke all on function checkin_shirts(uuid) from public;
grant execute on function checkin_shirts(uuid) to anon, authenticated;

-- Public: marks shirts as received. Only for checked-in players; a shirt
-- already claimed keeps its first time. Returns the same list as above.
create or replace function claim_checkin_shirts(p_registration_id uuid, p_keys text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg registrations%rowtype;
  v_event events%rowtype;
  v_new jsonb;
begin
  select * into v_reg from registrations where id = p_registration_id and status = 'approved' for update;
  if not found then
    raise exception 'Registration not found.' using errcode = 'no_data_found';
  end if;
  select * into v_event from events where id = v_reg.event_id;
  if not coalesce(v_event.is_published, false) or not coalesce(v_event.ask_shirt_size, false) then
    raise exception 'This event has no T-shirts to claim.' using errcode = 'check_violation';
  end if;
  if v_event.status = 'finished' then
    raise exception 'This event is finished. Ask the organizer about your shirt.' using errcode = 'check_violation';
  end if;

  select coalesce(jsonb_object_agg(s ->> 'key', to_jsonb(now())), '{}'::jsonb) into v_new
  from jsonb_array_elements(registration_shirts(v_reg)) as x(s)
  where s ->> 'key' = any (coalesce(p_keys, '{}'::text[]))
    and (s ->> 'checked_in')::boolean
    and s ->> 'claimed_at' is null;

  if v_new <> '{}'::jsonb then
    update registrations set shirts_claimed = shirts_claimed || v_new where id = v_reg.id;
  end if;
  return checkin_shirts(p_registration_id);
end;
$$;

revoke all on function claim_checkin_shirts(uuid, text[]) from public;
grant execute on function claim_checkin_shirts(uuid, text[]) to anon, authenticated;

-- Organizer / check-in staff: marks one shirt handed out, or takes it back.
-- Runs as the caller, so registrations_update_owner decides who may. Returns
-- the entry's shirts_claimed.
create or replace function set_shirt_claimed(p_registration_id uuid, p_key text, p_claimed boolean)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_claimed jsonb;
begin
  update registrations r
  set shirts_claimed = case
    when not p_claimed then r.shirts_claimed - p_key
    when r.shirts_claimed ? p_key then r.shirts_claimed
    else r.shirts_claimed || jsonb_build_object(p_key, now())
  end
  where r.id = p_registration_id
    and (not p_claimed or exists (
      select 1 from jsonb_array_elements(registration_shirts(r)) as x(s) where s ->> 'key' = p_key
    ))
  returning r.shirts_claimed into v_claimed;
  if not found then
    raise exception 'This shirt can''t be changed. The event may be finished, or you don''t have check-in access.' using errcode = '42501';
  end if;
  return v_claimed;
end;
$$;

revoke all on function set_shirt_claimed(uuid, text, boolean) from public, anon;
grant execute on function set_shirt_claimed(uuid, text, boolean) to authenticated;

-- Public self check-in (p_in false = the 5-minute partner wait ran out).
-- The check-in page used to update the row directly, which only works for
-- visitors who aren't signed in: for a player signed in to their own account
-- the update matched no row and the page waited forever. Same rule for both
-- now: an approved entry of a published event.
create or replace function self_check_in(p_registration_id uuid, p_slot text, p_in boolean default true)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_slot not in ('player1', 'player2') then
    raise exception 'Unknown player.' using errcode = 'check_violation';
  end if;
  update registrations r
  set player1_checked_in_at = case when p_slot = 'player1' then (case when p_in then now() end) else r.player1_checked_in_at end,
      player2_checked_in_at = case when p_slot = 'player2' then (case when p_in then now() end) else r.player2_checked_in_at end
  where r.id = p_registration_id and r.status = 'approved'
    and exists (select 1 from events e where e.id = r.event_id and e.is_published = true);
  if not found then
    raise exception 'We couldn''t check you in. Ask the organizer for help.' using errcode = 'no_data_found';
  end if;
end;
$$;

revoke all on function self_check_in(uuid, text, boolean) from public;
grant execute on function self_check_in(uuid, text, boolean) to anon, authenticated;
