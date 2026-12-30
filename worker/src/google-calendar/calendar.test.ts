import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../index';
import { supabaseOver } from '../instagram/test-db';
import { openOnlineEventsDb } from './test-db';

// Bookings → database triggers → sync → Google. The database is real; Google is
// a small stand-in that emails people the way the real one did in the invite
// test of 2026-12-26 (only the people a change affects).

let db: PGlite;
vi.mock('../supabase', () => ({ getSupabase: () => supabaseOver(db) }));

import { handleEventInvite, handleEventInviteSync } from './admin';
import { handleUpdateEvent } from '../admin/events';
import { saveConnection } from './connection';
import { handleCalendarCallback, handleCalendarConnect } from './oauth';
import { mayChangeBookings, syncWaitingEvents } from './sync';
import { sendDueReminders } from '../online-reminders';

const env = {
  GOOGLE_CALENDAR_CLIENT_ID: 'client', GOOGLE_CALENDAR_CLIENT_SECRET: 'secret', GOOGLE_CALENDAR_TOKEN_KEY: 'k'.repeat(40),
  RESEND_API_KEY: 're_test', ADMIN_EMAILS: 'admin@example.com',
} as unknown as Env;
const HOUR = 3_600_000;
const LINK = 'https://discord.gg/secret-room';

// --- Fake Google and Resend ---------------------------------------------------
interface FakeEvent { id: string; status: string; etag: string; attendees: any[]; [k: string]: any }
let calendar: Map<string, FakeEvent>;
let notified: string[];
let emails: Array<{ to: string[]; subject: string; html?: string; text?: string }>;
let tokenReply: () => Response;
/** Runs before Google answers; return a response to answer with that instead. */
let intercept: (method: string, body: any) => Response | void | Promise<void>;
let signedInAs: { email: string; scope: string };
let writes: number;

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });
const error = (status: number, reason: string) => json({ error: { code: status, errors: [{ reason }], message: 'secret@example.com' } }, status);
const etag = () => `"${Math.random()}"`;
const idToken = (email: string) => `x.${btoa(JSON.stringify({ email, email_verified: true }))}.x`;

async function fakeFetch(input: any, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  const method = init.method ?? 'GET';
  if (url.hostname === 'api.resend.com') { emails.push(JSON.parse(init.body as string)); return json({ id: 'e' }); }
  if (url.pathname === '/token') {
    return String(init.body).includes('authorization_code')
      ? json({ access_token: 'at', refresh_token: 'rt', id_token: idToken(signedInAs.email), scope: signedInAs.scope })
      : tokenReply();
  }
  if (url.pathname === '/revoke') return json({});

  const body = init.body ? JSON.parse(init.body as string) : null;
  const early = await intercept(method, body);
  if (early) return early;
  if ((body?.attendees ?? []).some((a: any) => a.email.startsWith('bad'))) return error(400, 'invalid');
  const id = url.pathname.split('/events/')[1];
  if (method === 'POST') {
    if (calendar.has(body.id)) return error(409, 'duplicate');
    writes++;
    const event = { ...body, status: 'confirmed', etag: etag(), attendees: body.attendees ?? [] };
    calendar.set(body.id, event);
    event.attendees.forEach((a: any) => notified.push(`invite ${a.email}`));
    return json(event);
  }
  const event = calendar.get(id);
  if (!event) return error(404, 'notFound');
  if (method === 'GET') return json(event);
  if (method === 'DELETE') {
    event.status = 'cancelled';
    event.attendees.forEach((a) => notified.push(`cancel ${a.email}`));
    return json(null, 204);
  }
  const match = (init.headers as Record<string, string>)['If-Match'];
  if (match && match !== event.etag) return error(412, 'conditionNotMet');
  writes++;
  const silent = url.searchParams.get('sendUpdates') !== 'all';
  const before = new Set(event.status === 'cancelled' ? [] : event.attendees.map((a) => a.email));
  const after = new Set((body.attendees ?? event.attendees).map((a: any) => a.email));
  const { attendees: _guests, status: _status, ...content } = body;
  for (const email of silent ? [] : new Set([...before, ...after])) {
    if (!before.has(email)) notified.push(`invite ${email}`);
    else if (!after.has(email)) notified.push(`cancel ${email}`);
    else if (Object.keys(content).length) notified.push(`update ${email}`);
  }
  Object.assign(event, body, { etag: etag() });
  return json(event);
}

