import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabaseOver } from '../instagram/test-db';
import { handleGuestRequest } from '../guest';
import type { Env } from '../index';

// Two databases. The dismiss and restore endpoints run on migration 050 in a real
// Postgres. Home's summary joins a dozen tables, so it runs on plain rows in memory.
let client: any;
vi.mock('../supabase', () => ({ getSupabase: () => client }));
vi.mock('../payment-holds', () => ({ releaseExpiredPaymentHolds: vi.fn(async () => 0) }));

import {
  applyDismissal, disputeState, handleDismissNeeds, handleRestoreNeeds, isMemberPurchase, refundsStillOwed,
  type Dismissal, type NeedKey,
} from './needs-you';
import { handleSummary } from './summary';

const env = {} as Env;
const post = (body: unknown) => new Request('https://x', { method: 'POST', body: JSON.stringify(body) });
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => ago(-ms);

describe('whether a dismissed callout stays hidden', () => {
  const row = (seen_at: string, seen_state = ''): Dismissal =>
    ({ item_key: 'k', seen_at, seen_state, dismissed_by: 'asha@bgc.in', dismissed_at: seen_at });
  const hidden = (item: Partial<NeedKey>, r?: Dismissal) => applyDismissal({ key: 'k', seen_at: null, state: '', ...item }, r).dismissed !== null;
  const T1 = '2026-12-30T06:00:00.123456+00:00';
  const T2 = '2026-12-30T07:00:00+00:00';

  it('shows what was never dismissed', () => expect(hidden({ seen_at: T1 })).toBe(false));
  it('hides it while nothing is newer', () => expect(hidden({ seen_at: T1 }, row(T1))).toBe(true));
  it('brings it back when something newer arrives', () => expect(hidden({ seen_at: T2 }, row(T1))).toBe(false));
  it('brings it back when its state changes, not when the state goes away', () => {
    expect(hidden({ state: 'today' }, row(T1))).toBe(false);
    expect(hidden({ state: 'today' }, row(T1, 'today'))).toBe(true);
    expect(hidden({ state: '' }, row(T1, 'open'))).toBe(true);
  });

  it('counts a chargeback as changed by its stage, its deadline, and two days to go', () => {
    const now = Date.parse('2026-12-30T00:00:00Z');
    const base = { phase: 'chargeback', respond_by: '2027-01-09T00:00:00Z' };
    const state = disputeState(base, now);
    expect(disputeState(base, now + 7 * DAY)).toBe(state);
    expect(disputeState(base, now + 8 * DAY)).not.toBe(state);
    expect(disputeState({ ...base, phase: 'arbitration' }, now)).not.toBe(state);
    expect(disputeState({ ...base, respond_by: '2027-01-12T00:00:00Z' }, now)).not.toBe(state);
    expect(disputeState({ phase: null, respond_by: null }, now).length).toBeLessThan(120);
  });
});

describe('refunds still owed', () => {
  let n = 0;
  const at = (status: string, rupees: number, pay = 'p1') => {
    n += 1;
    return { razorpay_refund_id: `r${n}`, razorpay_payment_id: pay, amount_paise: rupees * 100, status, created_at: new Date(n * 1000).toISOString() };
  };
  const owed = (...rows: ReturnType<typeof at>[]) => refundsStillOwed([...rows].reverse()).map((r) => r.amount_paise / 100);

  it('keeps a failed refund until another covers it', () => {
    expect(owed(at('failed', 900))).toEqual([900]);
    expect(owed(at('failed', 900), at('pending', 900))).toEqual([]);
    expect(owed(at('failed', 900), at('processed', 900))).toEqual([]);
    expect(owed(at('failed', 450), at('processed', 900))).toEqual([]);
    expect(owed(at('failed', 900), at('processed', 450))).toEqual([900]);
  });
  it('ignores refunds that went through before it, or on another payment', () => {
    expect(owed(at('processed', 900), at('failed', 900))).toEqual([900]);
    expect(owed(at('failed', 900), at('processed', 900, 'p2'))).toEqual([900]);
  });
  it('shows one row when the retry fails too, and it is the retry', () => {
    const [first, retry] = [at('failed', 900), at('failed', 900)];
    expect(refundsStillOwed([first, retry])).toEqual([retry]);
    expect(owed(first, retry, at('processed', 900))).toEqual([]);
  });
  it('keeps two different failed amounts apart', () => {
    expect(owed(at('failed', 450), at('failed', 300), at('processed', 450))).toEqual([300]);
  });
});

