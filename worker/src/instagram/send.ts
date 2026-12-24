import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { splitForInstagram } from './checks';
import { markNeedsReconnect, type Connection } from './connection';
import { sendText } from './graph';
import { rpc } from './settings';

// Sending one saved reply, whoever wrote it. Never sent again on failure: a
// repeated message is worse than a person checking.

export type SendOutcome =
  | 'sent'
  /** Instagram turned it down. Nothing went out. */
  | 'rejected'
  /** No clear answer from Instagram: it may have gone out. */
  | 'unclear'
  /** The first of two messages went out, the second didn't. */
  | 'partial';

/** The row must already be marked as 'sending'. */
export async function sendReply(
  supabase: SupabaseClient,
  env: Env,
  connection: Connection,
  reply: { id: string; igUserId: string; text: string },
): Promise<SendOutcome> {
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
    const rejected = i === 0 && res.kind !== 'unclear';
    await finish(rejected ? 'failed' : 'unclear', mids);
    if (res.kind === 'token') await markNeedsReconnect(supabase, env, 'Instagram no longer accepts the sign-in.');
    if (i > 0) return 'partial';
    if (rejected) return 'rejected';
    return (await replyStatus(supabase, reply.id)) === 'sent' ? 'sent' : 'unclear';
  }
  await finish('sent', mids);
  return 'sent';
}

/** An echo can prove a reply arrived even when our own request timed out. */
export async function replyStatus(supabase: SupabaseClient, replyId: string): Promise<string | undefined> {
  const { data } = await supabase.from('instagram_messages').select('status').eq('id', replyId).maybeSingle();
  return data?.status;
}

/** Why a chat needs a person after the bot's own reply didn't make it. */
export const FAILED_SEND: Record<Exclude<SendOutcome, 'sent'>, { code: string; reason: string }> = {
  rejected: { code: 'send_failed', reason: 'Instagram didn\'t accept the bot\'s reply.' },
  unclear: { code: 'send_failed', reason: 'The bot\'s reply may not have gone out.' },
  // Not 'send_failed': the first half's echo would clear that.
  partial: { code: 'system_error', reason: 'Only the first part of the bot\'s reply went out.' },
};
