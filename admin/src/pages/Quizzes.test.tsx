import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routes: Record<string, unknown> = {};
const calls: Array<{ method: string; path: string; body: any }> = [];
vi.mock('@/lib/api', () => {
  class ApiError extends Error { constructor(readonly status: number, message: string, readonly data?: unknown) { super(message); } }
  return {
    ApiError, showApiError: vi.fn(),
    fetchAdmin: async (path: string, init: RequestInit = {}) => {
      const key = `${init.method ?? 'GET'} ${path.replace('/api/admin/', '')}`;
      calls.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(init.body as string) : undefined });
      const answer = routes[key];
      if (typeof answer === 'function') return structuredClone(answer());
      if (answer === undefined) return { quizzes: [], events: [] };
      return structuredClone(answer);
    },
  };
});

import { ApiError } from '@/lib/api';
import { questionProblem, type QuizQuestion } from '@/lib/quizProtocol';
import QuizBuilder from './QuizBuilder';
import QuizDrawer from './QuizDrawer';
import QuizzesList from './QuizzesList';
import QuizRoundEditor, { inShort } from './QuizRoundEditor';

const config = { points_right: 10, points_wrong: 0, seconds: 30, speed_bonus: false };
const question = (o: Partial<QuizQuestion> = {}): QuizQuestion => ({ id: crypto.randomUUID(), prompt: 'Currency of Japan?', answer: 'Yen', accept: [], image_url: null, note: null, data: {}, ...o });
const round = (o: object = {}) => ({ id: 'r1', position: 1, version: 4, type: 'open', answer_mode: 'phones', title: null, config, questions: [question()], ...o });
const quiz = (o: object = {}) => ({
  id: 'z1', name: 'Quiz Night', theme: null, look: 'felt', question_on_phones: true, event_id: null, event: null, live_code: null, last_played: null, rounds: [round()], ...o,
});
const show = (path: string, element: React.ReactNode, at: string) => render(
  <MemoryRouter initialEntries={[at]}><Routes><Route path={path} element={element} /><Route path="*" element={<p>elsewhere</p>} /></Routes></MemoryRouter>,
);
const editor = () => show('/events/quizzes/:id/rounds/:roundId', <QuizRoundEditor />, '/events/quizzes/z1/rounds/r1');
const saves = () => calls.filter((c) => c.method === 'PATCH');

beforeEach(() => {
  for (const k of Object.keys(routes)) delete routes[k];
  calls.length = 0;
  routes['GET quizzes/z1'] = { quiz: quiz() };
});
afterEach(() => vi.useRealTimers());

