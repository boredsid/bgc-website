import type { Env } from '../index';
import { handleInstagramConnect, handleInstagramDisconnect } from '../instagram/oauth';
import { jsonResponse } from '../validation';
import {
  handleDeleteThread, handleDiscardDraft, handleGetThread, handleListThreads, handleOverview,
  handleReplyToThread, handleSendDraft, handleUpdateThread,
} from './instagram-inbox';
import {
  handleCreateAnswer, handleDeleteAnswer, handleEventPreview, handleGetDetails, handleGetSettings,
  handleListAnswers, handleReorderAnswers, handleTryIt, handleUpdateAnswer, handleUpdateDetails, handleUpdateSettings,
} from './instagram-settings';

// Everything under /api/admin/instagram. Full admins only: index.ts sends guest
// admins elsewhere before this is reached.

type Handler = (c: { id: string; url: URL; request: Request; env: Env; email: string }) => Promise<Response>;

const ID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

export const INSTAGRAM_ROUTES: Array<[method: string, path: string, handler: Handler]> = [
  ['GET', 'overview', ({ env }) => handleOverview(env)],
  ['GET', 'threads', ({ url, env }) => handleListThreads(url, env)],
  ['GET', `threads/${ID}`, ({ id, env }) => handleGetThread(id, env)],
  ['PATCH', `threads/${ID}`, ({ id, request, env, email }) => handleUpdateThread(id, request, env, email)],
  ['DELETE', `threads/${ID}`, ({ id, env }) => handleDeleteThread(id, env)],
  ['POST', `threads/${ID}/reply`, ({ id, request, env, email }) => handleReplyToThread(id, request, env, email)],
  ['POST', `messages/${ID}/send`, ({ id, request, env, email }) => handleSendDraft(id, request, env, email)],
  ['POST', `messages/${ID}/discard`, ({ id, env, email }) => handleDiscardDraft(id, env, email)],
  ['GET', 'settings', ({ env }) => handleGetSettings(env)],
  ['PATCH', 'settings', ({ request, env, email }) => handleUpdateSettings(request, env, email)],
  ['GET', 'answers', ({ env }) => handleListAnswers(env)],
  ['POST', 'answers', ({ request, env, email }) => handleCreateAnswer(request, env, email)],
  ['PUT', 'answers/order', ({ request, env, email }) => handleReorderAnswers(request, env, email)],
  ['PATCH', `answers/${ID}`, ({ id, request, env, email }) => handleUpdateAnswer(id, request, env, email)],
  ['DELETE', `answers/${ID}`, ({ id, env }) => handleDeleteAnswer(id, env)],
  ['GET', 'details', ({ env }) => handleGetDetails(env)],
  ['PATCH', 'details', ({ request, env, email }) => handleUpdateDetails(request, env, email)],
  ['POST', 'try', ({ request, env }) => handleTryIt(request, env)],
  ['GET', `event-preview/${ID}`, ({ id, env }) => handleEventPreview(id, env)],
  ['POST', 'connect', ({ request, env, email }) => handleInstagramConnect(request, env, email)],
  ['POST', 'disconnect', ({ env, email }) => handleInstagramDisconnect(env, email)],
];

/** Null when the address isn't one of ours. */
export async function handleInstagramAdmin(url: URL, request: Request, env: Env, email: string): Promise<Response | null> {
  const path = /^\/api\/admin\/instagram\/(.+)$/.exec(url.pathname)?.[1];
  if (!path) return null;
  let known = false;
  for (const [method, pattern, handler] of INSTAGRAM_ROUTES) {
    const match = new RegExp(`^${pattern}$`).exec(path);
    if (!match) continue;
    known = true;
    if (method !== request.method) continue;
    try {
      return await handler({ id: match[1] ?? '', url, request, env, email });
    } catch (err) {
      console.error(`[instagram] admin ${method} ${pattern.replace(ID, ':id')} failed`, err);
      return jsonResponse({ error: 'Something went wrong. Try again in a minute.' }, 500);
    }
  }
  return known ? jsonResponse({ error: 'Method not allowed' }, 405) : jsonResponse({ error: 'Not found' }, 404);
}
