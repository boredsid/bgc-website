import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCommunityCache } from './community';
import { openOnlineEventsDb } from './google-calendar/test-db';
import type { Env } from './index';
import { supabaseOver } from './instagram/test-db';

let db: PGlite;
/** Tables whose reads fail, or answer with a fixed row. */
let rows: Record<string, object | 'fails'> = {};
const client = () => {
  const real = supabaseOver(db);
  return {
    ...real,
    from: (table: string) => {
      const row = rows[table];
      if (!row) return real.from(table);
      const answer = async () => (row === 'fails' ? { data: null, error: { message: 'down' } } : { data: row, error: null });
      const query: any = { select: () => query, eq: () => query, maybeSingle: answer, single: answer };
      return query;
    },
  } as any;
};
vi.mock('./supabase', () => ({ getSupabase: () => client() }));
vi.mock('./payment-holds', async (original) => ({ ...(await original() as object), releaseExpiredPaymentHolds: async () => {} }));

import { handleCreateEvent, handleGetEvent, handleListEvents, handleUpdateEvent } from './admin/events';
import { sendEventRegistrationEmailTracked, type EventEmailPayload } from './email';
import { handleGetPaymentOrder } from './payments';
import { bookingGroup, readGroupLink } from './whatsapp-group';

const env = { RESEND_API_KEY: 're_key' } as Env;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const BGC = 'https://chat.whatsapp.com/BgcGroup';
const OWN = 'https://chat.whatsapp.com/HerMove123';
const EVENT = { name: 'Her Move', date: '2031-01-15T06:30:00Z', venue_name: 'Miso Hungry', venue_area: 'Koramangala', capacity: 20, price: 0, is_published: true };

const req = (body: object) => new Request('https://x', { method: 'POST', body: JSON.stringify(body) });
const create = async (extra: object = {}) => {
  const res = await handleCreateEvent(req({ ...EVENT, ...extra }), env, ctx);
  return { status: res.status, body: (await res.json()) as any };
};
const update = async (id: string, body: object) => {
  const res = await handleUpdateEvent(id, req(body), env, ctx, 'admin@example.com');
  return { status: res.status, body: (await res.json()) as any };
};
const newEvent = async (extra: object = {}) => (await create(extra)).body.event.id as string;
const group = (id: string | null) => bookingGroup(client(), env, id);

beforeAll(async () => {
  db = await openOnlineEventsDb();
  await db.exec(`create table event_guest_admins (event_id uuid, email text);
    alter table registrations add column email_status text, add column email_sent_at timestamptz, add column email_error text;
    create table community_details (whatsapp_group_url text, contact_whatsapp text, instagram_url text, discord_url text, player_count_label text, about text);
    insert into community_details values ('${BGC}', '919606598024', 'https://instagram.com/bgc', null, '4k+', 'We play games.');`);
}, 60_000);
beforeEach(async () => {
  rows = {};
  clearCommunityCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await db.exec('truncate registrations; delete from events');
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('readGroupLink', () => {
  it.each([
    [OWN, OWN],
    [` ${OWN} `, OWN],
    ['chat.whatsapp.com/HerMove123', OWN],
    ['http://chat.whatsapp.com/HerMove123/', OWN],
    ['HTTPS://Chat.WhatsApp.com/HerMove123', OWN],
    [`${OWN}?mode=ac_t`, `${OWN}?mode=ac_t`],
    [`Follow this link to join my WhatsApp group: ${OWN}.`, OWN],
    ['', null], ['   ', null], [null, null],
  ])('reads %j', (typed, link) => expect(readGroupLink(typed)).toBe(link));

  it.each(['https://wa.me/919606598024', 'https://chat.whatsapp.com', 'https://chat.whatsapp.com/', 'https://discord.gg/abc', 'the usual group', 'https://mychat.whatsapp.com.evil.in/x'])(
    'refuses %j', (typed) => expect(readGroupLink(typed)).toBeUndefined());
});

describe('saving an event with its own group', () => {
  it('keeps the link out of the event anyone can read', async () => {
    const { status, body } = await create({ whatsapp_group_url: OWN });
    expect(status).toBe(201);
    expect(await group(body.event.id)).toEqual({ url: OWN, for_event: true });
    expect(JSON.stringify((await db.query('select * from events')).rows)).not.toContain('HerMove123');
    await db.exec('set role anon');
    try {
      await expect(db.query('select * from event_whatsapp_groups')).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec('reset role');
    }
  });

  it('shows it in the editor, but not to guest admins or in the list copies are made from', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    expect((await (await handleGetEvent(id, env)).json() as any).event.whatsapp_group_url).toBe(OWN);
    expect(await (await handleGetEvent(id, env, false)).text()).not.toContain('HerMove123');
    expect(await (await handleListEvents(env)).text()).not.toContain('HerMove123');
  });

  it('changes, keeps and clears it', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    await update(id, { name: 'New name' });
    expect((await group(id)).url).toBe(OWN);
    await update(id, { whatsapp_group_url: 'chat.whatsapp.com/Another1' });
    expect((await group(id)).url).toBe('https://chat.whatsapp.com/Another1');
    await update(id, { whatsapp_group_url: '' });
    expect(await group(id)).toEqual({ url: BGC, for_event: false });
  });

  it('refuses a link that isn\'t a group, and changes nothing', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    const { status, body } = await update(id, { name: 'Changed', whatsapp_group_url: 'https://wa.me/919606598024' });
    expect(status).toBe(400);
    expect(body.error).toContain('invite link');
    expect((await db.query<any>('select name from events')).rows[0].name).toBe('Her Move');
    expect((await group(id)).url).toBe(OWN);
  });

  it('drops it when a partner takes over the bookings', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    await update(id, { externally_managed: true, external_registration_url: 'https://partner.example.com', whatsapp_group_url: OWN });
    expect((await group(id)).for_event).toBe(false);
  });

  it('says so when the event saved but the link didn\'t', async () => {
    const id = await newEvent();
    await db.exec('alter table event_whatsapp_groups add constraint broken check (false) not valid');
    try {
      const { status, body } = await update(id, { name: 'Saved', whatsapp_group_url: OWN });
      expect(status).toBe(200);
      expect(body).toMatchObject({ event: { name: 'Saved' }, warning: expect.stringContaining('WhatsApp group link wasn\'t') });
    } finally {
      await db.exec('alter table event_whatsapp_groups drop constraint broken');
    }
  });

  it('refuses to open the editor with a blank box when the link can\'t be read', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    rows.event_whatsapp_groups = 'fails';
    expect((await handleGetEvent(id, env)).status).toBe(500);
  });

  it('goes when the event is deleted', async () => {
    await newEvent({ whatsapp_group_url: OWN });
    await db.exec('delete from events');
    expect((await db.query('select * from event_whatsapp_groups')).rows).toEqual([]);
  });

  it('never holds up a booking: a failed read gives the BGC group', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    rows.event_whatsapp_groups = 'fails';
    expect(await group(id)).toEqual({ url: BGC, for_event: false });
  });
});

