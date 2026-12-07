-- Run once in the Supabase SQL editor, BEFORE deploying the frontend that
-- ships with it (the Registration settings tab, the T-shirt size question
-- and the 2 MB upload limit). Safe to re-run. Mirrors the REGISTRATION
-- SETTINGS section of schema.sql.
begin;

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

commit;

notify pgrst, 'reload schema';