// --- Helpers -------------------------------------------------------------------
const q = async (sql: string, p: unknown[] = []): Promise<any[]> => (await db.query(sql, p)).rows as any[];
const sync = () => syncWaitingEvents(env);
async function newEvent(fields: Record<string, unknown> = {}): Promise<string> {
  const date = new Date(Date.now() + 72 * HOUR);
  const row = { name: 'Online Clocktower', date, ends_at: new Date(date.getTime() + 4 * HOUR), venue_name: 'Discord', is_online: true, ...fields };
  const keys = Object.keys(row);
  const [event] = await q(`insert into events (${keys}) values (${keys.map((_, i) => `$${i + 1}`)}) returning id`, Object.values(row));
  await q('update event_online_details set join_url = $2 where event_id = $1', [event.id, LINK]);
  return event.id;
}
const book = async (eventId: string, email: string | null, status = 'confirmed', seats = 1): Promise<string> =>
  (await q('insert into registrations (event_id, name, email, payment_status, seats) values ($1, $2, $3, $4, $5) returning id', [eventId, 'Asha', email, status, seats]))[0].id;
const details = async (id: string) => (await q('select * from event_online_details where event_id = $1', [id]))[0];
const onGoogle = (id: string) => calendar.get(id.replace(/-/g, ''));
const guestsOf = (id: string) => onGoogle(id)!.attendees.map((a) => a.email).sort();
const take = () => notified.splice(0).sort();

