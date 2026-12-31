import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../index';
import { supabaseOver } from '../instagram/test-db';

// Every endpoint, and the website form, on migrations 043, 055 and 056 in a real Postgres.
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
/** Adds someone to a lead and returns their id. */
async function person(lead: string, fields: object): Promise<string> {
  const id = uuid();
  vi.setSystemTime(Date.now() + 1000); // nobody is added at the same moment as anyone else
  const { error } = await call('POST', `/${lead}/contacts`, { id, ...fields });
  if (error) throw new Error(error);
  return id;
}
const people = async (lead: string) => ((await get(lead)).contacts as any[]).map((c) => [c.name ?? c.email ?? c.phone ?? c.role, c.is_main]);
/** The lead's own columns must always say the same as its main contact. */
async function copyMatches(lead: string): Promise<void> {
  const { contact_name: name, contact_role: role, email, phone, contacts } = await get(lead);
  const main = contacts.filter((c: any) => c.is_main);
  expect(main).toHaveLength(contacts.length ? 1 : 0);
  expect({ name, role, email, phone }).toEqual(
    { name: main[0]?.name ?? null, role: main[0]?.role ?? null, email: main[0]?.email ?? null, phone: main[0]?.phone ?? null });
}

const OLD = '11111111-1111-4111-8111-111111111111';
/** Leads from before 056, and how they came through it. */
const moved: Record<string, any> = {};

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

  const [written, replaced, nobody] = [uuid(), uuid(), uuid()];
  const lead = (id: string, fields: object) => db.query(`select corporate_lead_add($1, null)`, [{ id, direction: 'outbound', channel: 'email', domains: ['acme.com'], ...fields }]);
  const wrote = (id: string) => db.query(`select corporate_lead_log(gen_random_uuid(), array[$1]::uuid[], 'wrote', null, 'email')`, [id]);
  await lead(written, { company: 'Written', contact_role: 'Head of People', email: 'hello@written.in' });
  await wrote(written);
  await lead(replaced, { company: 'Replaced', email: 'hello@acme.com' });
  await wrote(replaced);
  await db.query(`select corporate_lead_from_form($1, 'acme.com', '2027-01-06')`, [{ company: 'Acme', contact_name: 'Priya', email: 'priya@acme.com', phone: '9845031207', team_size: 40, venue: 'not_sure', budget_band: 'not_sure' }]);
  await lead(nobody, { company: 'Nobody' });
  await wrote(nobody);
  const stamps = () => rows('select id, updated_at from corporate_leads order by id');
  moved.before = await stamps();
  await db.exec(migration('056_corporate_lead_contacts'));
  await db.exec(migration('056_corporate_lead_contacts')); // must be safe to run twice
  moved.after = await stamps();
  for (const [name, id] of Object.entries({ written, replaced, nobody, old: OLD })) {
    moved[name] = {
      contacts: await rows('select name, role, email, phone, is_main from corporate_lead_contacts where lead_id = $1', [id]),
      history: await rows('select kind, details from corporate_lead_history where lead_id = $1 order by seq desc', [id]),
    };
  }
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
    for (const table of ['corporate_leads', 'corporate_lead_history', 'corporate_lead_contacts']) {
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

  it('turns the one contact a lead had into its main contact', async () => {
    expect(moved.written.contacts).toEqual([{ name: null, role: 'Head of People', email: 'hello@written.in', phone: null, is_main: true }]);
    expect(moved.replaced.contacts).toEqual([{ name: 'Priya', role: null, email: 'priya@acme.com', phone: '9845031207', is_main: true }]);
    expect(moved.nobody.contacts).toEqual([]);
    expect(moved.old.contacts).toMatchObject([{ name: 'Old Lead', email: 'old@before.in' }]);
    // Nothing about these leads changed today.
    expect(moved.after).toEqual(moved.before);
  });

  it('says who earlier messages were with, unless a form has replaced them since', async () => {
    expect(moved.written.history.map((h: any) => [h.kind, h.details.contact?.name])).toEqual([['wrote', 'hello@written.in'], ['added', undefined]]);
    expect(moved.replaced.history.map((h: any) => h.details.contact)).toEqual([undefined, undefined, undefined]);
    expect(moved.nobody.history.map((h: any) => h.details.contact)).toEqual([undefined, undefined]);
  });

  it('keeps one version of each function, so calls with fewer inputs stay clear', async () => {
    const names = (await rows(`select proname from pg_proc where proname like 'corporate_lead%'`)).map((f) => f.proname);
    expect(names).toEqual([...new Set(names)]);
  });

  it('works with the scheduled 5 January send, statement for statement', async () => {
    const id = await add({ company: 'Acme', contact_role: 'Head of People', email: 'hello@acme.com' });
    // Someone else there, not the main contact: the draft is still found by the inbox.
    await person(id, { name: 'Priya Rao', email: 'priya@acme.com' });
    expect(await rows(`select id, company, email, status from public.corporate_leads where direction = 'outbound' and email is not null order by company;`))
      .toEqual([{ id, company: 'Acme', email: 'hello@acme.com', status: 'new' }]);
    const [{ corporate_lead_log: logged }] = await rows(`select public.corporate_lead_log(p_action_id => gen_random_uuid(), p_lead_ids => array['${id}']::uuid[], p_kind => 'wrote', p_actor => null, p_channel => 'email', p_body => 'January outreach email', p_happened_at => now(), p_follow_up_on => (now() at time zone 'Asia/Kolkata')::date + 7);`);
    expect(logged).toBe(1);
    expect(await rows(`select company, status from public.corporate_leads where direction = 'outbound' order by company;`)).toEqual([{ company: 'Acme', status: 'contacted' }]);
    expect((await history(id))[0]).toMatchObject({ kind: 'wrote', channel: 'email', body: 'January outreach email', details: { contact: { name: 'hello@acme.com' } } });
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
    await person(id, { name: '  ', phone: '080-4123 4567', email: ' Desk@Acme.com ' });
    expect((await get(id)).contacts[1]).toMatchObject({ name: null, phone: '08041234567', email: 'desk@acme.com' });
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
    expect(await call('PATCH', `/${id}`, { mention: 'your Series A', status: 'won', next_follow_up_on: null })).toMatchObject({
      status: 200, lead: { contact_name: 'Priya', mention: 'your Series A', status: 'contacted', next_follow_up_on: '2027-01-12' },
    });
    expect((await call('PATCH', `/${id}`, { status: 'won' })).error).toBe('Nothing to change.');
    expect((await call('PATCH', `/${uuid()}`, { company: 'X' })).status).toBe(404);
    expect((await call('PATCH', `/${uuid()}`, { website: 'x.zz' })).status).toBe(404);
  });

  it('never drops an edit to a person sent by an older Admin page', async () => {
    const id = await add({ contact_name: 'Priya' });
    expect(await call('PATCH', `/${id}`, { company: 'Acme two', contact_name: 'Asha' })).toMatchObject({
      status: 409, error: 'People are now edited under Contacts. Refresh the page and try again.',
    });
    expect(await get(id)).toMatchObject({ company: 'Acme', contact_name: 'Priya' });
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

describe('contacts', () => {
  it('makes the first one the main one, however the lead began', async () => {
    const [typed, empty] = [await add({ contact_name: 'Priya Rao', contact_role: 'People lead', email: 'priya@acme.com' }), await add()];
    expect((await get(typed)).contacts).toMatchObject([{ name: 'Priya Rao', role: 'People lead', email: 'priya@acme.com', phone: null, is_main: true }]);
    expect(await people(empty)).toEqual([]);
    await copyMatches(empty);
    await person(empty, { role: 'Head of People' });
    expect(await people(empty)).toEqual([['Head of People', true]]);
    await copyMatches(empty);
  });

  it('adds, edits and switches the main one, and the lead keeps up', async () => {
    const id = await add({ email: 'hello@acme.com' });
    const asha = await person(id, { name: 'Asha' });
    expect(await people(id)).toEqual([['hello@acme.com', true], ['Asha', false]]);
    const priya = await person(id, { name: 'Priya', phone: '98450 31207', is_main: true });
    expect(await people(id)).toEqual([['Priya', true], ['hello@acme.com', false], ['Asha', false]]);
    expect(await get(id)).toMatchObject({ contact_name: 'Priya', phone: '9845031207', email: null });
    // An edit doesn't take the main contact away from anyone.
    await call('PATCH', `/${id}/contacts/${priya}`, { name: 'Priya Rao', email: 'priya@acme.com' });
    expect(await people(id)).toEqual([['Priya Rao', true], ['hello@acme.com', false], ['Asha', false]]);
    expect(await get(id)).toMatchObject({ contact_name: 'Priya Rao', phone: null, email: 'priya@acme.com' });
    const { lead } = await call('PATCH', `/${id}/contacts/${asha}`, { name: 'Asha', role: 'Founder', is_main: true });
    expect(lead).toMatchObject({ contact_name: 'Asha', contact_role: 'Founder', email: null });
    await copyMatches(id);
  });

  it('hands over to whoever was added first when the main one is removed', async () => {
    const id = await add({ email: 'hello@acme.com' });
    const [asha, priya] = [await person(id, { name: 'Asha' }), await person(id, { name: 'Priya', is_main: true })];
    await log(id, 'wrote', { contact_id: priya });
    expect(await call('DELETE', `/${id}/contacts/${priya}`)).toMatchObject({ status: 200, lead: { email: 'hello@acme.com', contact_name: null } });
    await copyMatches(id);
    // A second tap, or someone else's.
    expect((await call('DELETE', `/${id}/contacts/${priya}`)).status).toBe(200);
    expect((await history(id))[0].details.contact).toEqual({ id: priya, name: 'Priya' });
    await call('DELETE', `/${id}/contacts/${asha}`);
    expect(await people(id)).toEqual([['hello@acme.com', true]]);
    await call('DELETE', `/${id}/contacts/${(await get(id)).contacts[0].id}`);
    expect(await people(id)).toEqual([]);
    await copyMatches(id);
  });

  it('adds one person when saved twice, with what was typed last', async () => {
    const id = await add();
    const contact = uuid();
    await call('POST', `/${id}/contacts`, { id: contact, name: 'Pria' });
    expect((await call('POST', `/${id}/contacts`, { id: contact, name: 'Priya' })).status).toBe(201);
    expect(await people(id)).toEqual([['Priya', true]]);
  });

  it('doesn’t bring someone back who was removed while they were being edited', async () => {
    const id = await add({ contact_name: 'Priya' });
    const [{ id: contact }] = (await get(id)).contacts;
    await call('DELETE', `/${id}/contacts/${contact}`);
    expect(await call('PATCH', `/${id}/contacts/${contact}`, { name: 'Priya' })).toMatchObject({ status: 409, error: 'Someone removed that contact. Refresh the page and try again.' });
    expect(await people(id)).toEqual([]);
  });

  it('takes the same email once per lead, but on as many leads as needed', async () => {
    const [a, b] = [await add({ email: 'priya@agency.in' }), await add({ company: 'Birch', email: 'priya@agency.in' })];
    expect(await call('POST', `/${a}/contacts`, { id: uuid(), name: 'Priya', email: 'PRIYA@agency.in', is_main: true })).toMatchObject({
      status: 409, error: 'This lead already has a contact with that email.',
    });
    expect([await people(a), await people(b)]).toEqual([[['priya@agency.in', true]], [['priya@agency.in', true]]]);
  });

  it('never touches another lead’s contact', async () => {
    const [a, b] = [await add({ contact_name: 'Asha' }), await add({ company: 'Birch', contact_name: 'Bina' })];
    const [{ id: bina }] = (await get(b)).contacts;
    expect((await call('PATCH', `/${a}/contacts/${bina}`, { name: 'X' })).status).toBe(409);
    expect((await call('DELETE', `/${a}/contacts/${bina}`)).status).toBe(200);
    expect((await log(a, 'wrote', { contact_id: bina })).status).toBe(409);
    expect([await people(a), await people(b)]).toEqual([[['Asha', true]], [['Bina', true]]]);
    expect(await history(a)).toHaveLength(1);
  });

  it.each([
    [{}, 'Enter a name, role, phone or email.'],
    [{ name: ' ' }, 'Enter a name, role, phone or email.'],
    [{ email: 'acme' }, 'That email doesn’t look right. It should be like name@acme.com.'],
    [{ phone: '123' }, 'That phone number doesn’t look right. Check the digits.'],
    [{ id: 'nope', name: 'A' }, 'Something went wrong. Refresh the page and try again.'],
  ])('explains what is wrong with %j', async (fields, error) => {
    expect(await call('POST', `/${await add()}/contacts`, { id: uuid(), ...fields })).toMatchObject({ status: 400, error });
  });

  it('goes with its lead', async () => {
    const id = await add({ contact_name: 'Priya' });
    await db.query('delete from corporate_leads where id = $1', [id]);
    expect(await rows('select id from corporate_lead_contacts where lead_id = $1', [id])).toEqual([]);
    expect((await call('POST', `/${id}/contacts`, { id: uuid(), name: 'A' })).status).toBe(404);
    expect((await call('DELETE', `/${id}/contacts/${uuid()}`)).status).toBe(404);
  });

  it('matches the form on the website and everyone’s email, and nobody’s who has gone', async () => {
    const domains = async (id: string) => (await rows('select domains from corporate_leads where id = $1', [id]))[0].domains.sort();
    const id = await add({ website: 'acme.com', email: 'hello@acme.in' });
    expect(await domains(id)).toEqual(['acme.com', 'acme.in']);
    const priya = await person(id, { email: 'priya@acme.co' });
    await person(id, { email: 'asha@gmail.com' });
    expect(await domains(id)).toEqual(['acme.co', 'acme.com', 'acme.in']);
    await call('PATCH', `/${id}`, { website: 'acme.games' });
    await call('DELETE', `/${id}/contacts/${priya}`);
    expect(await domains(id)).toEqual(['acme.games', 'acme.in']);
  });
});

describe('logging what happened', () => {
  it('says who it was with: the person picked, or the main contact', async () => {
    const [id, other, nobody] = [await add({ email: 'hello@acme.com' }), await add({ company: 'B', contact_name: 'Bina' }), await add({ company: 'C' })];
    const priya = await person(id, { name: 'Priya Rao' });
    const last = async (lead: string) => (await history(lead))[0].details.contact?.name;
    await log(id, 'wrote');
    expect(await last(id)).toBe('hello@acme.com');
    await log(id, 'replied', { contact_id: priya });
    expect((await history(id))[0].details).toMatchObject({ contact: { id: priya, name: 'Priya Rao' }, to: 'talking' });
    await log(id, 'proposal', { contact_id: priya, amount_inr: 5 });
    expect(await last(id)).toBe('Priya Rao');
    await log(id, 'note', { note: 'x' });
    expect(await last(id)).toBeUndefined();
    await log([id, other, nobody], 'wrote');
    expect([await last(id), await last(other), await last(nobody)]).toEqual(['hello@acme.com', 'Bina', undefined]);
  });

  it('refuses a person for several leads, or where it makes no sense', async () => {
    const [a, b] = [await add({ contact_name: 'Asha' }), await add({ company: 'B' })];
    const [{ id: contact_id }] = (await get(a)).contacts;
    for (const [ids, kind, fields] of [[[a, b], 'wrote', {}], [[a], 'note', { note: 'x' }], [[a], 'junk', {}]] as const) {
      expect((await log([...ids], kind, { contact_id, ...fields })).status).toBe(400);
    }
    expect((await log(a, 'wrote', { contact_id: 'Asha' })).status).toBe(400);
    expect(await history(a)).toHaveLength(1);
  });

  it('keeps someone added with a reply when the reply is undone', async () => {
    const id = await add({ email: 'hello@acme.com' });
    const action_id = uuid();
    const priya = await person(id, { name: 'Priya' });
    await call('POST', '/log', { action_id, lead_ids: [id], kind: 'replied', contact_id: priya });
    expect(await call('POST', '/undo', { action_id, lead_ids: [id] })).toMatchObject({ status: 200, undone: 1 });
    expect(await people(id)).toEqual([['hello@acme.com', true], ['Priya', false]]);
  });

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
    ['a phone they share', { phone: '98450 31207' }, { email: 'someone@gmail.com' }],
  ])('joins the lead we wrote to, by %s, and keeps who we had', async (_by, lead, sent) => {
    const id = await add({ company: 'Acme', contact_name: 'Front desk', contact_role: 'Reception', mention: 'your Series A', ...lead });
    await log(id, 'wrote', { happened_on: '2027-01-02' });
    expect(await form(sent)).toEqual({ status: 200, body: { ok: true } });
    const leads = await news();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      id, direction: 'outbound', channel: 'email', company: 'Acme', mention: 'your Series A', status: 'talking', unanswered_count: 0,
      next_follow_up_on: '2027-01-05', contact_name: 'Priya Rao', contact_role: null, team_size: 40, phone: '9845031207',
      contacts: [{ name: 'Priya Rao', phone: '9845031207', is_main: true }, { name: 'Front desk', role: 'Reception', is_main: false }],
    });
    await copyMatches(id);
    const [entry] = await history(id);
    expect(entry).toMatchObject({ kind: 'enquiry', details: { from: 'contacted', to: 'talking', contact_added: true, contact: { id: leads[0].contacts[0].id, name: 'Priya Rao' } } });
    expect(entry.details.previous_contact).toBeUndefined();
  });

  it('knows someone we already have, and makes them the main contact', async () => {
    const id = await add({ email: 'hello@acme.com' });
    await person(id, { name: 'P. Rao', role: 'People lead', email: 'priya@gmail.com' });
    await log(id, 'wrote');
    expect(await form({ email: 'priya@gmail.com' })).toEqual({ status: 200, body: { ok: true } });
    expect(await people(id)).toEqual([['Priya Rao', true], ['hello@acme.com', false]]);
    await copyMatches(id);
    // A different name might be a different person, so the role goes, but not without a trace.
    const [entry] = await history(id);
    expect(entry.details).toMatchObject({ previous_contact: { name: 'P. Rao', role: 'People lead', email: 'priya@gmail.com' } });
    expect(entry.details.contact_added).toBeUndefined();
  });

  it.each([
    ['their phone, with a new email', { name: 'priya rao ', role: 'People lead', phone: '9845031207', email: 'old@acme.com' }, { name: 'priya rao', role: 'People lead', email: 'old@acme.com', phone: '9845031207' }],
    ['a phone with no name yet', { phone: '9845031207' }, undefined],
    ['their name, when that was all we had', { name: 'Priya Rao', role: 'People lead' }, undefined],
  ])('finds a person by %s', async (_by, contact, previous) => {
    const id = await add({ website: 'acme.com', email: 'hello@acme.com' });
    await person(id, contact);
    await log(id, 'wrote');
    await form();
    const { contacts } = await get(id);
    expect(contacts).toHaveLength(2);
    expect(contacts[0]).toMatchObject({ name: 'Priya Rao', email: 'priya@acme.com', phone: '9845031207', role: 'role' in contact ? 'People lead' : null, is_main: true });
    expect((await history(id))[0].details.previous_contact).toEqual(previous);
  });

  it('puts a name to the inbox we wrote to', async () => {
    const id = await add({ contact_role: 'Head of People', email: 'hello@acme.com' });
    await log(id, 'wrote');
    await form({ email: 'hello@acme.com' });
    expect((await get(id)).contacts).toMatchObject([{ name: 'Priya Rao', role: null, email: 'hello@acme.com', phone: '9845031207', is_main: true }]);
  });

  it('adds each person from a company once', async () => {
    const id = await add({ website: 'acme.com', email: 'hello@acme.com' });
    await log(id, 'wrote');
    await form();
    await form({ team_size: 60 });
    expect(await people(id)).toEqual([['Priya Rao', true], ['hello@acme.com', false]]);
    expect(await news()).toMatchObject([{ id, team_size: 60 }]);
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
    expect(lead.contacts).toHaveLength(1);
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
    expect((await call('GET', `/${OLD}/contacts`)).status).toBe(405);
    expect((await call('POST', `/${OLD}/contacts/${uuid()}`, {})).status).toBe(405);
    for (const path of ['/nope', '/contacts/nope', `/contacts/${uuid()}/more`, '/']) expect([path, (await call('DELETE', `/${OLD}${path}`)).status]).toEqual([path, 404]);
    expect((await call('POST', '/log', [])).status).toBe(400);
  });

  it('is closed to event guests', async () => {
    const url = new URL('https://api/api/admin/corporate-leads');
    const res = await handleGuestRequest(url, new Request(url), env, {} as any, { email: 'guest@example.com', eventIds: ['v1'] } as any);
    expect(res.status).toBe(403);
  });
});