it('leaves out memberships nobody bought', () => {
  const m = (source: string | null, payment_provider: string | null, never_expires = false) => isMemberPurchase({ source, payment_provider, never_expires });
  expect(m(null, 'razorpay')).toBe(true);
  expect(m('mcp', 'razorpay')).toBe(true);
  expect(m('admin', 'razorpay')).toBe(true);
  expect(m('admin', 'manual')).toBe(false);
  expect(m('community_host', 'manual')).toBe(false);
  expect(m('legacy', 'manual')).toBe(false);
  expect(m(null, 'manual', true)).toBe(false);
});

describe('dismissing and putting back', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`create role anon; create role authenticated; create role service_role;
      alter default privileges in schema public grant all on tables to anon;`);
    const sql = readFileSync(fileURLToPath(new URL('../../../supabase/migrations/050_needs_you_dismissals.sql', import.meta.url).href), 'utf8');
    await db.exec(sql);
    await db.exec(sql); // must be safe to run twice
  }, 60_000);
  beforeEach(async () => { client = supabaseOver(db); await db.exec('truncate needs_you_dismissals'); });
  afterEach(() => vi.restoreAllMocks());

  const saved = async () => (await db.query<any>('select item_key, seen_at, seen_state, dismissed_by from needs_you_dismissals order by item_key')).rows;
  const dismiss = async (items: unknown, by = 'asha@bgc.in') => (await handleDismissNeeds(post({ items }), env, by)).status;

  it('saves who dismissed what, and puts it back', async () => {
    expect(await dismiss([{ key: 'enquiry:e1', seen_at: ago(HOUR), state: '' }, { key: 'online_link:v1', seen_at: null, state: 'today' }])).toBe(200);
    expect(await saved()).toMatchObject([
      { item_key: 'enquiry:e1', dismissed_by: 'asha@bgc.in' },
      { item_key: 'online_link:v1', seen_state: 'today' },
    ]);
    expect((await handleRestoreNeeds(post({ keys: ['enquiry:e1'] }), env)).status).toBe(200);
    expect(await saved()).toHaveLength(1);
  });

  it('lets a newer dismissal replace an older one, not the other way round', async () => {
    const [older, newer] = [ago(2 * HOUR), ago(HOUR)];
    await dismiss([{ key: 'drop_offs:v1', seen_at: older, state: '' }]);
    await dismiss([{ key: 'drop_offs:v1', seen_at: newer, state: '' }], 'nikhil@bgc.in');
    expect(await dismiss([{ key: 'drop_offs:v1', seen_at: older, state: '' }])).toBe(200);
    const [row] = await saved();
    expect([row.seen_at.toISOString(), row.dismissed_by]).toEqual([newer, 'nikhil@bgc.in']);
  });

  it.each([
    ['nothing', []],
    ['an unknown kind', [{ key: 'event:v1', seen_at: null, state: '' }]],
    ['a bare id', [{ key: 'enquiry:', seen_at: null, state: '' }]],
    ['a time that has not happened', [{ key: 'enquiry:e1', seen_at: ahead(HOUR), state: '' }]],
    ['a broken time', [{ key: 'enquiry:e1', seen_at: 'soon', state: '' }]],
    ['too long a state', [{ key: 'enquiry:e1', seen_at: null, state: 'x'.repeat(121) }]],
    ['too many', Array.from({ length: 101 }, (_, i) => ({ key: `enquiry:e${i}`, seen_at: null, state: '' }))],
    ['a null', [null]],
  ])('refuses %s', async (_what, items) => {
    expect(await dismiss(items)).toBe(400);
    expect(await saved()).toEqual([]);
  });

  it('refuses to put back something that is not a callout', async () => {
    expect((await handleRestoreNeeds(post({ keys: ['event:v1'] }), env)).status).toBe(400);
    expect((await handleRestoreNeeds(post({}), env)).status).toBe(400);
  });

  it.each(['dismiss', 'restore'])('refuses event guests who try to %s', async (action) => {
    const url = new URL(`https://api/api/admin/needs-you/${action}`);
    const res = await handleGuestRequest(url, new Request(url, { method: 'POST', body: '{}' }), env, {} as any, { email: 'guest@example.com', eventIds: ['v1'] } as any);
    expect(res.status).toBe(403);
  });

  it('is closed to the public key', async () => {
    const { rows } = await db.query<any>(`select has_table_privilege('anon', 'needs_you_dismissals', 'select') as anon,
      has_table_privilege('service_role', 'needs_you_dismissals', 'insert') as worker, relrowsecurity as rls
      from pg_class where relname = 'needs_you_dismissals'`);
    expect(rows[0]).toEqual({ anon: false, worker: true, rls: true });
  });
});

