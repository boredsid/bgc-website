-- 035_backfill_guild_created_at.sql
-- Migration 031 added `created_at timestamptz not null default now()` to
-- `guild_path_members`, which stamped every historical membership with the
-- migration timestamp (2026-12-15 16:01:23 UTC) and made months-old memberships
-- appear as "bought 14 hr ago" on the Home "Latest bookings" feed.
--
-- Backfill those pre-migration rows using `paid_at` when recorded, otherwise
-- the start of `starts_at` in Asia/Kolkata (+05:30). Any row genuinely created
-- after migration 031 (or with starts_at >= 2026-12-15) is left untouched.

update public.guild_path_members
set created_at = coalesce(
  paid_at,
  (starts_at::text || ' 00:00:00+05:30')::timestamptz
)
where starts_at < date '2026-12-15'
  and created_at >= timestamptz '2026-12-15 16:00:00+00'
  and created_at <= timestamptz '2026-12-15 16:05:00+00';
