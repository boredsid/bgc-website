import type { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../index';
import { supabaseOver } from '../instagram/test-db';

let db: PGlite;
const upload = vi.fn(async () => ({ error: null }));
vi.mock('../supabase', () => ({
  getSupabase: () => ({
    ...supabaseOver(db),
    storage: { from: () => ({ upload, getPublicUrl: (p: string) => ({ data: { publicUrl: `https://files.test/${p}` } }) }) },
  }),
}));

import { handleGuestRequest } from '../guest';
import { fakeRooms, openQuizDb, type FakeRoom } from '../quiz/test-room';
import { handleQuizAdmin, QUIZ_ROUTES } from './quizzes';

const ME = 'me@example.com';
const NO_ID = '00000000-0000-4000-8000-000000000000';
const env = { BGC_SITE_URL: 'https://bgc.test' } as Env;
let fakes: ReturnType<typeof fakeRooms>;

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const url = new URL(`https://api.test/api/admin/quizzes${path}`);
  const res = await handleQuizAdmin(url, new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, ME);
  return { status: res!.status, ...((await res!.json()) as object) };
}
const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as any[];
const newQuiz = async (o: object = {}) => (await call('POST', '', { name: 'Trivia', ...o })).id as string;
const config = { points_right: 10, points_wrong: 0, seconds: 30, speed_bonus: false };
const good = { prompt: 'Currency of Japan?', answer: 'Yen', accept: ['Japanese yen'] };
const getRound = async (quiz: string, i = 0) => (await call('GET', `/${quiz}`)).quiz.rounds[i];
async function newRound(quiz: string, questions: unknown[] = [good], shape = { type: 'open', answer_mode: 'phones' }) {
  const { id } = await call('POST', `/${quiz}/rounds`, shape);
  await call('PATCH', `/${quiz}/rounds/${id}`, { ...shape, version: 1, config, questions });
  return id as string;
}
const theRoom = (code: string) => fakes.rooms.get(code) as FakeRoom;

beforeAll(async () => { db = await openQuizDb(); }, 60_000);
beforeEach(async () => {
  await db.exec('truncate quizzes, events cascade');
  upload.mockClear();
  fakes = fakeRooms(env);
});
afterEach(() => fakes.restore());

