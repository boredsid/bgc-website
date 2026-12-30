import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOnlineEventsDb } from '../google-calendar/test-db';
import { supabaseOver } from '../instagram/test-db';
import type { Env } from '../index';

let db: PGlite;
vi.mock('../supabase', () => ({ getSupabase: () => supabaseOver(db) }));

import { renderEventRegistrationEmail, renderWaitlistEmail } from '../email-templates';
import { emailEvent, eventPlace } from '../event-place';
import { loadUpcomingEvents } from '../public-events';
import { handleCreateEvent, handleGetEvent, handleUpdateEvent } from './events';
import { loadOnlineEventNeeds } from './online-needs';

const env = {} as Env;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const LINK = 'https://discord.gg/secret';
const BASE = { name: 'Online Clocktower', date: '2031-01-15T14:30:00Z', is_online: true, venue_name: ' Discord ', venue_area: 'Indiranagar', capacity: 20, price: 300, is_published: true };
const req = (body: object) => new Request('https://x', { method: 'POST', body: JSON.stringify(body) });
const create = async (extra: object = {}) => {
  const res = await handleCreateEvent(req({ ...BASE, ...extra }), env, ctx);
  return { status: res.status, body: (await res.json()) as any };
};
const update = async (id: string, body: object) => {
  const res = await handleUpdateEvent(id, req(body), env, ctx, 'admin@example.com');
  return { status: res.status, body: (await res.json()) as any };
};
const saved = async (id: string) => (await db.query<any>('select join_url, instructions from event_online_details where event_id = $1', [id])).rows[0];

beforeAll(async () => { db = await openOnlineEventsDb(); await db.exec('create table event_guest_admins (event_id uuid, email text)'); }, 60_000);
beforeEach(async () => { await db.exec('truncate registrations, event_calendar_guests, event_online_details; delete from events'); });

describe('saving an online event', () => {
  it('keeps the joining link out of the event anyone can read', async () => {
    const { status, body } = await create({ join_url: 'discord.gg/secret', join_instructions: ' Mute on entry ' });
    expect(status).toBe(201);
    expect(body.event).toMatchObject({ is_online: true, venue_name: 'Discord', venue_area: null });
    expect(await saved(body.event.id)).toEqual({ join_url: LINK, instructions: 'Mute on entry' });
    expect(JSON.stringify((await db.query('select * from events')).rows)).not.toContain('secret');
    await db.exec('update events set ends_at = date');
    const upcoming = await loadUpcomingEvents(supabaseOver(db));
    expect(upcoming).toMatchObject({ ok: true, data: [{ is_online: true, venue: 'Online · Discord' }] });
    expect(JSON.stringify(upcoming)).not.toContain('secret');
  });

  it('shows the link to full admins only', async () => {
    const { body } = await create({ join_url: LINK });
    expect(JSON.stringify(await (await handleGetEvent(body.event.id, env, false)).json())).not.toContain('secret');
  });

  it('changes, keeps and clears the link', async () => {
    const id = (await create({ join_url: LINK })).body.event.id;
    await update(id, { name: 'New name' });
    expect((await saved(id)).join_url).toBe(LINK);
    await update(id, { join_url: 'https://meet.google.com/abc' });
    expect((await saved(id)).join_url).toBe('https://meet.google.com/abc');
    await update(id, { join_url: '' });
    expect((await saved(id)).join_url).toBeNull();
  });

  it.each(['http://discord.gg/x', 'javascript:alert(1)', 'https://a b.com', 'see WhatsApp', 'discord'])('refuses "%s" as a link', async (join_url) => {
    expect((await create({ join_url })).status).toBe(400);
  });

  it('refuses more seats than Google allows, but only online', async () => {
    expect((await create({ capacity: 201 })).body.error).toContain('up to 200 seats');
    expect((await create({ capacity: 201, is_online: false })).status).toBe(201);
  });

  it('will not move an online event in person once people are booked', async () => {
    const id = (await create()).body.event.id;
    expect((await update(id, { is_online: false })).status).toBe(200);
    await update(id, { is_online: true });
    await db.query(`insert into registrations (event_id, name, email) values ($1, 'Asha', 'a@example.com')`, [id]);
    const blocked = await update(id, { is_online: false });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('1 booking is confirmed');
    expect((await update(id, { is_online: true, name: 'Still fine' })).status).toBe(200);
  });
});

