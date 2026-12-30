import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../index';

const rpc = vi.fn();
const sessionUpdate = vi.fn();
vi.mock('../supabase', () => ({
  getSupabase: () => ({ rpc, from: () => ({ update: (row: unknown) => ({ eq: () => ({ eq: async () => { sessionUpdate(row); return { error: null }; } }) }) }) }),
}));

import { fakeRooms, FakeRoom, type Client } from './test-room';
import { teamContent, testContent, wallContent } from './test-content';

const env = {} as Env;
let fakes: ReturnType<typeof fakeRooms>;
let room: FakeRoom;
let host: Client;

const START = Date.UTC(2027, 0, 7, 16, 30);
const phone = async (name: string, token = `token-of-${name}-0000`) => { const c = await room.connect(); await c.say({ type: 'join', token, name }); return c; };
const newHost = async () => { const c = await room.connect(); await c.say({ type: 'host', ticket: (await room.object.ticket())!.ticket }); return c; };
const newScreen = async () => { const c = await room.connect(); await c.say({ type: 'screen', key: (await room.object.ticket())!.screen_key }); return c; };
const next = () => host.press({ type: 'next' });

async function open(kind: 'live' | 'practice' = 'live', content = testContent()) {
  room = new FakeRoom(env);
  await room.object.create(content, { kind, code: 'KLMT', session_id: kind === 'live' ? 'session-1' : null });
  host = await newHost();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  rpc.mockReset().mockResolvedValue({ error: null });
  sessionUpdate.mockReset();
  fakes = fakeRooms(env);
  await open();
});
afterEach(() => { fakes.restore(); vi.useRealTimers(); });

describe('getting in', () => {
  it('sends everyone away when there is no quiz under that code', async () => {
    const c = await new FakeRoom(env).connect();
    expect(c.problem).toMatchObject({ reason: 'no_quiz' });
    expect(c.closed).toMatchObject({ code: 4000 });
  });

  it('shows new people to the screen and the host', async () => {
    const screen = await newScreen();
    const priya = await phone('Priya');
    expect(priya.view).toMatchObject({ role: 'player', phase: 'lobby', me: { name: 'Priya' } });
    expect(screen.view.teams.map((t: any) => t.name)).toEqual(['Priya']);
    expect(host.view.teams).toMatchObject([{ name: 'Priya', online: true }]);
    await priya.leave();
    expect(host.view.teams).toMatchObject([{ name: 'Priya', online: false }]);
  });

  it('works a host ticket once, for a minute', async () => {
    const { ticket } = (await room.object.ticket())!;
    const a = await room.connect(); await a.say({ type: 'host', ticket });
    const b = await room.connect(); await b.say({ type: 'host', ticket });
    expect([a.view.role, b.problem?.reason]).toEqual(['host', 'not_allowed']);
    const late = (await room.object.ticket())!.ticket;
    vi.setSystemTime(START + 61_000);
    const c = await room.connect(); await c.say({ type: 'host', ticket: late });
    expect(c.problem?.reason).toBe('not_allowed');
    for (const ticket of ['', 'constructor', '__proto__', null as unknown as string]) {
      const d = await room.connect(); await d.say({ type: 'host', ticket });
      expect(d.problem?.reason).toBe('not_allowed');
    }
  });

  it('keeps the screen link private, and gives it no control', async () => {
    const wrong = await room.connect(); await wrong.say({ type: 'screen', key: 'guess' });
    expect(wrong.problem?.reason).toBe('not_allowed');
    const screen = await newScreen();
    await phone('Priya');
    await screen.say({ type: 'do', action: { type: 'next', step: 1 } });
    expect(host.view.phase).toBe('lobby');
  });

  it("doesn't let a phone press the host's buttons or play before joining", async () => {
    const priya = await phone('Priya');
    await priya.say({ type: 'do', action: { type: 'next', step: 1 } });
    expect(host.view.phase).toBe('lobby');
    const stranger = await room.connect();
    await next(); await next(); await next();
    await stranger.say({ type: 'lock', question: host.question, option: 1 });
    expect(host.view.locked).toEqual([]);
  });

  it('shrugs off rubbish', async () => {
    const priya = await phone('Priya');
    for (const junk of ['', '{', 'null', '[]', '"hi"', '{"type":"nope"}', '{"type":"do"}', '{"type":"lock"}', 'x'.repeat(5000)]) await priya.say(junk);
    expect(priya.closed).toBeNull();
    expect(priya.problem).toBeUndefined();
  });

  it('removes someone and keeps them out', async () => {
    const priya = await phone('Priya');
    await host.press({ type: 'remove', team: priya.view.me.team.id });
    expect(priya.problem?.reason).toBe('removed');
    expect((await phone('Priya')).problem?.reason).toBe('removed');
  });
});

