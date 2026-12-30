// Phase 2: teams, the clue board, clues shown one at a time, missing vowels,
// nearest number and tie-breaks.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  answering, buzz, createRoom, hasTeams, hostAction, join, joinSide, leaveTeam, nameTeam, nextWake, primaryAction, ranking, results, scores, submit,
  tick, tieToBreak, upgradeRoom, type Player, type RoomState,
} from './engine';
import { questionProblem, readNumber, readyQuestions, roundProblem, vowelPuzzle, type HostAction, type QuizContent } from './protocol';
import { teamContent, testContent } from './test-content';
import { frame, hostView, playerView, screenView } from './views';

let content: QuizContent;
let room: RoomState;
let now: number;
const people: Record<string, Player> = {};
const team = (name: string) => people[name].team;
const sides = () => room.teams.map((t) => [t.name, room.players.filter((p) => p.team === t.id).map((p) => p.name)]);
const view = (name: string, browsing = false) => playerView(frame(room, content), people[name], browsing);

const host = (action: Omit<HostAction, 'step'> & Record<string, unknown>) => hostAction(room, content, { step: room.step, ...action } as HostAction, now);
const ok = (r: unknown) => expect(r).toEqual({ ok: true });
const next = () => ok(host({ type: 'next' }));
const enter = (name: string) => (people[name] = (join(room, `token-${name}`, name) as { player: Player }).player);
const score = (name: string) => scores(room).get(team(name));
const qid = () => (room.tie ? `tie${room.index}` : content.rounds[room.round].questions[room.index].id);
const type = (name: string, text: string, lock = true) => submit(room, content, people[name], qid(), { text }, lock, now);
const press = (name: string) => buzz(room, content, people[name], qid(), now, 1000, now);
const label = () => primaryAction(room, content)?.label;
const wait = (ms: number) => { now += ms; tick(room, content, now); };
const square = (i: number) => content.rounds[0].questions[i].id;
/** To the intro of a round, without playing the ones before it. */
const goto = (round: number) => {
  next();
  for (let r = 0; r < round; r++) {
    next();
    if (room.phase === 'board') ok(host({ type: 'end_round' }));
    while (room.phase === 'question') ok(host({ type: 'skip' }));
    next();
  }
};

beforeEach(() => {
  content = teamContent();
  room = createRoom(content, { kind: 'live', code: 'KLMT' });
  now = 1_000_000;
  // Two teams of two, and Meera on her own.
  ['Priya', 'Kabir', 'Zoya', 'Dev', 'Meera'].forEach(enter);
  ok(joinSide(room, people.Kabir, team('Priya')));
  ok(nameTeam(room, people.Priya, 'Meeple People'));
  ok(joinSide(room, people.Dev, team('Zoya')));
  ok(nameTeam(room, people.Dev, 'Roll Models'));
});