describe('how an online event reads', () => {
  it('names the platform instead of a place', () => {
    expect(eventPlace({ is_online: true, venue_name: 'Discord' })).toBe('Online · Discord');
    expect(eventPlace({ is_online: true, venue_name: null })).toBe('Online');
    expect(eventPlace({ venue_name: 'Zolives', venue_area: 'Indiranagar' })).toBe('Zolives, Indiranagar');
    expect(eventPlace({ venue_name: 'Zolives', venue_area: null })).toBe('Zolives');
  });

  const email = (event: object, extra: object = {}) => renderEventRegistrationEmail({
    to: 'a@example.com', name: 'Asha', event: emailEvent({ ...BASE, venue_name: 'Discord', venue_area: null, ...event }), seats: 1, total_amount: 0,
    discount_applied: null, custom_questions: [], upi: { id: 'x', payee_name: 'BGC' }, payment_url: '', ...extra,
  }).html!;

  it('says when the invite comes, for confirmed and pending bookings', () => {
    expect(email({}, { booking_confirmed: true })).toContain('Look for a calendar invite from hello@boardgamecompany.in');
    expect(email({}, { booking_confirmed: true })).toContain('8:00 PM IST');
    expect(email({}, { booking_confirmed: false })).toContain('once your payment is confirmed');
    expect(email({}, { payment_receipt: { payment_id: 'p', method_label: 'UPI', amount_paid_paise: 100 } })).toContain('Look for a calendar invite');
    expect(email({ is_online: false }, { booking_confirmed: true })).not.toMatch(/calendar invite|IST/);
    expect(renderWaitlistEmail({ to: 'a', name: 'A', seats: 1, event: emailEvent({ ...BASE, venue_name: 'Discord' }) }).html).toContain('Online · Discord');
  });
});

describe('Home → Needs you', () => {
  const card = (id: string, date: string, confirmed: number): any => ({
    event: { id, name: 'Online Clocktower', date, is_online: true, externally_managed: false }, totals: { pending: 0, confirmed, cancelled: 0 },
  });
  const connected = (on: boolean) => db.query(`update google_calendar_connection set status = $1, account_email = 'h', token_ciphertext = 'c', token_iv = 'i'`, [on ? 'connected' : 'needs_reconnect']);
  const NOW = Date.parse('2031-01-14T12:00:00Z');

  it('flags a missing link only when people are booked and it is close', async () => {
    await connected(true);
    const id = (await create()).body.event.id;
    expect(await loadOnlineEventNeeds(supabaseOver(db), [card(id, BASE.date, 0)], NOW)).toBeNull();
    expect(await loadOnlineEventNeeds(supabaseOver(db), [card(id, BASE.date, 3)], NOW - 72 * 3_600_000)).toBeNull();
    expect(await loadOnlineEventNeeds(supabaseOver(db), [card(id, BASE.date, 3)], NOW)).toMatchObject({ calendar_disconnected: false, events: [{ problem: 'no_link', seats: 3 }] });
    await update(id, { join_url: LINK });
    expect(await loadOnlineEventNeeds(supabaseOver(db), [card(id, BASE.date, 3)], NOW)).toBeNull();
  });

  it('flags failing invites and a lost connection, and is silent with no online events', async () => {
    const id = (await create({ join_url: LINK })).body.event.id;
    await db.query(`update event_online_details set last_error = 'Google did not accept 1 email address.' where event_id = $1`, [id]);
    await connected(true);
    expect((await loadOnlineEventNeeds(supabaseOver(db), [card(id, BASE.date, 1)], NOW))!.events[0].problem).toBe('invites_failing');
    await connected(false);
    expect(await loadOnlineEventNeeds(supabaseOver(db), [card(id, BASE.date, 1)], NOW)).toMatchObject({ calendar_disconnected: true, events: [] });
    expect(await loadOnlineEventNeeds(supabaseOver(db), [], NOW)).toBeNull();
  });
});
