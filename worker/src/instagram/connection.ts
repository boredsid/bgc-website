import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { raiseAlert } from './alerts';
import { refreshToken, type LongLivedToken } from './graph';

// The Instagram token, encrypted at rest. Nothing outside this file reads the
// stored columns, and no endpoint returns the token.

export interface Connection { accountId: string; token: string }

const DAY_MS = 86_400_000;
const REFRESH_AFTER_DAYS = 7;
const WARN_UNDER_DAYS = 14;

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function tokenKey(env: Env): Promise<CryptoKey> {
  const secret = (env.INSTAGRAM_TOKEN_KEY ?? '').trim();
  if (secret.length < 32) throw new Error('INSTAGRAM_TOKEN_KEY is missing or shorter than 32 characters');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptToken(token: string, env: Env): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await tokenKey(env), new TextEncoder().encode(token));
  return { ciphertext: toBase64(new Uint8Array(data)), iv: toBase64(iv) };
}

export async function decryptToken(ciphertext: string, iv: string, env: Env): Promise<string> {
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(iv) }, await tokenKey(env), fromBase64(ciphertext));
  return new TextDecoder().decode(data);
}

interface ConnectionRow {
  account_id: string | null;
  token_ciphertext: string | null;
  token_iv: string | null;
  token_expires_at: string | null;
  token_refreshed_at: string | null;
  status: 'not_connected' | 'connected' | 'needs_reconnect';
  last_error: string | null;
}

async function readRow(supabase: SupabaseClient): Promise<ConnectionRow> {
  const { data, error } = await supabase
    .from('instagram_connection')
    .select('account_id, token_ciphertext, token_iv, token_expires_at, token_refreshed_at, status, last_error')
    .single();
  if (error || !data) throw new Error(`instagram connection: ${error?.message ?? 'missing'}`);
  return data as ConnectionRow;
}

const stamp = () => new Date().toISOString();

async function writeRow(supabase: SupabaseClient, fields: Record<string, unknown>): Promise<void> {
  const { error } = await supabase
    .from('instagram_connection')
    .update({ ...fields, updated_at: stamp() })
    .eq('id', true);
  if (error) throw new Error(`instagram connection: ${error.message}`);
}

/** The working connection, or null if a person has to (re)connect first. */
export async function getConnection(supabase: SupabaseClient, env: Env): Promise<Connection | null> {
  const row = await readRow(supabase);
  if (row.status !== 'connected' || !row.account_id || !row.token_ciphertext || !row.token_iv) return null;
  if (!row.token_expires_at || Date.parse(row.token_expires_at) <= Date.now()) {
    await markNeedsReconnect(supabase, env, 'The Instagram sign-in ran out.');
    return null;
  }
  try {
    return { accountId: row.account_id, token: await decryptToken(row.token_ciphertext, row.token_iv, env) };
  } catch (err) {
    console.error('[instagram] stored token could not be read', err);
    await markNeedsReconnect(supabase, env, 'The saved Instagram sign-in could not be read.');
    return null;
  }
}

export async function saveConnection(
  supabase: SupabaseClient,
  env: Env,
  account: { id: string; username: string; connectedBy: string },
  token: LongLivedToken,
): Promise<void> {
  const { ciphertext, iv } = await encryptToken(token.token, env);
  await writeRow(supabase, {
    account_id: account.id,
    username: account.username,
    token_ciphertext: ciphertext,
    token_iv: iv,
    token_expires_at: token.expiresAt.toISOString(),
    token_refreshed_at: stamp(),
    status: 'connected',
    last_error: null,
    connected_by: account.connectedBy,
    connected_at: stamp(),
  });
}

export async function clearConnection(supabase: SupabaseClient): Promise<void> {
  await writeRow(supabase, {
    token_ciphertext: null, token_iv: null, token_expires_at: null, token_refreshed_at: null,
    status: 'not_connected', last_error: null,
  });
}

/** Instagram refused the token. Stops all Claude calls until someone reconnects. */
export async function markNeedsReconnect(supabase: SupabaseClient, env: Env, why: string): Promise<void> {
  await writeRow(supabase, { status: 'needs_reconnect', last_error: why });
  await raiseAlert(supabase, env, 'reconnect_needed');
}

/** Daily: renew a token that is a week old. A failure keeps the old one and tries again tomorrow. */
export async function renewTokenIfDue(supabase: SupabaseClient, env: Env): Promise<string> {
  const row = await readRow(supabase);
  if (row.status !== 'connected') return 'not connected';
  const connection = await getConnection(supabase, env);
  if (!connection) return 'expired';
  const refreshedAt = row.token_refreshed_at ?? '';
  if (Date.now() - Date.parse(refreshedAt) < REFRESH_AFTER_DAYS * DAY_MS) return 'not due';

  const res = await refreshToken(connection.token);
  if (res.ok) {
    const { ciphertext, iv } = await encryptToken(res.data.token, env);
    // Matching on the old stamp: if someone reconnected meanwhile, theirs wins.
    const { error } = await supabase
      .from('instagram_connection')
      .update({
        token_ciphertext: ciphertext, token_iv: iv, token_expires_at: res.data.expiresAt.toISOString(),
        token_refreshed_at: stamp(), last_error: null, updated_at: stamp(),
      })
      .eq('id', true)
      .eq('token_refreshed_at', refreshedAt);
    if (error) throw new Error(`instagram connection: ${error.message}`);
    return 'renewed';
  }

  if (res.kind === 'token') {
    await markNeedsReconnect(supabase, env, 'Instagram no longer accepts the sign-in.');
    return 'refused';
  }
  await writeRow(supabase, { last_error: `Renewal failed: ${res.message}` });
  const daysLeft = (Date.parse(row.token_expires_at!) - Date.now()) / DAY_MS;
  if (!row.last_error || daysLeft < WARN_UNDER_DAYS) await raiseAlert(supabase, env, 'renewal_failing');
  return 'failed';
}
