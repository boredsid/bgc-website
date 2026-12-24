import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchPastMessages, fetchUsername } from './graph';
import type { Connection } from './connection';
import type { ChatLine, Referral } from './prompt';
import { rpc } from './settings';

// Reads and writes of one chat. Anything two messages could race over is a
// database function in migration 045, not code here.

const CHAT_LINES = 30;

export interface OpenMessage {
  id: string;
  seq: number;
  thread_id: string;
  kind: 'text' | 'media' | 'story' | 'unsupported';
  sent_at: string;
}

export async function getMessage(supabase: SupabaseClient, id: string): Promise<OpenMessage | null> {
  const { data, error } = await supabase
    .from('instagram_messages').select('id, seq, thread_id, kind, sent_at').eq('id', id).maybeSingle();
  if (error) throw new Error(`instagram message: ${error.message}`);
  return data as OpenMessage | null;
}

/** Close this message and any unanswered ones before it. */
export async function closeMessages(
  supabase: SupabaseClient, message: OpenMessage, status: 'answered' | 'handed_off' | 'ignored',
): Promise<void> {
  const { error } = await supabase
    .from('instagram_messages')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('thread_id', message.thread_id).eq('direction', 'in').eq('status', 'received').lte('seq', message.seq);
  if (error) throw new Error(`instagram messages: ${error.message}`);
}

/** First contact: fetch who they are and what was said before the bot knew them. Runs once per chat. */
export async function loadPast(supabase: SupabaseClient, connection: Connection, message: OpenMessage): Promise<void> {
  const { data: thread, error } = await supabase
    .from('instagram_threads').select('ig_user_id, history_loaded_at').eq('id', message.thread_id).single();
  if (error) throw new Error(`instagram chat: ${error.message}`);
  if (thread.history_loaded_at) return;

  const [past, username] = await Promise.all([
    fetchPastMessages(connection.token, thread.ig_user_id),
    fetchUsername(connection.token, thread.ig_user_id),
  ]);
  // Only what came before this message: a newer one still has its own webhook
  // coming, and filing it here would make that look like a repeat. Instagram
  // rounds these times down to the second.
  const cutoff = Math.floor(Date.parse(message.sent_at) / 1000) * 1000;
  const earlier = past.filter((m) => m.sentAt.getTime() < cutoff);

  // Our side's latest message goes in as a teammate's reply, so the bot stays
  // out of a conversation someone is already having.
  const lastOurs = earlier.filter((m) => !m.fromCustomer).at(-1);
  if (lastOurs) {
    await rpc(supabase, 'instagram_record_echo', {
      p_ig_user_id: thread.ig_user_id, p_mid: lastOurs.mid, p_kind: 'text', p_text: lastOurs.text,
      p_sent_at: lastOurs.sentAt.toISOString(),
    });
  }
  const rows = earlier.filter((m) => m !== lastOurs).map((m) => ({
    thread_id: message.thread_id, mid: m.mid, kind: 'text', text: m.text, sent_at: m.sentAt.toISOString(),
    // 'ignored', because these must not count as newer messages to answer.
    ...(m.fromCustomer
      ? { direction: 'in', author: 'customer', status: 'ignored' }
      : { direction: 'out', author: 'teammate', status: 'sent' }),
  }));
  if (rows.length) {
    const { error: saveError } = await supabase
      .from('instagram_messages').upsert(rows, { onConflict: 'mid', ignoreDuplicates: true });
    if (saveError) throw new Error(`instagram past messages: ${saveError.message}`);
  }
  const { error: markError } = await supabase
    .from('instagram_threads')
    .update({ history_loaded_at: new Date().toISOString(), ...(username ? { username } : {}) })
    .eq('id', message.thread_id);
  if (markError) throw new Error(`instagram chat: ${markError.message}`);
}

const PLACEHOLDER = { media: '(sent a photo, video, voice note or shared post)', unsupported: '(sent something Instagram can\'t show us)' };

export async function loadChat(
  supabase: SupabaseClient, threadId: string,
): Promise<{ chat: ChatLine[]; referral: Referral | null; introduce: boolean }> {
  const [messages, thread] = await Promise.all([
    supabase
      .from('instagram_messages').select('author, kind, text, status, sent_at')
      .eq('thread_id', threadId)
      .in('status', ['received', 'answered', 'handed_off', 'ignored', 'sent', 'unclear'])
      .order('sent_at', { ascending: false }).order('seq', { ascending: false }).limit(CHAT_LINES),
    supabase.from('instagram_threads').select('referral').eq('id', threadId).single(),
  ]);
  if (messages.error || thread.error) throw new Error(`instagram chat: ${(messages.error ?? thread.error)!.message}`);

  const rows = messages.data.reverse();
  const chat = rows.flatMap((m): ChatLine[] => {
    const note = PLACEHOLDER[m.kind as keyof typeof PLACEHOLDER];
    const text = [note, m.text].filter(Boolean).join(' ');
    // An unsent message leaves an empty row behind.
    return text ? [{ from: m.author, text, sentAt: new Date(m.sent_at), open: m.status === 'received' }] : [];
  });
  const onStory = rows.some((m) => m.kind === 'story' && m.status === 'received');
  const lastOurs = chat.filter((l) => l.from !== 'customer').at(-1);
  return {
    chat,
    referral: onStory ? { type: 'story' } : (thread.data.referral as Referral | null),
    introduce: lastOurs?.from !== 'bot',
  };
}
