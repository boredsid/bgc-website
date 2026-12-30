// Everything under /api/admin/quizzes: writing quizzes, and opening the room
// that plays them. Full admins only: index.ts sends guest admins elsewhere
// before this is reached.
import type { Env } from '../index';
import {
  BOARD_COLS, BOARD_ROWS, cleanCode, CLUES, defaultConfig, isEmptySquare, LOOKS, MAX_CLUE, MAX_OPTIONS, MAX_QUESTIONS, MAX_ROUNDS, MAX_SUBJECT, MAX_TILE,
  modesFor, puzzleOf, questionProblem, readNumber, readyQuestions, roundLabel, roundMinutes, roundProblem,
  type AnswerMode, type QuizContent, type QuizQuestion, type QuizRound, type RoundConfig, type RoundType, type TieBreak,
} from '../quiz/protocol';
import { openRoom, roomFor } from '../quiz/live';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';

const MEDIA_BUCKET = 'quiz-media';
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
/** About five minutes of ordinary MP3. */
const MAX_SOUND_BYTES = 5 * 1024 * 1024;
const SOUND_TYPES: Record<string, string> = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };
/** Rounds whose questions are words on tiles, so there's nowhere for a sound. */
const SILENT: readonly RoundType[] = ['link', 'sequence', 'missing_vowels', 'wall'];
const TYPES: readonly RoundType[] = ['multiple_choice', 'open', 'clue_board', 'link', 'sequence', 'missing_vowels', 'nearest', 'wall', 'pounce'];
const MODES: readonly AnswerMode[] = ['phones', 'buzz', 'aloud'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface SessionRow {
  id: string; code: string; status: 'open' | 'finished'; rounds: string[]; player_count: number; started_at: string; ended_at: string | null;
  is_public: boolean; stats: unknown[];
}
interface ResultRow {
  position: number; place: number; name: string; total: number; round_points: number[];
  piece: number | null; colour: number; members: number; public_name: string | null;
}
interface EventRow { id: string; name: string; date: string; ends_at: string | null; is_online: boolean; venue_name: string | null }
type RoundRow = QuizRound & { position: number; version: number };
export interface QuizRow extends Omit<QuizContent, 'rounds'> {
  event_id: string | null;
  event: EventRow | null;
  rounds: RoundRow[];
  sessions: SessionRow[];
  updated_at: string;
}

class Refusal extends Error {
  constructor(message: string, readonly status = 400, readonly extra: Record<string, unknown> = {}) { super(message); }
}

type Context = { id: string; other: string; url: URL; request: Request; env: Env; email: string };
type Handler = (c: Context) => Promise<Response>;

const ID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

export const QUIZ_ROUTES: Array<[method: string, path: string, handler: Handler]> = [
  ['GET', '', listQuizzes],
  ['POST', '', createQuiz],
  ['POST', '/image', uploadImage],
  ['POST', '/sound', uploadSound],
  ['POST', '/rooms/([A-Z]{4})/ticket', issueTicket],
  ['GET', `/${ID}`, getQuiz],
  ['PATCH', `/${ID}`, updateQuiz],
  ['DELETE', `/${ID}`, deleteQuiz],
  ['POST', `/${ID}/copy`, copyQuiz],
  ['POST', `/${ID}/run`, runQuiz],
  ['GET', `/${ID}/results`, getResults],
  ['PATCH', `/${ID}/results/${ID}`, updateResults],
  ['POST', `/${ID}/rounds`, addRound],
  ['POST', `/${ID}/rounds/order`, reorderRounds],
  ['PATCH', `/${ID}/rounds/${ID}`, saveRound],
  ['DELETE', `/${ID}/rounds/${ID}`, deleteRound],
];

/** Null when the address isn't one of ours. */
export async function handleQuizAdmin(url: URL, request: Request, env: Env, email: string): Promise<Response | null> {
  const path = /^\/api\/admin\/quizzes(\/.*)?$/.exec(url.pathname);
  if (!path) return null;
  const rest = (path[1] ?? '').replace(/\/$/, '');
  let known = false;
  for (const [method, pattern, handler] of QUIZ_ROUTES) {
    const match = new RegExp(`^${pattern}$`).exec(rest);
    if (!match) continue;
    known = true;
    if (method !== request.method) continue;
    try {
      return await handler({ id: match[1] ?? '', other: match[2] ?? '', url, request, env, email });
    } catch (err) {
      if (err instanceof Refusal) return jsonResponse({ error: err.message, ...err.extra }, err.status);
      console.error(`[quiz] admin ${method} ${pattern.replaceAll(ID, ':id')} failed`, err);
      return jsonResponse({ error: 'Something went wrong. Try again in a minute.' }, 500);
    }
  }
  return known ? jsonResponse({ error: 'Method not allowed' }, 405) : jsonResponse({ error: 'Not found' }, 404);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const RPC_MESSAGES: Record<string, [string, number]> = {
  stale: ['Someone else changed this while you had it open. Reload to see their version.', 409],
  round_not_found: ['That round has been deleted.', 404],
  quiz_not_found: ['That quiz has been deleted.', 404],
};

async function rpc<T>(env: Env, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase(env).rpc(name, args);
  if (!error) return data as T;
  const known = Object.entries(RPC_MESSAGES).find(([key]) => error.message.includes(key));
  if (known) throw new Refusal(known[1][0], known[1][1], known[0] === 'stale' ? { reason: 'stale' } : {});
  throw new Error(`${name}: ${error.message}`);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const parsed = (await request.json().catch(() => null)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Refusal('Invalid request body');
  return parsed as Record<string, unknown>;
}

async function loadQuiz(env: Env, id: string): Promise<QuizRow> {
  const [quiz] = await rpc<QuizRow[]>(env, 'quiz_load', { p_quiz_id: id });
  if (!quiz) throw new Refusal('That quiz has been deleted.', 404);
  return quiz;
}

function text(value: unknown, max: number, label: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new Refusal(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new Refusal(`${label} is too long. Keep it under ${max} characters.`);
  return trimmed;
}

/** Or a local copy of the storage, when developing. */
const isUploaded = (url: string) => /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost):\d+\/)/.test(url);

function wholeNumber(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Refusal(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

export function parseConfig(type: RoundType, raw: unknown): RoundConfig {
  if (!raw || typeof raw !== 'object') throw new Refusal('The points and timing are missing.');
  const c = raw as Record<string, unknown>;
  const config: RoundConfig = {
    points_right: wholeNumber(c.points_right, 1, 1000, 'Points for a right answer'),
    points_wrong: wholeNumber(c.points_wrong, 0, 1000, 'Points lost for a wrong answer'),
    seconds: wholeNumber(c.seconds, 5, 300, CLUES[type] ? 'Time for each clue' : 'Time to answer'),
    // Only where everyone races the same clock for the same points.
    speed_bonus: c.speed_bonus === true && (type === 'multiple_choice' || type === 'open'),
  };
  const list = (value: unknown, length: number, what: string): unknown[] => {
    if (!Array.isArray(value) || value.length !== length) throw new Refusal(`${what} are missing.`);
    return value;
  };
  if (CLUES[type]) {
    config.points_wrong = 0;
    config.ladder = list(c.ladder, CLUES[type]!, 'The points for each clue').map((v, i) => wholeNumber(v, 1, 1000, `Points at clue ${i + 1}`));
  }
  if (type === 'nearest') config.points_wrong = 0;
  if (type === 'wall') {
    config.points_wrong = 0;
    config.points_link = wholeNumber(c.points_link, 0, 1000, 'Points for naming a link');
    config.points_all = wholeNumber(c.points_all, 0, 1000, 'Points for getting everything');
  }
  if (type === 'open' && c.uncover_from !== undefined) config.uncover_from = wholeNumber(c.uncover_from, config.points_right, 1000, 'The points a hidden picture starts at');
  if (type === 'clue_board') {
    config.categories = list(c.categories, BOARD_COLS, 'The subjects').map((v, i) => text(v, MAX_SUBJECT, `Subject ${i + 1}`));
    config.values = list(c.values, BOARD_ROWS, 'The values').map((v, i) => wholeNumber(v, 1, 1000, `The value of row ${i + 1}`));
    config.lose_value = c.lose_value === true;
  }
  return config;
}

function parseTieBreak(raw: unknown): TieBreak | null {
  if (raw === null) return null;
  const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const tie = { prompt: text(t.prompt, 300, 'The tie-break question'), answer: text(t.answer, 40, 'The tie-break answer'), unit: text(t.unit, 20, 'The unit') || null };
  if (!tie.prompt && !tie.answer) return null;
  if (!tie.prompt) throw new Refusal('Write the tie-break question.');
  if (readNumber(tie.answer) === null) throw new Refusal('The tie-break answer has to be a number.');
  return tie;
}

/** Half-written questions are fine to save. questionProblem says what's left. */
export function parseQuestions(type: RoundType, raw: unknown): QuizQuestion[] {
  if (!Array.isArray(raw)) throw new Refusal('The questions are missing.');
  if (raw.length > MAX_QUESTIONS) throw new Refusal(`A round can have at most ${MAX_QUESTIONS} questions.`);
  const seen = new Set<string>();
  const squares = new Set<string>();
  const questions = raw.map((item, i) => {
    const unreadable = new Refusal(`Question ${i + 1} couldn't be read.`);
    if (!item || typeof item !== 'object') throw unreadable;
    const q = item as Record<string, unknown>;
    const data = (q.data && typeof q.data === 'object' ? q.data : {}) as Record<string, unknown>;
    let n = `Question ${i + 1}`;
    if (type === 'clue_board') {
      const { col, row } = data as { col: number; row: number };
      if (!Number.isInteger(col) || !Number.isInteger(row) || col < 0 || row < 0 || col >= BOARD_COLS || row >= BOARD_ROWS || squares.has(`${col}.${row}`)) throw unreadable;
      squares.add(`${col}.${row}`);
      n = `Subject ${col + 1}, clue ${row + 1}`;
    }
    // New questions get their id here, so a retried save can't add them twice.
    const id = typeof q.id === 'string' && UUID.test(q.id) && !seen.has(q.id) ? q.id : crypto.randomUUID();
    seen.add(id);
    const image = text(q.image_url, 500, `${n}'s picture`);
    if (image && !isUploaded(image)) throw new Refusal(`${n}'s picture must be uploaded here.`);
    const accept = Array.isArray(q.accept) ? q.accept.map((a) => text(a, 200, `${n}'s other answers`)).filter(Boolean).slice(0, 20) : [];
    const out: QuizQuestion = {
      id, prompt: text(q.prompt, 500, n), answer: text(q.answer, 200, `${n}'s answer`), accept,
      image_url: image || null, note: text(q.note, 500, `${n}'s note`) || null, data: {},
    };
    if (type === 'multiple_choice') {
      const options = Array.isArray(data.options) ? data.options.slice(0, MAX_OPTIONS).map((o) => text(o, 120, `${n}'s options`)) : [];
      const correct = typeof data.correct === 'number' && Number.isInteger(data.correct) && data.correct >= 0 && data.correct < options.length ? data.correct : null;
      out.data = { options, correct };
      out.answer = correct === null ? '' : options[correct];
      out.accept = [];
    }
    if (CLUES[type]) {
      const clues = Array.isArray(data.clues) ? data.clues : [];
      out.data = { clues: Array.from({ length: CLUES[type]! }, (_, c) => text(clues[c], MAX_CLUE, `${n}, clue ${c + 1},`)) };
    }
    if (type === 'missing_vowels') {
      // A shuffle from before the answer changed is dropped.
      const puzzle = text(data.puzzle, 200, `${n}'s letters`);
      out.data = puzzle && puzzleOf({ answer: out.answer, data: { puzzle } }) === puzzle ? { puzzle } : {};
    }
    if (type === 'nearest') {
      const unit = text(data.unit, 20, `${n}'s unit`);
      out.accept = [];
      out.data = unit ? { unit } : {};
    }
    if (type === 'clue_board') out.data = { col: data.col as number, row: data.row as number, ...(data.wager === true ? { wager: true } : {}) };
    if (type === 'open' && data.uncover === true && out.image_url) out.data = { uncover: true };
    if (type === 'wall') {
      const groups = Array.isArray(data.groups) ? (data.groups as Array<Record<string, unknown> | null>) : [];
      out.prompt = ''; out.answer = ''; out.accept = []; out.image_url = null;
      out.data = {
        groups: Array.from({ length: 4 }, (_, g) => {
          const words = Array.isArray(groups[g]?.words) ? (groups[g]!.words as unknown[]) : [];
          return {
            link: text(groups[g]?.link, 120, `${n}, group ${g + 1}`),
            accept: Array.isArray(groups[g]?.accept) ? (groups[g]!.accept as unknown[]).map((a) => text(a, 120, `${n}, group ${g + 1}`)).filter(Boolean).slice(0, 20) : [],
            words: Array.from({ length: 4 }, (_, w) => text(words[w], MAX_TILE, `${n}, group ${g + 1}, tile ${w + 1},`)),
          };
        }),
        shuffle: Number.isInteger(data.shuffle) ? Math.abs(data.shuffle as number) % 10_000 : 0,
      };
    }
    const sound = SILENT.includes(type) ? '' : text(data.sound_url, 500, `${n}'s sound`);
    if (sound && !isUploaded(sound)) throw new Refusal(`${n}'s sound must be uploaded here.`);
    if (sound) out.data.sound_url = sound;
    return out;
  });
  return type === 'clue_board' ? questions.filter((q) => !isEmptySquare(q)) : questions;
}

const problemsIn = (round: Pick<QuizRound, 'type' | 'questions'>) => round.questions.filter((q) => questionProblem(round.type, q) !== null).length;

function summary(quiz: QuizRow) {
  const questions = quiz.rounds.reduce((n, r) => n + r.questions.length, 0);
  const firstUnfinished = quiz.rounds.findIndex((r) => roundProblem(r) !== null || problemsIn(r) > 0);
  return {
    id: quiz.id, name: quiz.name, theme: quiz.theme, look: quiz.look, event_id: quiz.event_id, event: quiz.event, updated_at: quiz.updated_at,
    rounds: quiz.rounds.length, questions,
    minutes: quiz.rounds.reduce((n, r) => n + roundMinutes(r.answer_mode, r.config, r.questions.length, r.type), 0),
    unfinished: quiz.rounds.reduce((n, r) => n + problemsIn(r), 0),
    /** The first round that still needs work, counting from 1. */
    needs_round: firstUnfinished === -1 ? null : {
      id: quiz.rounds[firstUnfinished].id, number: firstUnfinished + 1,
      label: quiz.rounds[firstUnfinished].title || roundLabel(quiz.rounds[firstUnfinished].type, quiz.rounds[firstUnfinished].answer_mode),
      questions: quiz.rounds[firstUnfinished].questions.length, unfinished: problemsIn(quiz.rounds[firstUnfinished]), problem: roundProblem(quiz.rounds[firstUnfinished]),
    },
    ready: quiz.rounds.length > 0 && firstUnfinished === -1,
    live_code: quiz.sessions.find((s) => s.status === 'open')?.code ?? null,
    last_played: quiz.sessions.find((s) => s.status === 'finished')?.started_at ?? null,
  };
}

// ---------------------------------------------------------------------------
// Quizzes
// ---------------------------------------------------------------------------

async function listQuizzes({ url, env }: Context): Promise<Response> {
  const event = url.searchParams.get('event_id');
  if (event && !UUID.test(event)) return jsonResponse({ quizzes: [] });
  const quizzes = await rpc<QuizRow[]>(env, 'quiz_load', event ? { p_event_id: event } : {});
  return jsonResponse({ quizzes: quizzes.map(summary) });
}

async function getQuiz({ id, env }: Context): Promise<Response> {
  const quiz = await loadQuiz(env, id);
  return jsonResponse({ quiz: { ...quiz, live_code: summary(quiz).live_code, last_played: summary(quiz).last_played } });
}

async function eventId(env: Env, value: unknown): Promise<string | null> {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw new Refusal('Pick an event from the list.');
  const { data, error } = await getSupabase(env).from('events').select('id').eq('id', value).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Refusal('That event no longer exists.', 404);
  return value;
}

function parseLook(value: unknown): string {
  if (!LOOKS.some((l) => l.key === value)) throw new Refusal('Pick one of the looks.');
  return value as string;
}

function parseCover(value: unknown): string | null {
  const url = text(value, 500, 'The cover picture');
  if (url && !isUploaded(url)) throw new Refusal('The cover picture must be uploaded here.');
  return url || null;
}

async function createQuiz({ request, env, email }: Context): Promise<Response> {
  const b = await body(request);
  const name = text(b.name, 120, 'The name');
  if (!name) throw new Refusal('Give the quiz a name.');
  const row = {
    name, theme: text(b.theme, 120, 'The theme') || null, look: b.look === undefined ? 'felt' : parseLook(b.look), cover_url: parseCover(b.cover_url),
    event_id: b.event_id === undefined ? null : await eventId(env, b.event_id), created_by: email, updated_by: email,
  };
  const { data, error } = await getSupabase(env).from('quizzes').insert(row).select('id').single();
  if (error) throw new Error(error.message);
  return jsonResponse({ id: (data as { id: string }).id }, 201);
}

async function updateQuiz({ id, request, env, email }: Context): Promise<Response> {
  const b = await body(request);
  const update: Record<string, unknown> = {};
  if (b.name !== undefined) {
    update.name = text(b.name, 120, 'The name');
    if (!update.name) throw new Refusal('Give the quiz a name.');
  }
  if (b.theme !== undefined) update.theme = text(b.theme, 120, 'The theme') || null;
  if (b.look !== undefined) update.look = parseLook(b.look);
  if (b.cover_url !== undefined) update.cover_url = parseCover(b.cover_url);
  if (b.tie_break !== undefined) update.tie_break = parseTieBreak(b.tie_break);
  if (b.event_id !== undefined) update.event_id = await eventId(env, b.event_id);
  if (b.question_on_phones !== undefined) update.question_on_phones = b.question_on_phones === true;
  if (!Object.keys(update).length) throw new Refusal('Nothing to change.');
  const { data, error } = await getSupabase(env).from('quizzes')
    .update({ ...update, updated_by: email, updated_at: new Date().toISOString() }).eq('id', id).select('id').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Refusal('That quiz has been deleted.', 404);
  return jsonResponse({ ok: true });
}

async function deleteQuiz({ id, env }: Context): Promise<Response> {
  const quiz = await loadQuiz(env, id);
  if (await liveCode(env, quiz)) throw new Refusal('This quiz is being played right now. End it first.', 409);
  const { error } = await getSupabase(env).from('quizzes').delete().eq('id', id);
  if (error) throw new Error(error.message);
  return jsonResponse({ ok: true });
}

async function copyQuiz({ id, env, email }: Context): Promise<Response> {
  const quiz = await loadQuiz(env, id);
  const copy = await rpc<string>(env, 'quiz_copy', { p_quiz_id: id, p_name: `${quiz.name} (copy)`.slice(0, 120), p_actor: email });
  return jsonResponse({ id: copy }, 201);
}

const RESULT_COLUMNS = 'position, place, name, total, round_points, piece, colour, members, public_name';

async function loadResults(env: Env, session: string): Promise<ResultRow[]> {
  const { data, error } = await getSupabase(env).from('quiz_results').select(RESULT_COLUMNS).eq('session_id', session).order('position');
  if (error) throw new Error(error.message);
  return data as ResultRow[];
}

/** The last time it was played, or the time asked for with ?session=. */
async function getResults({ id, url, env }: Context): Promise<Response> {
  const quiz = await loadQuiz(env, id);
  const played = quiz.sessions.filter((s) => s.status === 'finished');
  const wanted = url.searchParams.get('session');
  const session = wanted ? played.find((s) => s.id === wanted) : played[0];
  const sessions = played.map(({ id: key, started_at, player_count }) => ({ id: key, started_at, player_count }));
  if (!session) return jsonResponse({ session: null, sessions, results: [] });
  return jsonResponse({ session, sessions, results: await loadResults(env, session.id) });
}

/** Puts a round's points right after the night, or shows the scores on the public page. */
async function updateResults({ id, other, request, env }: Context): Promise<Response> {
  const b = await body(request);
  const session = (await loadQuiz(env, id)).sessions.find((s) => s.id === other && s.status === 'finished');
  if (!session) throw new Refusal('Those scores are gone.', 404);
  const results = await loadResults(env, session.id);

  if (b.is_public !== undefined) {
    if (b.is_public === true && !results.some((r) => r.public_name)) {
      throw new Refusal("No team chose a name for itself, so there's nothing to show without giving away people's names.");
    }
    const { error } = await getSupabase(env).from('quiz_sessions').update({ is_public: b.is_public === true }).eq('id', session.id);
    if (error) throw new Error(error.message);
    return jsonResponse({ ok: true });
  }

  const row = results.find((r) => r.position === b.position);
  if (!row) throw new Refusal('Pick whose score to change.');
  const round = wholeNumber(b.round, 0, Math.max(0, session.rounds.length - 1), 'The round');
  const points = wholeNumber(b.points, -10_000, 10_000, 'The points');
  await rpc(env, 'quiz_session_finish', {
    p_session_id: session.id, p_rounds: session.rounds, p_player_count: session.player_count, p_results: rerank(results, row.position, round, points), p_stats: session.stats,
  });
  return jsonResponse({ results: await loadResults(env, session.id) });
}

/** New places after one score changes. A tie-break still counts between sides that were level before. */
export function rerank(results: ResultRow[], position: number, round: number, points: number): ResultRow[] {
  const next = results.map((r) => {
    const round_points = r.round_points.map((p, i) => (r.position === position && i === round ? points : p));
    return { ...r, round_points, total: round_points.reduce((a, p) => a + p, 0), was: r };
  }).sort((a, b) => b.total - a.total || a.was.position - b.was.position);
  next.forEach((r, i) => {
    const above = next[i - 1];
    const settled = above && above.was.total === r.was.total && above.was.place !== r.was.place;
    r.place = above && above.total === r.total && !settled ? above.place : i + 1;
  });
  return next.map(({ was: _was, ...r }) => r);
}

// ---------------------------------------------------------------------------
// Rounds
// ---------------------------------------------------------------------------

function parseShape(b: Record<string, unknown>): { type: RoundType; mode: AnswerMode } {
  if (!TYPES.includes(b.type as RoundType)) throw new Refusal('Pick a kind of round.');
  if (!MODES.includes(b.answer_mode as AnswerMode)) throw new Refusal('Pick how people answer.');
  const [type, mode] = [b.type as RoundType, b.answer_mode as AnswerMode];
  if (!modesFor(type).includes(mode)) throw new Refusal(type === 'pounce' ? 'Pounce and bounce is always on phones first, then out loud.' : 'This kind of round only works when everyone answers on phones.');
  return { type, mode };
}

async function addRound({ id, request, env, email }: Context): Promise<Response> {
  const { type, mode } = parseShape(await body(request));
  const quiz = await loadQuiz(env, id);
  if (quiz.rounds.length >= MAX_ROUNDS) throw new Refusal(`A quiz can have at most ${MAX_ROUNDS} rounds.`);
  const round = await rpc<string>(env, 'quiz_round_add', {
    p_quiz_id: id, p_type: type, p_answer_mode: mode, p_config: defaultConfig(type, mode), p_actor: email,
  });
  return jsonResponse({ id: round }, 201);
}

async function saveRound({ id, other, request, env, email }: Context): Promise<Response> {
  const b = await body(request);
  const { type, mode } = parseShape(b);
  const quiz = await loadQuiz(env, id);
  const round = quiz.rounds.find((r) => r.id === other);
  if (!round) throw new Refusal('That round has been deleted.', 404);
  if (type !== round.type) throw new Refusal("A round can't change into a different kind. Add a new one instead.");
  const questions = parseQuestions(type, b.questions);
  const saved = await rpc<{ version: number }>(env, 'quiz_round_save', {
    p_round_id: other, p_version: wholeNumber(b.version, 1, 1_000_000, 'The version'), p_type: type, p_answer_mode: mode,
    p_title: text(b.title, 80, 'The round name'), p_config: parseConfig(type, b.config), p_questions: questions, p_actor: email,
  });
  return jsonResponse({ version: saved.version, questions });
}

async function reorderRounds({ id, request, env, email }: Context): Promise<Response> {
  const { ids } = await body(request);
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string' && UUID.test(x))) throw new Refusal('Invalid order.');
  await rpc(env, 'quiz_rounds_reorder', { p_quiz_id: id, p_round_ids: ids, p_actor: email });
  return jsonResponse({ ok: true });
}

async function deleteRound({ id, other, env, email }: Context): Promise<Response> {
  await rpc(env, 'quiz_round_delete', { p_quiz_id: id, p_round_id: other, p_actor: email });
  return jsonResponse({ ok: true });
}

function uploadImage(c: Context): Promise<Response> { return upload(c, IMAGE_TYPES, MAX_IMAGE_BYTES, 'The picture must be a PNG, JPG or WebP.', "That picture couldn't be read.", 'The picture must be under 3 MB.'); }
function uploadSound(c: Context): Promise<Response> { return upload(c, SOUND_TYPES, MAX_SOUND_BYTES, 'The sound must be an MP3, M4A, OGG or WAV.', "That sound couldn't be read.", 'The sound must be under 5 MB. A shorter clip works better anyway.'); }

/** Same shape as the corporate logo upload: { content_type, data_base64 }. */
async function upload({ request, env }: Context, types: Record<string, string>, max: number, wrongType: string, unreadable: string, tooBig: string): Promise<Response> {
  const b = await body(request);
  const ext = types[String(b.content_type)];
  if (!ext || typeof b.data_base64 !== 'string') throw new Refusal(wrongType);
  if (b.data_base64.length > max * 1.4) throw new Refusal(tooBig);
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(b.data_base64), (c) => c.charCodeAt(0));
  } catch {
    throw new Refusal(unreadable);
  }
  if (!bytes.length) throw new Refusal(unreadable);
  if (bytes.length > max) throw new Refusal(tooBig);
  const path = `${crypto.randomUUID()}.${ext}`;
  const storage = getSupabase(env).storage.from(MEDIA_BUCKET);
  const { error } = await storage.upload(path, bytes, { contentType: String(b.content_type) });
  if (error) throw new Error(error.message);
  return jsonResponse({ url: storage.getPublicUrl(path).data.publicUrl });
}

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

/** The code of this quiz's room, if it's still being played. */
async function liveCode(env: Env, quiz: QuizRow): Promise<string | null> {
  const open = quiz.sessions.find((s) => s.status === 'open');
  if (!open) return null;
  const status = await roomFor(env, open.code).status();
  return status && status.quiz_id === quiz.id && status.kind === 'live' && !status.finished ? open.code : null;
}

/** Only finished questions are played. Rounds with none are left out. */
export function playable(quiz: QuizRow): QuizContent {
  return {
    id: quiz.id, name: quiz.event?.name ?? quiz.name, theme: quiz.theme ?? (quiz.event ? quiz.name : null), look: quiz.look,
    // On a video call the shared screen runs behind, so the question has to be on the phone.
    question_on_phones: quiz.question_on_phones || quiz.event?.is_online === true, tie_break: quiz.tie_break ?? null, cover_url: quiz.cover_url ?? null,
    rounds: quiz.rounds
      .map((r) => ({
        id: r.id, type: r.type, answer_mode: r.answer_mode, title: r.title,
        config: r.config.categories ? { ...r.config, categories: r.config.categories.map((c, i) => c.trim() || `Subject ${i + 1}`) } : r.config,
        questions: readyQuestions(r),
      }))
      .filter((r) => r.questions.length > 0),
  };
}

async function runQuiz({ id, request, env, email }: Context): Promise<Response> {
  const b = await body(request);
  const kind = b.kind === 'live' ? 'live' : 'practice';
  const quiz = await loadQuiz(env, id);

  if (kind === 'live') {
    const running = await liveCode(env, quiz);
    if (running) return jsonResponse({ code: running, resumed: true });
  }

  const content = playable(quiz);
  if (!content.rounds.length) throw new Refusal('Write at least one question first.');
  const { unfinished } = summary(quiz);
  const emptyRounds = quiz.rounds.filter((r) => !r.questions.length).length;
  const unnamed = quiz.rounds.filter((r) => r.questions.length && roundProblem(r)).length;
  if (kind === 'live' && unnamed && b.leave_out_unfinished !== true) {
    return jsonResponse({ error: 'A clue board has a subject with no name.', reason: 'unfinished', left_out: 'a clue board subject with no name' }, 409);
  }
  if (kind === 'live' && (unfinished || emptyRounds) && b.leave_out_unfinished !== true) {
    const parts = [
      unfinished ? `${unfinished} unfinished ${unfinished === 1 ? 'question' : 'questions'}` : '',
      emptyRounds ? `${emptyRounds} empty ${emptyRounds === 1 ? 'round' : 'rounds'}` : '',
    ].filter(Boolean).join(' and ');
    return jsonResponse({ error: `This quiz has ${parts}.`, reason: 'unfinished', left_out: parts }, 409);
  }

  if (kind === 'practice') return jsonResponse({ code: await openRoom(env, content, { kind, session_id: null }), resumed: false }, 201);

  const supabase = getSupabase(env);
  // A room that was wiped or finished without saying so would block the new one.
  const closed = await supabase.from('quiz_sessions').update({ status: 'abandoned', ended_at: new Date().toISOString() }).eq('quiz_id', id).eq('status', 'open');
  if (closed.error) throw new Error(closed.error.message);
  const session = crypto.randomUUID();
  const code = await openRoom(env, content, { kind, session_id: session });
  const { error } = await supabase.from('quiz_sessions').insert({ id: session, quiz_id: id, code, started_by: email });
  if (error) {
    await roomFor(env, code).discard();
    // Another admin pressed Run at the same moment: join theirs.
    const other = await liveCode(env, await loadQuiz(env, id));
    if (other) return jsonResponse({ code: other, resumed: true });
    throw new Error(error.message);
  }
  return jsonResponse({ code, resumed: false }, 201);
}

/** A one-use pass for host controls, plus the private address of the big screen. */
async function issueTicket({ id, env }: Context): Promise<Response> {
  const code = cleanCode(id);
  const pass = await roomFor(env, code).ticket();
  if (!pass) throw new Refusal('That quiz has ended.', 404);
  const site = (env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '');
  return jsonResponse({ ticket: pass.ticket, screen_url: `${site}/screen#${code}.${pass.screen_key}`, play_url: `${site}/play?c=${code}` });
}
