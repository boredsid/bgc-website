// Google's sign-in and Calendar endpoints. Nothing here throws: every outcome
// is a Result, sorted by what the caller has to do about it.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const TIMEOUT_MS = 10_000;

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';

export type FailureKind =
  | 'sign_in' // a person has to connect again
  | 'not_found'
  | 'changed' // someone edited or answered the invite since we read it
  | 'refused' // Google won't accept what we sent, e.g. a bad address
  | 'failed'; // worth trying again later

export type Result<T> = { ok: true; data: T } | { ok: false; kind: FailureKind; message: string };

export interface GoogleClient { id: string; secret: string }

export interface Attendee {
  email: string;
  responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted';
  organizer?: boolean;
  self?: boolean;
  [key: string]: unknown;
}

export interface CalendarEvent {
  id: string;
  etag?: string;
  status?: string;
  htmlLink?: string;
  attendees?: Attendee[];
}

async function send(url: string, init: RequestInit): Promise<{ status: number; body: any } | null> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* an error page, not JSON */ }
    return { status: res.status, body };
  } catch (err) {
    console.error('[google-calendar] no reply from Google:', err instanceof Error ? err.name : 'error');
    return null;
  }
}

const noReply = { ok: false, kind: 'failed', message: 'Google did not reply' } as const;

export function signInUrl(client: GoogleClient, redirectUri: string, state: string, account: string): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `openid email ${CALENDAR_SCOPE}`,
    // Both are needed for Google to hand over a lasting sign-in every time.
    access_type: 'offline',
    prompt: 'consent',
    login_hint: account,
    state,
  }).toString();
  return url.toString();
}

async function tokenRequest(client: GoogleClient, fields: Record<string, string>): Promise<Result<any>> {
  const res = await send(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...fields }).toString(),
  });
  if (!res) return noReply;
  if (res.status === 200 && typeof res.body?.access_token === 'string') return { ok: true, data: res.body };
  const code = String(res.body?.error ?? `HTTP ${res.status}`);
  return { ok: false, kind: code === 'invalid_grant' ? 'sign_in' : 'failed', message: code };
}

export interface SignIn { refreshToken: string; email: string; verified: boolean; scopes: string[] }

export async function exchangeCode(client: GoogleClient, redirectUri: string, code: string): Promise<Result<SignIn>> {
  const res = await tokenRequest(client, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!res.ok) return res;
  const { refresh_token, id_token, scope } = res.data;
  if (typeof refresh_token !== 'string' || typeof id_token !== 'string') {
    return { ok: false, kind: 'failed', message: 'Google left out part of the sign-in' };
  }
  try {
    // Straight from Google over HTTPS, so its signature needs no separate check.
    const payload = id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    return {
      ok: true,
      data: {
        refreshToken: refresh_token,
        email: String(claims.email ?? '').toLowerCase(),
        verified: claims.email_verified === true,
        scopes: String(scope ?? '').split(' '),
      },
    };
  } catch {
    return { ok: false, kind: 'failed', message: 'Google sent an unreadable sign-in' };
  }
}

export async function refreshAccessToken(client: GoogleClient, refreshToken: string): Promise<Result<string>> {
  const res = await tokenRequest(client, { grant_type: 'refresh_token', refresh_token: refreshToken });
  return res.ok ? { ok: true, data: res.data.access_token } : res;
}

/** Best effort: the saved copy is deleted either way. */
export async function revokeToken(token: string): Promise<void> {
  await send(REVOKE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
  });
}

function failure(status: number, body: any): Result<never> {
  const reason = String(body?.error?.errors?.[0]?.reason ?? body?.error?.status ?? '');
  // Never the full message: Google's can quote a guest's address.
  const message = `HTTP ${status}${reason ? ` ${reason}` : ''}`;
  if (status === 401 || reason === 'insufficientPermissions') return { ok: false, kind: 'sign_in', message };
  if (status === 404 || status === 410) return { ok: false, kind: 'not_found', message };
  if (status === 409 || status === 412) return { ok: false, kind: 'changed', message };
  if (status === 400) return { ok: false, kind: 'refused', message };
  return { ok: false, kind: 'failed', message };
}

async function calendar<T>(token: string, method: string, path: string, body?: unknown, etag?: string): Promise<Result<T>> {
  const res = await send(`${EVENTS_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(etag ? { 'If-Match': etag } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res) return noReply;
  return res.status >= 200 && res.status < 300 ? { ok: true, data: res.body as T } : failure(res.status, res.body);
}

export const getEvent = (token: string, id: string) => calendar<CalendarEvent>(token, 'GET', `/${id}`);

export const insertEvent = (token: string, body: object) =>
  calendar<CalendarEvent>(token, 'POST', '?sendUpdates=all', body);

/**
 * With an etag, Google refuses the change if a guest has answered since we read the event.
 * Without `email`, only guests on Google Calendar get the change: others hear about it by email.
 */
export const patchEvent = (token: string, id: string, body: object, etag?: string, email = true) =>
  calendar<CalendarEvent>(token, 'PATCH', `/${id}?sendUpdates=${email ? 'all' : 'none'}`, body, etag);

export const deleteEvent = (token: string, id: string) =>
  calendar<null>(token, 'DELETE', `/${id}?sendUpdates=all`);
