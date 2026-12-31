-- 056_corporate_lead_contacts.sql
-- Several contacts per corporate lead, one of them the main one. Until now a
-- lead held one person, and the website form replaced them with whoever filled
-- it in.
--
-- corporate_leads keeps contact_name, contact_role, email and phone as a copy of
-- the main contact, written only by the trigger below. The list reads them, and
-- so does anything that looks leads up by email.
--
-- Apply this before deploying the Worker that uses it. The Worker before it
-- keeps working, except that a contact edited there changes only the copy.

create table if not exists public.corporate_lead_contacts (
  -- Made by the browser when an admin adds someone, so saving twice adds one.
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.corporate_leads(id) on delete cascade,
  name text check (name is null or char_length(name) <= 200),
  -- With no name, who to look for at the company.
  role text check (role is null or char_length(role) <= 120),
  email text check (email is null or char_length(email) <= 200),
  phone text check (phone is null or char_length(phone) <= 20),
  is_main boolean not null default false,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint corporate_lead_contacts_not_empty check (coalesce(name, role, email, phone) is not null)
);

create index if not exists corporate_lead_contacts_lead_idx on public.corporate_lead_contacts (lead_id);
create unique index if not exists corporate_lead_contacts_main_idx on public.corporate_lead_contacts (lead_id) where is_main;
-- The Worker looks for this name when a save is refused.
create unique index if not exists corporate_lead_contacts_email_idx on public.corporate_lead_contacts (lead_id, email) where email is not null;

-- Worker only: RLS on, no policies.
alter table public.corporate_lead_contacts enable row level security;
revoke all on public.corporate_lead_contacts from anon;
grant all on public.corporate_lead_contacts to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- What we already have. This runs before the trigger exists, so it doesn't mark
-- every lead as changed today.
-- ---------------------------------------------------------------------------
insert into public.corporate_lead_contacts (lead_id, name, role, email, phone, is_main, created_by, created_at, updated_at)
select l.id, l.contact_name, l.contact_role, l.email, l.phone, true, l.created_by, l.created_at, l.created_at
  from public.corporate_leads l
 where coalesce(l.contact_name, l.contact_role, l.email, l.phone) is not null
   and not exists (select 1 from public.corporate_lead_contacts c where c.lead_id = l.id);

-- Each of those leads had one contact, so that is who its messages were with.
-- Not when a form replaced them: then it was someone else.
update public.corporate_lead_history h
   set details = h.details || jsonb_build_object('contact', jsonb_strip_nulls(jsonb_build_object(
         'id', c.id, 'name', coalesce(c.name, c.email, c.phone))))
  from public.corporate_lead_contacts c
 where c.lead_id = h.lead_id
   and c.is_main
   and h.created_at >= c.created_at
   and h.kind in ('wrote', 'replied', 'proposal', 'enquiry')
   and not h.details ? 'contact'
   and not exists (
     select 1 from public.corporate_lead_history p where p.lead_id = h.lead_id and p.details ? 'previous_contact');

-- ---------------------------------------------------------------------------
-- The lead's own copy of its main contact.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_contacts_copy_main()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.corporate_leads l
     set (contact_name, contact_role, email, phone) = (
           select c.name, c.role, c.email, c.phone
             from public.corporate_lead_contacts c where c.lead_id = l.id and c.is_main),
         updated_at = now()
   where l.id = case when tg_op = 'DELETE' then old.lead_id else new.lead_id end;
  return null;
end;
$$;

drop trigger if exists corporate_lead_contacts_copy_main on public.corporate_lead_contacts;
create trigger corporate_lead_contacts_copy_main
  after insert or update or delete on public.corporate_lead_contacts
  for each row execute function public.corporate_lead_contacts_copy_main();

comment on column public.corporate_leads.contact_name is 'Copy of the main contact in corporate_lead_contacts, kept by a trigger. Never write to it directly.';
comment on column public.corporate_leads.contact_role is 'Copy of the main contact in corporate_lead_contacts, kept by a trigger. Never write to it directly.';
comment on column public.corporate_leads.email is 'Copy of the main contact in corporate_lead_contacts, kept by a trigger. Never write to it directly.';
comment on column public.corporate_leads.phone is 'Copy of the main contact in corporate_lead_contacts, kept by a trigger. Never write to it directly.';