describe('solo until somebody joins', () => {
  it('starts everyone on their own, with nothing to choose', () => {
    room = createRoom(content, { kind: 'live', code: 'KLMT' });
    enter('Priya'); enter('Kabir');
    expect(sides()).toEqual([['Priya', ['Priya']], ['Kabir', ['Kabir']]]);
    expect(hasTeams(room)).toBe(false);
    expect(view('Priya')).toMatchObject({ teams_on: false, can_join: true, others: null, me: { team: { name: 'Priya', piece: null }, members: [] } });
    next();
    expect(room.phase).toBe('round_intro');
  });
  it('makes a team, with a piece and a name, when one joins another', () => {
    room = createRoom(content, { kind: 'live', code: 'KLMT' });
    ['Priya', 'Kabir', 'Zoya'].forEach(enter);
    ok(joinSide(room, people.Priya, team('Kabir')));
    // Named after the person who was joined, not whoever came first.
    expect(sides()).toEqual([['Team Kabir', ['Priya', 'Kabir']], ['Zoya', ['Zoya']]]);
    expect(view('Kabir').me).toMatchObject({ team: { name: 'Team Kabir', piece: 0 }, members: ['Priya'] });
    expect(view('Zoya')).toMatchObject({ teams_on: true, me: { team: { piece: null } } });
    ok(joinSide(room, people.Zoya, team('Kabir')));
    expect(sides()).toEqual([['Team Kabir', ['Priya', 'Kabir', 'Zoya']]]);
  });
  it('lists who there is to join only while someone is looking', () => {
    expect(view('Meera').others).toBeNull();
    expect(view('Meera', true).others).toMatchObject([{ name: 'Meeple People', piece: 0, members: ['Priya', 'Kabir'] }, { name: 'Roll Models', members: ['Zoya', 'Dev'] }]);
    expect(view('Priya', true).others!.map((o) => o.name)).toEqual(['Roll Models', 'Meera']);
  });
  it('goes back to solo when a team comes down to one', () => {
    ok(leaveTeam(room, people.Priya));
    expect(sides()).toEqual([['Kabir', ['Kabir']], ['Roll Models', ['Zoya', 'Dev']], ['Meera', ['Meera']], ['Priya', ['Priya']]]);
    expect(view('Kabir').me.team.piece).toBeNull();
    ok(leaveTeam(room, people.Priya)); // already on their own
    expect(room.teams).toHaveLength(4);
  });
  it('renames an unnamed team after whoever is left, and leaves a chosen name alone', () => {
    ok(joinSide(room, people.Meera, team('Zoya')));
    ok(leaveTeam(room, people.Zoya));
    expect(sides()).toContainEqual(['Roll Models', ['Dev', 'Meera']]);
    room = createRoom(content, { kind: 'live', code: 'KLMT' });
    ['Priya', 'Kabir', 'Zoya'].forEach(enter);
    ok(joinSide(room, people.Kabir, team('Priya'))); ok(joinSide(room, people.Zoya, team('Priya')));
    ok(leaveTeam(room, people.Priya));
    expect(sides()).toEqual([['Team Kabir', ['Kabir', 'Zoya']], ['Priya', ['Priya']]]);
  });
  it('lets anyone on a team name it, but not with a name in use', () => {
    ok(nameTeam(room, people.Kabir, '  Dice   Dice Baby '));
    expect(view('Priya').me.team.name).toBe('Dice Dice Baby');
    for (const bad of ['roll models', 'MEERA', 'zoya', '  ']) expect(nameTeam(room, people.Kabir, bad)).toMatchObject({ ok: false });
    expect(nameTeam(room, people.Meera, 'Just me')).toMatchObject({ ok: false });
    next();
    expect(nameTeam(room, people.Kabir, 'Too late')).toMatchObject({ ok: false });
  });
  it('gives no two teams the same look, however many there are', () => {
    room = createRoom(content, { kind: 'live', code: 'KLMT' });
    for (let i = 0; i < 100; i++) { enter(`A${i}`); enter(`B${i}`); ok(joinSide(room, people[`B${i}`], team(`A${i}`))); }
    const looks = room.teams.map((t) => `${t.piece}/${t.colour}`);
    expect(new Set(looks.slice(0, 64)).size).toBe(64);
    expect(room.teams).toHaveLength(100);
  });
  it('fixes sides at the start, except for late arrivals looking for their friends', () => {
    next();
    expect(joinSide(room, people.Meera, team('Priya'))).toMatchObject({ ok: false });
    expect(leaveTeam(room, people.Kabir)).toMatchObject({ ok: false });
    enter('Late');
    expect([view('Late').can_join, view('Meera').can_join]).toEqual([true, false]);
    ok(joinSide(room, people.Late, team('Priya')));
    expect(sides()[0]).toEqual(['Meeple People', ['Priya', 'Kabir', 'Late']]);
    expect(view('Late').can_join).toBe(false);
  });
  it("doesn't let a late arrival answer alone and then join, or bring points along", () => {
    goto(4); next(); next();
    enter('Late');
    type('Late', '828');
    expect(joinSide(room, people.Late, team('Priya'))).toMatchObject({ ok: false, message: expect.stringContaining("when it's over") });
    next(); next();
    expect(score('Late')).toBe(10);
    expect(view('Late').can_join).toBe(false);
  });
  it('lets the host move anyone, at any time', () => {
    next();
    ok(host({ type: 'adjust', team: team('Meera'), points: 20 }));
    ok(host({ type: 'move', player: people.Meera.id, team: team('Priya') }));
    expect(sides()).toEqual([['Meeple People', ['Priya', 'Kabir', 'Meera']], ['Roll Models', ['Zoya', 'Dev']]]);
    expect(score('Priya')).toBe(0); // her own points don't come along
    ok(host({ type: 'move', player: people.Dev.id, team: null }));
    // Under way, a team that's down to one keeps its name and piece.
    expect(sides()).toEqual([['Meeple People', ['Priya', 'Kabir', 'Meera']], ['Roll Models', ['Zoya']], ['Dev', ['Dev']]]);
    ok(host({ type: 'move', player: people.Dev.id, team: null }));
    expect(room.teams).toHaveLength(3);
  });
  it('makes a new team of two people the host puts together after the start', () => {
    next();
    enter('Late');
    ok(host({ type: 'move', player: people.Late.id, team: team('Meera') }));
    expect(view('Meera').me).toMatchObject({ team: { name: 'Team Meera', piece: 2 }, members: ['Late'] });
  });
  it('takes out one person, or everyone on a side', () => {
    ok(host({ type: 'remove_player', player: people.Kabir.id }));
    expect(sides()[0]).toEqual(['Priya', ['Priya']]);
    ok(host({ type: 'remove', team: team('Zoya') }));
    expect(sides()).toEqual([['Priya', ['Priya']], ['Meera', ['Meera']]]);
    for (const gone of ['Kabir', 'Zoya', 'Dev']) expect(join(room, `token-${gone}`, gone)).toEqual({ refused: 'removed' });
    ok(host({ type: 'remove_player', player: people.Meera.id }));
    expect(room.teams).toHaveLength(1);
  });
  it('renames a person or a team from the host controls', () => {
    ok(host({ type: 'rename', team: team('Meera'), name: 'Mira' }));
    expect(people.Meera.name).toBe('Mira');
    ok(host({ type: 'rename', team: team('Zoya'), name: 'Dice Dice Baby' }));
    expect(people.Zoya.name).toBe('Zoya');
    expect(host({ type: 'rename', team: team('Zoya'), name: 'mira' })).toMatchObject({ ok: false });
  });
  it('passes the floor on when the only person on a side is moved away', () => {
    goto(3); next(); next();
    press('Meera'); now += 10; press('Zoya'); wait(300);
    expect(answering(room)).toBe(team('Meera'));
    ok(host({ type: 'move', player: people.Meera.id, team: team('Priya') }));
    expect(answering(room)).toBe(team('Zoya'));
    expect(score('Priya')).toBe(0);
  });
  it('sends one answer per side, and says whose it is', () => {
    goto(1); next(); next();
    expect(type('Priya', 'Games', false)).toBe(true);
    expect(type('Kabir', 'Spiel winners', false)).toBe(true);
    expect(view('Priya').answer).toMatchObject({ text: 'Spiel winners', by: 'Kabir', locked: false });
    expect(view('Kabir').answer).toMatchObject({ by: null });
    expect(view('Zoya').answer).toBeNull();
    expect(type('Priya', 'Spiel des Jahres winners')).toBe(true);
    expect(type('Kabir', 'Changed my mind')).toBe(false);
    type('Meera', 'Alone'); type('Dev', 'x');
    expect(label()).toBe('Close answers');
    expect(view('Meera').answer).toMatchObject({ by: null });
  });
  it('lets a whole team buzz, once, and says who did', () => {
    goto(3); next(); next();
    expect([press('Kabir'), press('Priya'), press('Meera')]).toEqual([true, false, true]);
    wait(300);
    expect(screenView(frame(room, content)).buzz).toMatchObject({ first: team('Priya'), by: 'Kabir', line: [{ team: team('Meera') }] });
    expect(view('Priya').buzz).toMatchObject({ state: 'first', by: 'Kabir' });
    expect(view('Kabir').buzz).toMatchObject({ state: 'first', by: null });
    ok(host({ type: 'wrong' }));
    expect(screenView(frame(room, content)).buzz).toMatchObject({ first: team('Meera'), by: null });
  });
  it('shows the host who is on every side', () => {
    const { teams } = hostView(frame(room, content), new Set([people.Dev.id]), null);
    expect(teams.map((t) => [t.name, t.piece, t.online, t.members.map((m) => [m.name, m.online])])).toEqual([
      ['Meeple People', 0, false, [['Priya', false], ['Kabir', false]]], ['Roll Models', 1, true, [['Zoya', false], ['Dev', true]]], ['Meera', null, false, [['Meera', false]]],
    ]);
  });
  it('mixes teams and people in a practice run', () => {
    room = createRoom(content, { kind: 'practice', code: 'KLMT' });
    expect(sides().map(([name, members]) => [name, members.length])).toEqual([['Meeple People', 3], ['Quizzly Bears', 2], ['Zoya', 1], ['Farah', 1], ['Rohan', 1]]);
  });
});

