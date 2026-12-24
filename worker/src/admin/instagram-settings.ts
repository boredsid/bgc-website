import type { SupabaseClient } from '@supabase/supabase-js';
import { clearCommunityCache, siteUrl } from '../community';
import type { Env } from '../index';
import { loadKnowledge, PLACEHOLDERS, renderEvent } from '../instagram/knowledge';
import { decideReply } from '../instagram/reply';
import { loadSettings, rpc } from '../instagram/settings';
import { loadUpcomingEvents } from '../public-events';
import { getSupabase } from '../supabase';
import { jsonResponse, sanitizeEmail } from '../validation';
import { describeBot, readBody } from './instagram-inbox';

// Everything an admin can change about the bot, plus "Try it". Each save names
// the version it started from, so two people can't overwrite each other.
// The limits here match migration 045's checks.

type Fields = Record<string, unknown>;
type Read<T> = { value: T } | { error: string };
type Reader = (raw: unknown) => Read<unknown>;

const wrong = (error: string) => jsonResponse({ error }, 400);
const conflict = () => jsonResponse({
  error: 'Someone else saved this first. Reload to see their changes, then make yours again.', code: 'version_conflict',
}, 409);

const text = (label: string, min: number, max: number): Reader => (raw) => {
  const value = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : '';
  if (value.length < min) return { error: `${label} can't be empty.` };
  if (value.length > max) return { error: `${label} is too long. Keep it under ${max} characters.` };
  return { value };
};
const number = (label: string, min: number, max: number, whole = true): Reader => (raw) => {
  const value = typeof raw === 'number' ? raw : NaN;
  if (!(value >= min && value <= max) || (whole && !Number.isInteger(value))) {
    return { error: `${label} must be ${whole ? 'a whole number ' : ''}between ${min} and ${max}.` };
  }
  return { value };
};
const yesNo = (label: string): Reader => (raw) =>
  (typeof raw === 'boolean' ? { value: raw } : { error: `${label} must be on or off.` });
const oneOf = (label: string, options: readonly string[]): Reader => (raw) =>
  (options.includes(raw as string) ? { value: raw } : { error: `Choose an option for ${label}.` });

/** Only the fields that were sent, or the first problem in plain English. */
function readFields(body: Fields, readers: Record<string, Reader>): { fields: Fields } | { error: string } {
  const fields: Fields = {};
  for (const [key, read] of Object.entries(readers)) {
    if (!(key in body)) continue;
    const result = read(body[key]);
    if ('error' in result) return result;
    fields[key] = result.value;
  }
  return Object.keys(fields).length ? { fields } : { error: 'Nothing to save.' };
}