beforeAll(async () => { db = await openOnlineEventsDb(); }, 60_000);
beforeEach(async () => {
  await db.exec(`truncate registrations, event_calendar_guests, event_online_details; delete from events; delete from event_online_details;
    update google_calendar_connection set status = 'not_connected', token_ciphertext = null, token_iv = null, last_error = null`);
  calendar = new Map(); notified = []; emails = []; writes = 0;
  intercept = () => {};
  tokenReply = () => json({ access_token: 'at' });
  signedInAs = { email: 'hello@boardgamecompany.in', scope: 'openid https://www.googleapis.com/auth/calendar.events.owned' };
  vi.stubGlobal('fetch', fakeFetch);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await saveConnection(supabaseOver(db), env, 'refresh-token', 'admin@example.com');
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('guest list', () => {
  it('creates the event without emailing anyone, then invites only the person who books', async () => {
    const id = await newEvent();
    await sync();
    expect(onGoogle(id)).toMatchObject({
      summary: 'Online Clocktower', location: 'Online · Discord',
      guestsCanSeeOtherGuests: false, guestsCanInviteOthers: false, guestsCanModify: false,
    });
    expect(onGoogle(id)!.description).toContain(LINK);
    expect(take()).toEqual([]);

    await book(id, 'Asha@Example.com ');
    await sync();
    expect(take()).toEqual(['invite asha@example.com']);
    await book(id, 'ravi@example.com');
    await sync();
    expect(take()).toEqual(['invite ravi@example.com']);
  });

  it('waits for a pending booking to be confirmed', async () => {
    const id = await newEvent();
    const booking = await book(id, 'asha@example.com', 'pending');
    await sync();
    expect(take()).toEqual([]);
    await q(`update registrations set payment_status = 'confirmed' where id = $1`, [booking]);
    await sync();
    expect(take()).toEqual(['invite asha@example.com']);
  });

  it('removes a cancelled guest and explains that the event is still on', async () => {
    const id = await newEvent();
    const booking = await book(id, 'asha@example.com');
    await book(id, 'ravi@example.com');
    await sync(); take();
    await q(`update registrations set payment_status = 'cancelled', credited_amount_inr = 350 where id = $1`, [booking]);
    await sync();
    expect(take()).toEqual(['cancel asha@example.com']);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toEqual(['asha@example.com']);
    expect(emails[0].html).toContain('₹350');
    expect(emails[0].html).not.toContain(LINK);
  });

  it('swaps the guest when an email is corrected, without a cancellation email', async () => {
    const id = await newEvent();
    const booking = await book(id, 'ahsa@example.com');
    await sync(); take();
    await q(`update registrations set email = 'asha@example.com' where id = $1`, [booking]);
    await sync();
    expect(take()).toEqual(['cancel ahsa@example.com', 'invite asha@example.com']);
    expect(emails).toEqual([]);
  });

  it('keeps one invite for two bookings under one address until both are cancelled', async () => {
    const id = await newEvent();
    const [a, b] = [await book(id, 'asha@example.com'), await book(id, 'ASHA@example.com')];
    await sync();
    expect(take()).toEqual(['invite asha@example.com']);
    await q(`update registrations set payment_status = 'cancelled' where id = $1`, [a]);
    await sync();
    expect(take()).toEqual([]);
    await q(`update registrations set payment_status = 'cancelled' where id = $1`, [b]);
    await sync();
    expect(take()).toEqual(['cancel asha@example.com']);
  });

  it('keeps hosts added by hand, and everyone\'s replies', async () => {
    const id = await newEvent();
    const booking = await book(id, 'asha@example.com');
    await sync();
    onGoogle(id)!.attendees[0].responseStatus = 'accepted';
    onGoogle(id)!.attendees.push({ email: 'host@example.com', responseStatus: 'accepted' });
    await book(id, 'ravi@example.com');
    await sync();
    expect(guestsOf(id)).toEqual(['asha@example.com', 'host@example.com', 'ravi@example.com']);
    expect(onGoogle(id)!.attendees.find((a) => a.email === 'asha@example.com').responseStatus).toBe('accepted');
    await q(`update registrations set payment_status = 'cancelled' where id = $1`, [booking]);
    await sync();
    expect(guestsOf(id)).toEqual(['host@example.com', 'ravi@example.com']);
  });

  it('does not re-invite someone taken off by hand', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    await sync(); take();
    onGoogle(id)!.attendees = [];
    await book(id, 'ravi@example.com');
    await sync();
    expect(take()).toEqual(['invite ravi@example.com']);
  });
});

describe('details', () => {
  it('tells everyone once when the link changes, and nobody when nothing did', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    await sync(); take();
    await q(`update event_online_details set join_url = 'https://meet.example/new' where event_id = $1`, [id]);
    await sync();
    expect(take()).toEqual(['update asha@example.com']);
    // Price and seats aren't in the invite.
    await q('update events set price = 900, capacity = 40 where id = $1', [id]);
    expect((await details(id)).needs_sync).toBe(false);
    const before = writes;
    await handleEventInviteSync(id, env);
    expect(take()).toEqual([]);
    expect(writes).toBe(before);
  });

  it('writes India time into the invite, and says so when the link is still to come', async () => {
    const id = await newEvent({ date: '2031-01-15T14:30:00Z', ends_at: '2031-01-15T18:29:59Z' });
    await q('update event_online_details set join_url = null where event_id = $1', [id]);
    await sync();
    const event = onGoogle(id)!;
    expect(event.description).toContain('Wed, 15 Jan 2031 · 8:00 PM IST');
    expect(event.description).toContain('It will be added here before the event');
    expect(event.start).toEqual({ dateTime: '2031-01-15T14:30:00.000Z', timeZone: 'Asia/Kolkata' });
    expect(event.end.dateTime).toBe('2031-01-15T17:30:00.000Z');
  });

  it('spells out links from the event description', async () => {
    const id = await newEvent();
    await q('update events set description = $2 where id = $1', [id, 'Read the [house rules](https://example.com/rules).']);
    await sync();
    expect(onGoogle(id)!.description).toContain('ABOUT THIS EVENT\nRead the house rules (https://example.com/rules).');
  });

  it('uses whole days in India time for an all-day event', async () => {
    const id = await newEvent({ date: '2031-01-14T18:30:00Z', end_date: '2031-01-15T18:30:00Z', ends_at: '2031-01-16T18:29:59Z', is_all_day: true });
    await sync();
    expect(onGoogle(id)!.start).toEqual({ date: '2031-01-15' });
    expect(onGoogle(id)!.end).toEqual({ date: '2031-01-17' });
  });
});