describe('clue board', () => {
  beforeEach(() => { goto(0); });
  const board = () => { next(); ok(host({ type: 'picker', team: team('Priya') })); };

  it('starts with whoever is behind', () => {
    ok(host({ type: 'adjust', team: team('Priya'), points: 10 }));
    ok(host({ type: 'adjust', team: team('Meera'), points: 20 }));
    expect(label()).toBe('Show the board');
    next();
    expect(room).toMatchObject({ phase: 'board', picker: team('Zoya') });
  });
  it('shows what is left, and only the subjects that have clues', () => {
    board();
    expect(screenView(frame(room, content)).board).toMatchObject({
      left: 3, columns: [{ name: 'Rivers', squares: [{ value: 10 }, null, { value: 30 }, null, null] }, { name: 'Bengaluru' }],
    });
    ok(host({ type: 'pick', question: square(1) }));
    expect(screenView(frame(room, content)).question).toMatchObject({ square: 'Rivers for 30', prompt: 'CLUE-B', number: 1, total: 3 });
  });
  it('is worth its square, lost if wrong, and whoever gets it right picks next', () => {
    board();
    ok(host({ type: 'pick', question: square(1) }));
    next(); press('Zoya'); press('Priya'); wait(300);
    ok(host({ type: 'wrong' }));
    ok(host({ type: 'right' }));
    expect([score('Zoya'), score('Priya')]).toEqual([-30, 30]);
    expect(label()).toBe('Back to the board');
    next();
    expect(room).toMatchObject({ phase: 'board', picker: team('Priya') });
    expect(host({ type: 'pick', question: square(1) })).toMatchObject({ ok: false });
  });
  it('lets the same team pick again when nobody gets it', () => {
    board();
    ok(host({ type: 'pick', question: square(0) }));
    next();
    ok(host({ type: 'nobody' })); next();
    expect(room.picker).toBe(team('Priya'));
  });
  it('plays a secret wager with the picking team alone', () => {
    board();
    ok(host({ type: 'adjust', team: team('Priya'), points: 80 }));
    ok(host({ type: 'pick', question: square(2) }));
    expect(room.question!.stage).toBe('wager');
    expect(primaryAction(room, content)).toBeNull();
    expect(JSON.stringify(screenView(frame(room, content)))).not.toContain('CLUE-C');
    for (const bad of [0, 81, 2.5, NaN]) expect(host({ type: 'wager', points: bad })).toMatchObject({ ok: false });
    ok(host({ type: 'wager', points: 60 }));
    expect(answering(room)).toBe(team('Priya'));
    expect(press('Zoya')).toBe(false);
    expect(playerView(frame(room, content), people.Zoya).buzz).toMatchObject({ state: 'other', first: 'Meeple People' });
    ok(host({ type: 'wrong' }));
    expect([score('Priya'), room.question!.stage]).toEqual([20, 'checking']);
  });
  it('lets a team with nothing bet up to the biggest square', () => {
    board();
    ok(host({ type: 'pick', question: square(2) }));
    expect(host({ type: 'wager', points: 51 })).toMatchObject({ ok: false });
    ok(host({ type: 'wager', points: 50 }));
    ok(host({ type: 'right' }));
    expect(score('Priya')).toBe(50);
  });
  it('goes to the scores after the last square, or when the host ends it', () => {
    board();
    for (const i of [0, 1, 2]) { ok(host({ type: 'pick', question: square(i) })); ok(host({ type: 'skip' })); }
    expect(room.phase).toBe('scores');
    ok(host({ type: 'undo' }));
    ok(host({ type: 'undo' }));
    expect(room.phase).toBe('board');
    ok(host({ type: 'end_round' }));
    expect(room.phase).toBe('scores');
  });
  it('puts a square back with Undo, and who was picking', () => {
    board();
    ok(host({ type: 'pick', question: square(0) }));
    next(); press('Zoya'); wait(300);
    ok(host({ type: 'right' }));
    expect(room.picker).toBe(team('Zoya'));
    ok(host({ type: 'undo' }));
    expect([room.picker, score('Zoya')]).toEqual([team('Priya'), 0]);
    ok(host({ type: 'undo' })); ok(host({ type: 'undo' }));
    expect(room).toMatchObject({ phase: 'board', used: [] });
  });
  it('ignores a second tap on the same press', () => {
    board();
    const step = room.step;
    hostAction(room, content, { type: 'pick', step, question: square(0) }, now);
    hostAction(room, content, { type: 'pick', step, question: square(1) }, now);
    expect(room.used).toEqual([square(0)]);
  });
  it('works on phones, where the quickest right answer picks next', () => {
    ok(host({ type: 'mode', mode: 'phones' }));
    board();
    ok(host({ type: 'pick', question: square(1) }));
    next();
    now += 100; type('Meera', 'zambezi'); now += 100; type('Zoya', 'Zambezi'); type('Priya', 'Nile');
    next(); next();
    expect([score('Meera'), score('Zoya'), score('Priya')]).toEqual([30, 30, -30]);
    next();
    expect(room.picker).toBe(team('Meera'));
  });
  it('works out loud, starting with the team that picked', () => {
    ok(host({ type: 'mode', mode: 'aloud' }));
    next();
    ok(host({ type: 'picker', team: team('Zoya') }));
    ok(host({ type: 'pick', question: square(1) }));
    expect(answering(room)).toBe(team('Zoya'));
    ok(host({ type: 'wrong' }));
    ok(host({ type: 'right' }));
    expect([score('Zoya'), score('Meera'), room.picker]).toEqual([-30, 30, team('Meera')]);
  });
  it('finds someone else to pick when that team goes', () => {
    board();
    ok(host({ type: 'remove', team: team('Priya') }));
    expect([team('Zoya'), team('Meera')]).toContain(room.picker);
  });
});

