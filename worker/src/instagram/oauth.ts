import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { clearConnection, saveConnection } from './connection';
import { exchangeCode, fetchOwnAccount, loginUrl, subscribeToMessages } from './graph';

// "Connect Instagram": Admin asks for a sign-in address, the person signs in on
// Instagram, and Instagram sends them back to the callback below.

const ADMIN_SETTINGS_URL = 'https://admin.boardgamecompany.in/people/instagram/settings';
// Registered in Meta, which needs an exact match. Fixed, because Admin can reach
// this Worker through more than one hostname.
const CALLBACK_URL = 'https://api.boardgamecompany.in/api/instagram/oauth/callback';

/** Shown by the settings page as a plain sentence. */
type ConnectResult = 'connected' | 'cancelled' | 'expired' | 'wrong_account' | 'failed';

async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

function config(env: Env) {
  const appId = env.INSTAGRAM_APP_ID?.trim();
  const secret = env.INSTAGRAM_APP_SECRET?.trim();
  const accountId = env.INSTAGRAM_ACCOUNT_ID?.trim();
  if (!appId || !secret || !accountId || (env.INSTAGRAM_TOKEN_KEY ?? '').trim().length < 32) return null;
  return { app: { id: appId, secret }, accountId };
}

export async function handleInstagramConnect(env: Env, adminEmail: string): Promise<Response> {
  const cfg = config(env);
  if (!cfg) return jsonResponse({ error: 'Instagram isn\'t set up on the server yet, so it can\'t be connected.' }, 503);

  const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
  const { error } = await getSupabase(env)
    .from('instagram_oauth_states')
    .insert({ state_hash: await sha256Hex(state), created_by: adminEmail });
  if (error) {
    console.error('[instagram] could not start sign-in:', error.message);
    return jsonResponse({ error: 'Couldn\'t start the Instagram sign-in. Try again.' }, 500);
  }
  return jsonResponse({ url: loginUrl(cfg.app.id, CALLBACK_URL, state) });
}

export async function handleInstagramCallback(request: Request, env: Env): Promise<Response> {
  let result: ConnectResult = 'failed';
  try {
    result = await finishSignIn(new URL(request.url), env);
  } catch (err) {
    console.error('[instagram] sign-in failed', err);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${ADMIN_SETTINGS_URL}?instagram=${result}`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

async function finishSignIn(url: URL, env: Env): Promise<ConnectResult> {
  const cfg = config(env);
  const state = url.searchParams.get('state');
  if (!cfg || !state) return 'failed';

  // Marking it used and checking it are one step, so a state works once.
  const supabase = getSupabase(env);
  const now = new Date().toISOString();
  const { data: claimed, error } = await supabase
    .from('instagram_oauth_states')
    .update({ used_at: now })
    .eq('state_hash', await sha256Hex(state))
    .is('used_at', null)
    .gt('expires_at', now)
    .select('created_by')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!claimed) return 'expired';

  const code = url.searchParams.get('code')?.replace(/#_$/, '');
  if (!code) return url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed';

  const token = await exchangeCode(cfg.app, CALLBACK_URL, code);
  if (!token.ok) {
    console.error(`[instagram] token exchange failed: ${token.message}`);
    return 'failed';
  }
  const account = await fetchOwnAccount(token.data.token);
  if (!account.ok) {
    console.error(`[instagram] account check failed: ${account.message}`);
    return 'failed';
  }
  if (account.data.user_id !== cfg.accountId) return 'wrong_account';

  const subscribed = await subscribeToMessages(token.data.token, account.data.user_id);
  if (!subscribed.ok) {
    console.error(`[instagram] could not subscribe to messages: ${subscribed.message}`);
    return 'failed';
  }
  await saveConnection(
    supabase, env,
    { id: account.data.user_id, username: account.data.username, connectedBy: claimed.created_by },
    token.data,
  );
  return 'connected';
}

/** Forget the token and switch the bot off. */
export async function handleInstagramDisconnect(env: Env, adminEmail: string): Promise<Response> {
  const supabase = getSupabase(env);
  const { error } = await supabase
    .from('instagram_bot_settings')
    .update({ mode: 'off', updated_by: adminEmail })
    .eq('id', true);
  if (error) {
    console.error('[instagram] disconnect failed:', error.message);
    return jsonResponse({ error: 'Couldn\'t disconnect Instagram. Try again.' }, 500);
  }
  await clearConnection(supabase);
  return jsonResponse({ ok: true });
}