describe('playing', () => {
  it('runs a question from start to finish on all three', async () => {
    const screen = await newScreen();
    const [priya, kabir] = [await phone('Priya'), await phone('Kabir')];
    await next(); await next(); await next();
    await priya.say({ type: 'lock', question: priya.question, option: 1 });
    expect(screen.view.locked).toEqual([priya.view.me.team.id]);
    expect(screen.view.reveal).toBeNull();
    await next();
    expect(priya.view.reveal).toMatchObject({ right: true, points: 10 });
    expect(kabir.view.reveal).toMatchObject({ right: null, points: 0 });
    expect(screen.view).toMatchObject({ stage: 'revealed', reveal: { answer: 'Forty-five' }, teams: [{ name: 'Priya', score: 10 }, { name: 'Kabir' }] });
  });

  it('closes by itself when time runs out', async () => {
    const priya = await phone('Priya');
    await next(); await next(); await next();
    await priya.say({ type: 'draft', question: priya.question, option: 1 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(host.view.stage).toBe('checking');
    expect(host.view.groups).toMatchObject([{ text: 'Forty-five', right: true }]);
  });

  it("doesn't bother other phones while someone is typing", async () => {
    const [priya, kabir] = [await phone('Priya'), await phone('Kabir')];
    await next(); await next(); await next();
    const before = kabir.messages.length;
    await priya.say({ type: 'draft', question: priya.question, option: 0 });
    await priya.say({ type: 'lock', question: priya.question, option: 1 });
    expect(kabir.messages.length).toBe(before);
    expect(priya.view.answer).toMatchObject({ text: '', option: 1, locked: true });
  });

  it('tells a late phone what was really sent', async () => {
    const priya = await phone('Priya');
    await next(); await next(); await next();
    await priya.say({ type: 'lock', question: priya.question, option: 1 });
    const before = priya.messages.length;
    await priya.say({ type: 'lock', question: priya.question, option: 0 });
    expect(priya.messages.length).toBe(before + 1);
    expect(priya.view.answer.option).toBe(1);
  });

  it('works out how slow a phone is, and orders the buzzes by when they were pressed', async () => {
    const [near, far] = [await phone('Near'), await phone('Far')];
    await far.say({ type: 'ping', t: 1, echo: null });
    const { now: roomTime } = far.messages.at(-1) as { now: number };
    vi.setSystemTime(Date.now() + 700);
    await far.say({ type: 'ping', t: 2, echo: roomTime });
    await near.say({ type: 'ping', t: 1, echo: Date.now() - 20 });
    for (let r = 0; r < 2; r++) { await next(); await next(); await host.press({ type: 'skip' }); await host.press({ type: 'skip' }); }
    await next(); await next(); await next();
    expect(host.view).toMatchObject({ stage: 'open', round: { mode: 'buzz' } });
    const pressed = Date.now() + 1000;
    vi.setSystemTime(pressed + 100);
    await near.say({ type: 'buzz', question: near.question, at: pressed + 60 });
    vi.setSystemTime(pressed + 330);
    await far.say({ type: 'buzz', question: far.question, at: pressed });
    expect(host.view.stage).toBe('open');
    await vi.advanceTimersByTimeAsync(300);
    expect(host.view).toMatchObject({ stage: 'buzzed', buzz: { first: far.view.me.team.id, line: [{ team: near.view.me.team.id, gap_ms: 60 }] } });
    expect([far.view.buzz.state, near.view.buzz]).toMatchObject(['first', { state: 'line', first: 'Far', place: 1, gap_ms: 60 }]);
  });

  it('counts a double press once', async () => {
    await phone('Priya');
    const step = host.view.step;
    await host.press({ type: 'next', step });
    await host.press({ type: 'next', step });
    expect(host.view.phase).toBe('round_intro');
  });

  it('says why something the host pressed did nothing', async () => {
    await next();
    expect(host.problem?.message).toBe('Nobody has joined yet.');
  });

  it('stops one phone flooding the room', async () => {
    const priya = await phone('Priya');
    await next(); await next(); await next();
    for (let i = 0; i < 300; i++) await priya.say({ type: 'ping', t: i, echo: null });
    expect(priya.messages.filter((m) => m.type === 'pong').length).toBeLessThan(70);
  });
});

describe('interruptions', () => {
  it('picks up exactly where it was after a restart', async () => {
    const [priya] = [await phone('Priya'), await phone('Kabir')];
    const screen = await newScreen();
    await next(); await next(); await next();
    await priya.say({ type: 'lock', question: priya.question, option: 1 });
    vi.setSystemTime(Date.now() + 5000);
    await room.start(); // memory lost, connections kept
    await next();
    expect(priya.view.reveal).toMatchObject({ right: true, points: 10 });
    expect(screen.view.stage).toBe('revealed');
    // And a phone that dropped off comes back to the same place.
    await priya.leave();
    const back = await phone('ignored', 'token-of-Priya-0000');
    expect(back.view).toMatchObject({ me: { name: 'Priya', team: { score: 10 } }, reveal: { right: true } });
    expect(host.view.teams).toHaveLength(2);
  });

  it('closes on time even if it was asleep', async () => {
    const priya = await phone('Priya');
    await next(); await next(); await next();
    await priya.say({ type: 'lock', question: priya.question, option: 1 });
    expect(room.alarm).toBeLessThanOrEqual(Date.now() + 21_000);
    vi.clearAllTimers();
    vi.setSystemTime(Date.now() + 21_000);
    await room.ring();
    expect(host.view.stage).toBe('checking');
  });
});

describe('the end', () => {
  const finish = async () => { await phone('Priya'); await next(); await host.press({ type: 'adjust', team: host.view.teams[0].id, points: 30 }); await host.press({ type: 'end' }); };

  it('saves the scores once it is over', async () => {
    await finish();
    expect(rpc).toHaveBeenCalledWith('quiz_session_finish', {
      p_session_id: 'session-1', p_rounds: ['Multiple choice', 'Type the answer', 'Buzzer', 'Round the room'], p_player_count: 1,
      p_results: [{ name: 'Priya', place: 1, total: 30, round_points: [30, 0, 0, 0], piece: null, colour: 0, members: 1, public_name: null }], p_stats: [],
    });
    expect(host.view).toMatchObject({ phase: 'finished', saved: true });
  });

  it('keeps trying when the database is down', async () => {
    rpc.mockResolvedValue({ error: { message: 'down' } });
    await finish();
    expect(host.view.saved).toBe(false);
    rpc.mockResolvedValue({ error: null });
    vi.setSystemTime(Date.now() + 61_000);
    await room.ring();
    expect(host.view.saved).toBe(true);
    const calls = rpc.mock.calls.length;
    vi.setSystemTime(Date.now() + 61_000);
    await room.ring();
    expect(rpc.mock.calls.length).toBe(calls);
  });

  it('saves again after the ending is undone and changed', async () => {
    await finish();
    await host.press({ type: 'undo' });
    expect(host.view.saved).toBeNull();
    await host.press({ type: 'adjust', team: host.view.teams[0].id, points: 5 });
    await host.press({ type: 'end' });
    expect(rpc.mock.lastCall![1].p_results[0].total).toBe(35);
  });

  it('forgets everyone a week later, and the code can be used again', async () => {
    await finish();
    vi.setSystemTime(START + 6 * 864e5); await room.ring();
    expect(room.data.size).toBeGreaterThan(0);
    vi.setSystemTime(START + 8 * 864e5); await room.ring();
    expect(room.data.size).toBe(0);
    expect(host.closed).toMatchObject({ reason: 'ended' });
    expect(sessionUpdate).not.toHaveBeenCalled();
    expect(await room.object.create(testContent(), { kind: 'live', code: 'KLMT', session_id: 's2' })).toEqual({ ok: true });
  });

  it('closes a quiz everyone walked away from', async () => {
    await phone('Priya'); await next();
    vi.setSystemTime(START + 37 * 36e5); await room.ring();
    expect(room.data.size).toBe(0);
    expect(sessionUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'abandoned' }));
  });

  it('never saves a practice run', async () => {
    await open('practice');
    await next();
    await host.press({ type: 'end' });
    expect(host.view).toMatchObject({ phase: 'finished', practice: true, saved: null });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("won't open two quizzes under one code", async () => {
    expect(await room.object.create(testContent(), { kind: 'live', code: 'KLMT', session_id: null })).toEqual({ ok: false, reason: 'busy' });
  });
});

describe('teams', () => {
  beforeEach(() => open('live', teamContent()));

  it('lets people play at once, and join each other from their phones', async () => {
    const [priya, kabir, zoya] = [await phone('Priya'), await phone('Kabir'), await phone('Zoya')];
    expect(kabir.view).toMatchObject({ role: 'player', others: null, can_join: true, me: { team: { name: 'Kabir', piece: null } } });
    await kabir.say({ type: 'browse', on: true });
    expect(kabir.view.others.map((o: any) => o.name)).toEqual(['Priya', 'Zoya']);
    await kabir.say({ type: 'team', team: kabir.view.others[0].id });
    expect(priya.view.me).toMatchObject({ members: ['Kabir'], team: { name: 'Team Priya', piece: 0 } });
    await priya.say({ type: 'name_team', name: 'Zoya' });
    expect(priya.problem?.message).toMatch(/already called Zoya/);
    await priya.say({ type: 'name_team', name: 'Meeple People' });
    expect(kabir.view.me.team.name).toBe('Meeple People');
    expect(host.view.teams).toMatchObject([{ name: 'Meeple People', members: [{ name: 'Priya', online: true }, { name: 'Kabir' }] }, { name: 'Zoya' }]);
    await kabir.say({ type: 'leave_team' });
    expect(priya.view.me).toMatchObject({ members: [], team: { name: 'Priya', piece: null } });
    expect(zoya.view.teams_on).toBe(false);
  });

  it('keeps the list of people to the phones that asked for it', async () => {
    const [priya, kabir] = [await phone('Priya'), await phone('Kabir')];
    await kabir.say({ type: 'browse', on: true });
    await phone('Zoya');
    expect([priya.view.others, kabir.view.others.length]).toEqual([null, 2]);
    await kabir.say({ type: 'browse', on: false });
    expect(kabir.view.others).toBeNull();
  });

  it("shares what's being typed with the team and nobody else", async () => {
    const [priya, kabir, zoya] = [await phone('Priya'), await phone('Kabir'), await phone('Zoya')];
    await kabir.say({ type: 'team', team: priya.view.me.team.id });
    await next(); await next(); await host.press({ type: 'end_round' }); await next(); await next(); await next();
    const before = zoya.messages.length;
    await priya.say({ type: 'draft', question: priya.question, text: 'Board' });
    expect(kabir.view.answer).toMatchObject({ text: 'Board', by: 'Priya', locked: false });
    expect(zoya.messages.length).toBe(before);
    await kabir.say({ type: 'lock', question: kabir.question, text: 'Board games' });
    expect(priya.view.answer).toMatchObject({ text: 'Board games', by: 'Kabir', locked: true, worth: 50 });
    // The next clue comes by itself.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(zoya.view).toMatchObject({ question: { shown: 2 }, worth: { right: 30 } });
    // A phone that drops comes straight back to its team.
    await kabir.leave();
    expect((await phone('Kabir')).view.me).toMatchObject({ name: 'Kabir', team: { name: 'Team Priya' }, members: ['Priya'] });
  });

  it('saves teams and people side by side', async () => {
    const [priya, kabir] = [await phone('Priya'), await phone('Kabir'), await phone('Zoya')];
    await kabir.say({ type: 'team', team: priya.view.me.team.id });
    await next();
    await host.press({ type: 'end' });
    expect(rpc).toHaveBeenCalledWith('quiz_session_finish', expect.objectContaining({ p_player_count: 3, p_results: [expect.objectContaining({ name: 'Team Priya', place: 1 }), expect.objectContaining({ name: 'Zoya', place: 1 })] }));
  });
});

it('sends a tap to the rest of the team at once, and a found group to the whole room', async () => {
  await open('live', wallContent());
  const [priya, kabir, zoya] = [await phone('Priya'), await phone('Kabir'), await phone('Zoya')];
  await kabir.say({ type: 'team', team: priya.view.me.team.id });
  await next(); await next(); await next();
  const at = (word: string) => priya.view.wall.tiles.find((t: any) => t.word === word).i;
  const before = zoya.messages.length;
  for (const word of ['Brick', 'Ore', 'Wool']) await priya.say({ type: 'tap', question: priya.question, tile: at(word) });
  expect(kabir.view.wall).toMatchObject({ picked: { length: 3 }, last: { by: 'Priya', word: 'Wool' } });
  expect([zoya.messages.length, host.view.walls[0].found]).toEqual([before, 0]);
  await kabir.say({ type: 'tap', question: kabir.question, tile: at('Grain') });
  expect(priya.view.wall.found).toMatchObject([{ words: ['Brick', 'Ore', 'Wool', 'Grain'] }]);
  expect(host.view.walls).toMatchObject([{ found: 1 }, { found: 0 }]);
  // Both halves run on the room's own clock.
  await vi.advanceTimersByTimeAsync(150_000);
  expect(zoya.view).toMatchObject({ part: 'links', wall: { linking: true } });
  await zoya.say({ type: 'draft', question: zoya.question, slot: 2, text: 'Monopoly tokens' });
  await vi.advanceTimersByTimeAsync(45_000);
  expect(host.view).toMatchObject({ stage: 'checking', groups: [{ text: 'Monopoly tokens', right: true }] });
});
