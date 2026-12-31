// worker/src/admin/corporate-leads.ts
// Admin → Events → Corporate → Leads. Full admins only.
//
//   GET    /api/admin/corporate-leads        every lead, newest activity first
//   POST   /api/admin/corporate-leads        add one by hand
//   POST   /api/admin/corporate-leads/log    something happened, for one lead or several
//   POST   /api/admin/corporate-leads/undo   take the last tap back
//   GET    /api/admin/corporate-leads/:id    one lead and its history
//   PATCH  /api/admin/corporate-leads/:id    edit its details
//   POST   /api/admin/corporate-leads/:id/contacts              add someone we talk to there
//   PATCH  /api/admin/corporate-leads/:id/contacts/:contactId   edit them, or make them the main contact
//   DELETE /api/admin/corporate-leads/:id/contacts/:contactId   remove them
//
// Stages and follow-up dates only change through `log` and `undo`, which write
// the history in the same step (migration 055). People live in
// corporate_lead_contacts (056); the lead's contact_name, contact_role, email
// and phone are the database's own copy of the main one, so never write those.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { leadDomains } from '../corporate-leads';
import {
  BUDGET_OPTIONS, COMPANY_MAX, MESSAGE_MAX, TEAM_SIZE_MAX, TEAM_SIZE_MIN, VENUE_OPTIONS,
} from '../corporate-enquiry-options';
import {
  CLOSED_REASONS, COMPANY_TYPES, DAYS_AHEAD_MAX, FOLLOW_UP_DAYS, LEAD_CHANNELS, LEAD_DIRECTIONS, LOG_KINDS, NOTE_MAX,
  type LogKind,
} from '../corporate-lead-options';
import { today } from '../guild';
import { getSupabase } from '../supabase';
import { jsonResponse, sanitizeEmail, sanitizePhone, sanitizeSource } from '../validation';

const ROOT = '/api/admin/corporate-leads';
const LEAD_COLUMNS =
  'id, direction, channel, source, company, company_type, website, contact_name, contact_role, email, phone, '
  + 'team_size, preferred_month, venue, budget_band, message, why_now, mention, research_url, status, closed_reason, '
  + 'amount_inr, event_date, next_follow_up_on, last_contacted_at, replied_at, unanswered_count, enquired_at, '
  + 'created_by, created_at, updated_at, contacts:corporate_lead_contacts(id, name, role, email, phone, is_main, created_at)';
/** Supabase returns at most this many rows at a time. */
const LIST_LIMIT = 1000;
const MAX_AT_ONCE = 200;
const AMOUNT_MAX = 100_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (error: string, status = 400) => jsonResponse({ error }, status);
class Problem extends Error {}

type Body = Record<string, unknown>;

// ---------- Reading what was sent ----------

function text(body: Body, field: string, max: number, what: string): string | null {
  const raw = body[field];
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw new Problem(`${what} must be text.`);
  const value = raw.trim();
  if (value.length > max) throw new Problem(`${what} is too long. Keep it under ${max.toLocaleString('en-IN')} characters.`);
  return value || null;
}

function pick<T extends string>(body: Body, field: string, allowed: readonly T[], problem: string): T | null {
  const raw = body[field];
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || !(allowed as readonly string[]).includes(raw)) throw new Problem(problem);
  return raw as T;
}

function wholeNumber(body: Body, field: string, min: number, max: number, problem: string): number | null {
  const raw = body[field];
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) throw new Problem(problem);
  return raw;
}

/** "2027-01-12", and a real day. */
function date(body: Body, field: string, problem: string): string | null {
  const raw = body[field];
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Problem(problem);
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) throw new Problem(problem);
  return raw;
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function webAddress(body: Body, field: string, max: number, what: string): string | null {
  const value = text(body, field, max, what);
  if (!value) return null;
  const full = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(full)) throw new Problem(`${what} doesn’t look right. It should be like acme.com.`);
  return full;
}

function emailAddress(body: Body): string | null {
  const value = text(body, 'email', 200, 'The email');
  if (!value) return null;
  const email = sanitizeEmail(value);
  if (!email) throw new Problem('That email doesn’t look right. It should be like name@acme.com.');
  return email;
}

