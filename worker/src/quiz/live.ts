// Finding and opening quiz rooms from the Worker.
import type { Env } from '../index';
import { cleanCode, CODE_LETTERS, type QuizContent } from './protocol';
import type { QuizRoom } from './room';

export function roomFor(env: Env, code: string): DurableObjectStub<QuizRoom> {
  // Rooms stay near Bengaluru, whoever happens to open one first.
  return env.QUIZ_ROOM.get(env.QUIZ_ROOM.idFromName(code), { locationHint: 'apac' });
}

function randomCode(): string {
  const picks = crypto.getRandomValues(new Uint32Array(4));
  return Array.from(picks, (n) => CODE_LETTERS[n % CODE_LETTERS.length]).join('');
}

/** Opens a room under a code nobody is using. */
export async function openRoom(env: Env, content: QuizContent, o: { kind: 'live' | 'practice'; session_id: string | null }): Promise<string> {
  for (let i = 0; i < 6; i++) {
    const code = randomCode();
    const result = await roomFor(env, code).create(content, { ...o, code });
    if (result.ok) return code;
  }
  throw new Error('No free quiz code');
}

/**
 * GET /api/quiz/live?code=KLMT, upgraded to a WebSocket. index.ts returns this
 * as it is: copying the response, as it does for every other route, would drop
 * the connection.
 */
export async function handleQuizSocket(url: URL, request: Request, env: Env): Promise<Response> {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
  const code = cleanCode(url.searchParams.get('code') ?? '');
  if (code.length !== 4 || !env.QUIZ_ROOM) return new Response('Not found', { status: 404 });
  return roomFor(env, code).fetch(request);
}
