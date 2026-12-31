import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { eventDateIst } from '../guild';
import { splitForInstagram } from '../instagram/checks';
import { getConnection } from '../instagram/connection';
import { FAILED_SEND, sendReply, type SendOutcome } from '../instagram/send';
import { loadSettings, rpc } from '../instagram/settings';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';

// The team's side of the DMs: who is waiting, drafts to approve, and replies
// typed in Admin. Instagram's own user IDs never leave the worker.

const THREAD_COLUMNS =
  'id, username, status, reason_code, reason, paused_until, last_customer_at, last_human_at, last_bot_at, reply_window_ends_at, needs_human_since, handled_at, handled_by, updated_at';
const MESSAGE_COLUMNS = 'id, seq, thread_id, author, kind, text, status, sent_by, sent_at';
/** Not shown: replies being written, thrown away, or never sent by the bot. */
const SHOWN = ['received', 'answered', 'handed_off', 'ignored', 'draft', 'sending', 'sent', 'failed', 'unclear'];

const PER_VIEW = 60;
const PER_CARD = 8;

interface ThreadRow {
  id: string;
  username: string | null;
  status: 'bot' | 'needs_human' | 'human';
  reason_code: string | null;
  reason: string | null;
  paused_until: string | null;
  last_customer_at: string | null;
  last_human_at: string | null;
  last_bot_at: string | null;
  reply_window_ends_at: string | null;
  needs_human_since: string | null;
  handled_at: string | null;
  handled_by: string | null;
  updated_at: string;
}

interface MessageRow {
  id: string; seq: number; thread_id: string; author: string; kind: string;
  text: string | null; status: string; sent_by: string | null; sent_at: string;
}

function must<T>(what: string, res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data as T;
}

const time = (iso: string | null) => (iso ? Date.parse(iso) : 0);

/** A teammate has this chat, and the person has written again since anyone answered. */
function wroteAgain(t: ThreadRow): boolean {
  return t.status === 'human'
    && time(t.last_customer_at) > Math.max(time(t.last_human_at), time(t.last_bot_at), time(t.handled_at));
}

const windowOpen = (t: ThreadRow) => time(t.reply_window_ends_at) > Date.now();

/** Everyone waiting on us. The Instagram page and Home both read this, so they always agree. */
async function loadWaiting(supabase: SupabaseClient): Promise<ThreadRow[]> {
  const [handedOver, withTeammate] = await Promise.all([
    supabase.from('instagram_threads').select(THREAD_COLUMNS)
      .eq('status', 'needs_human').order('needs_human_since').limit(200),
    supabase.from('instagram_threads').select(THREAD_COLUMNS)
      .eq('status', 'human').order('updated_at', { ascending: false }).limit(200),
  ]);
  return [
    ...must('waiting chats', handedOver) as ThreadRow[],
    ...(must('teammate chats', withTeammate) as ThreadRow[]).filter(wroteAgain)
      .sort((a, b) => time(a.last_customer_at) - time(b.last_customer_at)),
  ];
}

async function loadDraftThreadIds(supabase: SupabaseClient): Promise<string[]> {
  const rows = must('drafts', await supabase
    .from('instagram_messages').select('thread_id').eq('status', 'draft').order('seq').limit(200));
  return (rows as Array<{ thread_id: string }>).map((r) => r.thread_id);
}

const publicMessage = (m: MessageRow) => ({
  id: m.id, from: m.author, kind: m.kind, text: m.text, status: m.status, sent_by: m.sent_by, sent_at: m.sent_at,
});

/** Oldest first. Past messages are filed late, so the arrival number isn't enough. */
const inOrder = (a: MessageRow, b: MessageRow) => time(a.sent_at) - time(b.sent_at) || a.seq - b.seq;

function publicThread(t: ThreadRow, messages: MessageRow[], limit: number) {
  // A draft is written after the message it answers, whatever its clock says.
  const draft = messages.find((m) => m.status === 'draft');
  const said = messages.filter((m) => m.status !== 'draft').sort(inOrder);
  return {
    ...t,
    wrote_again: wroteAgain(t),
    can_reply: windowOpen(t),
    draft: draft ? { id: draft.id, text: draft.text } : null,
    messages: said.slice(-limit).map(publicMessage),
    has_more: said.length > limit,
  };
}

async function withMessages(supabase: SupabaseClient, threads: ThreadRow[]) {
  if (!threads.length) return [];
  const rows = must('messages', await supabase
    .from('instagram_messages').select(MESSAGE_COLUMNS)
    .in('thread_id', threads.map((t) => t.id)).in('status', SHOWN)
    .order('seq', { ascending: false }).limit(1000)) as MessageRow[];
  const byThread = new Map<string, MessageRow[]>();
  for (const m of rows) byThread.set(m.thread_id, [...(byThread.get(m.thread_id) ?? []), m]);
  return threads.map((t) => publicThread(t, byThread.get(t.id) ?? [], PER_CARD));
}

