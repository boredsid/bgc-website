-- 052_event_whatsapp_groups.sql
--
-- The WhatsApp group people are sent to once they're booked, for events that
-- have their own. No row means the BGC group in community_details.
--
-- Not a column on `events`: the site reads that table with the public key, so
-- anyone could join the group without booking.
--
-- 051 is the quiz organiser, which this doesn't depend on.

create table if not exists public.event_whatsapp_groups (
  event_id uuid primary key references public.events (id) on delete cascade,
  group_url text not null
    check (group_url ~ '^https://chat\.whatsapp\.com/\S+$' and char_length(group_url) <= 300)
);

-- Worker only: RLS on, no policies.
alter table public.event_whatsapp_groups enable row level security;
revoke all on public.event_whatsapp_groups from anon;
grant all on public.event_whatsapp_groups to authenticated, service_role;
