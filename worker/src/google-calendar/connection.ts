import type { SupabaseClient } from '@supabase/supabase-js';
import { sendCalendarAlertEmail } from '../email';
import type { Env } from '../index';
import { seal, unseal } from '../secret-box';
import { refreshAccessToken, revokeToken, type GoogleClient } from './api';

// The hello@ sign-in, encrypted at rest. Nothing outside this file reads the
// stored columns, and no endpoint returns them.

/** The only account that may send invites. */
export const CALENDAR_ACCOUNT = 'hello@boardgamecompany.in';

const KEY = 'GOOGLE_CALENDAR_TOKEN_KEY';

/** Null until the Worker's Google secrets are set. */
export function googleClient(env: Env): GoogleClient | null {
  const id = env.GOOGLE_CALENDAR_CLIENT_ID?.trim();
  const secret = env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim();
  if (!id || !secret || (env.GOOGLE_CALENDAR_TOKEN_KEY ?? '').trim().length < 32) return null;
  return { id, secret };
}

export type ConnectionStatus = 'not_connected' | 'connected' | 'needs_reconnect';

interface Row {
  account_email: string | null;
  token_ciphertext: string | null;
  token_iv: string | null;
  status: ConnectionStatus;
  last_error: string | null;
  connected_at: string | null;
}

async function readRow(supabase: SupabaseClient): Promise<Row> {
  const { data, error } = await supabase
    .from('google_calendar_connection')
    .select('account_email, token_ciphertext, token_iv, status, last_error, connected_at')
    .single();
  if (error || !data) throw new Error(`google calendar connection: ${error?.message ?? 'missing'}`);
  return data as Row;
}

const stamp = () => new Date().toISOString();

async function writeRow(supabase: SupabaseClient, fields: Record<string, unknown>): Promise<void> {
  const { error } = await supabase
    .from('google_calendar_connection')
    .update({ ...fields, updated_at: stamp() })
    .eq('id', true);
  if (error) throw new Error(`google calendar connection: ${error.message}`);
}

/** What Admin may see. */
export async function connectionSummary(supabase: SupabaseClient) {
  const { account_email, status, last_error, connected_at } = await readRow(supabase);
  return { account_email, status, last_error, connected_at };
}

export async function saveConnection(supabase: SupabaseClient, env: Env, refreshToken: string, connectedBy: string): Promise<void> {
  const { ciphertext, iv } = await seal(refreshToken, env.GOOGLE_CALENDAR_TOKEN_KEY, KEY);
  await writeRow(supabase, {
    account_email: CALENDAR_ACCOUNT,
    token_ciphertext: ciphertext,
    token_iv: iv,
    status: 'connected',
    last_error: null,
    last_checked_at: stamp(),
    connected_by: connectedBy,
    connected_at: stamp(),
  });
}

export async function disconnect(supabase: SupabaseClient, env: Env): Promise<void> {
  const row = await readRow(supabase);
  await writeRow(supabase, { token_ciphertext: null, token_iv: null, status: 'not_connected', last_error: null });
  if (!row.token_ciphertext || !row.token_iv) return;
  try {
    await revokeToken(await unseal({ ciphertext: row.token_ciphertext, iv: row.token_iv }, env.GOOGLE_CALENDAR_TOKEN_KEY, KEY));
  } catch (err) {
    console.error('[google-calendar] could not tell Google about the disconnect', err);
  }
}

/** Stops the syncing until someone connects again, and tells the team once. */
export async function markNeedsReconnect(supabase: SupabaseClient, env: Env, why: string): Promise<void> {
  const { data, error } = await supabase
    .from('google_calendar_connection')
    .update({ status: 'needs_reconnect', last_error: why, updated_at: stamp() })
    .eq('id', true)
    .eq('status', 'connected')
    .select('status');
  if (error) throw new Error(`google calendar connection: ${error.message}`);
  if (data?.length) await sendCalendarAlertEmail(env);
}

/** A short-lived token for calling Google, or null if there's no working connection right now. */
export async function getAccessToken(supabase: SupabaseClient, env: Env): Promise<string | null> {
  const client = googleClient(env);
  if (!client) return null;
  const row = await readRow(supabase);
  if (row.status !== 'connected' || !row.token_ciphertext || !row.token_iv) return null;

  let refreshToken: string;
  try {
    refreshToken = await unseal({ ciphertext: row.token_ciphertext, iv: row.token_iv }, env.GOOGLE_CALENDAR_TOKEN_KEY, KEY);
  } catch (err) {
    console.error('[google-calendar] stored sign-in could not be read', err);
    await markNeedsReconnect(supabase, env, 'The saved Google sign-in could not be read.');
    return null;
  }

  const res = await refreshAccessToken(client, refreshToken);
  if (res.ok) return res.data;
  console.error(`[google-calendar] could not renew access: ${res.message}`);
  if (res.kind === 'sign_in') await markNeedsReconnect(supabase, env, 'Google no longer accepts the sign-in.');
  return null;
}

/** Daily. Google drops a sign-in nobody has used for six months; this counts as using it. */
export async function checkConnection(supabase: SupabaseClient, env: Env): Promise<void> {
  if (await getAccessToken(supabase, env)) await writeRow(supabase, { last_checked_at: stamp() });
}
