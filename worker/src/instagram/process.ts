import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { raiseAlert, sendWaitingDigest } from './alerts';
import { splitForInstagram } from './checks';
import { getConnection, markNeedsReconnect, renewTokenIfDue, type Connection } from './connection';
import { sendText } from './graph';
import { loadKnowledge } from './knowledge';
import { decideReply } from './reply';
import { loadSettings, rpc } from './settings';
import { closeMessages, getMessage, loadChat, loadPast, type OpenMessage } from './threads';

// One DM from "saved" to "answered or handed to a person". Whatever goes wrong,
// the message stays open and the 10-minute sweep picks it up.
// Logs carry our own row IDs and outcomes, never what anyone wrote.

const MINUTE_MS = 60_000;
/** A worker still busy with a message is left alone for this long. */
const STUCK_AFTER_MS = 2 * MINUTE_MS;
/** Past this, a bot reply would feel odd: give it to a person. */
const TOO_LATE_AFTER_MS = 30 * MINUTE_MS;

interface Claim { outcome: string; reply_id?: string; attempt?: number }

/** Never throws. `wait` gives them a moment to finish typing. */
export async function processMessage(env: Env, messageId: string, { wait }: { wait: boolean }): Promise<string> {
  const started = Date.now();
  let outcome: string;
  try {
    outcome = await answer(getSupabase(env), env, messageId, wait);
  } catch (err) {
    outcome = 'error';
    console.error(`[instagram] message=${messageId} failed`, err);
  }
  console.log(`[instagram] message=${messageId} outcome=${outcome} ms=${Date.now() - started}`);
  return outcome;
}

async function answer(supabase: SupabaseClient, env: Env, messageId: string, wait: boolean): Promise<string> {
  const [settings, message] = await Promise.all([loadSettings(supabase), getMessage(supabase, messageId)]);
  if (!message) return 'not_found';
  if (settings.mode === 'off') {
    // Filed, so switching the bot on doesn't answer yesterday's messages.
    await closeMessages(supabase, message, 'ignored');
    return 'off';
  }

  const [connection] = await Promise.all([
    connectAndLoadPast(supabase, env, message),
    wait ? new Promise((done) => setTimeout(done, settings.reply_wait_seconds * 1000)) : null,
  ]);

  const handOff = async (code: string, reason: string): Promise<string> => {
    await rpc(supabase, 'instagram_hand_off', { p_message_id: messageId, p_reason_code: code, p_reason: reason });
    return `hand_off:${code}`;
  };

  const claim = await rpc<Claim>(supabase, 'instagram_claim_turn', { p_message_id: messageId });
  switch (claim.outcome) {
    case 'claimed': break;
    case 'off': await closeMessages(supabase, message, 'ignored'); return 'off';
    // A person has this chat. Their next reply marks it answered.
    case 'paused':
    case 'waiting_for_human': await closeMessages(supabase, message, 'handed_off'); return claim.outcome;
    case 'teammate_replied': await closeMessages(supabase, message, 'answered'); return claim.outcome;
    case 'window_closed': return handOff('other', 'This arrived too late for the bot to answer.');
    case 'gave_up': return handOff('system_error', 'The bot tried a few times and couldn\'t answer.');
    case 'person_limit': return handOff('limit_reached', 'The bot reached its daily reply limit for this person.');
    case 'budget':
      await raiseAlert(supabase, env, 'daily_budget');
      return handOff('limit_reached', 'The bot reached today\'s spending limit.');
    // newer_message, already_handled, not_found: someone else has it.
    default: return claim.outcome;
  }

  if (message.kind === 'media' || message.kind === 'unsupported') {
    return handOff('attachment', 'They sent a photo, video, voice note or shared post.');
  }
  if (!connection) return handOff('not_connected', 'Instagram isn\'t connected, so the bot can\'t reply.');

  const [knowledge, chat] = await Promise.all([
    loadKnowledge(supabase, env, new Date()),
    loadChat(supabase, message.thread_id),
  ]);
  const { decision, usage } = await decideReply(env, { settings, knowledge, ...chat });
  if (usage) {
    await rpc(supabase, 'instagram_record_usage', {
      p_input_tokens: usage.inputTokens, p_cached_tokens: usage.cachedTokens,
      p_output_tokens: usage.outputTokens, p_cost_usd: usage.costUsd,
    });
  }

  switch (decision.action) {
    case 'retry': return `retry_later attempt=${claim.attempt}`;
    case 'ignore':
      await closeMessages(supabase, message, 'ignored');
      await supabase.from('instagram_messages').update({ status: 'discarded' }).eq('id', claim.reply_id).eq('status', 'generating');
      return 'ignored';
    case 'hand_off':
      if (decision.alert) await raiseAlert(supabase, env, decision.alert);
      return handOff(decision.code, decision.reason);
  }

  // The last look: a teammate, a newer message or the off switch may have got in first.
  const send = await rpc<{ outcome: string; ig_user_id?: string }>(supabase, 'instagram_begin_send', {
    p_reply_id: claim.reply_id, p_text: decision.text,
  });
  if (send.outcome !== 'send') return send.outcome;
  return deliver(supabase, env, connection, { id: claim.reply_id!, igUserId: send.ig_user_id!, text: decision.text }, handOff);
}

async function connectAndLoadPast(supabase: SupabaseClient, env: Env, message: OpenMessage): Promise<Connection | null> {
  const connection = await getConnection(supabase, env);
  if (connection) {
    // Worth having, not worth losing the reply over.
    await loadPast(supabase, connection, message)
      .catch((err) => console.warn(`[instagram] message=${message.id} past not loaded`, err));
  }
  return connection;
}