function fail(what: string, error: { message: string } | null): void {
  if (error) throw new Error(`${what}: ${error.message}`);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function emails(raw: unknown): Read<string[]> {
  if (!Array.isArray(raw)) return { error: 'Alert emails must be a list.' };
  const found: string[] = [];
  for (const entry of raw) {
    const email = typeof entry === 'string' ? sanitizeEmail(entry) : null;
    if (!email) return { error: `“${String(entry).slice(0, 60)}” isn't an email address.` };
    if (!found.includes(email)) found.push(email);
  }
  return found.length > 10 ? { error: 'Up to 10 alert emails, please.' } : { value: found };
}

const SETTINGS: Record<string, Reader> = {
  mode: oneOf('the bot', ['off', 'draft', 'live']),
  voice_notes: text('Tone and style', 0, 2000),
  intro_enabled: yesNo('The introduction'),
  intro_line: text('The introduction', 1, 200),
  reply_wait_seconds: number('The wait before replying', 3, 10),
  human_pause_hours: number('The pause after a teammate replies', 1, 168),
  max_replies_per_person_per_day: number('Replies per person', 1, 100),
  daily_budget_usd: number('The daily limit', 0.05, 20, false),
  retention_days: number('How long chats are kept', 1, 30),
  alert_emails: emails,
  quality: oneOf('answer quality', ['standard', 'higher']),
};

async function settingsPayload(supabase: SupabaseClient, env: Env) {
  const [settings, bot] = await Promise.all([loadSettings(supabase), describeBot(supabase, env)]);
  return { settings, connection: bot.connection, claude_ready: bot.claude_ready };
}

export async function handleGetSettings(env: Env): Promise<Response> {
  return jsonResponse(await settingsPayload(getSupabase(env), env));
}

export async function handleUpdateSettings(request: Request, env: Env, email: string): Promise<Response> {
  const body = await readBody(request);
  const read = readFields(body, SETTINGS);
  if ('error' in read) return wrong(read.error);
  const { fields } = read;

  const supabase = getSupabase(env);
  if (fields.mode === 'draft' || fields.mode === 'live') {
    const bot = await describeBot(supabase, env);
    if (bot.connection.status !== 'connected') return wrong('Connect Instagram first. Then you can switch the bot on.');
    if (!bot.claude_ready) return wrong('The bot has no Claude key yet, so it can\'t be switched on. Ask whoever looks after the website to add it.');
  }

  let save = supabase.from('instagram_bot_settings').update({ ...fields, updated_by: email }).eq('id', true);
  // Switching off must always work, even from a page left open since yesterday.
  const justOff = fields.mode === 'off' && Object.keys(fields).length === 1;
  if (!justOff) save = save.eq('version', Number(body.version) || 0);
  const { data, error } = await save.select('version').maybeSingle();
  fail('settings', error);
  if (!data) return conflict();
  return jsonResponse(await settingsPayload(supabase, env));
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const ANSWER_COLUMNS = 'id, title, asks, action, answer, is_enabled, sort_order, version, updated_at, updated_by';

function asks(raw: unknown): Read<string[]> {
  if (!Array.isArray(raw)) return { error: 'Example questions must be a list.' };
  const list = raw.map((q) => (typeof q === 'string' ? q.trim() : '')).filter(Boolean);
  if (list.length > 20) return { error: 'Up to 20 example questions, please.' };
  if (list.some((q) => q.length > 200)) return { error: 'Keep each example question under 200 characters.' };
  return { value: list };
}

const answerText: Reader = (raw) => {
  const read = text('The answer', 0, 1000)(raw ?? '');
  if ('error' in read) return read;
  const value = read.value as string;
  const unknown = [...value.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).find((name) => !PLACEHOLDERS.some((p) => p === name));
  if (unknown !== undefined) return { error: `The bot doesn't know what {${unknown}} is. Pick one from the Insert menu instead.` };
  return { value: value || null };
};

const ANSWER: Record<string, Reader> = {
  title: text('The topic', 1, 80),
  asks,
  action: oneOf('what the bot does', ['answer', 'only_when_asked', 'hand_off']),
  answer: answerText,
  is_enabled: yesNo('This answer'),
};
const NEEDS_ANSWER = 'Write what the bot should say, or choose “Always hand off”.';

async function listAnswers(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from('instagram_bot_answers').select(ANSWER_COLUMNS).order('sort_order').order('created_at');
  fail('answers', error);
  return data as unknown as Array<{ id: string; sort_order: number; action: string; answer: string | null; version: number }>;
}

export async function handleListAnswers(env: Env): Promise<Response> {
  return jsonResponse({ answers: await listAnswers(getSupabase(env)) });
}

export async function handleCreateAnswer(request: Request, env: Env, email: string): Promise<Response> {
  const read = readFields({ title: '', action: '', ...(await readBody(request)) }, ANSWER);
  if ('error' in read) return wrong(read.error);
  if (read.fields.action !== 'hand_off' && !read.fields.answer) return wrong(NEEDS_ANSWER);
  const supabase = getSupabase(env);
  const last = (await listAnswers(supabase)).at(-1)?.sort_order ?? 0;
  const { error } = await supabase
    .from('instagram_bot_answers').insert({ ...read.fields, sort_order: last + 10, updated_by: email });
  fail('answer', error);
  return jsonResponse({ answers: await listAnswers(supabase) }, 201);
}

export async function handleUpdateAnswer(id: string, request: Request, env: Env, email: string): Promise<Response> {
  const body = await readBody(request);
  const read = readFields(body, ANSWER);
  if ('error' in read) return wrong(read.error);
  const supabase = getSupabase(env);
  const current = (await listAnswers(supabase)).find((a) => a.id === id);
  if (!current) return jsonResponse({ error: 'Someone has deleted this answer.' }, 404);
  const after = { ...current, ...read.fields };
  if (after.action !== 'hand_off' && !after.answer) return wrong(NEEDS_ANSWER);

  const { data, error } = await supabase.from('instagram_bot_answers')
    .update({ ...read.fields, updated_by: email }).eq('id', id).eq('version', Number(body.version) || 0)
    .select('id').maybeSingle();
  fail('answer', error);
  if (!data) return conflict();
  return jsonResponse({ answers: await listAnswers(supabase) });
}

export async function handleDeleteAnswer(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { error } = await supabase.from('instagram_bot_answers').delete().eq('id', id);
  fail('answer', error);
  return jsonResponse({ answers: await listAnswers(supabase) });
}

export async function handleReorderAnswers(request: Request, env: Env, email: string): Promise<Response> {
  const { ids } = await readBody(request);
  const supabase = getSupabase(env);
  const current = await listAnswers(supabase);
  const same = Array.isArray(ids) && ids.length === current.length && new Set(ids).size === ids.length
    && current.every((a) => ids.includes(a.id));
  if (!same) return conflict();
  const moved = (ids as string[])
    .map((id, i) => ({ id, sort_order: (i + 1) * 10 }))
    .filter((a) => current.find((c) => c.id === a.id)!.sort_order !== a.sort_order);
  const results = await Promise.all(moved.map((a) => supabase
    .from('instagram_bot_answers').update({ sort_order: a.sort_order, updated_by: email }).eq('id', a.id)));
  for (const { error } of results) fail('answer order', error);
  return jsonResponse({ answers: await listAnswers(supabase) });
}

// ---------------------------------------------------------------------------
// BGC details
// ---------------------------------------------------------------------------

const DETAIL_COLUMNS =
  'whatsapp_group_url, contact_whatsapp, instagram_url, discord_url, player_count_label, about, version, updated_at, updated_by';

const link = (label: string, pattern: RegExp, hint: string): Reader => (raw) => {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return pattern.test(value) ? { value } : { error: `${label} should look like ${hint}.` };
};

const DETAILS: Record<string, Reader> = {
  whatsapp_group_url: link('The WhatsApp group link', /^https:\/\/chat\.whatsapp\.com\/\S+$/, 'https://chat.whatsapp.com/…'),
  contact_whatsapp: (raw) => {
    const digits = String(raw ?? '').replace(/\D/g, '').replace(/^0+/, '');
    const value = digits.length === 10 ? `91${digits}` : digits;
    return /^[1-9]\d{9,14}$/.test(value) && value.length > 10
      ? { value } : { error: 'Enter the WhatsApp number with its country code, like +91 98765 43210.' };
  },
  instagram_url: (raw) => {
    const typed = typeof raw === 'string' ? raw.trim() : '';
    const handle = /^@?([\w.]{1,30})$/.exec(typed)?.[1];
    return link('The Instagram link', /^https:\/\/\S+$/, 'https://instagram.com/… or @name')(
      handle ? `https://instagram.com/${handle}` : typed);
  },
  discord_url: (raw) => (typeof raw === 'string' && raw.trim()
    ? link('The Discord link', /^https:\/\/\S+$/, 'https://discord.gg/…')(raw) : { value: null }),
  player_count_label: text('The player count', 1, 20),
  about: text('About BGC', 1, 600),
};

async function loadDetails(supabase: SupabaseClient) {
  const { data, error } = await supabase.from('community_details').select(DETAIL_COLUMNS).single();
  fail('details', error);
  return data;
}

export async function handleGetDetails(env: Env): Promise<Response> {
  return jsonResponse({ details: await loadDetails(getSupabase(env)) });
}

export async function handleUpdateDetails(request: Request, env: Env, email: string): Promise<Response> {
  const body = await readBody(request);
  const read = readFields(body, DETAILS);
  if ('error' in read) return wrong(read.error);
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('community_details')
    .update({ ...read.fields, updated_by: email }).eq('id', true).eq('version', Number(body.version) || 0)
    .select('version').maybeSingle();
  fail('details', error);
  if (!data) return conflict();
  clearCommunityCache();
  return jsonResponse({ details: await loadDetails(supabase) });
}

// ---------------------------------------------------------------------------
// Try it, and what the bot knows about an event
// ---------------------------------------------------------------------------

/** Answers a pretend DM with the live facts. Never sends and never saves the text. */
export async function handleTryIt(request: Request, env: Env): Promise<Response> {
  const read = text('Your message', 1, 1000)((await readBody(request)).message);
  if ('error' in read) return wrong(read.error);
  const supabase = getSupabase(env);
  const [settings, bot, knowledge] = await Promise.all([
    loadSettings(supabase), describeBot(supabase, env), loadKnowledge(supabase, env),
  ]);
  if (bot.today.cost_usd >= settings.daily_budget_usd) {
    return jsonResponse({ error: 'The bot has reached today\'s spending limit. Raise it in Settings, or try again tomorrow.' }, 409);
  }
  const { decision, usage } = await decideReply(env, {
    settings, knowledge, referral: null, introduce: true,
    chat: [{ from: 'customer', text: read.value as string, sentAt: new Date(), open: true }],
  });
  if (usage) {
    await rpc(supabase, 'instagram_record_usage', {
      p_input_tokens: usage.inputTokens, p_cached_tokens: usage.cachedTokens,
      p_output_tokens: usage.outputTokens, p_cost_usd: usage.costUsd,
    });
  }
  switch (decision.action) {
    case 'reply': return jsonResponse({ result: 'reply', text: decision.text });
    case 'ignore': return jsonResponse({ result: 'ignore' });
    case 'hand_off': return jsonResponse({ result: 'hand_off', reason_code: decision.code, reason: decision.reason });
    case 'retry': return jsonResponse({ error: 'Claude is busy right now. Try again in a minute.' }, 503);
  }
}

export async function handleEventPreview(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const now = new Date();
  const events = await loadUpcomingEvents(supabase, now);
  if (!events.ok) return jsonResponse({ error: 'Couldn\'t load this event just now. Try again.' }, 503);
  const event = events.data.find((e) => e.id === id);
  return jsonResponse({ text: event ? renderEvent(event, siteUrl(env), now) : null });
}
