import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { hmacSha256Hex, timingSafeEqualString } from '../hmac';
import { getSupabase } from '../supabase';
import { processMessage } from './process';
import type { Referral } from './prompt';
import { rpc } from './settings';

// Instagram's webhook. It saves the message, answers 200, then works on a reply
// in the background. A failed save answers 500, so Instagram delivers it again.

const MAX_TEXT = 4000;

interface MessagingEvent {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    is_self?: boolean;
    is_unsupported?: boolean;
    attachments?: Array<{ type?: string }>;
    reply_to?: { mid?: string; story?: { id?: string } };
    referral?: { source?: string; ads_context_data?: { ad_title?: string } };
  };
  message_edit?: { mid?: string; text?: string };
  /** A tapped conversation starter or button; the title is what it said. */
  postback?: { mid?: string; title?: string };
}

const plain = (body: string, status: number) => new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });

/** Meta's one-time check that this address is ours. */
export async function handleInstagramVerify(url: URL, env: Env): Promise<Response> {
  const expected = env.INSTAGRAM_VERIFY_TOKEN?.trim();
  const given = url.searchParams.get('hub.verify_token') ?? '';
  const challenge = url.searchParams.get('hub.challenge');
  if (expected && challenge && url.searchParams.get('hub.mode') === 'subscribe' && (await timingSafeEqualString(given, expected))) {
    return plain(challenge, 200);
  }
  return plain('Forbidden', 403);
}

async function isSigned(rawBody: string, header: string | null, env: Env): Promise<boolean> {
  const secret = (env.INSTAGRAM_WEBHOOK_SECRET || env.INSTAGRAM_APP_SECRET || '').trim();
  if (!secret || !header?.startsWith('sha256=')) return false;
  return timingSafeEqualString(header.slice('sha256='.length), await hmacSha256Hex(secret, rawBody));
}

export async function handleInstagramWebhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const rawBody = await request.text();
  if (!(await isSigned(rawBody, request.headers.get('X-Hub-Signature-256'), env))) {
    console.warn('[instagram] webhook with a bad signature');
    return plain('Forbidden', 403);
  }
  let payload: { object?: string; entry?: Array<{ messaging?: MessagingEvent[] }> };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return plain('Bad request', 400);
  }
  if (payload?.object !== 'instagram') return plain('OK', 200);

  const supabase = getSupabase(env);
  // Newest message per chat: it answers for the ones before it.
  const toAnswer = new Map<string, string>();
  let failed = false;
  for (const event of (payload.entry ?? []).flatMap((e) => e.messaging ?? [])) {
    try {
      const saved = await saveEvent(supabase, event);
      if (saved) toAnswer.set(saved.threadId, saved.messageId);
    } catch (err) {
      failed = true;
      console.error('[instagram] could not save an event', err);
    }
  }
  // Even when another event failed: the redelivery will skip the saved ones.
  for (const messageId of toAnswer.values()) ctx.waitUntil(processMessage(env, messageId, { wait: true }));
  return failed ? plain('Try again', 500) : plain('OK', 200);
}

interface Saved { threadId: string; messageId: string }

/** Returns the message if it now needs an answer. */
async function saveEvent(supabase: SupabaseClient, event: MessagingEvent): Promise<Saved | null> {
  if (event.message_edit?.mid) return saveEdit(supabase, event.message_edit.mid, event.message_edit.text ?? '');

  const sentAt = new Date(event.timestamp || Date.now()).toISOString();
  if (event.postback?.mid && event.postback.title && event.sender?.id) {
    return saveIncoming(supabase, event.sender.id, event.postback.mid, 'text', event.postback.title, sentAt, null);
  }

  const m = event.message;
  // Reactions, seen receipts and tests sent to ourselves.
  if (!m?.mid || m.is_self) return null;
  if (m.is_deleted) {
    await removeUnsent(supabase, m.mid);
    return null;
  }

  const attachments = m.attachments ?? [];
  if (attachments.some((a) => a.type === 'story_mention')) return null;
  const kind = m.is_unsupported ? 'unsupported' : attachments.length ? 'media' : m.reply_to?.story ? 'story' : 'text';
  const text = m.text?.trim() || null;
  if (!text && (kind === 'text' || kind === 'story')) return null;

  if (m.is_echo) {
    if (event.recipient?.id) {
      await rpc(supabase, 'instagram_record_echo', {
        p_ig_user_id: event.recipient.id, p_mid: m.mid, p_kind: kind, p_text: text, p_sent_at: sentAt,
      });
    }
    return null;
  }
  if (!event.sender?.id) return null;
  const title = m.referral?.ads_context_data?.ad_title?.trim().slice(0, 200);
  const referral: Referral | null = m.referral?.source === 'ADS' ? { type: 'ad', ...(title ? { title } : {}) } : null;
  return saveIncoming(supabase, event.sender.id, m.mid, kind, text, sentAt, referral);
}

async function saveIncoming(
  supabase: SupabaseClient, igUserId: string, mid: string, kind: string, text: string | null, sentAt: string, referral: Referral | null,
): Promise<Saved | null> {
  const saved = await rpc<{ thread_id: string; message_id: string; is_new: boolean }>(
    supabase, 'instagram_record_customer_message',
    { p_ig_user_id: igUserId, p_mid: mid, p_kind: kind, p_text: text?.slice(0, MAX_TEXT) ?? null, p_sent_at: sentAt, p_referral: referral },
  );
  return saved.is_new ? { threadId: saved.thread_id, messageId: saved.message_id } : null;
}

const now = () => new Date().toISOString();

/** An edit only matters until we have answered. */
async function saveEdit(supabase: SupabaseClient, mid: string, text: string): Promise<Saved | null> {
  const { data, error } = await supabase
    .from('instagram_messages').update({ text: text.slice(0, MAX_TEXT), updated_at: now() })
    .eq('mid', mid).eq('status', 'received').select('id, thread_id').maybeSingle();
  if (error) throw new Error(`instagram edit: ${error.message}`);
  if (!data) return null;
  // Whatever was being written answers the old wording. Deleted, not discarded,
  // so this message can be answered afresh.
  const { data: dropped, error: dropError } = await supabase
    .from('instagram_messages').delete()
    .eq('answers_message_id', data.id).in('status', ['generating', 'draft']).select('id');
  if (dropError) throw new Error(`instagram edit: ${dropError.message}`);
  // Nothing written yet: the run that is still waiting will read the new text.
  return dropped.length ? { threadId: data.thread_id, messageId: data.id } : null;
}

/** They took a message back: forget what it said and don't answer it. */
async function removeUnsent(supabase: SupabaseClient, mid: string): Promise<void> {
  const { data, error } = await supabase
    .from('instagram_messages').update({ text: null, updated_at: now() }).eq('mid', mid).select('id, status').maybeSingle();
  if (error) throw new Error(`instagram unsend: ${error.message}`);
  if (!data) return;
  const steps = [
    supabase.from('instagram_messages').update({ status: 'ignored' }).eq('id', data.id).eq('status', 'received'),
    supabase.from('instagram_messages').update({ status: 'discarded', updated_at: now() })
      .eq('answers_message_id', data.id).in('status', ['generating', 'draft']),
  ];
  for (const { error: stepError } of await Promise.all(steps)) {
    if (stepError) throw new Error(`instagram unsend: ${stepError.message}`);
  }
}