async function deliver(
  supabase: SupabaseClient,
  env: Env,
  connection: Connection,
  reply: { id: string; igUserId: string; text: string },
  handOff: (code: string, reason: string) => Promise<string>,
): Promise<string> {
  const finish = (status: string, mids: string[]) =>
    rpc(supabase, 'instagram_finish_send', { p_reply_id: reply.id, p_status: status, p_mids: mids });

  const mids: string[] = [];
  const parts = splitForInstagram(reply.text) ?? [reply.text];
  for (const [i, part] of parts.entries()) {
    const res = await sendText(connection.token, connection.accountId, reply.igUserId, part);
    if (res.ok) {
      if (res.data.message_id) mids.push(res.data.message_id);
      continue;
    }
    console.error(`[instagram] reply=${reply.id} part=${i + 1}/${parts.length} not sent: ${res.message}`);
    // Never sent again: a repeated message is worse than a person checking.
    await finish(i === 0 && res.kind !== 'unclear' ? 'failed' : 'unclear', mids);
    if (res.kind === 'token') await markNeedsReconnect(supabase, env, 'Instagram no longer accepts the sign-in.');
    // Not 'send_failed': the first half's echo would clear that.
    if (i > 0) return handOff('system_error', 'Only the first part of the bot\'s reply went out.');
    if (res.kind === 'unclear' && (await replyStatus(supabase, reply.id)) === 'sent') return 'sent';
    return handOff('send_failed', res.kind === 'unclear'
      ? 'The bot\'s reply may not have gone out.'
      : 'Instagram didn\'t accept the bot\'s reply.');
  }
  await finish('sent', mids);
  return 'sent';
}

/** An echo can prove a reply arrived even when our own request timed out. */
async function replyStatus(supabase: SupabaseClient, replyId: string): Promise<string | undefined> {
  const { data } = await supabase.from('instagram_messages').select('status').eq('id', replyId).maybeSingle();
  return data?.status;
}

/** Every 10 minutes: finish what a stopped worker left behind, then tell the team who is waiting. */
export async function sweepInstagram(env: Env): Promise<void> {
  const supabase = getSupabase(env);
  await settleStuckSends(supabase);
  await resumeOpenChats(supabase, env);
  await sendWaitingDigest(supabase, env);
}

async function settleStuckSends(supabase: SupabaseClient): Promise<void> {
  const { data, error } = await supabase
    .from('instagram_messages').select('id, author, answers_message_id')
    .eq('status', 'sending').lt('updated_at', new Date(Date.now() - STUCK_AFTER_MS).toISOString()).limit(50);
  if (error) throw new Error(`instagram sweep: ${error.message}`);
  for (const reply of data) {
    await rpc(supabase, 'instagram_finish_send', { p_reply_id: reply.id, p_status: 'unclear' });
    if (reply.author !== 'bot' || !reply.answers_message_id) continue;
    if ((await replyStatus(supabase, reply.id)) === 'sent') continue;
    await rpc(supabase, 'instagram_hand_off', {
      p_message_id: reply.answers_message_id, p_reason_code: 'send_failed', p_reason: 'The bot\'s reply may not have gone out.',
    });
  }
}

async function resumeOpenChats(supabase: SupabaseClient, env: Env): Promise<void> {
  const { data, error } = await supabase
    .from('instagram_messages').select('id, thread_id, created_at')
    .eq('direction', 'in').eq('status', 'received').order('seq', { ascending: false }).limit(200);
  if (error) throw new Error(`instagram sweep: ${error.message}`);

  // The newest open message speaks for its chat.
  const byChat = new Map<string, (typeof data)[number]>();
  for (const m of data) if (!byChat.has(m.thread_id)) byChat.set(m.thread_id, m);
  const newest = [...byChat.values()];
  if (!newest.length) return;
  const { data: replies, error: repliesError } = await supabase
    .from('instagram_messages').select('answers_message_id')
    .in('answers_message_id', newest.map((m) => m.id)).in('status', ['draft', 'sending']);
  if (repliesError) throw new Error(`instagram sweep: ${repliesError.message}`);
  // A draft is waiting for its approval, not stuck.
  const waiting = new Set(replies.map((r) => r.answers_message_id));

  for (const message of newest) {
    const age = Date.now() - Date.parse(message.created_at);
    if (waiting.has(message.id) || age < STUCK_AFTER_MS) continue;
    if (age < TOO_LATE_AFTER_MS) {
      await processMessage(env, message.id, { wait: false });
    } else {
      await rpc(supabase, 'instagram_hand_off', {
        p_message_id: message.id, p_reason_code: 'system_error', p_reason: 'The bot didn\'t get to this in time.',
      });
    }
  }
}

/** Daily: renew the sign-in and delete old chats. */
export async function runInstagramDailyJobs(env: Env): Promise<void> {
  const supabase = getSupabase(env);
  const [renewal, purge] = await Promise.allSettled([
    renewTokenIfDue(supabase, env),
    rpc<{ messages: number; threads: number }>(supabase, 'instagram_purge'),
  ]);
  if (renewal.status === 'fulfilled') console.log(`[instagram] token renewal: ${renewal.value}`);
  else console.error('[instagram] token renewal failed', renewal.reason);
  if (purge.status === 'fulfilled') console.log(`[instagram] purged messages=${purge.value.messages} chats=${purge.value.threads}`);
  else console.error('[instagram] purge failed', purge.reason);
}