describe('writing a round', () => {
  it('saves by itself, and each save builds on the last', async () => {
    let version = 4;
    routes['PATCH quizzes/z1/rounds/r1'] = () => ({ version: ++version });
    editor();
    fireEvent.change(await screen.findByLabelText('Answer'), { target: { value: 'Japanese yen' } });
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    await screen.findByText('All changes saved', {}, { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: /First to buzz/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
    expect(saves().map((s) => [s.body.version, s.body.answer_mode, s.body.questions[0].answer])).toEqual([[4, 'phones', 'Japanese yen'], [5, 'buzz', 'Japanese yen']]);
  });

  it("stops, and says so, when somebody else changed the round", async () => {
    routes['PATCH quizzes/z1/rounds/r1'] = () => { throw new (ApiError as any)(409, 'stale'); };
    editor();
    fireEvent.change(await screen.findByLabelText('Answer'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText(/Someone else changed this round/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'y' } });
    await act(() => new Promise((r) => setTimeout(r, 1100)));
    expect(saves()).toHaveLength(1);
  });

  it('never saves a number on the way to another', async () => {
    editor();
    const seconds = await screen.findByLabelText('Seconds to answer');
    fireEvent.change(seconds, { target: { value: '2' } });
    await act(() => new Promise((r) => setTimeout(r, 1100)));
    expect(saves()).toHaveLength(0);
    fireEvent.blur(seconds);
    expect(seconds).toHaveValue('30');
  });

  it('opens an empty round ready to type in, and says what a question needs', async () => {
    routes['GET quizzes/z1'] = { quiz: quiz({ rounds: [round({ type: 'multiple_choice', questions: [] })] }) };
    editor();
    fireEvent.change(await screen.findByLabelText('Question'), { target: { value: 'Train cars?' } });
    expect(screen.getByText('Add at least two options')).toBeInTheDocument();
    ['40', '45'].forEach((o, i) => fireEvent.change(screen.getByLabelText(`Option ${'AB'[i]}`), { target: { value: o } }));
    expect(screen.getByText('Fill in or remove the empty option')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove option D' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove option C' }));
    expect(screen.getByText('Pick the right option')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'B is the right answer' }));
    expect(screen.getByText('Ready')).toBeInTheDocument();
    // Taking out an option above the right one keeps the right one right.
    fireEvent.click(screen.getByRole('button', { name: 'Another option' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove option A' }));
    expect(screen.getByRole('button', { name: 'A is the right answer' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('puts the settings in one sentence', () => {
    expect(inShort({ type: 'open', answer_mode: 'phones', config: { ...config, speed_bonus: true } })).toBe("In short: everyone has 30 seconds. 10 points if you're right, plus up to 5 for locking in early, nothing lost if you're wrong.");
    expect(inShort({ type: 'open', answer_mode: 'buzz', config: { ...config, points_wrong: 5 } })).toContain('lose 5 if you\'re wrong');
  });
});

describe('the newer rounds', () => {
  const open = (r: object, q: object = {}) => { routes['GET quizzes/z1'] = { quiz: quiz({ rounds: [round(r)], ...q }) }; routes['PATCH quizzes/z1/rounds/r1'] = { version: 5 }; editor(); };
  const saved = async () => { fireEvent.click(screen.getByRole('button', { name: 'Done' })); await screen.findByText('elsewhere'); return saves()[saves().length - 1].body; };

  it('fills a clue board square by square, and only keeps the squares used', async () => {
    const board = { ...config, categories: ['Rivers', '', '', '', ''], values: [10, 20, 30, 40, 50], lose_value: true };
    open({ type: 'clue_board', answer_mode: 'buzz', config: board, questions: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Rivers for 30: empty' }));
    fireEvent.change(screen.getByLabelText('Clue'), { target: { value: 'Which river?' } });
    expect(screen.getAllByText('Add the answer').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Danube' } });
    fireEvent.click(screen.getByLabelText('Secret wager'));
    fireEvent.change(screen.getAllByLabelText('Subject 2')[0], { target: { value: 'Bengaluru' } });
    expect(screen.getByText('1 of 25 squares filled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Paste a list' })).not.toBeInTheDocument();
    expect(screen.getByText(/someone picks a square/)).toBeInTheDocument();
    expect(await saved()).toMatchObject({ config: { categories: ['Rivers', 'Bengaluru', '', '', ''] }, questions: [{ prompt: 'Which river?', answer: 'Danube', data: { col: 0, row: 2, wager: true } }] });
  });

  it('writes four clues and what links them', async () => {
    open({ type: 'link', config: { ...config, ladder: [50, 30, 20, 10] }, questions: [] });
    await screen.findByLabelText('Clue 1');
    ['a', 'b', 'c', 'd'].forEach((v, i) => fireEvent.change(screen.getByLabelText(`Clue ${i + 1}`), { target: { value: v } }));
    fireEvent.change(screen.getByLabelText('What links them'), { target: { value: 'Letters' } });
    fireEvent.change(screen.getByLabelText('At clue 1'), { target: { value: '60' } });
    expect(await saved()).toMatchObject({ config: { ladder: [60, 30, 20, 10] }, questions: [{ answer: 'Letters', data: { clues: ['a', 'b', 'c', 'd'] } }] });
  });

  it('shows the puzzle people will see, moves its gaps, and carries the kind on to the next', async () => {
    open({ type: 'missing_vowels', answer_mode: 'buzz', questions: [question({ prompt: 'Board games', answer: 'Settlers of Catan' })] });
    const shown = (await screen.findByText('What people see')).nextElementSibling!;
    const before = shown.textContent!;
    expect(before.replaceAll(' ', '')).toBe('STTLRSFCTN');
    fireEvent.click(screen.getByRole('button', { name: 'Move the gaps' }));
    expect(shown.textContent).not.toBe(before);
    fireEvent.click(screen.getAllByRole('button', { name: 'Next question' })[0]);
    expect(await screen.findByLabelText(/What kind of thing/)).toHaveValue('Board games');
  });

  it('only offers phones for nearest number', async () => {
    open({ type: 'nearest', questions: [question({ answer: 'lots' })] });
    expect(await screen.findByText('Add the number')).toBeInTheDocument();
    expect(screen.queryByText('How people answer')).not.toBeInTheDocument();
  });
});

describe('details', () => {
  const events = [{ id: 'on', name: 'Side Quest', date: '2099-01-07T16:30:00Z', ends_at: '2099-01-07T18:29:59Z', is_online: true }];
  it('takes its name from the event, and asks nothing about teams', async () => {
    routes['GET events'] = { events };
    routes['POST quizzes'] = { id: 'new' };
    show('/events/quizzes/new', <QuizDrawer mode="create" />, '/events/quizzes/new?event=on');
    await waitFor(() => expect(screen.getByLabelText('Quiz name')).toHaveValue('Side Quest'));
    expect(screen.queryByText(/team/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create quiz' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Side Quest', event_id: 'on', theme: '', look: 'felt', question_on_phones: true }));
  });
  it('wants a number for a tie-break question', async () => {
    routes['GET events'] = { events };
    routes['PATCH quizzes/z1'] = { ok: true };
    show('/events/quizzes/:id/details', <QuizDrawer mode="edit" />, '/events/quizzes/z1/details');
    await waitFor(() => expect(screen.getByLabelText('Quiz name')).toHaveValue('Quiz Night'));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'How many games?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The answer has to be a number.')).toBeInTheDocument();
    expect(saves()).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('The number'), { target: { value: '212' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves()[0].body).toMatchObject({ tie_break: { prompt: 'How many games?', answer: '212' } }));
  });
});

describe('the run sheet', () => {
  it('asks before running with unfinished questions', async () => {
    routes['GET quizzes/z1'] = { quiz: quiz({ rounds: [round({ questions: [question(), question({ answer: '' })] })] }) };
    let tries = 0;
    routes['POST quizzes/z1/run'] = () => { if (!tries++) throw new (ApiError as any)(409, 'x', { reason: 'unfinished', left_out: '1 unfinished question' }); return { code: 'KLMT' }; };
    show('/events/quizzes/:id', <QuizBuilder />, '/events/quizzes/z1');
    expect(await screen.findByText('1 of 2 still to finish')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run it live' }));
    expect(await screen.findByText(/This quiz has 1 unfinished question/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run it' }));
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
    expect(calls.filter((c) => c.path.endsWith('/run')).map((c) => c.body)).toEqual([{ kind: 'live', leave_out_unfinished: false }, { kind: 'live', leave_out_unfinished: true }]);
  });

  it('points out a round that would decide the night, and fixes it', async () => {
    const big = round({ id: 'r2', version: 2, title: 'Big money', config: { ...config, points_right: 500 } });
    routes['GET quizzes/z1'] = { quiz: quiz({ rounds: [round(), big] }) };
    show('/events/quizzes/:id', <QuizBuilder />, '/events/quizzes/z1');
    expect(await screen.findByText('Big money would decide the night')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make it 10 points a question' }));
    await waitFor(() => expect(saves()[0].body).toMatchObject({ version: 2, config: { points_right: 10 } }));
  });

  it("can't run without a single finished question", async () => {
    routes['GET quizzes/z1'] = { quiz: quiz({ rounds: [round({ questions: [] })] }) };
    show('/events/quizzes/:id', <QuizBuilder />, '/events/quizzes/z1');
    expect(await screen.findByRole('button', { name: 'Run it live' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Practise' })).toBeDisabled();
  });
});

it('leads the list with the quiz being played', async () => {
  const item = (o: object) => ({ id: 'a', name: 'A', theme: null, look: 'felt', event_id: null, event: null, updated_at: '', rounds: 2, questions: 9, minutes: 20, unfinished: 0, needs_round: null, ready: true, live_code: null, last_played: null, ...o });
  routes['GET quizzes'] = { quizzes: [item({ id: 'a', name: 'Ready one' }), item({ id: 'b', name: 'Live one', live_code: 'KLMT' }), item({ id: 'c', name: 'Old one', last_played: '2026-01-01' })] };
  show('/events/quizzes', <QuizzesList />, '/events/quizzes');
  expect(await screen.findByRole('button', { name: 'Open host controls' })).toBeInTheDocument();
  expect(screen.getByText('Being played right now')).toBeInTheDocument();
  expect(screen.getByText('Ready to run')).toBeInTheDocument();
  expect(screen.getByText('Played')).toBeInTheDocument();
});

it('agrees with the Worker on what a finished question is', () => {
  expect(questionProblem('open', question())).toBeNull();
  expect(questionProblem('open', question({ prompt: '', image_url: 'https://x' }))).toBeNull();
  expect(questionProblem('multiple_choice', question({ data: { options: ['a', 'A'], correct: 0 } }))).toBe('Two options are the same');
});
