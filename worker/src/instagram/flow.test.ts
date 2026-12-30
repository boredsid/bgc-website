import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hmacSha256Hex } from '../hmac';
import type { Env } from '../index';
import { publicPlans } from '../guild-plans';
import { V2 } from '../guild-plans.test-fixtures';
import type { Knowledge } from './knowledge';
import { openTestDb, supabaseOver } from './test-db';

// A DM's whole journey: signed webhook → real database functions → Claude →
// Instagram. Only the network is faked.

let db: PGlite;
vi.mock('../supabase', () => ({ getSupabase: () => supabaseOver(db) }));
const sendAlert = vi.hoisted(() => vi.fn(async (..._args: any[]) => true));
vi.mock('../email', () => ({ sendInstagramAlertEmail: sendAlert }));
vi.mock('./knowledge', async (original) => ({ ...(await original<object>()), loadKnowledge: async () => KNOWLEDGE }));

import { saveConnection } from './connection';
import { processMessage, runInstagramDailyJobs, sweepInstagram } from './process';
import { handleInstagramCallback, handleInstagramConnect, handleInstagramDisconnect } from './oauth';
import { handleInstagramVerify, handleInstagramWebhook } from './webhook';

const SITE = 'https://boardgamecompany.in';
const KNOWLEDGE: Knowledge = {
  now: new Date('2026-12-24T06:10:00Z'),
  community: {
    website: SITE, whatsapp_group: 'https://chat.whatsapp.com/X', instagram: 'https://instagram.com/bgc', discord: null,
    admin_contact_whatsapp: 'https://wa.me/919606598024', admin_contact_phone: '+91 96065 98024', player_count: '4k+', about: 'We play games.',
  },
  events: { ok: true, data: [{
    id: 'E1', name: 'Mind Games', description: null, date: '2027-01-10T07:30:00Z', end_date: null, is_all_day: false,
    venue: 'The Venue, Koramangala', price: 350, price_includes: null, spots_remaining: 12, guild_path_exclusive: false,
    replay_pass_free: false, externally_managed: false, external_registration_url: null, choices: [], notes: null,
  }] } as Knowledge['events'],
  guild: { ok: true, data: publicPlans([V2.initiate], null, '2026-12-24') },
  library: { ok: true, data: [] },
  answers: { ok: true, data: [] },
};
const ACCOUNT = '17841400000000001';
const TOKEN = 'IGtoken-very-secret';
const env = {
  INSTAGRAM_APP_ID: '123', INSTAGRAM_APP_SECRET: 'app-secret', INSTAGRAM_ACCOUNT_ID: ACCOUNT,
  INSTAGRAM_VERIFY_TOKEN: 'verify-me', INSTAGRAM_TOKEN_KEY: 'k'.repeat(40), ANTHROPIC_API_KEY: 'sk-test', ADMIN_EMAILS: 'a@example.com',
} as unknown as Env;

// --- Fake network -----------------------------------------------------------
type Fake = (url: string, body: any, init: RequestInit) => unknown;
let claude: Fake; let send: Fake; let past: unknown[]; let graph: Record<string, Fake>;
let calls: { claude: any[]; sent: string[]; urls: string[] };
let logs: string[];
/** Stands in for the 8-second typing wait. */
let typing: Promise<void>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const says = (out: object, stop_reason = 'end_turn') => json({
  id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason,
  content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify({ topic: 'other', reason: '', reply: '', ...out }) }],
  usage: { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 10000, output_tokens: 200 },
});
const reply = (text: string) => says({ action: 'reply', reply: text });
const TIMEOUT = () => { throw new DOMException('timed out', 'TimeoutError'); };

async function fakeFetch(input: any, init: RequestInit = {}): Promise<Response> {
  const url = String(input?.url ?? input);
  const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
  calls.urls.push(url);
  let out: unknown;
  if (url.includes('api.anthropic.com')) { calls.claude.push(body); out = await claude(url, body, init); }
  else if (url.includes('/messages')) { calls.sent.push(body.message.text); out = await send(url, body, init); }
  else if (url.includes('/me/conversations')) out = { data: [{ messages: { data: past } }] };
  else {
    const key = Object.keys(graph).find((k) => url.includes(k));
    out = key ? await graph[key](url, body, init) : { username: 'asha' };
  }
  return out instanceof Response ? out : json(out);
}

