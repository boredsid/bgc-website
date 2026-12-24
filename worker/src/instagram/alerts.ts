import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { sendInstagramAlertEmail } from '../email';
import { loadSettings, rpc } from './settings';

// Emails to the team when the bot needs them. No customer text in any of them.

const ALERTS = {
  reconnect_needed: {
    subject: 'Instagram needs reconnecting',
    body: 'The Instagram bot has lost its connection, so it has stopped replying. New DMs are waiting for a person.\n\nOpen the bot\'s settings and tap Connect Instagram.',
  },
  renewal_failing: {
    subject: 'Instagram connection is not renewing',
    body: 'The bot still works, but its Instagram connection could not be renewed today. It tries again every day.\n\nIf this email keeps coming, open the bot\'s settings and tap Reconnect.',
  },
  claude_credits: {
    subject: 'The bot has run out of Claude credits',
    body: 'Claude turned down a request because the account has no credits left. The bot has stopped replying, and new DMs are waiting for a person.\n\nAdd credits in the Claude Console to start it again.',
  },
  claude_key: {
    subject: 'The bot\'s Claude key is not working',
    body: 'Claude did not accept the API key, so the bot has stopped replying. New DMs are waiting for a person.\n\nThe key needs replacing in the worker\'s secrets (ANTHROPIC_API_KEY).',
  },
  daily_budget: {
    subject: 'The bot reached today\'s spending limit',
    body: 'New DMs go to a person until midnight, Bangalore time.\n\nYou can raise the limit in the bot\'s settings.',
  },
} as const;

export type AlertKind = keyof typeof ALERTS;

async function recipients(supabase: SupabaseClient): Promise<string[]> {
  return (await loadSettings(supabase)).alert_emails;
}

/** At most one email of each kind a day. Never throws: an alert must not break a reply. */
export async function raiseAlert(supabase: SupabaseClient, env: Env, kind: AlertKind): Promise<void> {
  try {
    if (!(await rpc<boolean>(supabase, 'instagram_mark_alert', { p_kind: kind }))) return;
    await sendInstagramAlertEmail({ ...ALERTS[kind], page: 'settings' }, await recipients(supabase), env);
  } catch (err) {
    console.error(`[instagram] alert ${kind} failed`, err);
  }
}

/** One email covering every chat that started waiting since the last one. */
export async function sendWaitingDigest(supabase: SupabaseClient, env: Env): Promise<number> {
  const { data, error } = await supabase
    .from('instagram_threads')
    .select('id, username')
    .eq('status', 'needs_human')
    .is('alerted_at', null)
    .order('needs_human_since')
    .limit(50);
  if (error) throw new Error(`instagram digest: ${error.message}`);
  if (!data?.length) return 0;

  const n = data.length;
  const names = data.filter((t) => t.username).slice(0, 10).map((t) => `@${t.username}`);
  const more = n - names.length;
  const sent = await sendInstagramAlertEmail({
    subject: n === 1 ? 'An Instagram chat needs a reply' : `${n} Instagram chats need a reply`,
    body: [
      'The bot left these for a person:',
      ...names,
      ...(more > 0 ? [names.length ? `and ${more} more` : `${more} ${more === 1 ? 'person' : 'people'}`] : []),
    ].join('\n'),
    page: 'inbox',
  }, await recipients(supabase), env);
  // Left unmarked on failure, so the next run tries again.
  if (!sent) return 0;
  const { error: markError } = await supabase
    .from('instagram_threads')
    .update({ alerted_at: new Date().toISOString() })
    .in('id', data.map((t) => t.id));
  if (markError) throw new Error(`instagram digest: ${markError.message}`);
  return n;
}