/** Companies can have a landline or a number abroad, so this takes more than registrations do. */
function phoneNumber(body: Body): string | null {
  const value = text(body, 'phone', 40, 'The phone number');
  if (!value) return null;
  const mobile = sanitizePhone(value);
  if (mobile) return mobile;
  const digits = value.replace(/[\s().-]/g, '');
  if (!/^\+?\d{7,15}$/.test(digits)) throw new Problem('That phone number doesn’t look right. Check the digits.');
  return digits;
}

/** The details an admin can type. Only the fields that were sent, so a PATCH leaves the rest alone. */
function readDetails(body: Body): Body {
  const out: Body = {};
  const read = (field: string, value: () => unknown) => { if (field in body) out[field] = value(); };

  read('direction', () => {
    const v = pick(body, 'direction', LEAD_DIRECTIONS, 'Pick inbound or outbound.');
    if (!v) throw new Problem('Pick inbound or outbound.');
    return v;
  });
  read('channel', () => pick(body, 'channel', LEAD_CHANNELS, 'Pick one of the listed ways it started.') ?? 'other');
  read('source', () => sanitizeSource(body.source));
  read('company', () => {
    const v = text(body, 'company', COMPANY_MAX, 'The company name')?.replace(/\s+/g, ' ');
    if (!v) throw new Problem('Enter the company name.');
    return v;
  });
  read('company_type', () => pick(body, 'company_type', COMPANY_TYPES, 'Pick one of the listed company types.'));
  read('website', () => webAddress(body, 'website', 290, 'The website'));
  read('team_size', () => wholeNumber(body, 'team_size', TEAM_SIZE_MIN, TEAM_SIZE_MAX,
    `The number of people should be from ${TEAM_SIZE_MIN} to ${TEAM_SIZE_MAX.toLocaleString('en-IN')}.`));
  read('preferred_month', () => {
    const v = date(body, 'preferred_month', 'Pick a month, or leave it as not sure yet.');
    return v && `${v.slice(0, 7)}-01`;
  });
  read('venue', () => pick(body, 'venue', VENUE_OPTIONS, 'Pick one of the listed venues.') ?? 'not_sure');
  read('budget_band', () => pick(body, 'budget_band', BUDGET_OPTIONS, 'Pick one of the listed budgets.') ?? 'not_sure');
  read('message', () => text(body, 'message', MESSAGE_MAX, 'What they asked for'));
  read('why_now', () => text(body, 'why_now', 1000, 'Why them'));
  read('mention', () => text(body, 'mention', 300, 'The line to mention'));
  read('research_url', () => text(body, 'research_url', 1000, 'The research link'));
  read('amount_inr', () => wholeNumber(body, 'amount_inr', 0, AMOUNT_MAX, 'Enter the amount in whole rupees.'));
  read('event_date', () => date(body, 'event_date', 'Pick a real date for the event.'));
  return out;
}

interface Person { name: string | null; role: string | null; email: string | null; phone: string | null }

function readPerson(body: Body, name = 'name', role = 'role'): Person {
  return {
    name: text(body, name, 200, 'The contact’s name'),
    role: text(body, role, 120, 'The contact’s role'),
    email: emailAddress(body),
    phone: phoneNumber(body),
  };
}

// ---------- Past clients ----------

export interface PastClient { events: number; last_event_date: string }

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** Companies with an event behind them in Showcase. If it can't be read, nobody gets the badge. */
async function loadPastClients(supabase: SupabaseClient): Promise<Map<string, PastClient>> {
  const { data, error } = await supabase.from('corporate_events').select('company_name, companies, event_date');
  const clients = new Map<string, PastClient>();
  if (error) {
    console.error('[corporate-leads] could not read past clients', error);
    return clients;
  }
  const now = today();
  for (const e of (data ?? []) as Array<{ company_name: string; companies: Array<{ name?: string }> | null; event_date: string }>) {
    if (e.event_date > now) continue;
    const names = e.companies?.length ? e.companies.map((c) => c.name ?? '') : [e.company_name];
    for (const key of new Set(names.map(nameKey).filter(Boolean))) {
      const had = clients.get(key);
      clients.set(key, {
        events: (had?.events ?? 0) + 1,
        last_event_date: had && had.last_event_date > e.event_date ? had.last_event_date : e.event_date,
      });
    }
  }
  return clients;
}