describe('the database', () => {
  it('is closed to everyone but the Worker', async () => {
    for (const table of ['quizzes', 'quiz_rounds', 'quiz_questions', 'quiz_sessions', 'quiz_results']) {
      const [r] = await rows(`select has_table_privilege('anon', $1, 'select') a, has_table_privilege('service_role', $1, 'insert') s,
        (select relrowsecurity from pg_class where oid = $1::regclass) rls`, [`public.${table}`]);
      expect([table, r]).toEqual([table, { a: false, s: true, rls: true }]);
    }
    const open = await rows(`select proname from pg_proc p join pg_namespace n on n.oid = pronamespace where nspname = 'public' and proname like 'quiz%'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
    expect(open).toEqual([]);
  });
});

describe('writing a quiz', () => {
  it('starts, renames, dresses and deletes one', async () => {
    const id = await newQuiz({ theme: ' Useless trivia ' });
    expect(await call('PATCH', `/${id}`, { name: 'Quiz Night', look: 'sunset' })).toMatchObject({ status: 200 });
    expect((await call('GET', `/${id}`)).quiz).toMatchObject({ name: 'Quiz Night', theme: 'Useless trivia', look: 'sunset', rounds: [], event: null, live_code: null });
    expect((await call('DELETE', `/${id}`)).status).toBe(200);
    expect((await call('GET', `/${id}`)).status).toBe(404);
  });

  it('explains what is wrong in plain words', async () => {
    const id = await newQuiz();
    expect((await call('POST', '', { name: '  ' })).error).toBe('Give the quiz a name.');
    expect((await call('PATCH', `/${id}`, { look: 'neon' })).error).toBe('Pick one of the looks.');
    expect((await call('PATCH', `/${id}`, { event_id: NO_ID })).error).toBe('That event no longer exists.');
    expect((await call('PATCH', `/${id}`, {})).error).toBe('Nothing to change.');
    expect((await call('PATCH', `/${NO_ID}`, { name: 'x' })).status).toBe(404);
    expect((await call('PUT', `/${id}`, {})).status).toBe(405);
    expect((await call('GET', '/what')).status).toBe(404);
  });

  it('belongs to an event, and outlives it', async () => {
    const [{ id: event }] = await rows(`insert into events (name, date, is_online, venue_name) values ('Side Quest', '2027-01-07T16:30:00Z', true, 'Google Meet') returning id`);
    const id = await newQuiz({ event_id: event });
    expect((await call('GET', `?event_id=${event}`)).quizzes).toMatchObject([{ id, event: { name: 'Side Quest', is_online: true } }]);
    expect((await call('GET', '?event_id=nonsense')).quizzes).toEqual([]);
    await db.query('delete from events where id = $1', [event]);
    expect((await call('GET', `/${id}`)).quiz.event).toBeNull();
  });
});

describe('rounds', () => {
  it('saves questions in order, keeping ids', async () => {
    const quiz = await newQuiz();
    const id = await newRound(quiz, [good, { prompt: 'Two?', answer: '2' }, { prompt: 'Three?', answer: '3' }]);
    const before = (await getRound(quiz)).questions;
    expect(before.map((q: any) => q.prompt)).toEqual(['Currency of Japan?', 'Two?', 'Three?']);
    expect(before[0].accept).toEqual(['Japanese yen']);
    const saved = await call('PATCH', `/${quiz}/rounds/${id}`, { type: 'open', answer_mode: 'buzz', title: 'Quick ones', version: 2, config, questions: [before[2], { prompt: 'New?', answer: 'n' }, before[0]] });
    expect(saved).toMatchObject({ status: 200, version: 3 });
    const after = await getRound(quiz);
    expect(after).toMatchObject({ answer_mode: 'buzz', title: 'Quick ones', version: 3 });
    expect(after.questions.map((q: any) => q.id)).toEqual([before[2].id, saved.questions[1].id, before[0].id]);
  });

  it("won't overwrite somebody else's save", async () => {
    const quiz = await newQuiz();
    const id = await newRound(quiz);
    const stale = await call('PATCH', `/${quiz}/rounds/${id}`, { type: 'open', answer_mode: 'phones', version: 1, config, questions: [] });
    expect(stale).toMatchObject({ status: 409, reason: 'stale' });
    expect((await getRound(quiz)).questions).toHaveLength(1);
  });

  it("can't take a question from another round", async () => {
    const quiz = await newQuiz();
    await newRound(quiz);
    const mine = (await getRound(quiz)).questions[0];
    const second = await newRound(quiz, []);
    await call('PATCH', `/${quiz}/rounds/${second}`, { type: 'open', answer_mode: 'phones', version: 2, config, questions: [{ ...mine, prompt: 'Stolen' }] });
    expect((await getRound(quiz, 0)).questions).toMatchObject([{ id: mine.id, prompt: 'Currency of Japan?' }]);
  });

  it('checks points, times and pictures', async () => {
    const quiz = await newQuiz();
    const id = await newRound(quiz);
    const save = (o: object) => call('PATCH', `/${quiz}/rounds/${id}`, { type: 'open', answer_mode: 'phones', version: 2, config, questions: [], ...o });
    expect((await save({ config: { ...config, seconds: 1 } })).error).toBe('Time to answer must be a whole number from 5 to 300.');
    expect((await save({ config: { ...config, points_right: 2.5 } })).error).toMatch(/Points for a right answer/);
    expect((await save({ questions: [{ ...good, image_url: 'javascript:alert(1)' }] })).error).toBe("Question 1's picture must be uploaded here.");
    expect((await save({ questions: [good, { prompt: 'x'.repeat(501) }] })).error).toBe('Question 2 is too long. Keep it under 500 characters.');
    expect((await save({ type: 'multiple_choice' })).error).toMatch(/Add a new one instead/);
  });

  it('keeps the right option of a multiple choice question as its answer', async () => {
    const quiz = await newQuiz();
    await newRound(quiz, [{ prompt: 'Train cars?', answer: 'ignored', data: { options: ['40', ' 45 ', '50'], correct: 1 } }, { prompt: 'Later', data: { options: ['a'], correct: 7 } }], { type: 'multiple_choice', answer_mode: 'phones' });
    expect((await getRound(quiz)).questions).toMatchObject([{ answer: '45', data: { options: ['40', '45', '50'], correct: 1 } }, { answer: '', data: { options: ['a'], correct: null } }]);
    expect((await call('GET', '')).quizzes[0]).toMatchObject({ unfinished: 1, ready: false, needs_round: { number: 1, unfinished: 1, label: 'Multiple choice' } });
  });

  it('reorders, deletes and copies', async () => {
    const quiz = await newQuiz();
    const [a, b, c] = [await newRound(quiz), await newRound(quiz, []), await newRound(quiz)];
    expect((await call('POST', `/${quiz}/rounds/order`, { ids: [c, a, b] })).status).toBe(200);
    expect((await call('GET', `/${quiz}`)).quiz.rounds.map((r: any) => r.id)).toEqual([c, a, b]);
    expect((await call('POST', `/${quiz}/rounds/order`, { ids: [c, a] })).status).toBe(409);
    expect((await call('DELETE', `/${quiz}/rounds/${a}`)).status).toBe(200);
    expect((await call('GET', `/${quiz}`)).quiz.rounds.map((r: any) => [r.id, r.position])).toEqual([[c, 1], [b, 2]]);
    expect((await call('DELETE', `/${quiz}/rounds/${a}`)).status).toBe(404);
    const copy = await call('POST', `/${quiz}/copy`);
    const copied = (await call('GET', `/${copy.id}`)).quiz;
    expect(copied).toMatchObject({ name: 'Trivia (copy)', event_id: null });
    expect(copied.rounds.map((r: any) => r.questions.length)).toEqual([1, 0]);
    expect(copied.rounds[0].id).not.toBe(c);
  });

  it('stores pictures under a random name', async () => {
    const ok = await call('POST', '/image', { content_type: 'image/png', data_base64: btoa('png') });
    expect(ok.url).toMatch(/^https:\/\/files\.test\/[0-9a-f-]{36}\.png$/);
    expect((await call('POST', '/image', { content_type: 'image/svg+xml', data_base64: btoa('<svg/>') })).status).toBe(400);
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe('team quizzes and the newer rounds', () => {
  const board = { ...config, categories: ['Rivers', 'Bengaluru', '', '', ''], values: [10, 20, 30, 40, 50], lose_value: true };
  const save = (quiz: string, round: string, type: string, mode: string, cfg: object, questions: unknown[], version = 1) =>
    call('PATCH', `/${quiz}/rounds/${round}`, { type, answer_mode: mode, version, config: cfg, questions });
  const add = async (quiz: string, type: string, mode: string) => (await call('POST', `/${quiz}/rounds`, { type, answer_mode: mode })).id as string;

  it('sets teams and a tie-break question, and copies both', async () => {
    const quiz = await newQuiz({ play_as: 'teams' });
    expect((await call('PATCH', `/${quiz}`, { play_as: 'pairs' })).error).toMatch(/Pick teams/);
    expect((await call('PATCH', `/${quiz}`, { tie_break: { prompt: 'How many?', answer: 'lots' } })).error).toBe('The tie-break answer has to be a number.');
    const tie_break = { prompt: 'How many tiles in Azul?', answer: '100', unit: 'tiles' };
    expect((await call('PATCH', `/${quiz}`, { tie_break })).status).toBe(200);
    const copy = await call('POST', `/${quiz}/copy`);
    expect((await call('GET', `/${copy.id}`)).quiz).toMatchObject({ play_as: 'teams', tie_break });
    await call('PATCH', `/${quiz}`, { tie_break: { prompt: '', answer: '' } });
    expect((await call('GET', `/${quiz}`)).quiz.tie_break).toBeNull();
  });

  it('gives each kind of round sensible points to start with', async () => {
    const quiz = await newQuiz();
    for (const [type, mode] of [['clue_board', 'buzz'], ['link', 'phones'], ['sequence', 'phones'], ['missing_vowels', 'buzz'], ['nearest', 'phones']]) await add(quiz, type, mode);
    const { rounds } = (await call('GET', `/${quiz}`)).quiz;
    expect(rounds.map((r: any) => [r.type, r.config.ladder ?? r.config.values ?? r.config.points_right])).toEqual([
      ['clue_board', [10, 20, 30, 40, 50]], ['link', [50, 30, 20, 10]], ['sequence', [50, 30, 20]], ['missing_vowels', 10], ['nearest', 10],
    ]);
    expect((await call('POST', `/${quiz}/rounds`, { type: 'nearest', answer_mode: 'buzz' })).error).toMatch(/only works when everyone answers on phones/);
  });

  it('saves a clue board, leaving out empty squares', async () => {
    const quiz = await newQuiz();
    const id = await add(quiz, 'clue_board', 'buzz');
    const at = (col: number, row: number, o: object = {}) => ({ prompt: 'Clue', answer: 'Answer', data: { col, row }, ...o });
    expect(await save(quiz, id, 'clue_board', 'buzz', board, [at(0, 0), at(1, 4, { data: { col: 1, row: 4, wager: true } }), at(2, 2, { prompt: '', answer: ' ' })])).toMatchObject({ status: 200 });
    expect((await getRound(quiz)).questions.map((q: any) => q.data)).toEqual([{ col: 0, row: 0 }, { col: 1, row: 4, wager: true }]);
    expect((await save(quiz, id, 'clue_board', 'buzz', board, [at(0, 0), at(0, 0)], 2)).status).toBe(400);
    expect((await save(quiz, id, 'clue_board', 'buzz', board, [at(5, 0)], 2)).status).toBe(400);
    expect((await save(quiz, id, 'clue_board', 'buzz', board, [at(0, 1, { prompt: 'x'.repeat(501) })], 2)).error).toMatch(/^Subject 1, clue 2 is too long/);
    expect((await save(quiz, id, 'clue_board', 'buzz', { ...board, values: [10] }, [], 2)).error).toBe('The values are missing.');
  });

  it('asks for a name for each subject before a real run', async () => {
    const quiz = await newQuiz();
    const id = await add(quiz, 'clue_board', 'buzz');
    await save(quiz, id, 'clue_board', 'buzz', board, [{ prompt: 'Clue', answer: 'Answer', data: { col: 3, row: 0 } }]);
    expect((await call('GET', '')).quizzes[0]).toMatchObject({ ready: false, needs_round: { problem: 'Name subject 4' } });
    expect(await call('POST', `/${quiz}/run`, { kind: 'live' })).toMatchObject({ status: 409, left_out: 'a clue board subject with no name' });
    const { code } = await call('POST', `/${quiz}/run`, { kind: 'live', leave_out_unfinished: true });
    expect((theRoom(code).data.get('content') as any).rounds[0].config.categories[3]).toBe('Subject 4');
  });

  it('keeps clues, units and a shuffled puzzle that still fits its answer', async () => {
    const quiz = await newQuiz();
    const link = await add(quiz, 'link', 'phones');
    await save(quiz, link, 'link', 'phones', { ...config, points_wrong: 9, ladder: [50, 30, 20, 10] }, [{ answer: 'Awards', data: { clues: [' Qwirkle ', 'Hanabi'] } }]);
    expect(await getRound(quiz)).toMatchObject({ config: { points_wrong: 0 }, questions: [{ data: { clues: ['Qwirkle', 'Hanabi', '', ''] } }] });
    const vowels = await add(quiz, 'missing_vowels', 'buzz');
    await save(quiz, vowels, 'missing_vowels', 'buzz', config, [{ answer: 'Ticket to Ride', data: { puzzle: 'TCK TT RD' } }, { answer: 'Azul Summer', data: { puzzle: 'TCK TT RD' } }]);
    expect((await getRound(quiz, 1)).questions.map((q: any) => q.data)).toEqual([{ puzzle: 'TCK TT RD' }, {}]);
    const nearest = await add(quiz, 'nearest', 'phones');
    await save(quiz, nearest, 'nearest', 'phones', config, [{ prompt: 'How tall?', answer: '828', data: { unit: ' metres ' } }]);
    expect((await getRound(quiz, 2)).questions[0].data).toEqual({ unit: 'metres' });
    expect((await call('GET', '')).quizzes[0]).toMatchObject({ unfinished: 1, needs_round: { number: 1 } });
  });
});

describe('running it', () => {
  it('opens a room, and brings the next admin to the same one', async () => {
    const quiz = await newQuiz();
    await newRound(quiz);
    const first = await call('POST', `/${quiz}/run`, { kind: 'live' });
    expect(first).toMatchObject({ status: 201, resumed: false, code: expect.stringMatching(/^[BCDFGHJKLMNPQRSTVWXZ]{4}$/) });
    expect(await call('POST', `/${quiz}/run`, { kind: 'live' })).toMatchObject({ code: first.code, resumed: true });
    expect((await call('GET', '')).quizzes[0].live_code).toBe(first.code);
    expect((await call('DELETE', `/${quiz}`)).status).toBe(409);
    const pass = await call('POST', `/rooms/${first.code}/ticket`);
    expect(pass).toMatchObject({ play_url: `https://bgc.test/play?c=${first.code}`, screen_url: expect.stringContaining(`https://bgc.test/screen#${first.code}.`) });
    expect((await call('POST', '/rooms/ZZZZ/ticket')).status).toBe(404);
  });

  it('starts a new room once the last one is over, and keeps its scores', async () => {
    const quiz = await newQuiz();
    await newRound(quiz);
    const { code } = await call('POST', `/${quiz}/run`, { kind: 'live' });
    const host = await theRoom(code).connect();
    await host.say({ type: 'host', ticket: (await call('POST', `/rooms/${code}/ticket`)).ticket });
    const phone = await theRoom(code).connect();
    await phone.say({ type: 'join', token: 'a'.repeat(20), name: 'Priya' });
    await host.press({ type: 'next' });
    await host.press({ type: 'adjust', team: phone.view.me.team.id, points: 20 });
    await host.press({ type: 'end' });
    expect(host.view.saved).toBe(true);
    expect(await call('GET', `/${quiz}/results`)).toMatchObject({ session: { code, player_count: 1, rounds: ['Type the answer'] }, results: [{ name: 'Priya', place: 1, total: 20, round_points: [20] }] });
    const second = await call('POST', `/${quiz}/run`, { kind: 'live' });
    expect(second).toMatchObject({ resumed: false });
    expect(second.code).not.toBe(code);
  });

  it('asks before leaving out unfinished questions', async () => {
    const quiz = await newQuiz();
    expect((await call('POST', `/${quiz}/run`, { kind: 'practice' })).error).toBe('Write at least one question first.');
    await newRound(quiz, [good, { prompt: 'No answer yet' }]);
    await newRound(quiz, []);
    expect(await call('POST', `/${quiz}/run`, { kind: 'live' })).toMatchObject({ status: 409, reason: 'unfinished', left_out: '1 unfinished question and 1 empty round' });
    const { code } = await call('POST', `/${quiz}/run`, { kind: 'live', leave_out_unfinished: true });
    const host = await theRoom(code).connect();
    await host.say({ type: 'host', ticket: (await call('POST', `/rooms/${code}/ticket`)).ticket });
    expect(host.view.run_sheet).toEqual([{ label: 'Type the answer', type: 'open', mode: 'phones', questions: 1 }]);
  });

  it('practises without leaving a trace', async () => {
    const quiz = await newQuiz();
    await newRound(quiz);
    const { code } = await call('POST', `/${quiz}/run`, { kind: 'practice' });
    expect(code).toBeTruthy();
    expect(await rows('select * from quiz_sessions')).toEqual([]);
  });

  it('always puts questions on phones for an online event', async () => {
    const [{ id: event }] = await rows(`insert into events (name, date, is_online) values ('Side Quest: Quiz Night', now(), true) returning id`);
    const quiz = await newQuiz({ event_id: event });
    await call('PATCH', `/${quiz}`, { question_on_phones: false });
    await newRound(quiz);
    const { code } = await call('POST', `/${quiz}/run`, { kind: 'live' });
    expect(theRoom(code).data.get('content')).toMatchObject({ name: 'Side Quest: Quiz Night', theme: 'Trivia', question_on_phones: true });
  });
});

it('is out of reach for guest admins', async () => {
  for (const [method, path] of QUIZ_ROUTES) {
    const url = new URL(`https://api.test/api/admin/quizzes${path.replace(/\(\[A-Z\][^)]*\)/g, 'KLMT').replace(/\(\[0-9a-f\][^)]*\)/g, NO_ID)}`);
    const res = await handleGuestRequest(url, new Request(url, { method }), env, {} as ExecutionContext, { email: 'g@x.com', eventIds: [NO_ID] });
    expect(res.status).toBeGreaterThanOrEqual(403);
  }
});