/** Mode, connection and today's numbers. Never the token. */
export async function describeBot(supabase: SupabaseClient, env: Env) {
  const [settings, connection, usage] = await Promise.all([
    loadSettings(supabase),
    supabase.from('instagram_connection')
      .select('status, username, connected_by, connected_at, token_expires_at, last_error').single(),
    supabase.from('instagram_usage_daily')
      .select('messages_in, replies_sent, hand_offs, cost_usd').eq('day', eventDateIst(new Date().toISOString())).maybeSingle(),
  ]);
  const today = must('usage', usage) as { messages_in: number; replies_sent: number; hand_offs: number; cost_usd: number } | null;
  return {
    mode: settings.mode,
    connection: must('connection', connection) as {
      status: 'not_connected' | 'connected' | 'needs_reconnect';
      username: string | null; connected_by: string | null; connected_at: string | null;
      token_expires_at: string | null; last_error: string | null;
    },
    claude_ready: Boolean(env.ANTHROPIC_API_KEY?.trim()),
    today: {
      messages_in: today?.messages_in ?? 0,
      replies_sent: today?.replies_sent ?? 0,
      hand_offs: today?.hand_offs ?? 0,
      cost_usd: Number(today?.cost_usd ?? 0),
      budget_usd: settings.daily_budget_usd,
    },
  };
}

export async function handleOverview(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const [bot, waiting, drafts] = await Promise.all([describeBot(supabase, env), loadWaiting(supabase), loadDraftThreadIds(supabase)]);
  return jsonResponse({ ...bot, counts: { needs: waiting.length, drafts: drafts.length } });
}

/** GET threads?view=needs|drafts|handled, or ?q=username across all of them. */
export async function handleListThreads(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const search = (url.searchParams.get('q') ?? '').trim().replace(/^@/, '');
  if (search) {
    // Instagram names only use letters, numbers, dots and underscores.
    if (!/^[\w.]{1,30}$/.test(search)) return jsonResponse({ threads: [] });
    const found = must('search', await supabase.from('instagram_threads').select(THREAD_COLUMNS)
      .ilike('username', `%${search.replace(/_/g, '\\_')}%`).order('updated_at', { ascending: false }).limit(20));
    return jsonResponse({ threads: await withMessages(supabase, found as ThreadRow[]) });
  }

  const view = url.searchParams.get('view') ?? 'needs';
  if (view === 'needs') {
    return jsonResponse({ threads: await withMessages(supabase, (await loadWaiting(supabase)).slice(0, PER_VIEW)) });
  }
  const draftIds = await loadDraftThreadIds(supabase);
  if (view === 'drafts') {
    const rows = draftIds.length ? must('draft chats', await supabase
      .from('instagram_threads').select(THREAD_COLUMNS).in('id', draftIds.slice(0, PER_VIEW))) as ThreadRow[] : [];
    // The one who has waited longest first.
    rows.sort((a, b) => draftIds.indexOf(a.id) - draftIds.indexOf(b.id));
    return jsonResponse({ threads: await withMessages(supabase, rows) });
  }
  const recent = must('recent chats', await supabase.from('instagram_threads').select(THREAD_COLUMNS)
    .in('status', ['bot', 'human']).order('updated_at', { ascending: false }).limit(PER_VIEW * 2)) as ThreadRow[];
  const handled = recent.filter((t) => !wroteAgain(t) && !draftIds.includes(t.id)).slice(0, PER_VIEW);
  return jsonResponse({ threads: await withMessages(supabase, handled) });
}

async function loadThread(supabase: SupabaseClient, id: string): Promise<ThreadRow | null> {
  return must('chat', await supabase.from('instagram_threads').select(THREAD_COLUMNS).eq('id', id).maybeSingle());
}

const gone = () => jsonResponse({ error: 'This chat isn\'t saved here any more.' }, 404);
const changed = () => jsonResponse({
  error: 'This chat has changed since you opened it. Have a look at the latest messages first.', code: 'chat_changed',
}, 409);

export async function handleGetThread(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const thread = await loadThread(supabase, id);
  if (!thread) return gone();
  const rows = must('messages', await supabase.from('instagram_messages').select(MESSAGE_COLUMNS)
    .eq('thread_id', id).in('status', SHOWN).order('seq', { ascending: false }).limit(300)) as MessageRow[];
  return jsonResponse({ thread: publicThread(thread, rows, 300) });
}

type ThreadAction = 'mark_handled' | 'hand_to_bot' | 'pause';