describe('clues one at a time', () => {
  beforeEach(() => { goto(1); next(); });

  it('drops the points with each clue, by itself, and gives what it was worth when locked in', () => {
    expect(label()).toBe('Show clue 1');
    expect(screenView(frame(room, content)).question!.clues).toEqual([null, null, null, null]);
    next();
    expect(screenView(frame(room, content))).toMatchObject({ question: { clues: ['Qwirkle', null, null, null], shown: 1 }, worth: { right: 50 } });
    type('Priya', 'Spiel des Jahres winners');
    expect(nextWake(room)).toBe(now + 20_000);
    wait(20_000);
    expect(screenView(frame(room, content))).toMatchObject({ question: { clues: ['Qwirkle', 'Hanabi', null, null] }, worth: { right: 30 } });
    type('Zoya', 'spiel des jahres winners');
    wait(20_000); wait(20_000);
    type('Meera', 'Spiel des Jahres winners', false); // still in the box when time runs out
    wait(20_000);
    expect(room.question!.stage).toBe('checking');
    next();
    expect([score('Priya'), score('Zoya'), score('Meera')]).toEqual([50, 30, 10]);
  });
  it('gives one guess each', () => {
    next();
    type('Priya', 'Card games');
    wait(20_000);
    expect(type('Kabir', 'Spiel des Jahres winners')).toBe(false);
  });
  it('moves on when the host says so, and closes once every team is in', () => {
    next();
    expect(label()).toBe('Show clue 2');
    next();
    expect(room.question).toMatchObject({ clue: 1, deadline: now + 20_000 });
    for (const n of ['Priya', 'Zoya', 'Meera']) type(n, 'Games');
    expect(label()).toBe('Close answers');
    wait(20_000);
    expect(room.question!.stage).toBe('checking');
  });
  it("keeps the timer paused across a clue, and doesn't show two for one press", () => {
    next();
    ok(host({ type: 'pause' }));
    next();
    expect(room.question).toMatchObject({ clue: 1, deadline: null, left_ms: 20_000 });
    ok(host({ type: 'resume' }));
    const step = room.step;
    wait(20_000);
    hostAction(room, content, { type: 'next', step }, now);
    expect(room.question!.clue).toBe(2);
  });
  it('takes a clue back with Undo', () => {
    next(); next();
    ok(host({ type: 'undo' }));
    expect(room.question!.clue).toBe(0);
  });
  it('corrects a mark to what the guess was worth', () => {
    next(); type('Priya', 'Award winners'); next(); next(); next(); next(); next();
    expect(score('Priya')).toBe(0);
    ok(host({ type: 'mark', key: 'award winners', right: true }));
    expect(score('Priya')).toBe(50);
  });
  it('also works with buzzers, for what is showing', () => {
    ok(host({ type: 'mode', mode: 'buzz' }));
    next(); next();
    press('Zoya'); wait(300);
    ok(host({ type: 'wrong' }));
    expect([room.question!.stage, label()]).toEqual(['open', 'Show clue 3']);
    next();
    press('Priya'); wait(300);
    ok(host({ type: 'right' }));
    expect(score('Priya')).toBe(20);
  });
  it('shows three for what comes fourth', () => {
    ok(host({ type: 'skip' })); next(); next(); next();
    expect(content.rounds[room.round].type).toBe('sequence');
    next(); next();
    expect(label()).toBe('Close answers');
    type('Meera', 'rabbit'); next(); next();
    expect(score('Meera')).toBe(20);
  });
});