// --- Helpers ----------------------------------------------------------------
const q = async (sql: string, p: unknown[] = []): Promise<any[]> => (await db.query(sql, p)).rows as any[];
const thread = async (who = 'u1') => (await q('select * from instagram_threads where ig_user_id=$1', [who]))[0];
const message = async (mid: string) => (await q('select * from instagram_messages where mid=$1', [mid]))[0];
const botReplies = () => q(`select * from instagram_messages where author='bot' order by seq`);
const setMode = (mode: string) => db.exec(`update instagram_bot_settings set mode='${mode}'`);
const ageBy = (minutes: number) => db.exec(`update instagram_messages set created_at=created_at-interval '${minutes} min', updated_at=updated_at-interval '${minutes} min'`);

const dm = (mid: string, message: object | string, from = 'u1', at = Date.now()) => ({
  sender: { id: from }, recipient: { id: ACCOUNT }, timestamp: at,
  message: { mid, ...(typeof message === 'string' ? { text: message } : message) },
});
const echoOf = (mid: string, text: string, to = 'u1') => ({
  sender: { id: ACCOUNT }, recipient: { id: to }, timestamp: Date.now(), message: { mid, text, is_echo: true },
});

async function post(events: object[], signature?: string) {
  const body = JSON.stringify({ object: 'instagram', entry: [{ id: ACCOUNT, messaging: events }] });
  const background: Promise<unknown>[] = [];
  const res = await handleInstagramWebhook(new Request('https://api.test/api/webhooks/instagram', {
    method: 'POST', body, headers: { 'X-Hub-Signature-256': signature ?? `sha256=${await hmacSha256Hex('app-secret', body)}` },
  }), env, { waitUntil: (p: Promise<unknown>) => background.push(p) } as any);
  return { status: res.status, done: Promise.all(background) };
}
async function deliver(...events: object[]) {
  const { status, done } = await post(events);
  expect(status).toBe(200);
  await done;
}