export async function handleUpdateThread(id: string, request: Request, env: Env, email: string): Promise<Response> {
  const body = await readBody(request);
  const action = body.action as ThreadAction;
  if (!['mark_handled', 'hand_to_bot', 'pause'].includes(action)) return jsonResponse({ error: 'Choose what to do with this chat.' }, 400);

  const supabase = getSupabase(env);
  const thread = await loadThread(supabase, id);
  if (!thread) return gone();
  // Someone may have written while this page was open: don't file that unread.
  if (action === 'mark_handled' && body.seen !== thread.updated_at) return changed();

  const now = new Date().toISOString();
  const settled = { needs_human_since: null, alerted_at: null, reason_code: null, reason: null };
  const fields = {
    // Hands the next message back to the bot, unless a teammate has the chat.
    mark_handled: { ...settled, status: thread.status === 'human' ? 'human' : 'bot', handled_at: now, handled_by: email },
    hand_to_bot: { ...settled, status: 'bot', paused_until: null, handled_at: now, handled_by: email },
    // No end time: the bot stays out until someone hands it back.
    pause: { ...settled, status: 'human', paused_until: null },
  }[action];

  if (action === 'pause') {
    must('drafts', await supabase.from('instagram_messages').update({ status: 'discarded', updated_at: now })
      .eq('thread_id', id).eq('author', 'bot').in('status', ['generating', 'draft']));
    must('messages', await supabase.from('instagram_messages').update({ status: 'handed_off', updated_at: now })
      .eq('thread_id', id).eq('status', 'received'));
  }
  must('chat', await supabase.from('instagram_threads').update({ ...fields, updated_at: now }).eq('id', id));
  return handleGetThread(id, env);
}

/** For "please delete my data". Instagram's own copy is theirs to delete. */
export async function handleDeleteThread(id: string, env: Env): Promise<Response> {
  const deleted = must('chat', await getSupabase(env).from('instagram_threads').delete().eq('id', id).select('id'));
  if (!(deleted as unknown[]).length) return gone();
  console.log(`[instagram] chat=${id} deleted by an admin`);
  return jsonResponse({ ok: true });
}

const TOO_LONG = 'That\'s too long for Instagram. Shorten it to about 1,900 characters, with a blank line or a full stop near the middle.';
const NOT_CONNECTED = 'Instagram isn\'t connected, so this can\'t be sent from here. Reply from the Instagram app, or reconnect in Settings.';
export const WINDOW_CLOSED = 'It\'s been over 24 hours, so reply from the Instagram app.';

function readText(body: Record<string, unknown>): { text: string } | { error: string } {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return { error: 'Type a reply first.' };
  return splitForInstagram(text) ? { text } : { error: TOO_LONG };
}

const NOT_SENT: Record<Exclude<SendOutcome, 'sent'>, string> = {
  rejected: 'Instagram didn\'t accept this message, so nothing was sent. Reply from the Instagram app instead.',
  unclear: 'Instagram didn\'t confirm this one. Check the chat in the Instagram app before sending it again.',
  partial: 'Only the first half went out. Check the chat in the Instagram app and send the rest from there.',
};

export async function handleReplyToThread(id: string, request: Request, env: Env, email: string): Promise<Response> {
  const body = await readBody(request);
  const typed = readText(body);
  if ('error' in typed) return jsonResponse({ error: typed.error }, 400);

  const supabase = getSupabase(env);
  const thread = must('chat', await supabase.from('instagram_threads')
    .select(`${THREAD_COLUMNS}, ig_user_id`).eq('id', id).maybeSingle()) as (ThreadRow & { ig_user_id: string }) | null;
  if (!thread) return gone();
  if (!windowOpen(thread)) return jsonResponse({ error: WINDOW_CLOSED, code: 'window_closed' }, 409);
  if (body.seen !== thread.updated_at) return changed();
  const connection = await getConnection(supabase, env);
  if (!connection) return jsonResponse({ error: NOT_CONNECTED }, 409);

  // Claiming the chat's last-changed time lets only one of two admins through.
  const claimed = must('chat', await supabase.from('instagram_threads').update({ updated_at: new Date().toISOString() })
    .eq('id', id).eq('updated_at', thread.updated_at).select('id')) as unknown[];
  if (!claimed.length) return changed();

  const reply = must('reply', await supabase.from('instagram_messages')
    .insert({ thread_id: id, direction: 'out', author: 'teammate', status: 'sending', text: typed.text, sent_by: email })
    .select('id').single()) as { id: string };
  const outcome = await sendReply(supabase, env, connection, { id: reply.id, igUserId: thread.ig_user_id, text: typed.text });
  if (outcome !== 'sent') return jsonResponse({ error: NOT_SENT[outcome], code: outcome }, 502);
  return handleGetThread(id, env);
}