describe('saving without emailing', () => {
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  const save = (id: string, body: object) =>
    handleUpdateEvent(id, new Request('https://x', { method: 'PATCH', body: JSON.stringify(body) }), env, ctx, 'admin@example.com');
  const quietly = (id: string, body: object) => save(id, { ...body, notify_guests: false });
  const invited = async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    await sync(); take();
    return id;
  };

  it('updates the calendar and keeps replies, but emails nobody', async () => {
    const id = await invited();
    onGoogle(id)!.attendees[0].responseStatus = 'accepted';
    const res = await quietly(id, {
      is_online: true, name: 'New name', description: ' Bring snacks ', date: '2031-01-15T14:30:00.000Z', end_date: '', venue_name: ' Zoom ',
      join_url: 'zoom.us/j/1', join_instructions: ' Mute ',
    });
    expect(res.status).toBe(200);
    await q(`update events set ends_at = '2031-01-15T18:29:59Z' where id = $1`, [id]);
    await sync();
    expect(take()).toEqual([]);
    expect(onGoogle(id)).toMatchObject({ summary: 'New name', location: 'Online · Zoom', attendees: [{ email: 'asha@example.com', responseStatus: 'accepted' }] });
    expect(onGoogle(id)!.description).toContain('https://zoom.us/j/1');
    expect(await details(id)).toMatchObject({ needs_sync: false, quiet_hash: null, last_error: null });
  });

  it('still emails people who join or leave at the same time', async () => {
    const id = await invited();
    const leaving = await book(id, 'ravi@example.com');
    await sync(); take();
    await quietly(id, { name: 'New name' });
    await book(id, 'new@example.com');
    await q(`update registrations set payment_status = 'cancelled' where id = $1`, [leaving]);
    await sync();
    expect(take()).toEqual(['cancel ravi@example.com', 'invite new@example.com']);
    expect(onGoogle(id)!.summary).toBe('New name');
  });

  it('emails about a later change, even one that lands before the quiet one is synced', async () => {
    const id = await invited();
    await quietly(id, { name: 'Quiet' });
    await save(id, { name: 'Loud' });
    await sync();
    expect(take()).toEqual(['update asha@example.com']);
    await quietly(id, { name: 'Quiet' });
    await sync();
    await save(id, { name: 'Loud' });
    await sync();
    await save(id, { name: 'Quiet' });
    await sync();
    expect(take()).toEqual(['update asha@example.com', 'update asha@example.com']);
  });

  it('allows several quiet saves in a row, and price changes in between', async () => {
    const id = await invited();
    await quietly(id, { name: 'One' });
    await save(id, { price: 500 });
    expect((await quietly(id, { name: 'Two' })).status).toBe(200);
    await sync();
    expect(take()).toEqual([]);
    expect(onGoogle(id)!.summary).toBe('Two');
  });

  it('refuses, saving nothing, while an emailed change is still waiting', async () => {
    const id = await invited();
    await save(id, { join_url: 'https://meet.example/new' });
    expect(await (await handleEventInvite(id, env)).json()).toMatchObject({ can_save_quietly: false });
    expect((await quietly(id, { name: 'Quiet' })).status).toBe(409);
    expect((await q('select name from events where id = $1', [id]))[0].name).toBe('Online Clocktower');
    await sync();
    expect(take()).toEqual(['update asha@example.com']);
    expect(await (await handleEventInvite(id, env)).json()).toMatchObject({ can_save_quietly: true });
  });

  it('stays quiet when Google fails first', async () => {
    const id = await invited();
    await quietly(id, { name: 'Quiet' });
    intercept = (method) => (method === 'PATCH' ? error(503, 'backendError') : undefined);
    await sync();
    expect((await details(id)).needs_sync).toBe(true);
    intercept = () => {};
    await sync();
    expect(take()).toEqual([]);
    expect(onGoogle(id)!.summary).toBe('Quiet');
  });
});

