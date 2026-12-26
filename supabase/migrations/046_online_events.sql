-- 046_online_events.sql
-- Online events. People get the joining link through a Google Calendar invite
-- sent from hello@: confirmed bookings are added as guests, cancelled ones are
-- removed. Plan: docs/superpowers/plans/2026-12-26-online-events.md
--
--   1. events.is_online
--   2. event_online_details         joining link, and whether the invite is up to date
--   3. event_calendar_guests        guests we added, so hand-added hosts are left alone
--   4. google_calendar_connection   the hello@ sign-in, encrypted
--   5. registrations.join_reminder_sent_at
--   6. triggers                     mark an event for syncing when a booking or detail changes
--   7. functions                    one sync per event at a time
--   8. analytics.events.is_online
--
-- The joining link must never go in `events`: the site reads that table with the
-- public key, so every column in it is readable by anyone.

-- ============================================
-- 1. EVENTS
-- ============================================
alter table public.events add column if not exists is_online boolean not null default false;

-- Google allows 200 guests on one calendar event.
alter table public.events drop constraint if exists events_online_capacity;
alter table public.events add constraint events_online_capacity
  check (not is_online or capacity <= 200);

-- ============================================
-- 2. ONLINE DETAILS
-- ============================================
-- No foreign key to events, on purpose: when an event is deleted, this row has
-- to outlive it until its calendar event has been deleted too.
create table if not exists public.event_online_details (
  event_id uuid primary key,
  join_url text check (join_url is null or (join_url ~ '^https://\S+$' and char_length(join_url) <= 1000)),
  instructions text check (instructions is null or char_length(instructions) <= 2000),
  calendar_event_id text,
  -- What the invite said when last sent, so an unchanged invite is not re-sent.
  content_hash text,
  -- Counters, not a flag: a booking that lands mid-sync raises sync_version
  -- again, so finishing the older sync can't hide it.
  sync_version integer not null default 1,
  synced_version integer not null default 0,
  needs_sync boolean generated always as (sync_version > synced_version) stored,
  lock_token uuid,
  locked_until timestamptz,
  last_attempt_at timestamptz,
  last_synced_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  updated_at timestamptz not null default now()
);

create index if not exists event_online_details_needs_sync_idx
  on public.event_online_details (last_attempt_at nulls first) where needs_sync;

-- ============================================
-- 3. GUESTS WE ADDED
-- ============================================
create table if not exists public.event_calendar_guests (
  event_id uuid not null references public.event_online_details (event_id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and email <> ''),
  -- Written before Google is called and stamped after, so a crash in between
  -- never leaves a guest we can't recognise as ours.
  invited_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  primary key (event_id, email)
);