const DRAFT_BLOCKED: Record<string, string> = {
  newer_message: 'They\'ve written again since this draft, so it wasn\'t sent. The bot is writing a new one.',
  teammate_replied: 'A teammate has already replied, so this draft wasn\'t sent.',
  waiting_for_human: 'This chat is waiting for a person, so the draft wasn\'t sent. It\'s under Needs you.',
  paused: 'The bot is paused in this chat, so the draft wasn\'t sent.',
  window_closed: WINDOW_CLOSED,
};
const DRAFT_GONE = 'Someone has already dealt with this draft.';

async function loadDraft(supabase: SupabaseClient, id: string) {
  return must('draft', await supabase.from('instagram_messages')
    .select('id, thread_id, answers_message_id').eq('id', id).eq('status', 'draft').maybeSingle()) as
    { id: string; thread_id: string; answers_message_id: string | null } | null;
}

export async function handleSendDraft(id: string, request: Request, env: Env, email: string): Promise<Response> {
  const typed = readText(await readBody(request));
  if ('error' in typed) return jsonResponse({ error: typed.error }, 400);

  const supabase = getSupabase(env);
  const [draft, connection] = await Promise.all([loadDraft(supabase, id), getConnection(supabase, env)]);
  if (!draft) return jsonResponse({ error: DRAFT_GONE, code: 'already_handled' }, 409);
  // Before the draft is touched, so it is still there after reconnecting.
  if (!connection) return jsonResponse({ error: NOT_CONNECTED }, 409);

  // One database step decides who sends it, so two admins can't both.
  const begun = await rpc<{ outcome: string; ig_user_id?: string }>(supabase, 'instagram_begin_send', {
    p_reply_id: id, p_text: typed.text, p_sent_by: email,
  });
  if (begun.outcome !== 'send') {
    return jsonResponse({ error: DRAFT_BLOCKED[begun.outcome] ?? DRAFT_GONE, code: begun.outcome }, 409);
  }
  const outcome = await sendReply(supabase, env, connection, { id, igUserId: begun.ig_user_id!, text: typed.text });
  if (outcome !== 'sent') {
    await rpc(supabase, 'instagram_hand_off', {
      p_message_id: draft.answers_message_id, p_reason_code: FAILED_SEND[outcome].code, p_reason: FAILED_SEND[outcome].reason,
    });
    return jsonResponse({ error: NOT_SENT[outcome], code: outcome }, 502);
  }
  return handleGetThread(draft.thread_id, env);
}

/** "Don't send": no reply goes out, and the messages it answered are settled. */
export async function handleDiscardDraft(id: string, env: Env, email: string): Promise<Response> {
  const supabase = getSupabase(env);
  const draft = await loadDraft(supabase, id);
  if (!draft) return jsonResponse({ error: DRAFT_GONE, code: 'already_handled' }, 409);
  const now = new Date().toISOString();
  const discarded = must('draft', await supabase.from('instagram_messages')
    .update({ status: 'discarded', updated_at: now }).eq('id', id).eq('status', 'draft').select('id')) as unknown[];
  if (!discarded.length) return jsonResponse({ error: DRAFT_GONE, code: 'already_handled' }, 409);

  if (draft.answers_message_id) {
    const answered = must('message', await supabase.from('instagram_messages')
      .select('seq').eq('id', draft.answers_message_id).maybeSingle()) as { seq: number } | null;
    if (answered) {
      must('messages', await supabase.from('instagram_messages').update({ status: 'ignored', updated_at: now })
        .eq('thread_id', draft.thread_id).eq('status', 'received').lte('seq', answered.seq));
    }
  }
  must('chat', await supabase.from('instagram_threads')
    .update({ handled_at: now, handled_by: email, updated_at: now }).eq('id', draft.thread_id));
  return handleGetThread(draft.thread_id, env);
}

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

export interface WaitingChat { username: string | null; waiting_since: string }

/**
 * For Home's "Needs you": the same chats as the Instagram page's, longest wait
 * first. One where they wrote again counts from their last message, so writing
 * once more brings back a dismissed callout.
 */
export async function listWaitingChats(supabase: SupabaseClient): Promise<WaitingChat[]> {
  return (await loadWaiting(supabase))
    .map((t) => ({ username: t.username, waiting_since: (t.needs_human_since ?? t.last_customer_at)! }))
    .sort((a, b) => time(a.waiting_since) - time(b.waiting_since));
}

export function summariseWaitingChats(rows: WaitingChat[]) {
  if (!rows.length) return null;
  return {
    count: rows.length,
    oldest_since: rows[0].waiting_since,
    names: rows.flatMap((r) => (r.username ? [r.username] : [])).slice(0, 3),
  };
}