describe('events that need no invite', () => {
  it('ignores in-person events completely', async () => {
    const [event] = await q(`insert into events (name, date, ends_at) values ('Mind Games', now() + interval '1 day', now() + interval '2 days') returning id`);
    await book(event.id, 'asha@example.com');
    await sync();
    expect(await details(event.id)).toBeUndefined();
    expect(calendar.size).toBe(0);
  });

  it('leaves partner-run and finished events alone', async () => {
    const partner = await newEvent({ externally_managed: true });
    const past = await newEvent({ date: new Date(Date.now() - 48 * HOUR), ends_at: new Date(Date.now() - 24 * HOUR) });
    await book(past, 'asha@example.com');
    await sync();
    expect(calendar.size).toBe(0);
    expect((await details(partner)).needs_sync).toBe(false);
    expect((await details(past)).needs_sync).toBe(false);
  });

  it('deletes the calendar event with a deleted draft', async () => {
    const id = await newEvent();
    await sync();
    await q('delete from events where id = $1', [id]);
    await sync();
    expect(onGoogle(id)!.status).toBe('cancelled');
    expect(await details(id)).toBeUndefined();
  });

  it('brings back a calendar event deleted by hand', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    await sync(); take();
    onGoogle(id)!.status = 'cancelled';
    onGoogle(id)!.attendees = [];
    await book(id, 'ravi@example.com');
    await sync();
    expect(onGoogle(id)!.status).toBe('confirmed');
    expect(take()).toEqual(['invite asha@example.com', 'invite ravi@example.com']);
  });

  it('invites everyone already booked when an event moves online', async () => {
    const id = await newEvent({ is_online: false });
    await book(id, 'asha@example.com');
    await sync();
    expect(calendar.size).toBe(0);
    await q('update events set is_online = true where id = $1', [id]);
    await sync();
    expect(take()).toEqual(['invite asha@example.com']);
  });
});

