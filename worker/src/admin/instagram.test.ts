import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../index';
import { openTestDb, supabaseOver } from '../instagram/test-db';

let db: PGlite;
vi.mock('../supabase', () => ({ getSupabase: () => supabaseOver(db) }));
vi.mock('../email', () => ({ sendInstagramAlertEmail: vi.fn(async () => true) }));
const loadUpcomingEvents = vi.hoisted(() => vi.fn());
vi.mock('../public-events', () => ({ loadUpcomingEvents }));
const decideReply = vi.hoisted(() => vi.fn());
vi.mock('../instagram/reply', () => ({ decideReply }));
vi.mock('../instagram/knowledge', async (original) => ({ ...(await original<object>()), loadKnowledge: async () => ({}) }));

import { handleGuestRequest } from '../guest';
import { saveConnection } from '../instagram/connection';
import { rpc } from '../instagram/settings';
import { handleInstagramAdmin, INSTAGRAM_ROUTES } from './instagram';
import { listWaitingChats, summariseWaitingChats } from './instagram-inbox';

const ME = 'me@example.com';
const TOKEN = 'IGtoken-very-secret';
const env = { INSTAGRAM_TOKEN_KEY: 'k'.repeat(40), INSTAGRAM_ACCOUNT_ID: '99', ANTHROPIC_API_KEY: 'sk-test' } as unknown as Env;
const NO_ID = '00000000-0000-4000-8000-000000000000';

let sent: Array<{ to: string; text: string }>;
let instagram: (n: number) => Response | Promise<Response>;
const ok = (n: number) => Response.json({ recipient_id: 'x', message_id: `out${n}` });

async function call(method: string, path: string, body?: unknown, as = ME) {
  const url = new URL(`https://api.test/api/admin/instagram/${path}`);
  const res = await handleInstagramAdmin(url, new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, as);
  const raw = await res!.text();
  expect(raw).not.toContain(TOKEN);
  expect(raw).not.toMatch(/ig_user_id|token_ciphertext|token_iv/);
  return { status: res!.status, ...(JSON.parse(raw) as any) };
}
const sb = () => supabaseOver(db);
const q = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as any[];
let n = 0;
/** A DM from `who`, `hoursAgo` hours back. */
const dm = async (who: string, text: string, hoursAgo = 0) => rpc<{ thread_id: string; message_id: string }>(sb(), 'instagram_record_customer_message', {
  p_ig_user_id: who, p_mid: `in${++n}`, p_kind: 'text', p_text: text, p_sent_at: new Date(Date.now() - hoursAgo * 36e5).toISOString(),
});
const named = (id: string, name: string) => db.query('update instagram_threads set username=$2 where id=$1', [id, name]);
async function waiting(who: string, text = 'I want a refund', hoursAgo = 0) {
  const m = await dm(who, text, hoursAgo);
  await rpc(sb(), 'instagram_hand_off', { p_message_id: m.message_id, p_reason_code: 'refund_or_complaint', p_reason: 'Wants money back.' });
  return m.thread_id;
}
async function draft(who: string, text = 'It is on Sunday.') {
  await db.exec(`update instagram_bot_settings set mode='draft'`);
  const m = await dm(who, 'when is it?');
  const claim = await rpc<{ reply_id: string }>(sb(), 'instagram_claim_turn', { p_message_id: m.message_id });
  await rpc(sb(), 'instagram_begin_send', { p_reply_id: claim.reply_id, p_text: text });
  return { ...m, reply_id: claim.reply_id };
}
const thread = async (id: string) => (await call('GET', `threads/${id}`)).thread;
const names = async (view: string) => (await call('GET', `threads?view=${view}`)).threads.map((t: any) => t.username);

