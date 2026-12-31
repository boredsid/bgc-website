-- 055_corporate_leads.sql
-- Corporate leads: companies that contacted us (inbound) and companies we
-- contacted (outbound), in one list, with a history of what was said.
--
-- Replaces corporate_enquiries (043), which could only hold a filled-in website
-- form. That table stays until a later migration drops it, so the live form
-- keeps working between this migration and the Worker deploy. After the deploy,
-- run the "Copy the old enquiries" part at the bottom once more, to pick up any
-- enquiry that arrived in between.
--
-- Not called `leads`: that table (012) holds event drop-offs.

create table if not exists public.corporate_leads (
  id uuid primary key default gen_random_uuid(),
  -- Who started it. Kept even after they reply.
  direction text not null check (direction in ('inbound', 'outbound')),
  channel text not null default 'other' check (channel in (
    'website', 'email', 'whatsapp', 'phone', 'linkedin', 'instagram', 'referral', 'in_person', 'other')),
  -- The ?source= tag on the link that brought them, or the outreach campaign.
  source text check (source is null or char_length(source) <= 50),

  company text not null check (char_length(btrim(company)) between 1 and 120),
  company_type text check (company_type in ('startup', 'vc_fund', 'community', 'workspace', 'agency', 'other')),
  website text check (website is null or char_length(website) <= 300),
  -- From the website and email, without shared ones like gmail.com. The Worker
  -- fills it in (worker/src/corporate-leads.ts) and the form is matched on it.
  domains text[] not null default '{}',

  contact_name text check (contact_name is null or char_length(contact_name) <= 200),
  contact_role text check (contact_role is null or char_length(contact_role) <= 120),
  email text check (email is null or char_length(email) <= 200),
  phone text check (phone is null or char_length(phone) <= 20),

  team_size integer check (team_size is null or team_size between 2 and 5000),
  -- First day of the month they have in mind; null means "not sure yet".
  preferred_month date check (preferred_month is null or extract(day from preferred_month) = 1),
  venue text not null default 'not_sure'
    check (venue in ('our_office', 'offsite_venue', 'need_venue', 'not_sure')),
  budget_band text not null default 'not_sure'
    check (budget_band in ('under_50k', '50k_1l', '1l_2l', 'over_2l', 'not_sure')),
  message text check (message is null or char_length(message) <= 2000),

  -- Outbound research: why now, and the line to mention when writing.
  why_now text check (why_now is null or char_length(why_now) <= 1000),
  mention text check (mention is null or char_length(mention) <= 300),
  research_url text check (research_url is null or char_length(research_url) <= 1000),

  status text not null default 'new'
    check (status in ('new', 'contacted', 'talking', 'proposal_sent', 'won', 'lost', 'junk')),
  closed_reason text check (closed_reason in ('no_reply', 'not_now', 'budget', 'someone_else', 'not_a_fit')),
  -- The proposal's amount, then the booked amount.
  amount_inr integer check (amount_inr is null or amount_inr >= 0),
  event_date date,

  next_follow_up_on date,
  -- When that date was picked, so Home can tell a new follow-up from a dismissed one.
  follow_up_set_at timestamptz,
  last_contacted_at timestamptz,
  replied_at timestamptz,
  -- How many times we've written since they last said something.
  unanswered_count integer not null default 0 check (unanswered_count >= 0),
  -- When they last asked us for an event. Null for companies that never have.
  enquired_at timestamptz,

  user_agent text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint corporate_leads_reason_only_when_closed check (closed_reason is null or status = 'lost'),
  constraint corporate_leads_follow_up_only_when_live check (
    next_follow_up_on is null
    or status in ('new', 'contacted', 'talking', 'proposal_sent')
    or (status = 'lost' and closed_reason = 'not_now'))
);

create index if not exists corporate_leads_created_at_idx on public.corporate_leads (created_at desc);