-- ============================================
-- 4. GOOGLE SIGN-IN
-- ============================================
create table if not exists public.google_calendar_connection (
  id boolean primary key default true check (id),
  account_email text,
  -- AES-GCM, keyed by a Worker secret. No endpoint ever returns these.
  token_ciphertext text,
  token_iv text,
  status text not null default 'not_connected'
    check (status in ('not_connected', 'connected', 'needs_reconnect')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  last_checked_at timestamptz,
  connected_by text,
  connected_at timestamptz,
  -- The sign-in in progress. Only a hash of the state is kept, and it works once.
  state_hash text,
  state_expires_at timestamptz,
  state_created_by text,
  updated_at timestamptz not null default now(),
  check (
    status <> 'connected'
    or (account_email is not null and token_ciphertext is not null and token_iv is not null)
  )
);

insert into public.google_calendar_connection (id) values (true) on conflict (id) do nothing;

-- Worker only: RLS on, no policies.
do $$
declare t text;
begin
  foreach t in array array['event_online_details', 'event_calendar_guests', 'google_calendar_connection'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant all on public.%I to authenticated, service_role', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end;
$$;

-- ============================================
-- 5. REMINDERS
-- ============================================
alter table public.registrations add column if not exists join_reminder_sent_at timestamptz;

-- ============================================
-- 6. TRIGGERS: "THIS EVENT'S INVITE IS OUT OF DATE"
-- ============================================
-- Bookings are confirmed and cancelled from many places, including database
-- functions. Marking the event here means none of them can be forgotten.

create or replace function public.online_event_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    update event_online_details
      set sync_version = sync_version + 1, updated_at = now()
      where event_id = old.id;
    return null;
  end if;

  if new.is_online then
    if tg_op = 'UPDATE'
      and (old.is_online, old.name, old.description, old.date, old.end_date, old.is_all_day,
           old.venue_name, old.externally_managed)
        is not distinct from
          (new.is_online, new.name, new.description, new.date, new.end_date, new.is_all_day,
           new.venue_name, new.externally_managed)
    then
      return null;
    end if;
    insert into event_online_details (event_id) values (new.id)
    on conflict (event_id) do update
      set sync_version = event_online_details.sync_version + 1, updated_at = now();
  elsif tg_op = 'UPDATE' and old.is_online then
    update event_online_details
      set sync_version = sync_version + 1, updated_at = now()
      where event_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists events_online_changed on public.events;
create trigger events_online_changed
  after insert or update or delete on public.events
  for each row execute function public.online_event_changed();

create or replace function public.online_details_changed()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (old.join_url, old.instructions) is distinct from (new.join_url, new.instructions) then
    new.sync_version := old.sync_version + 1;
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists event_online_details_changed on public.event_online_details;
create trigger event_online_details_changed
  before update of join_url, instructions on public.event_online_details
  for each row execute function public.online_details_changed();

-- In-person events have no event_online_details row, so for them this updates nothing.
create or replace function public.online_booking_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_in boolean := tg_op <> 'INSERT' and old.payment_status = 'confirmed';
  v_is_in boolean := tg_op <> 'DELETE' and new.payment_status = 'confirmed';
begin
  if not v_was_in and not v_is_in then return null; end if;
  if v_was_in and v_is_in
    and (old.event_id, lower(btrim(old.email))) is not distinct from (new.event_id, lower(btrim(new.email)))
  then
    return null;
  end if;

  update event_online_details
    set sync_version = sync_version + 1, updated_at = now()
    where event_id in (
      select old.event_id where v_was_in
      union
      select new.event_id where v_is_in
    );
  return null;
end;
$$;

drop trigger if exists registrations_online_changed on public.registrations;
create trigger registrations_online_changed
  after insert or update or delete on public.registrations
  for each row execute function public.online_booking_changed();

-- ============================================
-- 7. ONE SYNC PER EVENT AT A TIME
-- ============================================
-- Returns null unless there is something to do and nobody else is doing it.
-- The lock runs out by itself, so a Worker that dies can't block an event.
create or replace function public.online_event_claim_sync(p_event_id uuid)
returns jsonb
language sql
security definer
set search_path = public
as $$
  update event_online_details d
    set lock_token = gen_random_uuid(),
        locked_until = now() + interval '2 minutes',
        last_attempt_at = now()
    where d.event_id = p_event_id
      and d.sync_version > d.synced_version
      and (d.locked_until is null or d.locked_until < now())
    returning jsonb_build_object('token', d.lock_token, 'version', d.sync_version);
$$;

-- Returns true if something changed while the sync ran, so it should run again.
create or replace function public.online_event_finish_sync(
  p_event_id uuid,
  p_token uuid,
  p_version integer,
  p_ok boolean,
  p_error text default null
)
returns boolean
language sql
security definer
set search_path = public
as $$
  with done as (
    update event_online_details d
      set synced_version = case when p_ok then greatest(d.synced_version, p_version) else d.synced_version end,
          last_synced_at = case when p_ok then now() else d.last_synced_at end,
          last_error = left(p_error, 500),
          lock_token = null,
          locked_until = null
      where d.event_id = p_event_id and d.lock_token = p_token
      returning p_ok and d.sync_version > p_version as again
  )
  select coalesce((select again from done), false);
$$;

-- "Sync now" in Admin: check everything again, including addresses Google refused.
create or replace function public.online_event_request_sync(p_event_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update event_calendar_guests set last_error = null where event_id = p_event_id and invited_at is null;
  update event_online_details
    set sync_version = sync_version + 1, updated_at = now()
    where event_id = p_event_id;
$$;

-- Worker only.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in (
      'online_event_changed', 'online_details_changed', 'online_booking_changed',
      'online_event_claim_sync', 'online_event_finish_sync', 'online_event_request_sync'
    )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ============================================
-- 8. ASK AI
-- ============================================
-- New column last, as "create or replace view" requires. No links, no guests.
create or replace view analytics.events as
select
  e.id,
  e.name,
  e.description,
  e.date,
  e.end_date,
  e.is_all_day,
  e.ends_at,
  (e.ends_at >= now()) as is_upcoming,
  (e.date at time zone 'Asia/Kolkata')::date as event_date_ist,
  date_trunc('month', e.date at time zone 'Asia/Kolkata')::date as event_month_ist,
  trim(to_char(e.date at time zone 'Asia/Kolkata', 'Day')) as event_day_of_week_ist,
  nullif(btrim(e.venue_name), '') as venue_name,
  nullif(btrim(e.venue_area), '') as venue_area,
  e.price as price_inr,
  e.capacity,
  e.price_includes,
  e.is_published,
  e.is_collaboration,
  e.externally_managed,
  e.guild_path_exclusive,
  e.replay_pass_free,
  e.custom_questions,
  e.created_at,
  e.is_online
from public.events e;

grant select on analytics.events to analytics_ro;
