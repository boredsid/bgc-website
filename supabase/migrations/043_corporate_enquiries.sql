-- 043_corporate_enquiries.sql
-- Enquiries from the "Plan your event" form on /corporate.
--
-- Until now /corporate only offered WhatsApp, email and the deck, so nothing
-- recorded who was interested, how big their team was, or what brought them.
-- The Worker (service role) writes rows from POST /api/corporate-enquiry and
-- full admins work them from Admin → Corporate → Enquiries. The browser never
-- reads this table directly.

create table if not exists public.corporate_enquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text not null,
  email text not null,
  phone text not null,
  team_size integer not null check (team_size between 2 and 5000),
  -- First day of the month they have in mind; null means "not sure yet".
  preferred_month date check (preferred_month is null or extract(day from preferred_month) = 1),
  venue text not null default 'not_sure'
    check (venue in ('our_office', 'offsite_venue', 'need_venue', 'not_sure')),
  budget_band text not null default 'not_sure'
    check (budget_band in ('under_50k', '50k_1l', '1l_2l', 'over_2l', 'not_sure')),
  message text check (message is null or char_length(message) <= 2000),
  -- From the site-wide ?source= capture (sessionStorage bgc_source).
  source text,
  user_agent text,
  status text not null default 'new'
    check (status in ('new', 'contacted', 'proposal_sent', 'won', 'lost', 'junk')),
  admin_notes text check (admin_notes is null or char_length(admin_notes) <= 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists corporate_enquiries_created_at_idx
  on public.corporate_enquiries (created_at desc);
create index if not exists corporate_enquiries_status_idx
  on public.corporate_enquiries (status);

alter table public.corporate_enquiries enable row level security;
-- No policies: Worker (service role) only.

-- New-table grants (see AGENTS.md): service_role needs an explicit grant from
-- migration 014 on, and default privileges can hand anon a grant, so revoke it.
grant all on public.corporate_enquiries to authenticated, service_role;
revoke all on public.corporate_enquiries from anon;

-- Ask AI: PII-free view (no name, email, phone or free text).
create or replace view analytics.corporate_enquiries as
select
  e.id,
  e.company,
  e.team_size,
  e.preferred_month,
  e.venue,
  e.budget_band,
  e.source,
  e.status,
  e.created_at,
  (e.created_at at time zone 'Asia/Kolkata')::date as created_date_ist,
  date_trunc('month', e.created_at at time zone 'Asia/Kolkata')::date as created_month_ist
from public.corporate_enquiries e;

grant select on analytics.corporate_enquiries to analytics_ro;