describe('Needs you on Home', () => {
  // Plain rows, joins already filled in, filtered the way Supabase would.
  let tables: Record<string, any[]>;
  let broken: string[];
  function memory() {
    return {
      from: (table: string) => {
        let rows = tables[table] ?? [];
        let mode: 'read' | 'delete' = 'read';
        const keep = (f: (r: any) => boolean) => { rows = rows.filter(f); return q; };
        const q: any = {
          select: () => q, order: () => q, limit: () => q,
          single: () => { rows = rows[0]; return q; },
          eq: (c: string, v: any) => keep((r) => r[c] === v),
          is: (c: string) => keep((r) => r[c] == null),
          not: (c: string, op: string, v: string | null) => keep((r) => (op === 'in' ? !v!.includes(`"${r[c]}"`) : r[c] != null)),
          in: (c: string, v: any[]) => keep((r) => v.includes(r[c])),
          gt: (c: string, v: any) => keep((r) => r[c] > v),
          gte: (c: string, v: any) => keep((r) => r[c] >= v),
          lt: (c: string, v: any) => keep((r) => r[c] < v),
          lte: (c: string, v: any) => keep((r) => r[c] != null && r[c] <= v),
          delete: () => { mode = 'delete'; return q; },
          upsert: async (saved: any[]) => {
            tables[table] = [...(tables[table] ?? []).filter((r) => !saved.some((s) => s.item_key === r.item_key)), ...saved];
            return { error: null };
          },
          then: (ok: any, fail: any) => {
            if (mode === 'delete') tables[table] = tables[table].filter((r) => !rows.includes(r));
            const error = broken.includes(table) ? { message: `${table} is down` } : null;
            return Promise.resolve({ data: error ? null : rows, count: Array.isArray(rows) ? rows.length : 0, error }).then(ok, fail);
          },
        };
        return q;
      },
    };
  }

  const event = (id: string, extra: object = {}) => ({
    id, name: `Event ${id}`, date: ahead(3 * DAY), ends_at: ahead(4 * DAY), capacity: 10, is_published: true,
    is_online: false, externally_managed: false, custom_questions: null, ...extra,
  });
  const lead = (id: string, event_id: string, extra: object = {}) => ({
    id, event_id, phone: `90000${id}`, name: `Lead ${id}`, seats: 1, last_step: 'details', waitlist_at: null, converted_at: null,
    junk_at: null, created_at: ago(5 * HOUR), events: event(event_id), ...extra,
  });
  const refund = (id: string, status: string, extra: object = {}) => ({
    razorpay_refund_id: id, razorpay_payment_id: 'pay_1', amount_paise: 45_000, status, created_at: ago(3 * HOUR),
    razorpay_payments: { amount_paise: 90_000, amount_refunded_paise: 0, method: 'upi', acquirer_rrn: '123456789012' },
    registrations: { name: 'Karthik Rao', phone: '9845012345', events: { name: 'Sunday Strategy' } },
    guild_path_members: null, manual_payment_links: null, ...extra,
  });
  const member = (id: string, extra: object = {}) => ({
    id, user_id: `u-${id}`, tier: 'adventurer', status: 'paid', source: null, payment_provider: 'razorpay', never_expires: false,
    paid_at: ago(DAY), created_at: ago(DAY), expires_at: '2999-01-01', amount: 2249,
    users: { name: 'Ishaan', phone: '9845099999' }, plan: { name: 'Adventurer', color: '#FFD166' }, ...extra,
  });
  const enquiry = (id: string, extra: object = {}) => ({
    id, direction: 'inbound', company: 'Peepal Labs', team_size: 45, preferred_month: '2027-02-01', venue: 'our_office', budget_band: '1l_2l',
    status: 'new', created_at: ago(2 * HOUR), ...extra,
  });
  const latePayment = (extra: object = {}) => ({
    id: 'lp1', razorpay_payment_id: 'pay_late', needs_attention: true, amount_paise: 45_000, convenience_fee_paise: 0,
    created_at: ago(HOUR), registration_id: 'reg1', registrations: { id: 'reg1', name: 'Ananya', seats: 1, event_id: 'v1' }, ...extra,
  });

  beforeEach(() => {
    tables = {}; broken = []; client = memory();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const needs = async () => {
    const res = await handleSummary(env);
    expect(res.status).toBe(200);
    return ((await res.json()) as any).needs_you;
  };
  const dismiss = async (...list: any[]) => {
    const items = list.map(({ need }) => ({ key: need.key, seen_at: need.seen_at, state: need.state }));
    expect((await handleDismissNeeds(post({ items }), env, 'asha@bgc.in')).status).toBe(200);
  };

  it('is empty, and says everything was checked', async () => {
    expect(await needs()).toMatchObject({ total: 0, unchecked: [], rooms: { events: 0, people: 0, money: 0 } });
  });

  it('shows a failed refund in Money until a retry covers it, and again if the retry fails', async () => {
    tables.razorpay_refunds = [refund('r1', 'failed')];
    let n = await needs();
    expect(n).toMatchObject({ total: 1, rooms: { money: 1, events: 0 } });
    expect(n.failed_refunds[0]).toMatchObject({
      name: 'Karthik Rao', item: 'Sunday Strategy', amount_paise: 45_000, owed_paise: 45_000, refundable_paise: 90_000, need: { dismissed: null },
    });

    await dismiss(n.failed_refunds[0]);
    n = await needs();
    expect(n).toMatchObject({ total: 0, failed_refunds: [{ need: { dismissed: { by: 'asha@bgc.in' } } }] });

    tables.razorpay_refunds.push(refund('r2', 'pending', { created_at: ago(HOUR) }));
    expect((await needs()).failed_refunds).toEqual([]);
    tables.razorpay_refunds[1].status = 'failed';
    n = await needs();
    expect(n.total).toBe(1);
    expect(n.failed_refunds).toMatchObject([{ razorpay_refund_id: 'r2', need: { dismissed: null } }]);
  });

  it('never offers to send back more than is left of the payment', async () => {
    const pay = { amount_paise: 90_000, amount_refunded_paise: 60_000, method: 'upi', acquirer_rrn: null };
    tables.razorpay_refunds = [refund('r1', 'failed', { razorpay_payments: pay })];
    expect((await needs()).failed_refunds[0].owed_paise).toBe(30_000);
    pay.amount_refunded_paise = 90_000;
    expect((await needs()).failed_refunds).toEqual([]);
  });

  it('folds a failed refund into the late payment it belongs to, which then comes back', async () => {
    tables.events = [event('v1')];
    tables.razorpay_payments = [latePayment()];
    let n = await needs();
    expect(n).toMatchObject({ total: 1, rooms: { events: 1, money: 1 }, late_payments: [{ failed_refund: null }] });
    await dismiss(n.late_payments[0]);
    expect(await needs()).toMatchObject({ total: 0, rooms: { events: 0, money: 0 }, late_payments: [{ id: 'lp1' }] });

    tables.razorpay_refunds = [refund('r9', 'failed', { razorpay_payment_id: 'pay_late' })];
    n = await needs();
    expect(n).toMatchObject({ total: 1, failed_refunds: [], late_payments: [{ failed_refund: { razorpay_refund_id: 'r9' }, need: { dismissed: null } }] });
  });

  it('shows each new enquiry in Events until its stage changes', async () => {
    tables.corporate_leads = [enquiry('e1'), enquiry('e2'), enquiry('e3', { status: 'contacted' })];
    const n = await needs();
    expect(n).toMatchObject({ total: 2, rooms: { events: 2, people: 0, money: 0 } });
    await dismiss(n.enquiries[0]);
    expect(await needs()).toMatchObject({ total: 1, rooms: { events: 1 } });
    tables.corporate_leads[1].status = 'contacted';
    expect(await needs()).toMatchObject({ total: 0, rooms: { events: 0 } });
  });

  it('leaves out companies we picked, and brings an enquiry back when they ask again', async () => {
    tables.corporate_leads = [enquiry('e1'), enquiry('o1', { direction: 'outbound' })];
    const n = await needs();
    expect(n.enquiries.map((e: any) => e.id)).toEqual(['e1']);
    await dismiss(n.enquiries[0]);
    expect((await needs()).total).toBe(0);
    tables.corporate_leads[0].enquired_at = ago(0);
    expect((await needs()).total).toBe(1);
  });

  it('puts every corporate follow-up in one row, back when another falls due', async () => {
    const day = (days: number) => new Date(Date.now() + 5.5 * HOUR + days * DAY).toISOString().slice(0, 10);
    const due = (id: string, days: number, set = ago(20 * DAY)) => enquiry(id, {
      company: `Company ${id}`, direction: 'outbound', status: 'contacted', next_follow_up_on: day(days), follow_up_set_at: set,
    });
    tables.corporate_leads = [due('b', 0), due('a', -2), due('c', 1), due('d', 5)];
    let n = await needs();
    expect(n).toMatchObject({ total: 1, rooms: { events: 1 }, corporate_follow_ups: { count: 2 } });
    expect([...n.corporate_follow_ups.companies].sort()).toEqual(['Company a', 'Company b']);
    await dismiss(n.corporate_follow_ups);
    expect(await needs()).toMatchObject({ total: 0, corporate_follow_ups: { count: 2, need: { dismissed: { by: expect.any(String) } } } });

    // Someone we wrote to fills in the form, so they are due today, after the dismissal.
    tables.corporate_leads.push(due('e', 0, ago(-1000)));
    n = await needs();
    expect(n).toMatchObject({ total: 1, corporate_follow_ups: { count: 1, companies: ['Company e'], need: { dismissed: null } } });

    tables.corporate_leads = [due('c', 1)];
    expect((await needs()).corporate_follow_ups).toBeNull();
  });

  it('counts new memberships as one row, tells renewals apart, and leaves out ones we recorded', async () => {
    tables.guild_path_members = [
      member('new'),
      member('again'), member('first', { user_id: 'u-again', paid_at: ago(100 * DAY), created_at: ago(100 * DAY) }),
      member('typed', { source: 'admin', payment_provider: 'manual' }),
      member('link', { source: 'admin' }),
      member('old', { paid_at: ago(15 * DAY) }),
      member('host', { source: 'community_host', never_expires: true }),
    ];
    let n = await needs();
    expect(n.new_members.map((m: any) => [m.id, m.renewed])).toEqual([['new', false], ['again', true], ['link', false]]);
    expect(n).toMatchObject({ total: 1, rooms: { people: 1 } });

    await dismiss(...n.new_members);
    expect((await needs()).total).toBe(0);
    tables.guild_path_members.push(member('later', { paid_at: ago(1000) }));
    n = await needs();
    expect(n.total).toBe(1);
    expect(n.new_members.filter((m: any) => !m.need.dismissed).map((m: any) => m.id)).toEqual(['later']);
  });

  it('counts only the people who dropped off since, and still lists everyone', async () => {
    tables.events = [event('v1'), event('v2')];
    tables.leads = [lead('1', 'v1'), lead('2', 'v1', { last_step: 'checkout_started' }), lead('3', 'v2')];
    let n = await needs();
    expect(n).toMatchObject({ total: 1, drop_off_groups: [{ count: 2, fresh_count: 2, fresh_checkout_count: 1 }, { count: 1 }] });
    // Arrived after the page loaded, before the tap.
    tables.leads.push(lead('4', 'v1', { created_at: ago(1000) }));
    await dismiss(...n.drop_off_groups);
    n = await needs();
    expect(n.total).toBe(1);
    expect(n.drop_off_groups).toMatchObject([
      { event_id: 'v1', count: 3, checkout_count: 1, fresh_count: 1, fresh_checkout_count: 0, need: { dismissed: null } },
      { event_id: 'v2', count: 1, need: { dismissed: { by: 'asha@bgc.in' } } },
    ]);
  });

  it('brings a waitlist back when someone joins or a spot opens', async () => {
    const full = event('v1', { capacity: 1 });
    tables.events = [full];
    tables.registrations = [{ id: 'reg', event_id: 'v1', phone: '1', seats: 1, payment_status: 'confirmed' }];
    tables.leads = [lead('1', 'v1', { waitlist_at: ago(DAY) })];
    let n = await needs();
    await dismiss(n.waitlist_groups[0]);
    expect((await needs()).total).toBe(0);
    full.capacity = 2;
    n = await needs();
    expect(n).toMatchObject({ total: 1, waitlist_groups: [{ spots_open: 1 }] });
    await dismiss(n.waitlist_groups[0]);
    expect((await needs()).total).toBe(0);
    tables.leads.push(lead('2', 'v1', { waitlist_at: ago(1000) }));
    expect((await needs()).total).toBe(1);
  });

  it('counts only the Instagram chats waiting since', async () => {
    const chat = (username: string, since: string) => ({ username, status: 'needs_human', needs_human_since: since });
    tables.instagram_threads = [chat('asha', ago(3 * HOUR)), chat('ravi', ago(2 * HOUR))];
    let n = await needs();
    expect(n.instagram_chats).toMatchObject({ count: 2, names: ['asha', 'ravi'] });
    await dismiss(n.instagram_chats);
    expect(await needs()).toMatchObject({ total: 0, instagram_chats: { count: 2, need: { dismissed: { by: 'asha@bgc.in' } } } });
    tables.instagram_threads.push(chat('meera', ago(1000)));
    n = await needs();
    expect(n).toMatchObject({ total: 1, instagram_chats: { count: 1, names: ['meera'], need: { dismissed: null } } });
  });

  it('shows a chat where they wrote again after a teammate replied, until someone answers', async () => {
    const chat = (username: string, wrote: string, answered: Record<string, string>) => ({
      username, status: 'human', needs_human_since: null, last_customer_at: wrote, updated_at: wrote, ...answered,
    });
    const wroteAt = ago(2 * HOUR);
    const ravi = chat('ravi', wroteAt, { last_human_at: ago(4 * HOUR) });
    tables.instagram_threads = [
      // Handed over later than Ravi wrote, so Ravi has waited longest.
      { username: 'asha', status: 'needs_human', needs_human_since: ago(HOUR) },
      ravi,
      chat('answered', ago(5 * HOUR), { last_human_at: ago(4 * HOUR) }),
      chat('handled', ago(5 * HOUR), { last_human_at: ago(6 * HOUR), handled_at: ago(4 * HOUR) }),
    ];
    const n = await needs();
    expect(n).toMatchObject({ total: 1, rooms: { people: 1 }, instagram_chats: { count: 2, names: ['ravi', 'asha'], oldest_since: wroteAt } });
    await dismiss(n.instagram_chats);
    expect((await needs()).total).toBe(0);
    ravi.last_customer_at = ago(1000);
    expect(await needs()).toMatchObject({ total: 1, instagram_chats: { count: 1, names: ['ravi'] } });
    Object.assign(ravi, { last_human_at: ago(0) });
    expect((await needs()).total).toBe(0);
  });

  it('reminds again on the day an online event still has no link', async () => {
    const online = event('v1', { is_online: true, date: ahead(30 * HOUR) });
    tables.events = [online];
    tables.registrations = [{ id: 'reg', event_id: 'v1', phone: '1', seats: 2, payment_status: 'confirmed' }];
    tables.event_online_details = [{ event_id: 'v1', join_url: null, needs_sync: false, last_error: null }];
    tables.google_calendar_connection = [{ status: 'connected', connected_at: ago(DAY) }];
    const n = await needs();
    expect(n).toMatchObject({ total: 1, rooms: { events: 1 }, online_events: { events: [{ problem: 'no_link' }] } });
    await dismiss(n.online_events.events[0]);
    expect((await needs()).total).toBe(0);
    online.date = ago(60_000);
    expect((await needs()).total).toBe(1);

    tables.google_calendar_connection[0].status = 'needs_reconnect';
    const cut = await needs();
    await dismiss(cut.online_events.events[0], { need: cut.online_events.calendar_need });
    expect((await needs()).total).toBe(0);
    tables.google_calendar_connection[0].connected_at = ago(1000); // reconnected, then dropped again
    expect((await needs()).total).toBe(1);
  });

  it('puts things back where they were', async () => {
    tables.corporate_leads = [enquiry('e1')];
    const [item] = (await needs()).enquiries;
    await dismiss(item);
    expect((await handleRestoreNeeds(post({ keys: [item.need.key] }), env)).status).toBe(200);
    expect((await needs()).total).toBe(1);
  });

  it.each([
    ['razorpay_payments', ['late_payments']],
    ['razorpay_refunds', ['refunds']],
    ['razorpay_disputes', ['disputes']],
    ['corporate_leads', ['corporate_followups', 'enquiries']],
    ['instagram_threads', ['instagram']],
    ['leads', ['drop_offs', 'waitlist']],
    ['guild_path_members', ['memberships']],
  ])('says what is missing when %s cannot be read', async (table, unchecked) => {
    broken = [table];
    const n = await needs();
    expect([...n.unchecked].sort()).toEqual(unchecked);
    expect(n.total).toBe(0);
  });

  it('shows everything when the dismissals cannot be read', async () => {
    tables.corporate_leads = [enquiry('e1')];
    await dismiss((await needs()).enquiries[0]);
    broken = ['needs_you_dismissals'];
    expect(await needs()).toMatchObject({ total: 1, unchecked: [], enquiries: [{ need: { dismissed: null } }] });
  });
});