describe('confirmation email', () => {
  const send = async (eventId: string, payload: Partial<EventEmailPayload>) => {
    const { rows: [reg] } = await db.query<{ id: string }>(`insert into registrations (event_id, name) values ($1, 'Asha') returning id`, [eventId]);
    let html = '';
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      html = JSON.parse(init.body as string).html;
      return new Response(JSON.stringify({ id: 're_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const result = await sendEventRegistrationEmailTracked(client(), reg.id, {
      to: 'asha@example.com', name: 'Asha', seats: 1, total_amount: 300, discount_applied: null, custom_questions: [],
      event: { ...EVENT, end_date: null, is_all_day: false, price_includes: null },
      upi: { id: 'bgc@upi', payee_name: 'BGC' }, payment_url: '', ...payload,
    }, env);
    expect(result.ok).toBe(true);
    return html;
  };
  const RECEIPT = { payment_id: 'pay_1', method_label: 'UPI', amount_paid_paise: 30000 };

  it('links the event\'s own group once the booking is confirmed', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    for (const confirmed of [{ booking_confirmed: true }, { payment_receipt: RECEIPT }]) {
      const html = await send(id, confirmed);
      expect(html).toContain(`href="${OWN}"`);
      expect(html).not.toContain(BGC);
    }
  });

  it('links the BGC group when the event has none', async () => {
    expect(await send(await newEvent(), { booking_confirmed: true })).toContain(`href="${BGC}"`);
  });

  it('has no group link while payment is due', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    for (const pending of [{}, { booking_confirmed: false }, { payment_link: { url: 'https://rzp.io/x' } }]) {
      expect(await send(id, pending)).not.toContain('chat.whatsapp.com');
    }
  });
});

describe('payment page', () => {
  const order = async (eventId: string, paymentStatus: string) => {
    rows.payment_orders = { id: 'po_1', entity_type: 'registration', registration_id: 'reg_1', amount_paise: 30000, currency: 'INR', status: 'paid' };
    rows.registrations = { id: 'reg_1', event_id: eventId, name: 'Asha', seats: 1, total_amount: 300, payment_status: paymentStatus, events: { name: 'Her Move' } };
    rows.razorpay_payments = { needs_attention: false };
    const res = await handleGetPaymentOrder('po_1', new URL('https://x/api/payments/order/po_1'), env, ctx);
    return (await res.json() as any).order;
  };

  it('gives the group to a confirmed booking only', async () => {
    const id = await newEvent({ whatsapp_group_url: OWN });
    expect((await order(id, 'confirmed')).whatsapp_group).toEqual({ url: OWN, for_event: true });
    for (const status of ['pending', 'cancelled', 'expired']) {
      expect(JSON.stringify(await order(id, status))).not.toContain('HerMove123');
    }
  });
});
