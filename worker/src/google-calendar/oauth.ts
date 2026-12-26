import type { Env } from '../index';
import { randomHex, sha256Hex } from '../secret-box';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { CALENDAR_SCOPE, exchangeCode, revokeToken, signInUrl } from './api';
import { CALENDAR_ACCOUNT, googleClient, saveConnection } from './connection';

// "Connect Google Calendar": Admin asks for a sign-in address, someone signs in
// as hello@ on Google, and Google sends them back to the callback below.

const ADMIN_SETTINGS_URL = 'https://admin.boardgamecompany.in/events/calendar';
// Registered in Google, which needs an exact match.
const CALLBACK_URL = 'https://api.boardgamecompany.in/api/google/oauth/callback';
const STATE_MINUTES = 10;

/** Shown by the settings page as a plain sentence. */
export type ConnectResult = 'connected' | 'cancelled' | 'expired' | 'wrong_account' | 'missing_permission' | 'failed';

export async function handleCalendarConnect(env: Env, adminEmail: string): Promise<Response> {
  const client = googleClient(env);
  if (!client) return jsonResponse({ error: 'Google Calendar isn\'t set up on the server yet, so it can\'t be connected.' }, 503);

  const state = randomHex(32);
  const { error } = await getSupabase(env)
    .from('google_calendar_connection')
    .update({
      state_hash: await sha256Hex(state),
      state_expires_at: new Date(Date.now() + STATE_MINUTES * 60_000).toISOString(),
      state_created_by: adminEmail,
    })
    .eq('id', true);
  if (error) {
    console.error('[google-calendar] could not start sign-in:', error.message);
    return jsonResponse({ error: 'Couldn\'t start the Google sign-in. Try again.' }, 500);
  }
  return jsonResponse({ url: signInUrl(client, CALLBACK_URL, state, CALENDAR_ACCOUNT) });
}

/** `onConnected` runs in the background, to send invites that were waiting. */
export async function handleCalendarCallback(request: Request, env: Env, onConnected: () => void): Promise<Response> {
  let result: ConnectResult = 'failed';
  try {
    result = await finishSignIn(new URL(request.url), env);
    if (result === 'connected') onConnected();
  } catch (err) {
    console.error('[google-calendar] sign-in failed', err);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${ADMIN_SETTINGS_URL}?google=${result}`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

async function finishSignIn(url: URL, env: Env): Promise<ConnectResult> {
  const client = googleClient(env);
  const state = url.searchParams.get('state');
  if (!client || !state) return 'failed';

  // Checking the state and using it up are one step, so it works once.
  const supabase = getSupabase(env);
  const { data: claimed, error } = await supabase
    .from('google_calendar_connection')
    .update({ state_hash: null, state_expires_at: null })
    .eq('state_hash', await sha256Hex(state))
    .gt('state_expires_at', new Date().toISOString())
    .select('state_created_by')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!claimed) return 'expired';

  const code = url.searchParams.get('code');
  if (!code) return url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed';

  const signIn = await exchangeCode(client, CALLBACK_URL, code);
  if (!signIn.ok) {
    console.error(`[google-calendar] sign-in exchange failed: ${signIn.message}`);
    return 'failed';
  }
  const { refreshToken, email, verified, scopes } = signIn.data;
  if (!verified || email !== CALENDAR_ACCOUNT) {
    await revokeToken(refreshToken);
    return 'wrong_account';
  }
  // Google lets people untick a permission and still finish signing in.
  if (!scopes.includes(CALENDAR_SCOPE)) return 'missing_permission';

  await saveConnection(supabase, env, refreshToken, claimed.state_created_by);
  return 'connected';
}