describe('when things go wrong', () => {
  it('invites both people when a second booking lands during the first sync', async () => {
    const id = await newEvent();
    await sync();
    await book(id, 'asha@example.com');
    let once = true;
    intercept = async (method) => {
      if (method !== 'PATCH' || !once) return;
      once = false;
      await book(id, 'ravi@example.com');
      await sync(); // Its own request: must leave this to the sync already running.
    };
    await sync();
    expect(guestsOf(id)).toEqual(['asha@example.com', 'ravi@example.com']);
    expect(take()).toEqual(['invite asha@example.com', 'invite ravi@example.com']);
    expect((await details(id)).needs_sync).toBe(false);
  });

  it('lets only one sync work on an event, and frees it if that one dies', async () => {
    const id = await newEvent();
    const claim = async () => (await q('select online_event_claim_sync($1) as c', [id]))[0].c;
    expect(await claim()).toMatchObject({ token: expect.any(String) });
    expect(await claim()).toBeNull();
    await q(`update event_online_details set locked_until = now() - interval '1 second'`);
    expect(await claim()).toMatchObject({ token: expect.any(String) });
  });

  it('keeps a reply that arrives while the guest list is being changed', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    await sync(); take();
    await book(id, 'ravi@example.com');
    let once = true;
    intercept = (method) => {
      if (method !== 'PATCH' || !once) return;
      once = false;
      onGoogle(id)!.attendees[0] = { email: 'asha@example.com', responseStatus: 'accepted' };
      onGoogle(id)!.etag = etag();
    };
    await sync();
    expect(onGoogle(id)!.attendees).toEqual([{ email: 'asha@example.com', responseStatus: 'accepted' }, { email: 'ravi@example.com' }]);
    expect(take()).toEqual(['invite ravi@example.com']);
  });

  it('catches up after an outage without repeating anything', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    intercept = () => error(503, 'backendError');
    await sync();
    expect(await details(id)).toMatchObject({ needs_sync: true, last_error: expect.stringContaining('not responding'), locked_until: null });
    intercept = () => {};
    await sync(); await sync();
    expect(take()).toEqual(['invite asha@example.com']);
    expect(await details(id)).toMatchObject({ needs_sync: false, last_error: null });
  });

  it('recognises its own guest after a crash between Google and the database', async () => {
    const id = await newEvent();
    const booking = await book(id, 'asha@example.com');
    await sync(); take();
    await q('update event_calendar_guests set invited_at = null');
    await q(`update registrations set payment_status = 'cancelled' where id = $1`, [booking]);
    await sync();
    expect(take()).toEqual(['cancel asha@example.com']);
  });

  it('invites everyone else when Google refuses one address', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com'); await book(id, 'bad@nowhere.zz'); await book(id, 'ravi@example.com');
    await sync();
    expect(guestsOf(id)).toEqual(['asha@example.com', 'ravi@example.com']);
    expect((await details(id)).last_error).toBe('Google did not accept 1 email address.');
    const status: any = await (await handleEventInvite(id, env)).json();
    expect(status).toMatchObject({ people: 3, invited: 2, refused: [{ email: 'bad@nowhere.zz' }] });
    take();
    await book(id, 'meera@example.com');
    await sync();
    expect(take()).toEqual(['invite meera@example.com']);
  });

  it('stops and alerts once when Google drops the sign-in, then catches up', async () => {
    const id = await newEvent();
    await book(id, 'asha@example.com');
    tokenReply = () => json({ error: 'invalid_grant' }, 400);
    await sync(); await sync();
    expect((await q('select status from google_calendar_connection'))[0].status).toBe('needs_reconnect');
    expect(emails.map((e) => e.subject)).toEqual(['[BGC] Google Calendar needs reconnecting']);
    expect((await details(id)).needs_sync).toBe(true);
    tokenReply = () => json({ access_token: 'at' });
    await saveConnection(supabaseOver(db), env, 'new', 'admin@example.com');
    await sync();
    expect(take()).toEqual(['invite asha@example.com']);
  });

  it('does nothing at all until Google is set up', async () => {
    await newEvent();
    await syncWaitingEvents({ ...env, GOOGLE_CALENDAR_CLIENT_ID: undefined } as Env);
    expect(calendar.size).toBe(0);
  });
});

describe('connecting', () => {
  const start = async () => new URL(((await (await handleCalendarConnect(env, 'admin@example.com')).json()) as any).url);
  const finish = async (state: string | null, extra = 'code=abc') => {
    const res = await handleCalendarCallback(new Request(`https://api.example/cb?${extra}&state=${state}`), env, connected);
    return new URL(res.headers.get('Location')!).searchParams.get('google');
  };
  const connected = vi.fn();
  beforeEach(() => connected.mockClear());

  it('connects hello@ once per sign-in, and stores nothing readable', async () => {
    const url = await start();
    expect(url.searchParams.get('access_type')).toBe('offline');
    const state = url.searchParams.get('state');
    expect(await finish(state)).toBe('connected');
    expect(connected).toHaveBeenCalledOnce();
    const [row] = await q('select * from google_calendar_connection');
    expect(row).toMatchObject({ status: 'connected', account_email: 'hello@boardgamecompany.in' });
    expect(JSON.stringify(row)).not.toMatch(/"rt"|refresh-token/);
    expect(await finish(state)).toBe('expired');
  });

  it('turns away other accounts, missing permission, cancelling and made-up sign-ins', async () => {
    signedInAs.email = 'someone@gmail.com';
    expect(await finish((await start()).searchParams.get('state'))).toBe('wrong_account');
    signedInAs = { email: 'hello@boardgamecompany.in', scope: 'openid email' };
    expect(await finish((await start()).searchParams.get('state'))).toBe('missing_permission');
    expect(await finish((await start()).searchParams.get('state'), 'error=access_denied')).toBe('cancelled');
    expect(await finish('made-up')).toBe('expired');
    expect(connected).not.toHaveBeenCalled();
  });
});

