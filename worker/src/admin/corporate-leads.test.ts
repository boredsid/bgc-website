import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../index';
import { supabaseOver } from '../instagram/test-db';

// Every endpoint, and the website form, on migrations 043 and 055 in a real Postgres.
let db: PGlite;
let mail: Promise<unknown>[] = [];
vi.mock('../supabase', () => ({ getSupabase: () => supabaseOver(db) }));
vi.mock('../email', () => ({ sendCorporateEnquiryAlertEmail: vi.fn(async () => {}), sendCorporateEnquiryAckEmail: vi.fn(async () => {}) }));

import { handleCorporateEnquiry, _resetCorporateEnquiryRateLimit } from '../corporate-enquiry';
import { handleGuestRequest } from '../guest';
import { handleCorporateLeads } from './corporate-leads';

const env = {} as Env;
const ME = 'asha@example.com';
const migration = (name: string) => readFileSync(fileURLToPath(new URL(`../../../supabase/migrations/${name}.sql`, import.meta.url).href), 'utf8');
const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as any[];
const uuid = () => crypto.randomUUID();

async function call(method: string, path = '', body?: unknown): Promise<any> {
  const url = new URL(`https://api.test/api/admin/corporate-leads${path}`);
  const res = await handleCorporateLeads(url, new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, ME);
  return { status: res!.status, ...((await res!.json()) as object) };
}
async function add(fields: object = {}): Promise<string> {
  const { lead, error } = await call('POST', '', { id: uuid(), direction: 'outbound', channel: 'email', company: 'Acme', ...fields });
  if (error) throw new Error(error);
  return lead.id;
}
const get = async (id: string) => (await call('GET', `/${id}`)).lead;
const history = async (id: string) => (await call('GET', `/${id}`)).history as any[];
const log = (ids: string | string[], kind: string, fields: object = {}) =>
  call('POST', '/log', { action_id: uuid(), lead_ids: [ids].flat(), kind, ...fields });
async function form(fields: object = {}) {
  _resetCorporateEnquiryRateLimit();
  const res = await handleCorporateEnquiry(new Request('https://x', {
    method: 'POST',
    body: JSON.stringify({ name: 'Priya Rao', company: 'Acme Labs', email: 'priya@acme.com', phone: '9845031207', team_size: 40, venue: 'our_office', ...fields }),
  }), env, { waitUntil: (p: Promise<unknown>) => { mail.push(p); } } as any);
  await Promise.all(mail);
  return { status: res.status, body: await res.json() };
}
const all = async () => (await call('GET')).leads as any[];

const OLD = '11111111-1111-4111-8111-111111111111';