beforeAll(async () => { db = await openTestDb(); }, 60_000);
beforeEach(async () => {
  await db.exec(`truncate instagram_threads, instagram_messages, instagram_usage_daily cascade;
    update instagram_bot_settings set mode='live', human_pause_hours=24, daily_budget_usd=0.5;`);
  sent = []; instagram = ok;
  vi.stubGlobal('fetch', async (_url: any, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ to: body.recipient.id, text: body.message.text });
    return instagram(sent.length + n * 100);
  });
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  await saveConnection(sb(), env, { id: '99', username: 'bgc', connectedBy: ME }, { token: TOKEN, expiresAt: new Date(Date.now() + 9e9) });
  decideReply.mockReset(); loadUpcomingEvents.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('who may use it', () => {
  it('turns guest admins away from every route', async () => {
    for (const [method, path] of INSTAGRAM_ROUTES) {
      const url = new URL(`https://api.test/api/admin/instagram/${path.replace(/\(.+\)/, NO_ID)}`);
      const res = await handleGuestRequest(url, new Request(url, { method }), env, {} as any, { email: 'guest@example.com', eventIds: ['e1'] });
      expect([method, path, res.status]).toEqual([method, path, 403]);
    }
  });

  it('answers unknown addresses, wrong methods and broken IDs without touching anything', async () => {
    expect((await call('GET', 'nope')).status).toBe(404);
    expect((await call('POST', 'overview')).status).toBe(405);
    expect((await call('GET', 'threads/1;drop')).status).toBe(404);
    expect((await call('GET', `threads/${NO_ID}`)).status).toBe(404);
    expect(await handleInstagramAdmin(new URL('https://x/api/admin/events'), new Request('https://x'), env, ME)).toBeNull();
  });
});

describe('inbox', () => {
  it('sorts chats into needs you, drafts and handled, longest wait first', async () => {
    await named(await waiting('u1'), 'first');
    await named(await waiting('u2'), 'second');
    await named((await draft('u3')).thread_id, 'drafty');
    await named((await dm('u4', 'thanks')).thread_id, 'quiet');
    expect(await names('needs')).toEqual(['first', 'second']);
    expect(await names('drafts')).toEqual(['drafty']);
    expect(await names('handled')).toEqual(['quiet']);
    const overview = await call('GET', 'overview');
    expect(overview.counts).toEqual({ needs: 2, drafts: 1 });
    expect(overview).toMatchObject({ mode: 'draft', claude_ready: true, connection: { status: 'connected', username: 'bgc' }, today: { messages_in: 4, hand_offs: 2 } });
    const [card] = (await call('GET', 'threads?view=needs')).threads;
    expect(card).toMatchObject({ reason: 'Wants money back.', can_reply: true, wrote_again: false, draft: null });
    expect(card.messages).toMatchObject([{ from: 'customer', text: 'I want a refund' }]);
  });

  it('brings back a chat a teammate has when the person writes again', async () => {
    const id = await waiting('u1');
    await rpc(sb(), 'instagram_record_echo', { p_ig_user_id: 'u1', p_mid: 'h1', p_kind: 'text', p_text: 'on it', p_sent_at: new Date().toISOString() });
    expect((await call('GET', 'threads?view=needs')).threads).toEqual([]);
    await dm('u1', 'any news?', -0.01);
    const [card] = (await call('GET', 'threads?view=needs')).threads;
    expect(card).toMatchObject({ id, status: 'human', wrote_again: true });
    // Home shows it too.
    expect(await listWaitingChats(sb())).toEqual([{ username: null, waiting_since: card.last_customer_at }]);
  });

  it('finds a chat by username, treating _ as a letter', async () => {
    await named((await dm('u1', 'a')).thread_id, 'board_fan');
    await named((await dm('u2', 'b')).thread_id, 'boardXfan');
    const find = async (text: string) => (await call('GET', `threads?q=${encodeURIComponent(text)}`)).threads.map((t: any) => t.username);
    expect(await find('@board_f')).toEqual(['board_fan']);
    expect(await find('%')).toEqual([]);
  });

  it('shows past messages in the order they were said', async () => {
    const { thread_id } = await dm('u1', 'new');
    await db.query(`insert into instagram_messages (thread_id, mid, direction, author, text, status, sent_at)
      values ($1, 'old', 'in', 'customer', 'old', 'ignored', now() - interval '1 day')`, [thread_id]);
    expect((await thread(thread_id)).messages.map((m: any) => m.text)).toEqual(['old', 'new']);
  });
});