describe('reminders', () => {
  const soon = (minutes: number) => ({ date: new Date(Date.now() + minutes * 60_000), ends_at: new Date(Date.now() + 10 * HOUR) });

  it('sends the link once to confirmed bookings, including late ones', async () => {
    const id = await newEvent(soon(110));
    await book(id, 'asha@example.com', 'confirmed', 3);
    await book(id, 'pending@example.com', 'pending');
    await book(id, null);
    expect(await sendDueReminders(env)).toBe(1);
    expect(emails[0]).toMatchObject({ to: ['asha@example.com'], subject: '[BGC] Your joining link for Online Clocktower' });
    expect(emails[0].html).toContain(LINK);
    expect(emails[0].html).toContain('share it with the other people');
    expect(await sendDueReminders(env)).toBe(0);
    await book(id, 'late@example.com');
    expect(await sendDueReminders(env)).toBe(1);
  });

  it('waits for the right time and for a link', async () => {
    const early = await newEvent(soon(180));
    await book(early, 'asha@example.com');
    const noLink = await newEvent(soon(60));
    await book(noLink, 'ravi@example.com');
    await q('update event_online_details set join_url = null where event_id = $1', [noLink]);
    expect(await sendDueReminders(env)).toBe(0);
    await q('update event_online_details set join_url = $2 where event_id = $1', [noLink, LINK]);
    expect(await sendDueReminders(env)).toBe(1);
  });

  it('tries again when the email could not be sent', async () => {
    const id = await newEvent(soon(60));
    await book(id, 'asha@example.com');
    expect(await sendDueReminders({ ...env, RESEND_API_KEY: '' } as Env)).toBe(0);
    expect(await sendDueReminders(env)).toBe(1);
  });
});

describe('privacy', () => {
  it('keeps the link and guests out of reach of the public key and Ask AI', async () => {
    for (const table of ['event_online_details', 'event_calendar_guests', 'google_calendar_connection']) {
      const [row] = await q(`select has_table_privilege('anon', 'public.${table}', 'select') as can, relrowsecurity as rls from pg_class where relname = '${table}'`);
      expect(row).toEqual({ can: false, rls: true });
    }
    const columns = (await q(`select column_name from information_schema.columns where table_schema = 'analytics' and table_name = 'events' order by ordinal_position`)).map((c) => c.column_name);
    expect(columns.at(-1)).toBe('is_online');
    expect(columns.join()).not.toMatch(/join|link|instruction/);
    const fns = await q(`select has_function_privilege('anon', p.oid, 'execute') as can from pg_proc p where proname like 'online_%'`);
    expect(fns).toHaveLength(6);
    expect(fns.some((f) => f.can)).toBe(false);
  });

  it('caps online events at the 200 guests Google allows', async () => {
    await expect(newEvent({ capacity: 201 })).rejects.toThrow(/events_online_capacity/);
  });
});

it('syncs after requests that can change a booking, and no others', () => {
  for (const [method, path] of [['POST', '/api/register'], ['POST', '/mcp'], ['POST', '/api/webhooks/razorpay'], ['POST', '/api/payments/verify'],
    ['GET', '/api/payments/callback'], ['PATCH', '/api/admin/registrations/1'], ['POST', '/api/admin/registrations/manual'],
    ['POST', '/api/admin/cancel-registration'], ['PATCH', '/api/admin/events/1'], ['DELETE', '/api/admin/events/1'], ['POST', '/api/admin/payments/1/force-confirm']]) {
    expect(mayChangeBookings(method, path), `${method} ${path}`).toBe(true);
  }
  for (const [method, path] of [['GET', '/api/admin/events'], ['POST', '/api/lookup-phone'], ['POST', '/api/webhooks/instagram'], ['GET', '/api/payments/config']]) {
    expect(mayChangeBookings(method, path), `${method} ${path}`).toBe(false);
  }
});