interface Contact extends Person { id: string; is_main: boolean; created_at: string }

/** The main contact first, then in the order they were added. */
const byImportance = (a: Contact, b: Contact) =>
  Number(b.is_main) - Number(a.is_main) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id);

async function present(supabase: SupabaseClient, leads: any[]): Promise<any[]> {
  const clients = await loadPastClients(supabase);
  return leads.map((l) => ({
    ...l,
    contacts: [...(l.contacts as Contact[])].sort(byImportance),
    past_client: clients.get(nameKey(l.company)) ?? null,
  }));
}

async function readLeads(supabase: SupabaseClient, ids: string[]): Promise<any[]> {
  const { data, error } = await supabase.from('corporate_leads').select(LEAD_COLUMNS).in('id', ids);
  if (error) throw new Error(error.message);
  return present(supabase, data ?? []);
}

// ---------- Endpoints ----------

async function list(supabase: SupabaseClient): Promise<Response> {
  const { data, error } = await supabase
    .from('corporate_leads').select(LEAD_COLUMNS).order('updated_at', { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new Error(error.message);
  return jsonResponse({ leads: await present(supabase, data ?? []) });
}

async function getOne(supabase: SupabaseClient, id: string): Promise<Response> {
  const [lead] = await readLeads(supabase, [id]);
  if (!lead) return fail('That lead no longer exists.', 404);
  const { data, error } = await supabase
    .from('corporate_lead_history')
    .select('id, action_id, kind, channel, body, details, happened_at, created_by, created_at')
    .eq('lead_id', id)
    .order('seq', { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);
  return jsonResponse({ lead, history: data ?? [] });
}

async function add(supabase: SupabaseClient, body: Body, actor: string): Promise<Response> {
  const id = body.id;
  if (typeof id !== 'string' || !UUID_RE.test(id)) return fail('Something went wrong. Refresh the page and try again.');
  const lead = readDetails({ direction: null, company: null, ...body });
  const { name, role, email, phone } = readPerson(body, 'contact_name', 'contact_role');
  const { error } = await supabase.rpc('corporate_lead_add', {
    p_lead: {
      ...lead, id, contact_name: name, contact_role: role, email, phone,
      domains: leadDomains(lead.website as string | null, email),
    },
    p_actor: actor,
  });
  if (error) throw new Error(error.message);
  return jsonResponse({ lead: (await readLeads(supabase, [id]))[0] }, 201);
}

/** What the website form is matched on. Run it after the website or anyone's email changes. */
async function refreshDomains(supabase: SupabaseClient, id: string): Promise<void> {
  const [lead, people] = await Promise.all([
    supabase.from('corporate_leads').select('website').eq('id', id).maybeSingle(),
    supabase.from('corporate_lead_contacts').select('email').eq('lead_id', id),
  ]);
  if (lead.error || people.error) throw new Error((lead.error ?? people.error)!.message);
  const domains = leadDomains(lead.data?.website, ...(people.data as Array<{ email: string | null }>).map((p) => p.email));
  const { error } = await supabase.from('corporate_leads').update({ domains }).eq('id', id);
  if (error) throw new Error(error.message);
}

async function edit(supabase: SupabaseClient, id: string, body: Body): Promise<Response> {
  // Only an Admin page from before 056 sends these. Leaving them out quietly would lose the edit.
  if (['contact_name', 'contact_role', 'email', 'phone'].some((f) => f in body)) {
    return fail('People are now edited under Contacts. Refresh the page and try again.', 409);
  }
  const update = readDetails(body);
  if (Object.keys(update).length === 0) return fail('Nothing to change.');
  const { data, error } = await supabase
    .from('corporate_leads').update({ ...update, updated_at: new Date().toISOString() }).eq('id', id).select('id').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return fail('That lead no longer exists.', 404);
  if ('website' in update) await refreshDomains(supabase, id);
  return jsonResponse({ lead: (await readLeads(supabase, [id]))[0] });
}

const CONTACT_GONE = 'Someone removed that contact. Refresh the page and try again.';

async function saveContact(
  supabase: SupabaseClient, leadId: string, contactId: unknown, isNew: boolean, body: Body, actor: string,
): Promise<Response> {
  if (typeof contactId !== 'string' || !UUID_RE.test(contactId)) return fail('Something went wrong. Refresh the page and try again.');
  const person = readPerson(body);
  if (!Object.values(person).some(Boolean)) return fail('Enter a name, role, phone or email.');
  const { error } = await supabase.rpc('corporate_lead_contact_save', {
    p_lead_id: leadId,
    p_contact_id: contactId,
    p_contact: person,
    p_make_main: body.is_main === true,
    p_is_new: isNew,
    p_actor: actor,
  });
  if (error) {
    if (error.message.includes('lead_gone')) return fail('That lead no longer exists.', 404);
    if (error.message.includes('contact_gone')) return fail(CONTACT_GONE, 409);
    if (error.message.includes('corporate_lead_contacts_email_idx')) return fail('This lead already has a contact with that email.', 409);
    throw new Error(error.message);
  }
  await refreshDomains(supabase, leadId);
  return jsonResponse({ lead: (await readLeads(supabase, [leadId]))[0] }, isNew ? 201 : 200);
}

/** Removing someone who is already gone is fine: that's what was asked for. */
async function removeContact(supabase: SupabaseClient, leadId: string, contactId: string): Promise<Response> {
  const { error } = await supabase.rpc('corporate_lead_contact_remove', { p_lead_id: leadId, p_contact_id: contactId });
  if (error) {
    if (error.message.includes('lead_gone')) return fail('That lead no longer exists.', 404);
    throw new Error(error.message);
  }
  await refreshDomains(supabase, leadId);
  return jsonResponse({ lead: (await readLeads(supabase, [leadId]))[0] });
}

function readTargets(body: Body): { action: string; ids: string[] } {
  const { action_id: action, lead_ids: ids } = body;
  if (typeof action !== 'string' || !UUID_RE.test(action)
    || !Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === 'string' && UUID_RE.test(i))) {
    throw new Problem('Something went wrong. Refresh the page and try again.');
  }
  if (ids.length > MAX_AT_ONCE) throw new Problem(`Pick at most ${MAX_AT_ONCE} leads at a time.`);
  return { action, ids: [...new Set(ids as string[])] };
}

/** One lead only: what happened with one company didn't happen with twenty. */
const ONE_AT_A_TIME: LogKind[] = ['replied', 'proposal', 'booked'];
/** The ones that were with somebody. */
const WITH_SOMEONE: LogKind[] = ['wrote', 'replied', 'proposal'];

async function log(supabase: SupabaseClient, body: Body, actor: string): Promise<Response> {
  const { action, ids } = readTargets(body);
  const kind = pick(body, 'kind', LOG_KINDS, 'Pick what happened.');
  if (!kind) return fail('Pick what happened.');
  if (ids.length > 1 && ONE_AT_A_TIME.includes(kind)) return fail('Log this for one lead at a time.');

  // Left out, it was with each lead's main contact.
  const contact = body.contact_id ?? null;
  if (contact !== null && (typeof contact !== 'string' || !UUID_RE.test(contact) || ids.length > 1 || !WITH_SOMEONE.includes(kind))) {
    return fail('Something went wrong. Refresh the page and try again.');
  }

  const now = today();
  const day = date(body, 'happened_on', 'Pick a real date for when it happened.') ?? now;
  if (day > now) return fail('That date hasn’t happened yet. Pick today or earlier.');
  if (day < addDays(now, -DAYS_AHEAD_MAX)) return fail('That date is too long ago. Check the year.');

  const note = text(body, 'note', NOTE_MAX, 'The note');
  if (kind === 'note' && !note) return fail('Write the note first.');
  const reason = pick(body, 'reason', CLOSED_REASONS, 'Pick one of the listed reasons.');
  if (kind === 'closed' && !reason) return fail('Pick why it’s not going ahead.');
  const amount = wholeNumber(body, 'amount_inr', 0, AMOUNT_MAX, 'Enter the amount in whole rupees.');
  const eventDate = date(body, 'event_date', 'Pick a real date for the event.');

  let followUp = date(body, 'follow_up_on', 'Pick a real date for the follow-up.');
  if (followUp && followUp < now) return fail('Pick a follow-up date from today onwards.');
  if (followUp && followUp > addDays(now, DAYS_AHEAD_MAX)) return fail('That follow-up is more than two years away. Check the year.');
  if (!followUp && kind in FOLLOW_UP_DAYS) {
    const due = addDays(day, FOLLOW_UP_DAYS[kind as keyof typeof FOLLOW_UP_DAYS]);
    followUp = due < now ? now : due;
  }
  if (!followUp && (kind === 'follow_up' || (kind === 'closed' && reason === 'not_now'))) {
    return fail(kind === 'closed' ? 'Pick when to try them again.' : 'Pick a date for the follow-up.');
  }

  const { data: found, error } = await supabase.rpc('corporate_lead_log', {
    p_action_id: action,
    p_lead_ids: ids,
    p_kind: kind,
    p_actor: actor,
    p_channel: pick(body, 'channel', LEAD_CHANNELS, 'Pick one of the listed ways.'),
    p_body: note,
    // Midday, so an earlier day is that day whichever timezone reads it.
    p_happened_at: day === now ? new Date().toISOString() : `${day}T12:00:00+05:30`,
    p_follow_up_on: followUp,
    p_amount_inr: amount,
    p_event_date: eventDate,
    p_closed_reason: reason,
    p_contact_id: contact,
  });
  if (error) {
    if (error.message.includes('contact_gone')) return fail(CONTACT_GONE, 409);
    if (error.message.includes('already_booked')) return fail('This one is already booked. Reopen it first.', 409);
    if (error.message.includes('not_closed')) return fail('Someone already reopened this lead.', 409);
    if (error.message.includes('not_open')) return fail('This lead is closed, so there’s nothing to follow up. Reopen it first.', 409);
    throw new Error(error.message);
  }
  if (!found) return fail('That lead no longer exists.', 404);
  return jsonResponse({ leads: await readLeads(supabase, ids) });
}

async function undo(supabase: SupabaseClient, body: Body): Promise<Response> {
  const { action, ids } = readTargets(body);
  const { data: undone, error } = await supabase.rpc('corporate_lead_undo', { p_action_id: action, p_lead_ids: ids });
  if (error) throw new Error(error.message);
  if (!undone) return fail('Something else was logged since, so this can’t be undone.', 409);
  return jsonResponse({ undone, leads: await readLeads(supabase, ids) });
}

/** Null when the address isn't one of ours. */
export async function handleCorporateLeads(url: URL, request: Request, env: Env, actor: string): Promise<Response | null> {
  if (url.pathname !== ROOT && !url.pathname.startsWith(`${ROOT}/`)) return null;
  const rest = url.pathname.slice(ROOT.length + 1);
  const fixed = rest === '' || rest === 'log' || rest === 'undo';
  const [id, contacts, contactId, extra] = rest.split('/');
  const route = `${request.method} ${fixed ? rest : `:id${contacts ? '/contacts' : ''}${contactId ? '/:contactId' : ''}`}`;

  const supabase = getSupabase(env);
  try {
    if (!fixed && (!UUID_RE.test(id) || !UUID_RE.test(contactId ?? id) || (contacts ?? 'contacts') !== 'contacts' || extra !== undefined)) {
      return fail('That lead no longer exists.', 404);
    }
    if (route === 'GET ') return await list(supabase);
    if (route === 'GET :id') return await getOne(supabase, id);
    if (route === 'DELETE :id/contacts/:contactId') return await removeContact(supabase, id, contactId);

    const known = ['POST ', 'POST log', 'POST undo', 'PATCH :id', 'POST :id/contacts', 'PATCH :id/contacts/:contactId'];
    if (!known.includes(route)) return fail('Method not allowed', 405);
    const body = (await request.json().catch(() => null)) as Body | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('Invalid request body');
    if (route === 'POST ') return await add(supabase, body, actor);
    if (route === 'POST log') return await log(supabase, body, actor);
    if (route === 'POST undo') return await undo(supabase, body);
    if (route === 'POST :id/contacts') return await saveContact(supabase, id, body.id, true, body, actor);
    if (route === 'PATCH :id/contacts/:contactId') return await saveContact(supabase, id, contactId, false, body, actor);
    return await edit(supabase, id, body);
  } catch (err) {
    if (err instanceof Problem) return fail(err.message);
    console.error('[corporate-leads]', route, err);
    return fail('That didn’t work. Try again.', 500);
  }
}
