-- 050_needs_you_dismissals.sql
--
-- Admin → Home → Needs you: which callouts an admin has dismissed. A dismissal
-- hides the callout for every admin and changes nothing about the thing itself.
--
-- 048 and 049 are kept for other work that this doesn't depend on.
--
-- Don't add a clean-up job: deleting old rows would bring dismissed callouts back.

create table if not exists public.needs_you_dismissals (
  -- What was dismissed, e.g. 'enquiry:<id>'. The keys are built in
  -- worker/src/admin/needs-you.ts.
  item_key text primary key check (char_length(item_key) between 1 and 120),
  -- The newest thing in the callout when it was dismissed. Anything newer brings it back.
  seen_at timestamptz not null,
  -- What it looked like then, e.g. a chargeback's deadline. A different state brings it back.
  seen_state text not null default '' check (char_length(seen_state) <= 120),
  dismissed_by text not null,
  dismissed_at timestamptz not null default now()
);

-- Worker only: RLS on, no policies.
alter table public.needs_you_dismissals enable row level security;
revoke all on public.needs_you_dismissals from anon;
grant all on public.needs_you_dismissals to authenticated, service_role;