describe('missing vowels', () => {
  it('keeps the letters back until the buzzers open', () => {
    goto(3); next();
    expect(label()).toBe('Show the letters');
    expect(screenView(frame(room, content)).question).toMatchObject({ letters: null, prompt: 'Board games' });
    next();
    expect(screenView(frame(room, content)).question).toMatchObject({ letters: 'TCK TT RD' });
    press('Meera'); wait(300); ok(host({ type: 'wrong' }));
    expect(score('Meera')).toBe(-5);
  });
  it('makes a puzzle nobody could read straight off', () => {
    for (const answer of ['Ticket to Ride', 'Carcassonne', 'Settlers of Catan', 'Pandemic', 'Café Müller', 'Azul', 'Ludo', '7 Wonders']) {
      const puzzle = vowelPuzzle(answer);
      const bare = answer.normalize('NFKD').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/[AEIOU]/g, '');
      expect(puzzle.replaceAll(' ', '')).toBe(bare.replaceAll(' ', ''));
      expect(puzzle).toBe(vowelPuzzle(answer));
      if (bare.length > 5) expect(puzzle).not.toBe(bare);
    }
    expect(new Set([0, 1, 2, 3, 4].map((n) => vowelPuzzle('Settlers of Catan', n))).size).toBeGreaterThan(1);
  });
});

