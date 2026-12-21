-- Events should only become "past" after their last calendar day in Bangalore
-- (Asia/Kolkata) has passed, not the moment their start (or end) clock time
-- passes.
--
-- Previously `events_sync_ends_at()` only extended `ends_at` to 23:59:59 IST
-- for `is_all_day = true`, setting timed events to `coalesce(end_date, date)`.
-- Single-slot timed events (where `end_date` is null) therefore flipped to
-- past the instant they started. Now every event's `ends_at` is 23:59:59 IST
-- of its last Bangalore calendar day (`coalesce(end_date, date)`).

create or replace function public.events_sync_ends_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Every event stays upcoming through the end of its last calendar day in
  -- Bangalore (Asia/Kolkata), and becomes past only once that day passes.
  new.ends_at := (
    date_trunc('day', (coalesce(new.end_date, new.date) at time zone 'Asia/Kolkata'))
    + interval '1 day' - interval '1 second'
  ) at time zone 'Asia/Kolkata';
  return new;
end;
$$;

-- Backfill existing events so timed events also use end-of-day IST `ends_at`.
update public.events
set ends_at = (
  date_trunc('day', (coalesce(end_date, date) at time zone 'Asia/Kolkata'))
  + interval '1 day' - interval '1 second'
) at time zone 'Asia/Kolkata'
where ends_at is distinct from (
  date_trunc('day', (coalesce(end_date, date) at time zone 'Asia/Kolkata'))
  + interval '1 day' - interval '1 second'
) at time zone 'Asia/Kolkata';

comment on column public.events.end_date is
  'Optional last instant of the event. Null means a single-day event. Never before date.';

comment on column public.events.ends_at is
  'Derived and trigger-maintained (23:59:59 Asia/Kolkata of the event''s last calendar day). Filter upcoming/past on this, never on date, so an event only becomes past after its day passes.';