describe('replying', () => {
  it('sends, records who sent it, and keeps the bot out for a while', async () => {
    const id = await waiting('u1');
    const res = await call('POST', `threads/${id}/reply`, { text: ' Sorry about that! ', seen: (await thread(id)).updated_at });
    expect(res.status).toBe(200);
    expect(sent).toEqual([{ to: 'u1', text: 'Sorry about that!' }]);
    expect(res.thread).toMatchObject({ status: 'human', wrote_again: false, reason: null });
    expect(res.thread.messages.at(-1)).toMatchObject({ from: 'teammate', sent_by: ME, status: 'sent' });
    expect(Date.parse(res.thread.paused_until)).toBeGreaterThan(Date.now() + 23 * 36e5);
  });

  it('lets only one of two admins through', async () => {
    const id = await waiting('u1');
    const { updated_at: seen } = await thread(id);
    const both = await Promise.all(['A', 'B'].map((text) => call('POST', `threads/${id}/reply`, { text, seen })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(sent).toHaveLength(1);
  });

  it('stops when they have written since the page was opened', async () => {
    const id = await waiting('u1');
    const { updated_at: seen } = await thread(id);
    await dm('u1', 'also, one more thing');
    expect(await call('POST', `threads/${id}/reply`, { text: 'Done', seen })).toMatchObject({ status: 409, code: 'chat_changed' });
    expect(await call('PATCH', `threads/${id}`, { action: 'mark_handled', seen })).toMatchObject({ status: 409 });
    expect(sent).toEqual([]);
  });

  it('refuses after 24 hours, when empty, when too long, and when disconnected', async () => {
    const old = await waiting('u1', 'hello?', 25);
    expect((await thread(old)).can_reply).toBe(false);
    expect((await call('POST', `threads/${old}/reply`, { text: 'hi', seen: (await thread(old)).updated_at })).error).toContain('over 24 hours');
    const id = await waiting('u2');
    const { updated_at: seen } = await thread(id);
    expect((await call('POST', `threads/${id}/reply`, { text: '  ', seen })).status).toBe(400);
    expect((await call('POST', `threads/${id}/reply`, { text: 'x'.repeat(1500), seen })).status).toBe(400);
    await db.exec(`update instagram_connection set status='needs_reconnect'`);
    expect((await call('POST', `threads/${id}/reply`, { text: 'hi', seen })).status).toBe(409);
    expect(sent).toEqual([]);
  });

  it('keeps the chat waiting when Instagram refuses', async () => {
    const id = await waiting('u1');
    instagram = () => Response.json({ error: { code: 10, message: 'no' } }, { status: 400 });
    expect(await call('POST', `threads/${id}/reply`, { text: 'hi', seen: (await thread(id)).updated_at })).toMatchObject({ status: 502, code: 'rejected' });
    expect(await thread(id)).toMatchObject({ status: 'needs_human' });
    expect((await thread(id)).messages.at(-1).status).toBe('failed');
  });
});

describe('drafts', () => {
  it('sends the edited text once, even if two admins tap Send', async () => {
    const d = await draft('u1');
    const both = await Promise.all([1, 2].map((i) => call('POST', `messages/${d.reply_id}/send`, { text: `Edited ${i}` })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(sent).toHaveLength(1);
    const t = await thread(d.thread_id);
    expect(t).toMatchObject({ status: 'bot', draft: null });
    expect(t.messages.at(-1)).toMatchObject({ from: 'bot', sent_by: ME, status: 'sent' });
  });

  it('won\'t send one that is out of date', async () => {
    const d = await draft('u1');
    await dm('u1', 'actually, never mind');
    expect(await call('POST', `messages/${d.reply_id}/send`, { text: 'x' })).toMatchObject({ status: 409, code: 'newer_message' });
    expect(sent).toEqual([]);
  });

  it('keeps the draft when Instagram is disconnected', async () => {
    const d = await draft('u1');
    await db.exec(`update instagram_connection set status='needs_reconnect'`);
    expect((await call('POST', `messages/${d.reply_id}/send`, { text: 'x' })).status).toBe(409);
    expect((await thread(d.thread_id)).draft).toMatchObject({ text: 'It is on Sunday.' });
  });

  it('asks for a person when Instagram refuses it', async () => {
    const d = await draft('u1');
    instagram = () => Response.json({ error: { code: 10, message: 'no' } }, { status: 400 });
    expect((await call('POST', `messages/${d.reply_id}/send`, { text: 'x' })).status).toBe(502);
    expect(await thread(d.thread_id)).toMatchObject({ status: 'needs_human', reason_code: 'send_failed' });
  });

  it('can be thrown away, which settles the chat', async () => {
    const d = await draft('u1');
    expect((await call('POST', `messages/${d.reply_id}/discard`)).status).toBe(200);
    expect((await call('POST', `messages/${d.reply_id}/discard`)).status).toBe(409);
    expect((await q('select status from instagram_messages where id=$1', [d.message_id]))[0].status).toBe('ignored');
    expect((await call('GET', 'overview')).counts).toEqual({ needs: 0, drafts: 0 });
  });
});

describe('chat actions', () => {
  it('marks a chat handled, so the bot can answer the next message', async () => {
    const id = await waiting('u1');
    const res = await call('PATCH', `threads/${id}`, { action: 'mark_handled', seen: (await thread(id)).updated_at });
    expect(res.thread).toMatchObject({ status: 'bot', handled_by: ME, needs_human_since: null });
    const next = await dm('u1', 'when is the next one?', -0.01);
    expect((await rpc<any>(sb(), 'instagram_claim_turn', { p_message_id: next.message_id })).outcome).toBe('claimed');
  });

  it('pauses until handed back, and drops a waiting draft', async () => {
    const d = await draft('u1');
    const paused = await call('PATCH', `threads/${d.thread_id}`, { action: 'pause' });
    expect(paused.thread).toMatchObject({ status: 'human', paused_until: null, draft: null, wrote_again: true });
    // Handling it doesn't give it back to the bot.
    const handled = await call('PATCH', `threads/${d.thread_id}`, { action: 'mark_handled', seen: paused.thread.updated_at });
    expect(handled.thread).toMatchObject({ status: 'human', wrote_again: false });
    const next = await dm('u1', 'hi', -0.01);
    expect((await rpc<any>(sb(), 'instagram_claim_turn', { p_message_id: next.message_id })).outcome).toBe('paused');
    expect((await call('PATCH', `threads/${d.thread_id}`, { action: 'hand_to_bot' })).thread).toMatchObject({ status: 'bot', wrote_again: false });
    expect((await call('PATCH', `threads/${d.thread_id}`, { action: 'explode' })).status).toBe(400);
  });

  it('deletes a chat and everything in it', async () => {
    const id = await waiting('u1');
    expect((await call('DELETE', `threads/${id}`)).status).toBe(200);
    expect(await q('select 1 from instagram_messages')).toEqual([]);
    expect((await call('DELETE', `threads/${id}`)).status).toBe(404);
  });
});

describe('settings', () => {
  it('saves, and stops a save made from an old page', async () => {
    const { settings } = await call('GET', 'settings');
    const saved = await call('PATCH', 'settings', { version: settings.version, daily_budget_usd: 1.25, alert_emails: ['A@example.com', 'a@example.com'] });
    expect(saved.settings).toMatchObject({ daily_budget_usd: 1.25, alert_emails: ['a@example.com'], version: settings.version + 1 });
    expect(await call('PATCH', 'settings', { version: settings.version, daily_budget_usd: 2 })).toMatchObject({ status: 409, code: 'version_conflict' });
    await db.exec(`update instagram_bot_settings set alert_emails='{}'`);
  });

  it('switches off from any page, but on only when it can work', async () => {
    expect((await call('PATCH', 'settings', { mode: 'off' })).settings.mode).toBe('off');
    const version = (await call('GET', 'settings')).settings.version;
    expect((await call('PATCH', 'settings', { mode: 'live' })).status).toBe(409);
    await db.exec(`update instagram_connection set status='needs_reconnect'`);
    expect((await call('PATCH', 'settings', { mode: 'live', version })).error).toContain('Connect Instagram first');
  });

  it.each([
    [{ reply_wait_seconds: 11 }, 'between 3 and 10'], [{ retention_days: 2.5 }, 'whole number'], [{ daily_budget_usd: 0 }, 'between 0.05'],
    [{ alert_emails: ['nope'] }, 'isn\'t an email'], [{ intro_line: ' ' }, 'can\'t be empty'], [{ mode: 'loud' }, 'Choose an option'],
    [{ voice_notes: 'x'.repeat(2001) }, 'too long'], [{ version_x: 1 }, 'Nothing to save'],
  ])('explains what is wrong with %j', async (patch, message) => {
    expect(await call('PATCH', 'settings', { version: 1, ...patch })).toMatchObject({ status: 400, error: expect.stringContaining(message) });
  });
});

describe('answers', () => {
  it('adds, edits, reorders, switches off and deletes', async () => {
    const before = (await call('GET', 'answers')).answers;
    const added = await call('POST', 'answers', { title: 'Parking', asks: ['Is there parking?', ' '], action: 'answer', answer: 'Street parking. See {website}.' });
    expect(added.status).toBe(201);
    const parking = added.answers.at(-1);
    expect(parking).toMatchObject({ title: 'Parking', asks: ['Is there parking?'], is_enabled: true });
    const off = await call('PATCH', `answers/${parking.id}`, { version: parking.version, is_enabled: false });
    expect(off.answers.at(-1).is_enabled).toBe(false);
    expect((await call('PATCH', `answers/${parking.id}`, { version: parking.version, title: 'Old' })).status).toBe(409);

    const ids = [parking.id, ...before.map((a: any) => a.id)];
    expect((await call('PUT', 'answers/order', { ids })).answers.map((a: any) => a.id)).toEqual(ids);
    expect((await call('PUT', 'answers/order', { ids: ids.slice(1) })).status).toBe(409);
    expect((await call('PUT', 'answers/order', { ids: [...ids.slice(1), ids[1]] })).status).toBe(409);
    expect((await call('DELETE', `answers/${parking.id}`)).answers).toHaveLength(before.length);
  });

  it('needs something to say unless it hands off, and knows its placeholders', async () => {
    expect((await call('POST', 'answers', { title: 'X', action: 'answer' })).error).toContain('Write what the bot should say');
    expect((await call('POST', 'answers', { action: 'hand_off' })).error).toContain('topic can\'t be empty');
    expect((await call('POST', 'answers', { title: 'X', action: 'answer', answer: 'See {websit}' })).error).toContain('{websit}');
    const [first] = (await call('GET', 'answers')).answers;
    expect((await call('PATCH', `answers/${first.id}`, { version: first.version, answer: '' })).status).toBe(400);
  });
});

describe('BGC details', () => {
  it('accepts numbers and handles as people type them', async () => {
    const { details } = await call('GET', 'details');
    const saved = await call('PATCH', 'details', { version: details.version, contact_whatsapp: '98765 43210', instagram_url: '@bgc.play', discord_url: '' });
    expect(saved.details).toMatchObject({ contact_whatsapp: '919876543210', instagram_url: 'https://instagram.com/bgc.play', discord_url: null });
    expect((await call('PATCH', 'details', { version: details.version, about: 'x' })).status).toBe(409);
    expect((await call('PATCH', 'details', { version: 9, whatsapp_group_url: 'http://x' })).error).toContain('chat.whatsapp.com');
    expect((await call('PATCH', 'details', { version: 9, contact_whatsapp: '12345' })).error).toContain('country code');
  });
});

describe('try it', () => {
  const usage = { inputTokens: 1, cachedTokens: 0, outputTokens: 1, costUsd: 0.4 };
  it('shows the reply, sends nothing, saves nothing, and counts towards the limit', async () => {
    decideReply.mockResolvedValue({ decision: { action: 'reply', text: 'Sunday!' }, usage });
    expect(await call('POST', 'try', { message: 'when?' })).toMatchObject({ status: 200, result: 'reply', text: 'Sunday!' });
    await call('POST', 'try', { message: 'when?' });
    expect((await call('POST', 'try', { message: 'when?' })).error).toContain('spending limit');
    expect(decideReply).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([]);
    expect(await q('select 1 from instagram_messages')).toEqual([]);
  });

  it('shows why it would hand off', async () => {
    decideReply.mockResolvedValue({ decision: { action: 'hand_off', code: 'unsure', reason: 'Not in the facts.' }, usage: null });
    expect(await call('POST', 'try', { message: 'parking?' })).toMatchObject({ result: 'hand_off', reason_code: 'unsure', reason: 'Not in the facts.' });
    expect((await call('POST', 'try', { message: '' })).status).toBe(400);
  });
});

describe('event preview', () => {
  it('shows the bot\'s own text, nothing for one it can\'t see, and says when it doesn\'t know', async () => {
    loadUpcomingEvents.mockResolvedValue({ ok: true, data: [{
      id: NO_ID, name: 'Mind Games', description: null, date: '2027-01-10T07:30:00Z', end_date: null, is_all_day: false, venue: 'Koramangala',
      price: 350, price_includes: null, spots_remaining: 3, choices: [], notes: 'Bring water',
    }] });
    const { text } = await call('GET', `event-preview/${NO_ID}`);
    expect(text).toContain('Notes from the team: Bring water');
    expect(text).toContain('3 left');
    expect((await call('GET', `event-preview/${NO_ID.replace(/0$/, '1')}`)).text).toBeNull();
    loadUpcomingEvents.mockResolvedValue({ ok: false });
    expect((await call('GET', `event-preview/${NO_ID}`)).status).toBe(503);
  });
});

it('tells Home how many chats are waiting', async () => {
  await named(await waiting('u1'), 'asha'); await waiting('u2');
  expect(summariseWaitingChats(await listWaitingChats(sb()))).toMatchObject({ count: 2, names: ['asha'] });
});