describe('nearest number', () => {
  beforeEach(() => { goto(4); next(); next(); });

  it('gives it to the closest, and to both if two are as close', () => {
    expect(type('Priya', 'tall')).toBe(false); // not a number, so it can't be locked in
    type('Priya', '830 m'); type('Zoya', '826'); type('Meera', '1,000');
    next();
    expect(label()).toBe('Show 828');
    next();
    expect([score('Priya'), score('Zoya'), score('Meera')]).toEqual([10, 10, 0]);
    const f = frame(room, content);
    expect(screenView(f).reveal).toMatchObject({ number: 828, picks: [{ text: '830', right: true }, { text: '826', right: true }, { text: '1000', right: false }] });
    expect(playerView(f, people.Meera).reveal).toMatchObject({ right: false, nearest: '830' });
  });
  it("can't be switched to buzzers or marked by hand", () => {
    expect(host({ type: 'mode', mode: 'buzz' })).toMatchObject({ ok: false });
    type('Priya', '5'); next();
    expect(host({ type: 'mark', key: '5', right: false })).toMatchObject({ ok: false });
  });
  it('copes with nobody answering', () => {
    next(); next();
    expect(room.question!.stage).toBe('revealed');
  });
  it('reads numbers however they are typed', () => {
    expect(['1,00,000', '828 m', '-3.5', '1 200', '.5', 'about 40', 'none', '₹2,500'].map(readNumber)).toEqual([100000, 828, -3.5, 1200, 0.5, 40, null, 2500]);
  });
});