create table if not exists public.corporate_lead_history (
  id uuid primary key default gen_random_uuid(),
  -- The order things were logged in, which is what Undo goes by.
  seq bigint generated always as identity,
  lead_id uuid not null references public.corporate_leads(id) on delete cascade,
  -- Made by the browser: one per tap, shared by every lead it was for. A second
  -- tap brings the same id and does nothing.
  action_id uuid not null,
  kind text not null check (kind in (
    'added', 'enquiry', 'wrote', 'replied', 'proposal', 'booked', 'closed', 'reopened', 'junk', 'note', 'follow_up')),
  channel text check (channel in (
    'website', 'email', 'whatsapp', 'phone', 'linkedin', 'instagram', 'referral', 'in_person', 'other')),
  body text check (body is null or char_length(body) <= 4000),
  -- What the form said, or the amount, reason and dates that were logged.
  details jsonb not null default '{}'::jsonb,
  -- The lead's stage and dates before this, for Undo.
  before jsonb,
  happened_at timestamptz not null default now(),
  created_by text,
  created_at timestamptz not null default now(),
  unique (action_id, lead_id)
);

create index if not exists corporate_lead_history_lead_idx on public.corporate_lead_history (lead_id, seq desc);

-- ---------------------------------------------------------------------------
-- Worker only: RLS on, no policies.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['corporate_leads', 'corporate_lead_history'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant all on public.%I to authenticated, service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- corporate_lead_add: a lead typed in by an admin. p_lead->>'id' comes from the
-- browser, so saving twice adds one lead.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_add(p_lead jsonb, p_actor text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.corporate_leads := jsonb_populate_record(null::public.corporate_leads, p_lead);
begin
  insert into public.corporate_leads (
    id, direction, channel, source, company, company_type, website, domains,
    contact_name, contact_role, email, phone, team_size, preferred_month, venue, budget_band, message,
    why_now, mention, research_url, enquired_at, created_by
  ) values (
    v.id, v.direction, coalesce(v.channel, 'other'), v.source, v.company, v.company_type, v.website, coalesce(v.domains, '{}'),
    v.contact_name, v.contact_role, v.email, v.phone, v.team_size, v.preferred_month,
    coalesce(v.venue, 'not_sure'), coalesce(v.budget_band, 'not_sure'), v.message,
    v.why_now, v.mention, v.research_url, case when v.direction = 'inbound' then now() end, p_actor
  )
  on conflict (id) do nothing;
  if found then
    insert into public.corporate_lead_history (lead_id, action_id, kind, channel, created_by)
    values (v.id, v.id, 'added', coalesce(v.channel, 'other'), p_actor);
  end if;
  return v.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- corporate_lead_log: something happened. Writes the history, the stage and the
-- next follow-up together, for one lead or many. The Worker picks the dates.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_log(
  p_action_id uuid,
  p_lead_ids uuid[],
  p_kind text,
  p_actor text,
  p_channel text default null,
  p_body text default null,
  p_happened_at timestamptz default now(),
  p_follow_up_on date default null,
  p_amount_inr integer default null,
  p_event_date date default null,
  p_closed_reason text default null
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.corporate_leads;
  v_new public.corporate_leads;
  v_count integer := 0;
begin
  if p_kind not in ('wrote', 'replied', 'proposal', 'booked', 'closed', 'reopened', 'junk', 'note', 'follow_up') then
    raise exception 'unknown_kind';
  end if;

  for v_old in
    select * from public.corporate_leads where id = any(p_lead_ids) order by id for update
  loop
    v_count := v_count + 1;
    -- A second tap: already done.
    continue when exists (
      select 1 from public.corporate_lead_history where action_id = p_action_id and lead_id = v_old.id);
    v_new := v_old;

    case p_kind
      when 'wrote' then
        if v_old.status in ('new', 'lost', 'junk') then v_new.status := 'contacted'; end if;
        v_new.unanswered_count := case when v_old.status in ('lost', 'junk') then 1 else v_old.unanswered_count + 1 end;
        v_new.last_contacted_at := greatest(v_old.last_contacted_at, p_happened_at);
      when 'replied' then
        if v_old.status in ('new', 'contacted', 'lost', 'junk') then v_new.status := 'talking'; end if;
        v_new.unanswered_count := 0;
        v_new.replied_at := greatest(v_old.replied_at, p_happened_at);
      when 'proposal' then
        if v_old.status = 'won' then raise exception 'already_booked'; end if;
        v_new.status := 'proposal_sent';
        v_new.unanswered_count := case when v_old.status in ('lost', 'junk') then 1 else v_old.unanswered_count + 1 end;
        v_new.last_contacted_at := greatest(v_old.last_contacted_at, p_happened_at);
        v_new.amount_inr := coalesce(p_amount_inr, v_old.amount_inr);
      when 'booked' then
        v_new.status := 'won';
        v_new.unanswered_count := 0;
        v_new.amount_inr := coalesce(p_amount_inr, v_old.amount_inr);
        v_new.event_date := coalesce(p_event_date, v_old.event_date);
      when 'closed' then
        if p_closed_reason is null then raise exception 'reason_needed'; end if;
        v_new.status := 'lost';
      when 'junk' then
        v_new.status := 'junk';
      when 'reopened' then
        if v_old.status not in ('won', 'lost', 'junk') then raise exception 'not_closed'; end if;
        v_new.status := case
          when v_old.replied_at is not null then 'talking'
          when v_old.last_contacted_at is not null then 'contacted'
          else 'new' end;
        v_new.unanswered_count := 0;
      when 'follow_up' then
        if p_follow_up_on is null then raise exception 'date_needed'; end if;
        if v_old.status in ('won', 'junk') or (v_old.status = 'lost' and v_old.closed_reason is distinct from 'not_now') then
          raise exception 'not_open';
        end if;
      when 'note' then null;
    end case;

    v_new.closed_reason := case
      when p_kind = 'closed' then p_closed_reason
      when v_new.status = 'lost' then v_old.closed_reason end;

    if p_kind <> 'note' then
      v_new.next_follow_up_on := case
        when v_new.status in ('won', 'junk') then null
        when v_new.status = 'lost' and v_new.closed_reason <> 'not_now' then null
        -- Nobody has written to them yet, so there's nothing to follow up.
        when p_kind = 'reopened' and v_new.status = 'new' then null
        else p_follow_up_on end;
      v_new.follow_up_set_at := case when v_new.next_follow_up_on is not null then now() end;
    end if;

    insert into public.corporate_lead_history (lead_id, action_id, kind, channel, body, details, before, happened_at, created_by)
    values (
      v_old.id, p_action_id, p_kind, p_channel, nullif(btrim(p_body), ''),
      jsonb_strip_nulls(jsonb_build_object(
        'from', case when v_new.status <> v_old.status then v_old.status end,
        'to', case when v_new.status <> v_old.status then v_new.status end,
        'amount_inr', case when p_kind in ('proposal', 'booked') then p_amount_inr end,
        'event_date', case when p_kind = 'booked' then p_event_date end,
        'reason', case when p_kind = 'closed' then p_closed_reason end,
        'follow_up_on', case when p_kind <> 'note' then v_new.next_follow_up_on end)),
      jsonb_build_object(
        'status', v_old.status, 'closed_reason', v_old.closed_reason,
        'amount_inr', v_old.amount_inr, 'event_date', v_old.event_date,
        'next_follow_up_on', v_old.next_follow_up_on, 'follow_up_set_at', v_old.follow_up_set_at,
        'last_contacted_at', v_old.last_contacted_at, 'replied_at', v_old.replied_at,
        'unanswered_count', v_old.unanswered_count),
      p_happened_at, p_actor);

    update public.corporate_leads
       set status = v_new.status, closed_reason = v_new.closed_reason,
           amount_inr = v_new.amount_inr, event_date = v_new.event_date,
           next_follow_up_on = v_new.next_follow_up_on, follow_up_set_at = v_new.follow_up_set_at,
           last_contacted_at = v_new.last_contacted_at, replied_at = v_new.replied_at,
           unanswered_count = v_new.unanswered_count, updated_at = now()
     where id = v_old.id;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- corporate_lead_undo: takes back one tap. A lead where something was logged
-- since is left alone, as is a lead that was added or that filled in the form.
-- Returns how many were put back.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_undo(p_action_id uuid, p_lead_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_id uuid;
  v_last public.corporate_lead_history;
  v_was public.corporate_leads;
  v_count integer := 0;
begin
  for v_lead_id in
    select id from public.corporate_leads where id = any(p_lead_ids) order by id for update
  loop
    select * into v_last from public.corporate_lead_history where lead_id = v_lead_id order by seq desc limit 1;
    continue when v_last.id is null or v_last.action_id <> p_action_id or v_last.before is null;

    -- A note changed nothing, so there is nothing to put back.
    if v_last.kind <> 'note' then
      v_was := jsonb_populate_record(null::public.corporate_leads, v_last.before);
      update public.corporate_leads l
         set status = v_was.status, closed_reason = v_was.closed_reason,
             next_follow_up_on = v_was.next_follow_up_on, follow_up_set_at = v_was.follow_up_set_at,
             last_contacted_at = v_was.last_contacted_at, replied_at = v_was.replied_at,
             unanswered_count = v_was.unanswered_count,
             -- Only what this tap could have set; an admin may have edited these since.
             amount_inr = case when v_last.kind in ('proposal', 'booked') then v_was.amount_inr else l.amount_inr end,
             event_date = case when v_last.kind = 'booked' then v_was.event_date else l.event_date end,
             updated_at = now()
       where l.id = v_lead_id;
    end if;
    delete from public.corporate_lead_history where id = v_last.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- corporate_lead_from_form: the website form. Joins a lead we already have, or
-- adds a new one.
--
-- Joins on the same email or phone, while that lead is open. Joins on the
-- company's own domain (p_domain, null for gmail and the like) only for a
-- company we picked that hasn't answered yet. Leads closed as "no reply" or
-- "not now" reopen. Booked, otherwise closed and junk leads are left alone.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_from_form(p_form jsonb, p_domain text, p_today date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  f public.corporate_leads := jsonb_populate_record(null::public.corporate_leads, p_form);
  v_lead public.corporate_leads;
  v_id uuid;
  v_never_wrote boolean;
  v_status text;
  v_details jsonb;
begin
  -- Two forms sent together must not both decide that the company is new.
  perform pg_advisory_xact_lock(hashtext('corporate_lead_from_form'));

  select l.id into v_id
    from public.corporate_leads l
   where (l.email = f.email or l.phone = f.phone)
     and (l.status in ('new', 'contacted', 'talking', 'proposal_sent')
          or (l.status = 'lost' and l.closed_reason in ('no_reply', 'not_now')))
   order by l.updated_at desc
   limit 1;

  if v_id is null and p_domain is not null then
    select l.id into v_id
      from public.corporate_leads l
     where l.direction = 'outbound'
       and ((l.status in ('new', 'contacted') and l.replied_at is null)
            or (l.status = 'lost' and l.closed_reason in ('no_reply', 'not_now')))
       and exists (
         select 1 from unnest(l.domains) d
          where d = p_domain
             or right(d, length(p_domain) + 1) = '.' || p_domain
             or right(p_domain, length(d) + 1) = '.' || d)
     order by l.last_contacted_at desc nulls last, l.updated_at desc
     limit 1;
  end if;

  v_details := jsonb_build_object('form', p_form - 'domains' - 'user_agent');

  if v_id is null then
    insert into public.corporate_leads (
      direction, channel, source, company, domains, contact_name, email, phone,
      team_size, preferred_month, venue, budget_band, message, user_agent, enquired_at
    ) values (
      'inbound', 'website', f.source, f.company, coalesce(f.domains, '{}'), f.contact_name, f.email, f.phone,
      f.team_size, f.preferred_month, f.venue, f.budget_band, f.message, f.user_agent, now()
    ) returning id into v_id;
    insert into public.corporate_lead_history (lead_id, action_id, kind, channel, details)
    values (v_id, gen_random_uuid(), 'enquiry', 'website', v_details);
    return jsonb_build_object('id', v_id, 'joined', false, 'wrote_at', null);
  end if;

  select * into v_lead from public.corporate_leads where id = v_id for update;

  -- A company on our list that found us before we wrote is an ordinary new
  -- enquiry, and so is a second form from someone we haven't answered.
  v_never_wrote := v_lead.status = 'new';
  v_status := case
    when v_never_wrote then 'new'
    when v_lead.status in ('contacted', 'lost') then 'talking'
    else v_lead.status end;

  if v_lead.contact_name is distinct from f.contact_name
     or v_lead.email is distinct from f.email
     or v_lead.phone is distinct from f.phone then
    v_details := v_details || jsonb_build_object('previous_contact', jsonb_strip_nulls(jsonb_build_object(
      'name', v_lead.contact_name, 'role', v_lead.contact_role, 'email', v_lead.email, 'phone', v_lead.phone)));
  end if;
  if v_status <> v_lead.status then
    v_details := v_details || jsonb_build_object('from', v_lead.status, 'to', v_status);
  end if;

  update public.corporate_leads l
     set direction = case when v_never_wrote then 'inbound' else l.direction end,
         channel = case when v_never_wrote then 'website' else l.channel end,
         source = coalesce(l.source, f.source),
         domains = (select coalesce(array_agg(distinct d), '{}') from unnest(l.domains || coalesce(f.domains, '{}')) d),
         contact_role = case when lower(l.contact_name) = lower(f.contact_name) then l.contact_role end,
         contact_name = f.contact_name, email = f.email, phone = f.phone,
         team_size = f.team_size,
         preferred_month = coalesce(f.preferred_month, l.preferred_month),
         venue = case when f.venue = 'not_sure' then l.venue else f.venue end,
         budget_band = case when f.budget_band = 'not_sure' then l.budget_band else f.budget_band end,
         message = coalesce(f.message, l.message),
         status = v_status, closed_reason = null,
         next_follow_up_on = case when v_never_wrote then null else p_today end,
         follow_up_set_at = case when v_never_wrote then null else now() end,
         replied_at = case when v_never_wrote then l.replied_at else now() end,
         unanswered_count = 0, enquired_at = now(), updated_at = now()
   where l.id = v_id;
  insert into public.corporate_lead_history (lead_id, action_id, kind, channel, details)
  values (v_id, gen_random_uuid(), 'enquiry', 'website', v_details);

  return jsonb_build_object('id', v_id, 'joined', true, 'wrote_at', v_lead.last_contacted_at);
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'corporate_lead_add(jsonb, text)',
    'corporate_lead_log(uuid, uuid[], text, text, text, text, timestamptz, date, integer, date, text)',
    'corporate_lead_undo(uuid, uuid[])',
    'corporate_lead_from_form(jsonb, text, date)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Ask AI: no names of people, emails, phones or free text.
-- ---------------------------------------------------------------------------
create or replace view analytics.corporate_leads as
select
  l.id, l.direction, l.channel, l.source, l.company, l.company_type,
  l.team_size, l.preferred_month, l.venue, l.budget_band,
  l.status, l.closed_reason, l.amount_inr, l.event_date,
  l.next_follow_up_on, l.last_contacted_at, l.replied_at, l.unanswered_count,
  (l.last_contacted_at is not null) as was_contacted,
  (l.replied_at is not null) as has_replied,
  l.created_at,
  (l.created_at at time zone 'Asia/Kolkata')::date as created_date_ist,
  date_trunc('month', l.created_at at time zone 'Asia/Kolkata')::date as created_month_ist
from public.corporate_leads l;

create or replace view analytics.corporate_lead_history as
select
  h.id, h.lead_id, l.company, l.direction, h.kind, h.channel,
  h.happened_at,
  (h.happened_at at time zone 'Asia/Kolkata')::date as happened_date_ist
from public.corporate_lead_history h
join public.corporate_leads l on l.id = h.lead_id;

grant select on analytics.corporate_leads, analytics.corporate_lead_history to analytics_ro;

-- ---------------------------------------------------------------------------
-- Copy the old enquiries, keeping their ids so dismissed callouts and links in
-- old emails still match. Safe to run again: it only adds what is missing.
-- ---------------------------------------------------------------------------
with copied as (
  insert into public.corporate_leads (
    id, direction, channel, source, company, contact_name, email, phone, team_size, preferred_month,
    venue, budget_band, message, status, user_agent, enquired_at, created_at, updated_at
  )
  select e.id, 'inbound', 'website', e.source, e.company, e.name, e.email, e.phone, e.team_size, e.preferred_month,
         e.venue, e.budget_band, e.message, e.status, e.user_agent, e.created_at, e.created_at, e.updated_at
    from public.corporate_enquiries e
  on conflict (id) do nothing
  returning id
), entries as (
  select e.id as lead_id, 1 as n, 'enquiry' as kind, 'website' as channel, null::text as body,
         jsonb_build_object('form', jsonb_build_object(
           'company', e.company, 'contact_name', e.name, 'email', e.email, 'phone', e.phone, 'team_size', e.team_size,
           'preferred_month', e.preferred_month, 'venue', e.venue, 'budget_band', e.budget_band,
           'message', e.message, 'source', e.source)) as details,
         e.created_at as happened_at
    from public.corporate_enquiries e join copied using (id)
  union all
  select e.id, 2, 'note', null, e.admin_notes, '{}'::jsonb, e.updated_at
    from public.corporate_enquiries e join copied using (id)
   where e.admin_notes is not null
)
insert into public.corporate_lead_history (lead_id, action_id, kind, channel, body, details, happened_at)
select lead_id, gen_random_uuid(), kind, channel, body, details, happened_at from entries order by happened_at, n;