-- ---------------------------------------------------------------------------
-- corporate_lead_contact_save: adds someone (p_is_new) or edits them. p_contact
-- has all of name, role, email and phone. The first one is always the main one.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_contact_save(
  p_lead_id uuid,
  p_contact_id uuid,
  p_contact jsonb,
  p_make_main boolean,
  p_is_new boolean,
  p_actor text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.corporate_lead_contacts := jsonb_populate_record(null::public.corporate_lead_contacts, p_contact);
  v_main boolean;
begin
  perform 1 from public.corporate_leads where id = p_lead_id for update;
  if not found then raise exception 'lead_gone'; end if;

  v_main := p_make_main or not exists (
    select 1 from public.corporate_lead_contacts where lead_id = p_lead_id and is_main);
  if v_main then
    update public.corporate_lead_contacts set is_main = false
     where lead_id = p_lead_id and is_main and id <> p_contact_id;
  end if;

  update public.corporate_lead_contacts c
     set name = v.name, role = v.role, email = v.email, phone = v.phone,
         is_main = c.is_main or v_main, updated_at = now()
   where c.id = p_contact_id and c.lead_id = p_lead_id;
  if found then return; end if;

  -- Someone else removed them: saving an edit must not bring them back.
  if not p_is_new then raise exception 'contact_gone'; end if;
  insert into public.corporate_lead_contacts (id, lead_id, name, role, email, phone, is_main, created_by)
  values (p_contact_id, p_lead_id, v.name, v.role, v.email, v.phone, v_main, p_actor);
end;
$$;

-- ---------------------------------------------------------------------------
-- corporate_lead_contact_remove: when the main contact goes, the one added
-- first takes over. What was logged with them keeps their name.
-- ---------------------------------------------------------------------------
create or replace function public.corporate_lead_contact_remove(p_lead_id uuid, p_contact_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_main boolean;
begin
  perform 1 from public.corporate_leads where id = p_lead_id for update;
  if not found then raise exception 'lead_gone'; end if;

  delete from public.corporate_lead_contacts where id = p_contact_id and lead_id = p_lead_id
  returning is_main into v_was_main;
  if v_was_main then
    update public.corporate_lead_contacts set is_main = true
     where id = (select id from public.corporate_lead_contacts where lead_id = p_lead_id order by created_at, id limit 1);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- corporate_lead_add: as in 055, with the person in p_lead (contact_name,
-- contact_role, email, phone) as the first contact.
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
    team_size, preferred_month, venue, budget_band, message,
    why_now, mention, research_url, enquired_at, created_by
  ) values (
    v.id, v.direction, coalesce(v.channel, 'other'), v.source, v.company, v.company_type, v.website, coalesce(v.domains, '{}'),
    v.team_size, v.preferred_month,
    coalesce(v.venue, 'not_sure'), coalesce(v.budget_band, 'not_sure'), v.message,
    v.why_now, v.mention, v.research_url, case when v.direction = 'inbound' then now() end, p_actor
  )
  on conflict (id) do nothing;
  if found then
    if coalesce(v.contact_name, v.contact_role, v.email, v.phone) is not null then
      insert into public.corporate_lead_contacts (lead_id, name, role, email, phone, is_main, created_by)
      values (v.id, v.contact_name, v.contact_role, v.email, v.phone, true, p_actor);
    end if;
    insert into public.corporate_lead_history (lead_id, action_id, kind, channel, created_by)
    values (v.id, v.id, 'added', coalesce(v.channel, 'other'), p_actor);
  end if;
  return v.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- corporate_lead_log: as in 055, and says who it was with. No p_contact_id means
-- the main contact.
--
-- The version from 055 has to go first. `create or replace` with one more input
-- would leave both, and every call that leaves p_contact_id out would then fail
-- as ambiguous.
-- ---------------------------------------------------------------------------
drop function if exists public.corporate_lead_log(uuid, uuid[], text, text, text, text, timestamptz, date, integer, date, text);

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
  p_closed_reason text default null,
  p_contact_id uuid default null
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.corporate_leads;
  v_new public.corporate_leads;
  v_contact jsonb;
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

    -- The name goes in too, so the history still reads right once they're
    -- renamed or removed.
    v_contact := null;
    if p_kind in ('wrote', 'replied', 'proposal') then
      select jsonb_build_object('id', c.id, 'name', coalesce(c.name, c.email, c.phone)) into v_contact
        from public.corporate_lead_contacts c
       where c.lead_id = v_old.id
         and case when p_contact_id is null then c.is_main else c.id = p_contact_id end;
      if v_contact is null and p_contact_id is not null then raise exception 'contact_gone'; end if;
    end if;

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
        'contact', v_contact,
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
-- corporate_lead_from_form: the website form. Joins a lead we already have, or
-- adds a new one.
--
-- Which lead, as in 055, but any contact's email or phone will do. Then the
-- person: someone we have is updated, anyone else is added, and either way they
-- become the main contact, because they're the one waiting for an answer.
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
  v_person public.corporate_lead_contacts;
  v_id uuid;
  v_person_id uuid := gen_random_uuid();
  v_never_wrote boolean;
  v_same_name boolean;
  v_status text;
  v_details jsonb;
begin
  -- Two forms sent together must not both decide that the company is new.
  perform pg_advisory_xact_lock(hashtext('corporate_lead_from_form'));

  select l.id into v_id
    from public.corporate_leads l
   where exists (
           select 1 from public.corporate_lead_contacts c
            where c.lead_id = l.id and (c.email = f.email or c.phone = f.phone))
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
      direction, channel, source, company, domains,
      team_size, preferred_month, venue, budget_band, message, user_agent, enquired_at
    ) values (
      'inbound', 'website', f.source, f.company, coalesce(f.domains, '{}'),
      f.team_size, f.preferred_month, f.venue, f.budget_band, f.message, f.user_agent, now()
    ) returning id into v_id;
    insert into public.corporate_lead_contacts (id, lead_id, name, email, phone, is_main)
    values (v_person_id, v_id, f.contact_name, f.email, f.phone, true);
    insert into public.corporate_lead_history (lead_id, action_id, kind, channel, details)
    values (v_id, gen_random_uuid(), 'enquiry', 'website',
            v_details || jsonb_build_object('contact', jsonb_build_object('id', v_person_id, 'name', f.contact_name)));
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

  -- The same email is the same person. The same phone can be a shared one, so
  -- the name has to agree. Someone we only have a name for goes by that.
  select * into v_person
    from public.corporate_lead_contacts c
   where c.lead_id = v_id
     and (c.email = f.email
          or (c.phone = f.phone and (c.name is null or lower(btrim(c.name)) = lower(btrim(f.contact_name))))
          or (c.email is null and c.phone is null and lower(btrim(c.name)) = lower(btrim(f.contact_name))))
   order by (c.email = f.email) desc nulls last, (c.phone = f.phone) desc nulls last, c.is_main desc, c.created_at
   limit 1;

  update public.corporate_lead_contacts set is_main = false
   where lead_id = v_id and is_main and id is distinct from v_person.id;

  if v_person.id is null then
    insert into public.corporate_lead_contacts (id, lead_id, name, email, phone, is_main)
    values (v_person_id, v_id, f.contact_name, f.email, f.phone, true);
    v_details := v_details || jsonb_build_object('contact_added', true);
  else
    v_person_id := v_person.id;
    v_same_name := coalesce(lower(btrim(v_person.name)) = lower(btrim(f.contact_name)), false);
    -- Only what is about to be replaced: filling in a gap loses nothing.
    if v_person.email <> f.email or v_person.phone <> f.phone
       or (not v_same_name and coalesce(v_person.name, v_person.role) is not null) then
      v_details := v_details || jsonb_build_object('previous_contact', jsonb_strip_nulls(jsonb_build_object(
        'name', v_person.name, 'role', v_person.role, 'email', v_person.email, 'phone', v_person.phone)));
    end if;
    update public.corporate_lead_contacts c
       set name = f.contact_name, email = f.email, phone = f.phone,
           role = case when v_same_name then c.role end,
           is_main = true, updated_at = now()
     where c.id = v_person.id;
  end if;
  v_details := v_details || jsonb_build_object('contact', jsonb_build_object('id', v_person_id, 'name', f.contact_name));

  if v_status <> v_lead.status then
    v_details := v_details || jsonb_build_object('from', v_lead.status, 'to', v_status);
  end if;

  update public.corporate_leads l
     set direction = case when v_never_wrote then 'inbound' else l.direction end,
         channel = case when v_never_wrote then 'website' else l.channel end,
         source = coalesce(l.source, f.source),
         domains = (select coalesce(array_agg(distinct d), '{}') from unnest(l.domains || coalesce(f.domains, '{}')) d),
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
    'corporate_lead_contacts_copy_main()',
    'corporate_lead_contact_save(uuid, uuid, jsonb, boolean, boolean, text)',
    'corporate_lead_contact_remove(uuid, uuid)',
    'corporate_lead_add(jsonb, text)',
    'corporate_lead_log(uuid, uuid[], text, text, text, text, timestamptz, date, integer, date, text, uuid)',
    'corporate_lead_from_form(jsonb, text, date)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Ask AI gets no view of this table: it holds nothing but personal details.
