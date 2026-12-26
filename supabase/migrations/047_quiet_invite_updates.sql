-- 047_quiet_invite_updates.sql
-- "Save without emailing" on an online event: the calendar invite changes, but
-- Google emails nobody about it.
--
-- Holds the hash of the exact invite an admin chose to save quietly. The sync
-- stays quiet only while the invite still matches it, so a later change that
-- should be emailed can't be silenced by an old choice.

alter table public.event_online_details add column if not exists quiet_hash text;