beforeAll(async () => {
  db = new PGlite({ parsers: { 1184: (v: string) => v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'), 1082: (v: string) => v } });
  await db.exec(`set timezone = 'UTC'; create role anon; create role authenticated; create role service_role; create role analytics_ro;
    create schema analytics; alter default privileges in schema public grant all on tables to anon;
    grant usage on schema public to anon, authenticated, service_role; grant usage on schema analytics to analytics_ro;
    create table corporate_events (id uuid primary key default gen_random_uuid(), company_name text, companies jsonb, event_date date);`);
  await db.exec(migration('043_corporate_enquiries'));
  await db.exec(`insert into corporate_enquiries (id, name, company, email, phone, team_size, status, admin_notes, created_at, updated_at)
    values ('${OLD}', 'Old Lead', 'Before Ltd', 'old@before.in', '9000000001', 20, 'junk', 'Release test', '2026-12-30T07:12:04Z', '2026-12-30T08:00:00Z')`);
  await db.exec(migration('055_corporate_leads'));
  await db.exec(migration('055_corporate_leads')); // must be safe to run twice
}, 60_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-05T04:00:00Z')); // 9:30 in Bangalore
  mail = [];
});
afterEach(async () => {
  vi.useRealTimers();
  await db.exec(`delete from corporate_leads where id <> '${OLD}'; delete from corporate_events;`);
});

describe('the database', () => {
  it('is closed to everyone but the Worker', async () => {
    for (const table of ['corporate_leads', 'corporate_lead_history']) {
      const [r] = await rows(`select has_table_privilege('anon', $1, 'select') a, has_table_privilege('service_role', $1, 'insert') s,
        (select relrowsecurity from pg_class where oid = $1::regclass) rls`, [`public.${table}`]);
      expect([table, r]).toEqual([table, { a: false, s: true, rls: true }]);
    }
    expect(await rows(`select proname from pg_proc p join pg_namespace n on n.oid = pronamespace where nspname = 'public' and proname like 'corporate_lead%'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`)).toEqual([]);
  });

  it('brings the old enquiries across once, with their ids, form and notes', async () => {
    expect(await get(OLD)).toMatchObject({
      direction: 'inbound', channel: 'website', company: 'Before Ltd', contact_name: 'Old Lead', status: 'junk', next_follow_up_on: null,
    });
    expect((await history(OLD)).map((h) => [h.kind, h.body, h.details.form?.team_size])).toEqual([['note', 'Release test', undefined], ['enquiry', null, 20]]);
  });

  it('tells Ask AI nothing about people', async () => {
    const columns = await rows(`select table_name, column_name from information_schema.columns where table_schema = 'analytics' and table_name like 'corporate_lead%'`);
    expect(columns.length).toBeGreaterThan(20);
    expect(columns.filter((c) => /contact_name|role|email|phone|message|body|details|why|mention|created_by|website|domains/.test(c.column_name))).toEqual([]);
    await add();
    await db.exec('set role analytics_ro');
    try {
      expect(await rows('select kind, company from analytics.corporate_lead_history')).toContainEqual({ kind: 'added', company: 'Acme' });
    } finally { await db.exec('reset role'); }
  });
});

describe('adding and editing', () => {
  it('needs only a company and who started it', async () => {
    const lead = await get(await add({ company: '  Plum   Games ' }));
    expect(lead).toMatchObject({ company: 'Plum Games', direction: 'outbound', status: 'new', phone: null, team_size: null, venue: 'not_sure', created_by: ME, enquired_at: null });
    expect((await get(await add({ direction: 'inbound', channel: 'whatsapp' }))).enquired_at).not.toBeNull();
  });

  it('adds one lead when saved twice', async () => {
    const id = uuid();
    await add({ id });
    await add({ id });
    expect((await all()).length).toBe(2); // and the old one
    expect(await history(id)).toHaveLength(1);
  });

  it('tidies what was typed', async () => {
    const id = await add({ website: 'www.acme.com', phone: '+91 98450 31207', email: ' Hi@Acme.com ', preferred_month: '2027-02-14', source: 'Outreach Jan27!' });
    expect(await get(id)).toMatchObject({ website: 'https://www.acme.com', phone: '9845031207', email: 'hi@acme.com', preferred_month: '2027-02-01', source: 'outreachjan27' });
    await call('PATCH', `/${id}`, { phone: '080-4123 4567' });
    expect((await get(id)).phone).toBe('08041234567');
  });

  it.each([
    [{ company: ' ' }, 'Enter the company name.'],
    [{ direction: null }, 'Pick inbound or outbound.'],
    [{ email: 'acme' }, 'That email doesn’t look right. It should be like name@acme.com.'],
    [{ phone: '123' }, 'That phone number doesn’t look right. Check the digits.'],
    [{ website: 'acme' }, 'The website doesn’t look right. It should be like acme.com.'],
    [{ team_size: 1 }, 'The number of people should be from 2 to 2,000.'],
    [{ venue: 'moon' }, 'Pick one of the listed venues.'],
    [{ preferred_month: '2027-02-31' }, 'Pick a month, or leave it as not sure yet.'],
    [{ id: 'nope' }, 'Something went wrong. Refresh the page and try again.'],
  ])('explains what is wrong with %j', async (fields, error) => {
    expect(await call('POST', '', { id: uuid(), direction: 'outbound', company: 'Acme', ...fields })).toMatchObject({ status: 400, error });
  });

  it('changes only what was sent, and never the stage', async () => {
    const id = await add({ contact_name: 'Priya', website: 'acme.com' });
    await log(id, 'wrote');
    expect(await call('PATCH', `/${id}`, { contact_role: 'People lead', status: 'won', next_follow_up_on: null })).toMatchObject({
      status: 200, lead: { contact_name: 'Priya', contact_role: 'People lead', status: 'contacted', next_follow_up_on: '2027-01-12' },
    });
    expect((await call('PATCH', `/${id}`, { status: 'won' })).error).toBe('Nothing to change.');
    expect((await call('PATCH', `/${uuid()}`, { company: 'X' })).status).toBe(404);
    expect((await call('PATCH', `/${uuid()}`, { email: 'x@y.zz' })).status).toBe(404);
  });

  it('knows past clients from Showcase, but not events still to come', async () => {
    await db.exec(`insert into corporate_events (company_name, companies, event_date) values
      ('Acme', null, '2025-09-26'), ('Acme × Wisp', '[{"name":"Acme"},{"name":"Wisp"}]', '2026-08-08'), ('Later', null, '2027-03-01')`);
    const [acme, wisp, later] = [await add({ company: 'ACME' }), await add({ company: 'Wisp' }), await add({ company: 'Later' })];
    expect((await get(acme)).past_client).toEqual({ events: 2, last_event_date: '2026-08-08' });
    expect((await get(wisp)).past_client).toEqual({ events: 1, last_event_date: '2026-08-08' });
    expect((await get(later)).past_client).toBeNull();
  });
});

describe('logging what happened', () => {
  it('moves a lead through to booked, always with a next date until then', async () => {
    const id = await add();
    const step = async (kind: string, fields: object = {}) => {
      const { leads: [l], error } = await log(id, kind, fields);
      if (error) throw new Error(error);
      return [l.status, l.next_follow_up_on, l.unanswered_count];
    };
    expect(await step('wrote', { channel: 'email' })).toEqual(['contacted', '2027-01-12', 1]);
    expect(await step('wrote')).toEqual(['contacted', '2027-01-12', 2]);
    expect(await step('note', { note: 'Met their CEO' })).toEqual(['contacted', '2027-01-12', 2]);
    expect(await step('replied')).toEqual(['talking', '2027-01-08', 0]);
    expect(await step('wrote')).toEqual(['talking', '2027-01-12', 1]);
    expect(await step('proposal', { amount_inr: 150000 })).toEqual(['proposal_sent', '2027-01-10', 2]);
    expect(await step('replied')).toEqual(['proposal_sent', '2027-01-08', 0]);
    expect(await step('follow_up', { follow_up_on: '2027-02-01' })).toEqual(['proposal_sent', '2027-02-01', 0]);
    expect(await step('booked', { amount_inr: 180000, event_date: '2027-02-20' })).toEqual(['won', null, 0]);
    expect(await get(id)).toMatchObject({ amount_inr: 180000, event_date: '2027-02-20' });
    // Chatting about the day itself doesn't reopen anything.
    expect(await step('replied')).toEqual(['won', null, 0]);
    expect((await history(id)).map((h) => h.kind)).toEqual(['replied', 'booked', 'follow_up', 'replied', 'proposal', 'wrote', 'replied', 'note', 'wrote', 'wrote', 'added']);
    expect((await history(id))[1]).toMatchObject({ created_by: ME, details: { from: 'proposal_sent', to: 'won', amount_inr: 180000, event_date: '2027-02-20' } });
  });

  it('dates the follow-up from the day it happened, and never in the past', async () => {
    const id = await add();
    expect((await log(id, 'wrote', { happened_on: '2027-01-02' })).leads[0]).toMatchObject({ next_follow_up_on: '2027-01-09', last_contacted_at: '2027-01-02T06:30:00+00:00' });
    expect((await log(id, 'wrote', { happened_on: '2026-12-01' })).leads[0]).toMatchObject({ next_follow_up_on: '2027-01-05', last_contacted_at: '2027-01-02T06:30:00+00:00' });
  });

  it('closes with a reason, and only "not now" comes back', async () => {
    const [a, b] = [await add(), await add({ company: 'Birch' })];
    expect((await log(a, 'closed')).error).toBe('Pick why it’s not going ahead.');
    expect((await log(a, 'closed', { reason: 'not_now' })).error).toBe('Pick when to try them again.');
    expect((await log(a, 'closed', { reason: 'not_now', follow_up_on: '2027-04-01' })).leads[0]).toMatchObject({ status: 'lost', closed_reason: 'not_now', next_follow_up_on: '2027-04-01' });
    expect((await log([b], 'closed', { reason: 'budget', follow_up_on: '2027-04-01' })).leads[0]).toMatchObject({ closed_reason: 'budget', next_follow_up_on: null });
    expect((await log(b, 'follow_up', { follow_up_on: '2027-02-01' })).error).toMatch(/Reopen it first/);
    // Trying them again in April puts it back in play.
    expect((await log(a, 'wrote')).leads[0]).toMatchObject({ status: 'contacted', closed_reason: null, unanswered_count: 1 });
  });

  it('reopens to where the lead had got to', async () => {
    const [untouched, wrote, talked] = [await add(), await add({ company: 'B' }), await add({ company: 'C' })];
    await log(wrote, 'wrote');
    await log(talked, 'wrote');
    await log(talked, 'replied');
    await log([untouched, wrote, talked], 'junk');
    expect((await log([untouched, wrote, talked], 'reopened')).leads
      .sort((a: any, b: any) => a.company.localeCompare(b.company)).map((l: any) => [l.status, l.next_follow_up_on]))
      .toEqual([['new', null], ['contacted', '2027-01-08'], ['talking', '2027-01-08']]);
    expect(await log(talked, 'reopened')).toMatchObject({ status: 409, error: 'Someone already reopened this lead.' });
  });

  it('logs one message for many, but one reply at a time', async () => {
    const ids = [await add(), await add({ company: 'B' }), await add({ company: 'C' })];
    const { leads } = await log(ids, 'wrote', { channel: 'email', note: 'Follow-up 1' });
    expect(leads.map((l: any) => l.status)).toEqual(['contacted', 'contacted', 'contacted']);
    for (const id of ids) expect((await history(id))[0]).toMatchObject({ kind: 'wrote', channel: 'email', body: 'Follow-up 1' });
    expect((await log(ids, 'replied')).error).toBe('Log this for one lead at a time.');
  });

  it('counts a double tap once', async () => {
    const id = await add();
    const tap = { action_id: uuid(), lead_ids: [id], kind: 'wrote' };
    await call('POST', '/log', tap);
    expect((await call('POST', '/log', tap)).leads[0].unanswered_count).toBe(1);
    expect(await history(id)).toHaveLength(2);
  });

  it.each([
    [{ kind: 'danced' }, 'Pick what happened.'],
    [{ kind: 'added' }, 'Pick what happened.'],
    [{ kind: 'note', note: '  ' }, 'Write the note first.'],
    [{ kind: 'wrote', happened_on: '2027-01-06' }, 'That date hasn’t happened yet. Pick today or earlier.'],
    [{ kind: 'wrote', follow_up_on: '2027-01-04' }, 'Pick a follow-up date from today onwards.'],
    [{ kind: 'wrote', follow_up_on: '2037-01-04' }, 'That follow-up is more than two years away. Check the year.'],
    [{ kind: 'follow_up' }, 'Pick a date for the follow-up.'],
    [{ kind: 'proposal', amount_inr: -5 }, 'Enter the amount in whole rupees.'],
  ])('explains what is wrong with %j', async (fields, error) => {
    const id = await add();
    expect(await call('POST', '/log', { action_id: uuid(), lead_ids: [id], ...fields })).toMatchObject({ status: 400, error });
    expect(await history(id)).toHaveLength(1);
  });

  it('says so when the lead is gone, or booked already', async () => {
    expect((await log(uuid(), 'wrote')).status).toBe(404);
    const id = await add();
    await log(id, 'booked');
    expect(await log(id, 'proposal')).toMatchObject({ status: 409, error: 'This one is already booked. Reopen it first.' });
  });
});

describe('undo', () => {
  it('puts everything back as it was', async () => {
    const id = await add();
    await log(id, 'wrote');
    const before = await get(id);
    for (const [kind, fields] of [
      ['replied', {}], ['wrote', {}], ['proposal', { amount_inr: 5 }], ['booked', { amount_inr: 9, event_date: '2027-02-01' }],
      ['closed', { reason: 'budget' }], ['junk', {}], ['follow_up', { follow_up_on: '2027-03-01' }], ['note', { note: 'x' }],
    ] as const) {
      const action_id = uuid();
      await call('POST', '/log', { action_id, lead_ids: [id], kind, ...fields });
      expect(await call('POST', '/undo', { action_id, lead_ids: [id] })).toMatchObject({ status: 200, undone: 1 });
      expect({ kind, ...(await get(id)), updated_at: null }).toEqual({ kind, ...before, updated_at: null });
      expect((await history(id)).map((h) => h.kind)).toEqual(['wrote', 'added']);
    }
  });

  it('refuses once something else was logged, and never removes how a lead began', async () => {
    const id = await add();
    const action_id = uuid();
    await call('POST', '/log', { action_id, lead_ids: [id], kind: 'wrote' });
    await log(id, 'replied');
    expect(await call('POST', '/undo', { action_id, lead_ids: [id] })).toMatchObject({ status: 409, error: 'Something else was logged since, so this can’t be undone.' });
    const other = await add();
    expect((await call('POST', '/undo', { action_id: (await history(other))[0].action_id, lead_ids: [other] })).status).toBe(409);
  });

  it('keeps an amount someone corrected by hand', async () => {
    const id = await add();
    await log(id, 'proposal', { amount_inr: 100 });
    const action_id = uuid();
    await call('POST', '/log', { action_id, lead_ids: [id], kind: 'wrote' });
    await call('PATCH', `/${id}`, { amount_inr: 200 });
    await call('POST', '/undo', { action_id, lead_ids: [id] });
    expect((await get(id)).amount_inr).toBe(200);
  });

  it('takes a round back for the leads where nothing happened since', async () => {
    const [a, b] = [await add(), await add({ company: 'B' })];
    const action_id = uuid();
    await call('POST', '/log', { action_id, lead_ids: [a, b], kind: 'wrote' });
    await log(b, 'replied');
    expect((await call('POST', '/undo', { action_id, lead_ids: [a, b] })).undone).toBe(1);
    expect([(await get(a)).status, (await get(b)).status]).toEqual(['new', 'talking']);
  });
});

describe('the website form', () => {
  const news = async () => (await all()).filter((l) => l.id !== OLD);

  it('adds a new inbound lead, and keeps exactly what they wrote', async () => {
    expect(await form({ message: 'Offsite', source: 'insta' })).toEqual({ status: 200, body: { ok: true } });
    const [lead] = await news();
    expect(lead).toMatchObject({ direction: 'inbound', channel: 'website', status: 'new', company: 'Acme Labs', contact_name: 'Priya Rao', team_size: 40, source: 'insta', next_follow_up_on: null });
    expect(lead.enquired_at).not.toBeNull();
    expect((await history(lead.id))[0]).toMatchObject({ kind: 'enquiry', created_by: null, details: { form: { message: 'Offsite', team_size: 40, venue: 'our_office' } } });
  });

  it.each([
    ['the company’s domain', { website: 'https://www.acme.com', email: 'info@acme.com' }, {}],
    ['a domain that only its website has', { website: 'https://acme.com' }, {}],
    ['a part of the company’s domain', { website: 'https://india.acme.com' }, {}],
    ['the same email', { email: 'priya@gmail.com' }, { email: 'priya@gmail.com' }],
    ['the same phone', { phone: '98450 31207' }, { email: 'someone@gmail.com' }],
  ])('joins the lead we wrote to, by %s', async (_by, lead, sent) => {
    const id = await add({ company: 'Acme', contact_name: 'Front desk', contact_role: 'Reception', mention: 'your Series A', ...lead });
    await log(id, 'wrote', { happened_on: '2027-01-02' });
    expect((await form(sent)).body).toEqual({ ok: true });
    const leads = await news();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      id, direction: 'outbound', channel: 'email', company: 'Acme', mention: 'your Series A', status: 'talking', unanswered_count: 0,
      next_follow_up_on: '2027-01-05', contact_name: 'Priya Rao', contact_role: null, team_size: 40, phone: '9845031207',
    });
    expect((await history(id))[0]).toMatchObject({ kind: 'enquiry', details: { from: 'contacted', to: 'talking', previous_contact: { name: 'Front desk', role: 'Reception' } } });
  });

  it('tells the team when they had been written to', async () => {
    const { sendCorporateEnquiryAlertEmail } = await import('../email');
    const id = await add({ website: 'acme.com' });
    await log(id, 'wrote', { happened_on: '2027-01-02' });
    await form();
    expect(vi.mocked(sendCorporateEnquiryAlertEmail).mock.lastCall![0]).toMatchObject({ id, wrote_at: '2027-01-02T06:30:00+00:00' });
  });

  it.each(['gmail.com', 'yahoo.co.in'])('never joins two companies because both use %s', async (host) => {
    const id = await add({ email: `other@${host}` });
    await log(id, 'wrote');
    await form({ email: `priya@${host}` });
    expect(await news()).toHaveLength(2);
  });

  it('starts a new lead when the company is a customer, has answered, or was junk', async () => {
    const booked = await add({ website: 'acme.com', phone: '9845031207' });
    await log(booked, 'booked');
    const talking = await add({ website: 'acme.com', company: 'Acme two' });
    await log(talking, 'replied');
    const junk = await add({ email: 'priya@acme.com', company: 'Acme three' });
    await log(junk, 'junk');
    const lost = await add({ email: 'priya@acme.com', company: 'Acme four' });
    await log(lost, 'closed', { reason: 'budget' });
    await form();
    expect(await news()).toHaveLength(5);
    expect([(await get(booked)).status, (await get(talking)).status, (await get(junk)).status, (await get(lost)).status]).toEqual(['won', 'talking', 'junk', 'lost']);
  });

  it.each(['no_reply', 'not_now'])('reopens a lead closed as %s', async (reason) => {
    const id = await add({ website: 'acme.com' });
    await log(id, 'wrote');
    await log(id, 'closed', { reason, follow_up_on: '2027-04-01' });
    await form();
    expect(await news()).toMatchObject([{ id, status: 'talking', closed_reason: null, next_follow_up_on: '2027-01-05' }]);
  });

  it('counts a company that found us before we wrote as inbound', async () => {
    const id = await add({ website: 'acme.com' });
    await form();
    expect(await news()).toMatchObject([{ id, direction: 'inbound', channel: 'website', status: 'new', next_follow_up_on: null }]);
  });

  it('keeps one lead for someone who sends the form twice', async () => {
    await form({ venue: 'our_office', budget_band: '1l_2l', message: 'First' });
    await form({ venue: 'not_sure', team_size: 60 });
    const [lead, ...rest] = await news();
    expect(rest).toEqual([]);
    expect(lead).toMatchObject({ status: 'new', team_size: 60, venue: 'our_office', budget_band: '1l_2l', message: 'First' });
    expect((await history(lead.id)).map((h) => h.details.form.team_size)).toEqual([60, 40]);
    expect((await history(lead.id))[0].details.previous_contact).toBeUndefined();
  });

  it('cannot be undone', async () => {
    const id = await add({ website: 'acme.com' });
    await log(id, 'wrote');
    await form();
    const [entry] = await history(id);
    expect((await call('POST', '/undo', { action_id: entry.action_id, lead_ids: [id] })).status).toBe(409);
  });
});

describe('the endpoints', () => {
  it('answers only what it knows', async () => {
    expect(await handleCorporateLeads(new URL('https://x/api/admin/corporate-leadsish'), new Request('https://x'), env, ME)).toBeNull();
    expect((await call('GET', '/nonsense')).status).toBe(404);
    expect((await call('GET', `/${uuid()}`)).status).toBe(404);
    expect((await call('DELETE', `/${OLD}`)).status).toBe(405);
    expect((await call('GET', '/log')).status).toBe(405);
    expect((await call('POST', '/log', [])).status).toBe(400);
  });

  it('is closed to event guests', async () => {
    const url = new URL('https://api/api/admin/corporate-leads');
    const res = await handleGuestRequest(url, new Request(url), env, {} as any, { email: 'guest@example.com', eventIds: ['v1'] } as any);
    expect(res.status).toBe(403);
  });
});
