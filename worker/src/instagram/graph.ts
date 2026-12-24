// The only file that knows Instagram's host, API version and response shapes.
// The token travels in the Authorization header, so it never lands in a URL,
// except on the two token endpoints, which accept it only as a parameter.

const API = 'https://graph.instagram.com';
const VERSION = 'v27.0';
const TIMEOUT_MS = 5_000;

export const MAX_MESSAGE_BYTES = 1000;

/** What the bot needs Instagram to tell us about. */
const WEBHOOK_FIELDS = 'messages,messaging_postbacks,message_edit';
export const LOGIN_SCOPES = 'instagram_business_basic,instagram_business_manage_messages';

export type GraphFailure =
  /** The token is expired or revoked: only a reconnect helps. */
  | 'token'
  /** Instagram said no: nothing was sent. */
  | 'rejected'
  /** No clear answer: a POST may or may not have gone through. */
  | 'unclear';

export type GraphResult<T> =
  | { ok: true; data: T }
  | { ok: false; kind: GraphFailure; message: string };

async function call<T>(url: string, init: RequestInit = {}): Promise<GraphResult<T>> {
  let res: Response;
  let body: any;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    body = await res.json().catch(() => null);
  } catch (err) {
    // Never the message: a fetch error can quote the URL.
    return { ok: false, kind: 'unclear', message: err instanceof Error ? err.name : 'no response' };
  }
  if (res.ok && body && !body.error) return { ok: true, data: body as T };
  const code = body?.error?.code;
  const kind: GraphFailure = code === 190 ? 'token' : res.ok || res.status >= 500 ? 'unclear' : 'rejected';
  const subcode = body?.error?.error_subcode;
  return { ok: false, kind, message: `HTTP ${res.status}${code ? ` code ${code}` : ''}${subcode ? `/${subcode}` : ''}` };
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Instagram's docs show some replies wrapped in `data: [...]` and some not. */
function unwrap<T>(body: T | { data?: T[] }): T {
  const data = (body as { data?: T[] }).data;
  return Array.isArray(data) && data.length > 0 ? data[0] : (body as T);
}

export async function sendText(
  token: string,
  accountId: string,
  igUserId: string,
  text: string,
): Promise<GraphResult<{ message_id?: string }>> {
  return call(`${API}/${VERSION}/${accountId}/messages`, {
    method: 'POST',
    headers: { ...bearer(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient: { id: igUserId }, message: { text } }),
  });
}

export interface PastMessage { mid: string; fromCustomer: boolean; text: string; sentAt: Date }

/** Up to 20 earlier messages, oldest first. Instagram serves no more than that. */
export async function fetchPastMessages(token: string, igUserId: string): Promise<PastMessage[]> {
  const query = new URLSearchParams({
    platform: 'instagram',
    user_id: igUserId,
    fields: 'messages.limit(20){id,created_time,from,message}',
  });
  const res = await call<{
    data?: Array<{ messages?: { data?: Array<{ id: string; created_time?: string; from?: { id?: string }; message?: string }> } }>;
  }>(`${API}/${VERSION}/me/conversations?${query}`, { headers: bearer(token) });
  if (!res.ok) {
    console.warn(`[instagram] past messages not loaded: ${res.message}`);
    return [];
  }
  return (res.data.data?.[0]?.messages?.data ?? [])
    .map((m) => ({
      mid: m.id,
      fromCustomer: m.from?.id === igUserId,
      text: m.message ?? '',
      // "2022-07-12T19:11:07+0000": Date needs the colon in the offset.
      sentAt: new Date((m.created_time ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2')),
    }))
    .filter((m) => m.mid && m.text.trim() && !Number.isNaN(m.sentAt.getTime()))
    .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
}

export async function fetchUsername(token: string, igUserId: string): Promise<string | null> {
  const res = await call<{ username?: string }>(
    `${API}/${VERSION}/${encodeURIComponent(igUserId)}?fields=username`,
    { headers: bearer(token) },
  );
  return res.ok ? unwrap(res.data).username ?? null : null;
}

export async function fetchOwnAccount(token: string): Promise<GraphResult<{ user_id: string; username: string }>> {
  const res = await call<{ user_id?: string | number; username?: string }>(
    `${API}/${VERSION}/me?fields=user_id,username`,
    { headers: bearer(token) },
  );
  if (!res.ok) return res;
  const me = unwrap(res.data);
  if (!me.user_id) return { ok: false, kind: 'rejected', message: 'no account in reply' };
  return { ok: true, data: { user_id: String(me.user_id), username: me.username ?? '' } };
}

export async function subscribeToMessages(token: string, accountId: string): Promise<GraphResult<unknown>> {
  return call(`${API}/${VERSION}/${accountId}/subscribed_apps?subscribed_fields=${WEBHOOK_FIELDS}`, {
    method: 'POST',
    headers: bearer(token),
  });
}

export function loginUrl(appId: string, redirectUri: string, state: string): string {
  const query = new URLSearchParams({
    client_id: appId, redirect_uri: redirectUri, response_type: 'code', scope: LOGIN_SCOPES, state,
  });
  return `https://www.instagram.com/oauth/authorize?${query}`;
}

export interface LongLivedToken { token: string; expiresAt: Date }

function toLongLived(
  res: GraphResult<{ access_token?: string; expires_in?: number }>,
): GraphResult<LongLivedToken> {
  if (!res.ok) return res;
  const { access_token, expires_in } = res.data;
  if (!access_token || !expires_in) return { ok: false, kind: 'rejected', message: 'no token in reply' };
  return { ok: true, data: { token: access_token, expiresAt: new Date(Date.now() + expires_in * 1000) } };
}

/** Sign-in code → 1-hour token → 60-day token. */
export async function exchangeCode(
  app: { id: string; secret: string },
  redirectUri: string,
  code: string,
): Promise<GraphResult<LongLivedToken>> {
  const form = new URLSearchParams({
    client_id: app.id, client_secret: app.secret, grant_type: 'authorization_code', redirect_uri: redirectUri, code,
  });
  const short = await call<{ access_token?: string }>('https://api.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!short.ok) return short;
  const shortToken = unwrap(short.data).access_token;
  if (!shortToken) return { ok: false, kind: 'rejected', message: 'no token in reply' };
  const query = new URLSearchParams({
    grant_type: 'ig_exchange_token', client_secret: app.secret, access_token: shortToken,
  });
  return toLongLived(await call(`${API}/access_token?${query}`));
}

/** Only works while the token is unexpired and at least 24 hours old. */
export async function refreshToken(token: string): Promise<GraphResult<LongLivedToken>> {
  const query = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token });
  return toLongLived(await call(`${API}/refresh_access_token?${query}`));
}