beforeAll(async () => { db = await openTestDb(); }, 60_000);
beforeEach(async () => {
  await db.exec(`truncate instagram_threads, instagram_messages, instagram_usage_daily, instagram_oauth_states cascade;
    update instagram_bot_settings set mode='live', intro_enabled=false, max_replies_per_person_per_day=20, daily_budget_usd=0.5, voice_notes='Be warm.', quality='standard';`);
  calls = { claude: [], sent: [], urls: [] };
  past = []; graph = {}; logs = []; typing = Promise.resolve();
  let n = 0;
  claude = () => reply('Mind Games is on 10 Jan, ₹350 per person.');
  send = () => ({ recipient_id: 'u1', message_id: `out${++n}` });
  sendAlert.mockClear(); sendAlert.mockResolvedValue(true);
  vi.stubGlobal('fetch', fakeFetch);
  const realTimeout = globalThis.setTimeout;
  vi.stubGlobal('setTimeout', (fn: () => void, ms?: number) => (ms === 8000 ? void typing.then(fn) : realTimeout(fn, ms)));
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => { logs.push(args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')); });
  }
  await saveConnection(supabaseOver(db), env, { id: ACCOUNT, username: 'bgc', connectedBy: 'a@example.com' }, { token: TOKEN, expiresAt: new Date(Date.now() + 60 * 86400e3) });
});
afterEach(() => {
  // Whatever happened, neither the token nor what someone wrote may be logged.
  expect(logs.join('\n')).not.toContain(TOKEN);
  expect(logs.join('\n')).not.toContain('SECRET-TEXT');
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('webhook', () => {
  it('answers Meta\'s address check only with the right token', async () => {
    const url = (t: string) => new URL(`https://x/api?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`);
    const ok = await handleInstagramVerify(url('verify-me'), env);
    expect([ok.status, await ok.text()]).toEqual([200, '42']);
    expect((await handleInstagramVerify(url('nope'), env)).status).toBe(403);
    expect((await handleInstagramVerify(url(''), { ...env, INSTAGRAM_VERIFY_TOKEN: undefined })).status).toBe(403);
  });

  it('refuses a bad signature and saves nothing', async () => {
    expect((await post([dm('m1', 'hi')], 'sha256=00')).status).toBe(403);
    expect(await message('m1')).toBeUndefined();
  });

  it('answers a DM, with live facts in the request and the token only in a header', async () => {
    await deliver(dm('m1', 'SECRET-TEXT how much is it?'));
    expect(calls.sent).toEqual(['Mind Games is on 10 Jan, ₹350 per person.']);
    expect((await message('m1')).status).toBe('answered');
    expect((await thread()).username).toBe('asha');
    const body = calls.claude[0];
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(body.system[0].text).toContain('Be warm.');
    expect(body.system[1].text).toContain('Mind Games');
    expect(body.messages[0].content).toContain('UNANSWERED [them');
    expect(calls.urls.join()).not.toContain(TOKEN);
    const [usage] = await q('select * from instagram_usage_daily');
    // 1000 × 0.10 + 2000 × 0.125 + 10000 × 0.01 + 200 × 0.50, per million
    expect(Number(usage.cost_usd)).toBeCloseTo(0.00055, 6);
    expect(usage.replies_sent).toBe(1);
  });

  it('drops a repeated delivery', async () => {
    await deliver(dm('m1', 'hi')); await deliver(dm('m1', 'hi'));
    expect(calls.sent).toHaveLength(1);
  });

  it('answers 500 when a save fails, and still works on what was saved', async () => {
    await db.exec(`alter function instagram_record_echo rename to echo_broken`);
    try {
      const { status, done } = await post([dm('m1', 'hi'), echoOf('h1', 'x', 'u2')]);
      expect(status).toBe(500);
      await done;
      expect(calls.sent).toHaveLength(1);
    } finally { await db.exec(`alter function echo_broken rename to instagram_record_echo`); }
  });

  it('gives two quick messages one reply', async () => {
    let stopTyping = () => {};
    typing = new Promise((done) => { stopTyping = done; });
    const [a, b] = [await post([dm('m1', 'hi')]), await post([dm('m2', 'when is the next one?')])];
    stopTyping();
    await Promise.all([a.done, b.done]);
    expect(calls.claude).toHaveLength(1);
    expect(calls.claude[0].messages[0].content.match(/^UNANSWERED/gm)).toHaveLength(2);
    expect((await message('m1')).status).toBe('answered');
  });

  it('ignores reactions, seen receipts, self-tests, story mentions and empty messages', async () => {
    await deliver(
      { sender: { id: 'u1' }, recipient: { id: ACCOUNT }, reaction: { mid: 'x', action: 'react' } },
      { sender: { id: 'u1' }, recipient: { id: ACCOUNT }, read: { mid: 'x' } },
      dm('m1', { text: 'test', is_self: true }), dm('m2', { attachments: [{ type: 'story_mention' }] }), dm('m3', {}),
    );
    expect(await q('select * from instagram_messages')).toHaveLength(0);
  });

  it('hands over a photo without asking Claude', async () => {
    await deliver(dm('m1', { attachments: [{ type: 'image' }] }));
    expect(await thread()).toMatchObject({ status: 'needs_human', reason_code: 'attachment' });
    expect(calls.claude).toHaveLength(0);
  });

  it('tells Claude about the ad or story, and treats a tapped starter as a message', async () => {
    await deliver(dm('m1', { text: 'tell me more', referral: { source: 'ADS', ads_context_data: { ad_title: 'Holiday "Sale"' } } }));
    expect(calls.claude[0].messages[0].content).toContain('from our ad titled "Holiday \\"Sale\\""');
    await deliver(dm('m2', { text: 'is this on?', reply_to: { story: { id: 's' } } }, 'u2'));
    expect(calls.claude[1].messages[0].content).toContain('one of our Instagram stories');
    await deliver({ sender: { id: 'u3' }, recipient: { id: ACCOUNT }, timestamp: Date.now(), postback: { mid: 'p1', title: 'How do I join?' } });
    expect(calls.claude[2].messages[0].content).toContain('How do I join?');
  });

  it('forgets an unsent message and drops its reply', async () => {
    claude = async () => { await deliver(dm('m1', { is_deleted: true })); return reply('Hi!'); };
    await deliver(dm('m1', 'oops'));
    expect(calls.sent).toEqual([]);
    expect(await message('m1')).toMatchObject({ text: null, status: 'ignored' });
  });

  it('answers the edited wording', async () => {
    let first = true;
    claude = async () => {
      if (!first) return reply('Second answer');
      first = false;
      await deliver({ sender: { id: 'u1' }, recipient: { id: ACCOUNT }, message_edit: { mid: 'm1', text: 'new words' } });
      return reply('First answer');
    };
    await deliver(dm('m1', 'old words'));
    expect(calls.claude[1].messages[0].content).toContain('new words');
    expect(calls.sent).toEqual(['Second answer']);
  });
});

describe('teammates', () => {
  it('stops when a teammate replies while Claude is writing', async () => {
    claude = async () => { await deliver(echoOf('h1', 'Hey, let me check')); return reply('Hi!'); };
    await deliver(dm('m1', 'hi', 'u1', Date.now() - 5000));
    expect(calls.sent).toEqual([]);
    expect((await thread()).status).toBe('human');
    await deliver(dm('m2', 'thanks'));
    expect(calls.claude).toHaveLength(1);
    expect((await message('m2')).status).toBe('handed_off');
  });

  it('knows its own echo, even when it beats the send\'s answer', async () => {
    send = async () => { await deliver(echoOf('out1', 'Mind Games is on 10 Jan, ₹350 per person.')); return { message_id: 'out1' }; };
    await deliver(dm('m1', 'hi'));
    expect((await thread()).status).toBe('bot');
    expect((await botReplies())[0].status).toBe('sent');
  });

  it('stays out of a conversation someone was already having before the bot', async () => {
    const at = (min: number) => new Date(Date.now() - min * 60e3).toISOString().replace('.000Z', '+0000').replace(/\.\d+Z$/, '+0000');
    past = [
      { id: 'p3', created_time: at(30), from: { id: ACCOUNT }, message: 'I will hold a seat' },
      { id: 'p2', created_time: at(40), from: { id: 'u1' }, message: 'can you hold one?' },
      { id: 'p1', created_time: at(60 * 50), from: { id: ACCOUNT }, message: 'welcome' },
    ];
    await deliver(dm('m1', 'ok great'));
    expect(calls.claude).toHaveLength(0);
    expect((await thread()).status).toBe('human');
  });

  it('uses older messages as context, once', async () => {
    past = [
      { id: 'p2', created_time: '2026-12-01T10:05:00+0000', from: { id: ACCOUNT }, message: 'See you there' },
      { id: 'p1', created_time: '2026-12-01T10:00:00+0000', from: { id: 'u1' }, message: 'I am coming' },
      { id: 'later', created_time: new Date(Date.now() + 5000).toISOString().replace(/\.\d+Z$/, '+0000'), from: { id: 'u1' }, message: 'too new' },
    ];
    await deliver(dm('m1', 'hi again'));
    const chat = calls.claude[0].messages[0].content;
    expect(chat).toMatch(/\[them.*I am coming[\s\S]*\[teammate.*See you there[\s\S]*UNANSWERED.*hi again/);
    expect(chat.match(/UNANSWERED \[/g)).toHaveLength(1);
    expect(await message('later')).toBeUndefined();
    await deliver(dm('m2', 'and another'));
    expect(calls.urls.filter((u) => u.includes('conversations'))).toHaveLength(1);
  });
});

describe('modes and limits', () => {
  it('off: files the message and never answers it later', async () => {
    await setMode('off'); await deliver(dm('m1', 'hi'));
    expect((await message('m1')).status).toBe('ignored');
    await setMode('live'); await ageBy(5); await sweepInstagram(env);
    expect(calls.claude).toHaveLength(0);
  });

  it('draft: writes a reply, sends nothing, and the sweep leaves it alone', async () => {
    await setMode('draft'); await deliver(dm('m1', 'hi'));
    expect((await botReplies())[0]).toMatchObject({ status: 'draft', text: 'Mind Games is on 10 Jan, ₹350 per person.' });
    await ageBy(45); await sweepInstagram(env);
    expect((await botReplies())[0].status).toBe('draft');
    expect(calls.sent).toEqual([]);
    expect((await thread()).status).toBe('bot');
  });

  it('introduces itself once', async () => {
    await db.exec(`update instagram_bot_settings set intro_enabled=true, intro_line='Hi, I am the BGC bot.'`);
    await deliver(dm('m1', 'hi')); await deliver(dm('m2', 'and?'));
    expect(calls.sent[0]).toBe('Hi, I am the BGC bot.\n\nMind Games is on 10 Jan, ₹350 per person.');
    expect(calls.sent[1]).not.toContain('BGC bot');
    // The intro is the hello, so Claude isn't asked for a second one.
    expect(calls.claude[0].messages[0].content).not.toContain('friendly hello');
  });

  it('says hello in the first reply only, however old the past chat is', async () => {
    past = [{ id: 'p1', created_time: '2024-08-01T05:42:11+0000', from: { id: ACCOUNT }, message: 'Our next event is live' }];
    await deliver(dm('m1', 'Do you have a game today')); await deliver(dm('m2', 'yes please'));
    expect(calls.claude[0].messages[0].content).toContain('friendly hello');
    expect(calls.claude[1].messages[0].content).toContain('without a hello');
  });

  it('hands over at the per-person and spending limits', async () => {
    await db.exec(`update instagram_bot_settings set max_replies_per_person_per_day=1`);
    await deliver(dm('m1', 'hi')); await deliver(dm('m2', 'more'));
    expect((await thread()).reason_code).toBe('limit_reached');
    await db.exec(`update instagram_usage_daily set cost_usd=0.5`);
    await deliver(dm('m3', 'hi', 'u2')); await deliver(dm('m4', 'hi', 'u3'));
    expect(calls.claude).toHaveLength(1);
    expect(sendAlert.mock.calls.map((c) => c[0].subject)).toEqual(['The bot reached today\'s spending limit']);
  });

  it('never calls Claude without a working connection', async () => {
    await db.exec(`update instagram_connection set token_expires_at=now()-interval '1 day'`);
    await deliver(dm('m1', 'hi')); await deliver(dm('m2', 'hi', 'u2'));
    expect(calls.claude).toHaveLength(0);
    expect((await thread()).reason_code).toBe('not_connected');
    expect((await q('select status from instagram_connection'))[0].status).toBe('needs_reconnect');
    expect(sendAlert).toHaveBeenCalledTimes(1);
  });
});

describe('Claude', () => {
  it('ignores a thank-you', async () => {
    claude = () => says({ action: 'ignore' });
    await deliver(dm('m1', 'thanks!'));
    expect((await message('m1')).status).toBe('ignored');
    expect((await botReplies())[0].status).toBe('discarded');
    expect((await thread()).status).toBe('bot');
  });

  it('hands over with Claude\'s topic and reason', async () => {
    claude = () => says({ action: 'hand_off', topic: 'refund_or_complaint', reason: 'Wants a refund.' });
    await deliver(dm('m1', 'refund please'));
    expect(await thread()).toMatchObject({ status: 'needs_human', reason_code: 'refund_or_complaint', reason: 'Wants a refund.' });
  });

  it.each(['max_tokens', 'refusal', 'schema_enforcement_failed'])('never sends an answer that stopped with %s', async (stop) => {
    claude = () => says({ action: 'reply', reply: 'Mind Games is' }, stop);
    await deliver(dm('m1', 'hi'));
    expect(calls.sent).toEqual([]);
    expect((await thread()).reason_code).toBe('system_error');
    expect(Number((await q('select cost_usd from instagram_usage_daily'))[0].cost_usd)).toBeGreaterThan(0);
  });

  it('hands over a reply with a made-up price', async () => {
    claude = () => reply('It costs ₹275.');
    await deliver(dm('m1', 'hi'));
    expect(calls.sent).toEqual([]);
    expect((await thread()).reason_code).toBe('reply_check_failed');
  });

  it.each([
    [402, 'billing_error', 'Payment needed', 'run out of Claude credits'],
    [400, 'invalid_request_error', 'Your credit balance is too low', 'run out of Claude credits'],
    [401, 'authentication_error', 'bad key', 'key is not working'],
  ])('HTTP %s: hands over and alerts once', async (status, type, text, subject) => {
    claude = () => json({ type: 'error', error: { type, message: text } }, status);
    await deliver(dm('m1', 'hi')); await deliver(dm('m2', 'hi', 'u2'));
    expect((await thread('u2')).status).toBe('needs_human');
    expect(sendAlert).toHaveBeenCalledTimes(1);
    expect(sendAlert.mock.calls[0][0].subject).toContain(subject);
  });

  it('tries again later when Claude is busy, then gives up', async () => {
    claude = () => json({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, 529);
    await deliver(dm('m1', 'hi'));
    expect(calls.claude).toHaveLength(1);
    expect((await thread()).status).toBe('bot');
    for (let i = 0; i < 3; i++) { await ageBy(3); await sweepInstagram(env); }
    expect(calls.claude).toHaveLength(3);
    expect((await thread()).status).toBe('needs_human');
  });
});

describe('sending', () => {
  it('a refused token stops Claude, asks for a reconnect and tells a person', async () => {
    send = () => json({ error: { code: 190, message: `bad ${TOKEN}` } }, 401);
    await deliver(dm('m1', 'hi')); await deliver(dm('m2', 'hi', 'u2'));
    expect(calls.claude).toHaveLength(1);
    expect((await botReplies())[0].status).toBe('failed');
    expect((await thread()).reason_code).toBe('send_failed');
    expect(sendAlert.mock.calls[0][0].subject).toContain('reconnecting');
  });

  it('never resends when the result is unclear; a late echo settles it', async () => {
    send = TIMEOUT;
    await deliver(dm('m1', 'hi'));
    expect((await botReplies())[0].status).toBe('unclear');
    expect(await thread()).toMatchObject({ status: 'needs_human', reason_code: 'send_failed' });
    await ageBy(5); await sweepInstagram(env);
    expect(calls.sent).toHaveLength(1);
    await deliver(echoOf('late', 'Mind Games is on 10 Jan, ₹350 per person.'));
    expect((await thread()).status).toBe('bot');
  });

  it('splits a long reply, and flags one that only half went out', async () => {
    const [a, b] = ['A'.repeat(700) + '.', 'B'.repeat(700) + '.'];
    claude = () => reply(`${a} ${b}`);
    await deliver(dm('m1', 'hi'));
    expect(calls.sent).toEqual([a, b]);
    expect((await botReplies())[0].part_mids).toHaveLength(2);
    let n = 0;
    send = () => (n++ ? json({ error: { code: 10 } }, 400) : { message_id: 'half' });
    await deliver(dm('m2', 'hi', 'u2'));
    expect(await thread('u2')).toMatchObject({ status: 'needs_human', reason_code: 'system_error' });
    await deliver(echoOf('half', a, 'u2'));
    expect((await thread('u2')).status).toBe('needs_human');
  });
});

describe('sweep and daily jobs', () => {
  const saveOnly = (mid: string, who = 'u1') =>
    q(`select instagram_record_customer_message($1,$2,'text','hi',now()) as r`, [who, mid]).then((r) => r[0].r);

  it('answers what a stopped worker left, hands over what is too old, leaves the fresh', async () => {
    await saveOnly('old'); await ageBy(40); await saveOnly('stuck', 'u2'); await ageBy(5); await saveOnly('fresh', 'u3');
    await sweepInstagram(env);
    expect((await message('stuck')).status).toBe('answered');
    expect((await message('fresh')).status).toBe('received');
    expect((await thread()).status).toBe('needs_human');
    expect(calls.claude).toHaveLength(1);
  });

  it('settles a send that never reported back', async () => {
    const m = await saveOnly('m1');
    const [{ r }] = await q('select instagram_claim_turn($1) as r', [m.message_id]);
    await q('select instagram_begin_send($1,$2)', [r.reply_id, 'hello there']);
    await ageBy(3); await sweepInstagram(env);
    expect((await botReplies())[0].status).toBe('unclear');
    expect((await thread()).reason_code).toBe('send_failed');
    expect(calls.sent).toEqual([]);
  });

  it('emails one digest for newly waiting chats, and retries a failed one', async () => {
    for (const who of ['u1', 'u2']) await deliver(dm(`p-${who}`, { attachments: [{ type: 'image' }] }, who));
    sendAlert.mockResolvedValueOnce(false);
    for (let i = 0; i < 3; i++) await sweepInstagram(env);
    expect(sendAlert).toHaveBeenCalledTimes(2);
    expect(sendAlert.mock.calls[1][0]).toMatchObject({ subject: '2 Instagram chats need a reply', page: 'inbox' });
  });

  it('renews a week-old token, keeps the old one on failure, and purges', async () => {
    const stored = async () => (await q('select * from instagram_connection'))[0];
    const before = await stored();
    graph.refresh_access_token = () => ({ access_token: 'IGnew', expires_in: 5184000 });
    await runInstagramDailyJobs(env);
    expect((await stored()).token_ciphertext).toBe(before.token_ciphertext);
    await db.exec(`update instagram_connection set token_refreshed_at=now()-interval '8 days'`);
    graph.refresh_access_token = () => json({ error: { code: 2 } }, 500);
    await runInstagramDailyJobs(env); await runInstagramDailyJobs(env);
    expect(await stored()).toMatchObject({ token_ciphertext: before.token_ciphertext, status: 'connected' });
    expect(sendAlert).toHaveBeenCalledTimes(1);
    graph.refresh_access_token = () => ({ access_token: 'IGnew', expires_in: 5184000 });
    await runInstagramDailyJobs(env);
    const after = await stored();
    expect(after.token_ciphertext).not.toBe(before.token_ciphertext);
    expect(after.last_error).toBeNull();
    expect(logs.join()).toContain('purged messages=0');
  });
});

describe('connecting', () => {
  const start = async () => {
    const res = await handleInstagramConnect(env, 'a@example.com');
    return new URL((await res.json() as any).url);
  };
  const back = async (query: string) =>
    (await handleInstagramCallback(new Request(`https://api.test/api/instagram/oauth/callback?${query}`), env)).headers.get('Location')!.split('=')[1];
  const instagramSays = (userId: string) => {
    graph['oauth/access_token'] = () => ({ data: [{ access_token: 'short', user_id: '1' }] });
    graph.ig_exchange_token = () => ({ access_token: 'IGlong', expires_in: 5184000 });
    graph['/me?fields'] = () => ({ data: [{ user_id: userId, username: 'boardgamecompany' }] });
    graph.subscribed_apps = () => ({ success: true });
  };
  beforeEach(async () => { await handleInstagramDisconnect(env, 'a@example.com'); });

  it('disconnecting deletes the token and switches the bot off', async () => {
    expect((await q('select * from instagram_connection'))[0]).toMatchObject({ status: 'not_connected', token_ciphertext: null, token_iv: null });
    expect((await q('select mode from instagram_bot_settings'))[0].mode).toBe('off');
  });

  it('connects once per state, and stores the token encrypted', async () => {
    instagramSays(ACCOUNT);
    const url = await start();
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.boardgamecompany.in/api/instagram/oauth/callback');
    const state = url.searchParams.get('state');
    expect(await back(`code=abc&state=${state}`)).toBe('connected');
    expect((await q('select * from instagram_connection'))[0]).toMatchObject({ status: 'connected', username: 'boardgamecompany', connected_by: 'a@example.com' });
    expect(JSON.stringify(await q('select * from instagram_connection'))).not.toContain('IGlong');
    expect(await back(`code=abc&state=${state}`)).toBe('expired');
  });

  it('refuses forged and expired states, the wrong account, and a cancelled sign-in', async () => {
    instagramSays('999');
    expect(await back('code=abc&state=forged')).toBe('expired');
    const old = (await start()).searchParams.get('state');
    await db.exec(`update instagram_oauth_states set expires_at=now()-interval '1 min'`);
    expect(await back(`code=abc&state=${old}`)).toBe('expired');
    expect(await back(`code=abc&state=${(await start()).searchParams.get('state')}`)).toBe('wrong_account');
    expect(await back(`error=access_denied&state=${(await start()).searchParams.get('state')}`)).toBe('cancelled');
    expect((await q('select status from instagram_connection'))[0].status).toBe('not_connected');
  });

  it('says so when the server is not set up', async () => {
    const res = await handleInstagramConnect({ ...env, INSTAGRAM_TOKEN_KEY: 'short' }, 'a@example.com');
    expect(res.status).toBe(503);
  });
});

it('a message that vanished is not an error', async () => {
  expect(await processMessage(env, '00000000-0000-0000-0000-000000000000', { wait: false })).toBe('not_found');
});