describe('ties', () => {
  const level = () => {
    goto(4); next(); next(); next(); next(); next();
    expect(room.phase).toBe('scores');
    ok(host({ type: 'adjust', team: team('Priya'), points: 50 }));
    ok(host({ type: 'adjust', team: team('Zoya'), points: 50 }));
  };
  it('plays off with only the teams that are level, for no points', () => {
    level();
    expect(tieToBreak(room, content)).toEqual([team('Priya'), team('Zoya')]);
    ok(host({ type: 'tie_break' }));
    expect(screenView(frame(room, content))).toMatchObject({ round: { label: 'Tie-break' }, question: { prompt: 'How many tiles in Azul?', unit: 'tiles' }, tie: [team('Priya'), team('Zoya')] });
    next();
    expect(type('Meera', '100')).toBe(false);
    type('Priya', '90'); type('Zoya', '104');
    expect(label()).toBe('Close answers');
    next(); next();
    expect(ranking(room).map((r) => [r.team.name, r.place, r.score])).toEqual([['Roll Models', 1, 50], ['Meeple People', 2, 50], ['Meera', 3, 0]]);
    expect(label()).toBe('Show the winners');
    next();
    expect(room).toMatchObject({ phase: 'finished', tie: null });
    expect(results(room, content).map((r) => [r.name, r.place, r.total])).toEqual([['Roll Models', 1, 50], ['Meeple People', 2, 50], ['Meera', 3, 0]]);
  });
  it('can be played again when they are still level, and undone', () => {
    level();
    ok(host({ type: 'tie_break' })); next();
    type('Priya', '90'); type('Zoya', '110'); next(); next();
    expect(tieToBreak(room, content)).toHaveLength(2);
    ok(host({ type: 'tie_break' }));
    expect(room.question!.stage).toBe('reading');
    next(); type('Zoya', '700'); type('Priya', '828'); next(); next();
    expect(ranking(room)[0].team.name).toBe('Meeple People');
    expect(tieToBreak(room, content)).toBeNull();
    ok(host({ type: 'undo' }));
    expect(ranking(room).map((r) => r.place)).toEqual([1, 1, 3]);
  });
  it("isn't offered until the last round is over, or when nobody is level", () => {
    expect(tieToBreak(room, content)).toBeNull();
    level();
    ok(host({ type: 'adjust', team: team('Priya'), points: 5 }));
    expect(tieToBreak(room, content)).toBeNull();
    expect(host({ type: 'tie_break' })).toMatchObject({ ok: false });
  });
  it('settles a tie for second place too', () => {
    level();
    ok(host({ type: 'adjust', team: team('Meera'), points: 90 }));
    expect(tieToBreak(room, content)).toEqual([team('Priya'), team('Zoya')]);
  });
});

it('opens a room saved before teams existed', () => {
  const old = testContent();
  const saved = createRoom(old, { kind: 'live', code: 'KLMT' });
  join(saved, 'a', 'Priya');
  hostAction(saved, old, { type: 'next', step: saved.step }, 0);
  hostAction(saved, old, { type: 'next', step: saved.step }, 0);
  const plain = JSON.parse(JSON.stringify(saved)) as Record<string, any>;
  for (const key of ['used', 'picker', 'tie', 'tie_rank', 'tie_used', 'stats', 'sound']) delete plain[key];
  for (const key of ['clue', 'wager', 'part', 'walls', 'shown_ms']) delete plain.question[key];
  for (const key of ['piece', 'lead', 'named']) delete plain.teams[0][key];
  delete plain.players[0].late;
  delete (old as Partial<QuizContent>).tie_break;
  const again = plain as RoomState;
  upgradeRoom(again, old);
  hostAction(again, old, { type: 'next', step: again.step }, 0);
  expect(submit(again, old, again.players[0], old.rounds[0].questions[0].id, { option: 1 }, true, 5)).toBe(true);
  hostAction(again, old, { type: 'next', step: again.step }, 10);
  expect(scores(again).get(again.players[0].team)).toBe(10);
});

describe('what is ready to play', () => {
  const base = { prompt: '', answer: '', image_url: null, data: {} };
  it('says what each kind of question still needs', () => {
    expect(questionProblem('clue_board', base)).toBeNull(); // an empty square is fine
    expect(questionProblem('clue_board', { ...base, prompt: 'Clue' })).toBe('Add the answer');
    expect(questionProblem('link', { ...base, answer: 'x', data: { clues: ['a', 'b', '', 'd'] } })).toBe('Add 1 more clue');
    expect(questionProblem('sequence', { ...base, data: { clues: ['a', 'b', 'c'] } })).toBe('Add what comes fourth');
    expect(questionProblem('missing_vowels', { ...base, answer: 'Aeiou' })).toMatch(/Too few/);
    expect(questionProblem('nearest', { ...base, prompt: 'How many?', answer: 'lots' })).toBe('Add the number');
  });
  it('leaves empty squares out, and wants every used subject named', () => {
    const board = content.rounds[0];
    const spare = { ...board.questions[0], id: 'empty', prompt: '', answer: '', data: { col: 4, row: 4 } };
    expect(readyQuestions({ type: 'clue_board', questions: [...board.questions, spare] })).toHaveLength(3);
    expect(roundProblem(board)).toBeNull();
    expect(roundProblem({ ...board, config: { ...board.config, categories: ['Rivers', '', '', '', ''] } })).toBe('Name subject 2');
  });
});
