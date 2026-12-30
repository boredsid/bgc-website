import { beforeEach, describe, expect, it } from 'vitest';
import {
  answering, buzz, createRoom, hostAction, join, nextWake, primaryAction, ranking, results, scores, submit, tick,
  type Player, type RoomState,
} from './engine';
import type { HostAction, QuizContent } from './protocol';
import { testContent } from './test-content';

let content: QuizContent;
let room: RoomState;
let now: number;
const people: Record<string, Player> = {};

const host = (action: Omit<HostAction, 'step'> & { step?: number }) => hostAction(room, content, { step: room.step, ...action } as HostAction, now);
const next = () => { const r = host({ type: 'next' }); expect(r).toEqual({ ok: true }); };
const enter = (name: string) => { const r = join(room, `token-${name}`, name); if (!('player' in r)) throw new Error(r.refused); return (people[name] = r.player); };
const score = (name: string) => scores(room).get(people[name].team);
const qid = () => content.rounds[room.round].questions[room.index].id;
const pick = (name: string, option: number, lock = true) => submit(room, content, people[name], qid(), { option }, lock, now);
const type = (name: string, text: string, lock = true) => submit(room, content, people[name], qid(), { text }, lock, now);
/** `ago`: how long before now it was really pressed. */
const press = (name: string, ago = 0, slowest = 1000) => buzz(room, content, people[name], qid(), now - ago, slowest, now);
const label = () => primaryAction(room, content)?.label;
const wait = (ms: number) => { now += ms; tick(room, content, now); };
/** Straight to the first question of a round, stage "reading". */
const goto = (round: number) => {
  next(); // start
  for (let r = 0; r < round; r++) {
    next();
    while (room.phase === 'question') host({ type: 'skip' });
    next();
  }
  next();
};

beforeEach(() => {
  content = testContent();
  room = createRoom(content, { kind: 'live', code: 'KLMT' });
  now = 1_000_000;
  ['Priya', 'Kabir', 'Zoya'].forEach(enter);
});

describe('joining', () => {
  it('brings the same phone back to the same person', () => {
    const again = join(room, 'token-Priya', 'Somebody else');
    expect(again).toEqual({ player: people.Priya });
    expect(room.players).toHaveLength(3);
  });
  it('tells two people with one name apart', () => {
    expect(join(room, 't4', ' priya ')).toMatchObject({ player: { name: 'priya 2' } });
  });
  it('refuses empty names, and trims long ones', () => {
    for (const bad of ['', '   ', '…', null, 5]) expect(join(room, 'x', bad)).toEqual({ refused: 'bad_name' });
    expect(join(room, 'x', 'A'.repeat(90))).toMatchObject({ player: { name: 'A'.repeat(24) } });
  });
  it('lets latecomers in unless the host shuts the door, but always lets people back', () => {
    next();
    expect(join(room, 'late', 'Late')).toHaveProperty('player');
    host({ type: 'latecomers', on: false });
    expect(join(room, 'later', 'Later')).toEqual({ refused: 'closed' });
    expect(join(room, 'token-Zoya', '')).toHaveProperty('player');
  });
  it('keeps out someone the host removed', () => {
    host({ type: 'remove', team: people.Kabir.team });
    expect(join(room, 'token-Kabir', 'Kabir')).toEqual({ refused: 'removed' });
    expect(room.teams).toHaveLength(2);
  });
  it("can't start with nobody in", () => {
    room = createRoom(content, { kind: 'live', code: 'KLMT' });
    expect(host({ type: 'next' })).toEqual({ ok: false, message: 'Nobody has joined yet.' });
  });
});

describe('everyone on phones', () => {
  beforeEach(() => goto(0));

  it('closes, shows and scores multiple choice in one press', () => {
    expect(pick('Priya', 1)).toBe(false); // the host is still reading
    next();
    expect(pick('Priya', 1)).toBe(true);
    expect(pick('Kabir', 0)).toBe(true);
    expect(label()).toBe('Close answers and show Forty-five');
    next();
    expect(room.question!.stage).toBe('revealed');
    expect([score('Priya'), score('Kabir'), score('Zoya')]).toEqual([10, 0, 0]);
  });

  it("can't be changed once locked, or after the question moves on", () => {
    next();
    pick('Priya', 0, false);
    pick('Priya', 1);
    expect(pick('Priya', 0)).toBe(false);
    expect(submit(room, content, people.Kabir, 'another-question', { option: 1 }, true, now)).toBe(false);
    expect(pick('Kabir', 9)).toBe(false);
  });

  it('sends whatever is picked when time runs out', () => {
    next();
    pick('Priya', 1, false);
    expect(nextWake(room)).toBe(now + 20_000);
    wait(19_999);
    expect(room.question!.stage).toBe('open');
    wait(1);
    expect(room.question!.stage).toBe('checking');
    next();
    expect(score('Priya')).toBe(10);
  });

  it('gives more time, and pauses', () => {
    next();
    host({ type: 'time', seconds: 15 });
    expect(nextWake(room)).toBe(now + 35_000);
    wait(5000);
    host({ type: 'pause' });
    expect(nextWake(room)).toBeNull();
    wait(60_000);
    expect(room.question!.stage).toBe('open');
    host({ type: 'resume' });
    expect(nextWake(room)).toBe(now + 30_000);
  });

  it('adds up to half again for locking in early', () => {
    content.rounds[0].config.speed_bonus = true;
    next();
    pick('Priya', 1);
    now += 10_000;
    pick('Kabir', 1);
    pick('Zoya', 1, false); // never locked in
    next();
    expect([score('Priya'), score('Kabir'), score('Zoya')]).toEqual([15, 13, 10]);
  });
});

describe('typed answers', () => {
  beforeEach(() => { goto(1); next(); });

  it('asks the host only about the close ones, and waits for the answer', () => {
    type('Priya', 'france');
    type('Kabir', 'Frnace');
    type('Zoya', 'Russia');
    next();
    expect(primaryAction(room, content)).toEqual({ label: 'Show France', blocked: 'Mark the answer above first' });
    expect(host({ type: 'next' })).toEqual({ ok: false, message: 'Mark the answer above first.' });
    host({ type: 'mark', key: 'frnace', right: true });
    next();
    expect([score('Priya'), score('Kabir'), score('Zoya')]).toEqual([10, 10, 0]);
  });

  it('moves only the difference when a mark is changed after the reveal', () => {
    content.rounds[1].config.points_wrong = 5;
    type('Priya', 'France');
    type('Zoya', 'Russia');
    next(); next();
    expect([score('Priya'), score('Zoya')]).toEqual([10, -5]);
    host({ type: 'mark', key: 'russia', right: true });
    host({ type: 'mark', key: 'france', right: false });
    expect([score('Priya'), score('Zoya')]).toEqual([-5, 10]);
    host({ type: 'undo' });
    expect([score('Priya'), score('Zoya')]).toEqual([10, 10]);
  });

  it('treats an empty box as no answer', () => {
    expect(type('Priya', '   ')).toBe(false);
    type('Priya', '  ', false);
    next();
    expect(room.question!.answers).toEqual({});
    expect(primaryAction(room, content)!.blocked).toBeNull();
  });
});

describe('buzzing', () => {
  beforeEach(() => { goto(2); });

  it('does nothing before the buzzers open', () => {
    expect(press('Priya')).toBe(false);
    next();
    expect(press('Priya')).toBe(true);
    expect(press('Priya')).toBe(false);
  });

  it('goes by when people pressed, not by when it arrived', () => {
    next();
    now += 2000;
    press('Kabir', 40);
    now += 200;
    press('Zoya', 350); // slow connection, but pressed first
    now += 50;
    press('Priya', 10);
    expect(answering(room)).toBeNull();
    wait(60);
    expect(room.question!.queue.map((b) => b.team)).toEqual([people.Zoya.team, people.Kabir.team, people.Priya.team]);
    expect(answering(room)).toBe(people.Zoya.team);
  });

  it("doesn't believe a press earlier than the phone's connection allows", () => {
    next();
    now += 5000;
    press('Kabir', 30, 60);
    now += 100;
    press('Zoya', 4900, 80); // claims to have pressed almost at once
    wait(300);
    expect(answering(room)).toBe(people.Kabir.team);
    expect(room.question!.queue[1].at - room.question!.queue[0].at).toBe(50);
  });

  it('never counts a press from before the buzzers opened', () => {
    next();
    const opened = now;
    now += 100;
    press('Kabir', 5000, 5000);
    expect(room.question!.queue[0].at).toBe(opened);
  });

  it('passes to the next in line when wrong, then opens again for the rest', () => {
    next();
    now += 1000;
    press('Priya'); now += 20; press('Kabir');
    wait(300);
    host({ type: 'wrong' });
    expect([answering(room), score('Priya')]).toEqual([people.Kabir.team, -5]);
    host({ type: 'wrong' });
    expect(room.question!.stage).toBe('open');
    expect(press('Priya')).toBe(false); // had a go already
    expect(press('Zoya')).toBe(true);
    wait(300);
    host({ type: 'right' });
    expect([score('Priya'), score('Kabir'), score('Zoya')]).toEqual([-5, -5, 10]);
    expect(room.question!.stage).toBe('revealed');
  });

  it('offers the answer once everyone has tried', () => {
    next();
    for (const name of ['Priya', 'Kabir', 'Zoya']) { press(name); wait(300); host({ type: 'wrong' }); }
    expect(label()).toBe('Show Occitanie');
    next();
    expect(room.question!.stage).toBe('revealed');
  });

  it('lets a press already on its way join the line, but not the front', () => {
    next();
    press('Priya'); wait(300);
    now += 100;
    expect(press('Kabir', 900)).toBe(true);
    expect(room.question!.queue.map((b) => b.team)).toEqual([people.Priya.team, people.Kabir.team]);
    expect(room.question!.queue[1].at).toBeGreaterThanOrEqual(room.question!.queue[0].at);
    now += 5000;
    expect(press('Zoya')).toBe(false);
  });

  it('carries on when the person answering is removed', () => {
    next();
    press('Priya'); press('Kabir', 0); wait(300);
    const first = answering(room)!;
    host({ type: 'remove', team: first });
    expect(answering(room)).not.toBe(first);
    expect(answering(room)).not.toBeNull();
  });

  it("doesn't get stuck when the only buzzer leaves before being named", () => {
    next();
    press('Priya');
    host({ type: 'remove', team: people.Priya.team });
    wait(300);
    expect([room.question!.stage, nextWake(room)]).toEqual(['open', null]);
  });
});

describe('out loud', () => {
  beforeEach(() => goto(3));

  it('starts each question with the next team, and passes on a miss', () => {
    expect(answering(room)).toBe(people.Priya.team);
    host({ type: 'wrong' });
    expect(answering(room)).toBe(people.Kabir.team);
    host({ type: 'right' });
    expect([score('Priya'), score('Kabir')]).toEqual([0, 10]);
    next();
    expect(answering(room)).toBe(people.Kabir.team);
    host({ type: 'nobody' });
    next();
    expect(answering(room)).toBe(people.Zoya.team);
  });

  it('gives the points to whoever said it', () => {
    host({ type: 'award', team: people.Zoya.team });
    expect([score('Priya'), score('Zoya')]).toEqual([0, 10]);
    expect(room.question!.stage).toBe('revealed');
  });

  it('shows the answer when everyone passes', () => {
    for (let i = 0; i < 3; i++) host({ type: 'wrong' });
    expect(label()).toBe('Show Tagore');
  });
});

describe('the host', () => {
  it('ignores a second press meant for the step before', () => {
    const step = room.step;
    host({ type: 'next', step });
    expect(room.phase).toBe('round_intro');
    expect(host({ type: 'next', step })).toEqual({ ok: true });
    expect(room.phase).toBe('round_intro');
  });

  it('still counts a press while phones are locking in', () => {
    goto(0); next();
    const step = room.step;
    pick('Priya', 1);
    host({ type: 'next', step });
    expect(room.question!.stage).toBe('revealed');
  });

  it("doesn't show the answer by accident when time ran out first", () => {
    goto(0); next();
    const step = room.step;
    wait(20_000);
    host({ type: 'next', step });
    expect(room.question!.stage).toBe('checking');
  });

  it('undoes one mark at a time', () => {
    goto(2); next();
    press('Priya'); wait(300);
    host({ type: 'wrong' });
    expect(score('Priya')).toBe(-5);
    host({ type: 'undo' });
    expect([score('Priya'), answering(room)]).toEqual([0, people.Priya.team]);
    host({ type: 'right' });
    expect(score('Priya')).toBe(10);
    next();
    host({ type: 'undo' });
    expect(room.question!.stage).toBe('revealed');
    host({ type: 'undo' });
    expect([score('Priya'), room.question!.stage]).toEqual([0, 'buzzed']);
  });

  it('reopens with time to spare after undoing a close', () => {
    goto(1); next();
    type('Priya', 'France');
    now += 28_000;
    next();
    now += 60_000;
    host({ type: 'undo' });
    expect(room.question).toMatchObject({ stage: 'open', deadline: now + 10_000 });
    expect(room.question!.answers[people.Priya.team].text).toBe('France');
  });

  it('says so when there is nothing to undo', () => {
    expect(host({ type: 'undo' })).toEqual({ ok: false, message: "There's nothing to undo." });
  });

  it('switches a round to out loud halfway, and takes back points already given', () => {
    goto(2); next();
    press('Priya'); wait(300); host({ type: 'wrong' });
    host({ type: 'mode', mode: 'aloud' });
    expect([score('Priya'), room.question!.stage, answering(room)]).toEqual([0, 'open', people.Priya.team]);
    host({ type: 'right' }); next();
    expect(answering(room)).toBe(people.Kabir.team);
    host({ type: 'nobody' });
    next(); next();
    expect(room.modes).toEqual(['phones', 'phones', 'aloud', 'aloud']);
  });

  it('plays multiple choice out loud too', () => {
    goto(0);
    host({ type: 'mode', mode: 'aloud' });
    host({ type: 'right' });
    expect(score('Priya')).toBe(10);
  });

  it('fixes scores, and refuses nonsense', () => {
    host({ type: 'adjust', team: people.Priya.team, points: -20 });
    expect(score('Priya')).toBe(-20);
    for (const points of [0, NaN, 1e9]) expect(host({ type: 'adjust', team: people.Priya.team, points }).ok).toBe(false);
    host({ type: 'undo' });
    expect(score('Priya')).toBe(0);
  });

  it('plays to the end', () => {
    let presses = 0;
    const seen: string[] = [];
    while (room.phase !== 'finished' && presses++ < 200) {
      if (answering(room)) { host({ type: 'right' }); continue; }
      if (room.question?.stage === 'open' && room.modes[room.round] === 'buzz') { press('Zoya'); wait(300); continue; }
      seen.push(label()!);
      next();
    }
    expect(room.phase).toBe('finished');
    expect(seen.at(-1)).toBe('Show the winners');
    expect(primaryAction(room, content)).toBeNull();
    // Two buzzers to Zoya, then one out-loud question each.
    expect(results(room, content)).toMatchObject([
      { name: 'Zoya', place: 1, total: 30, round_points: [0, 0, 20, 10] },
      { name: 'Priya', place: 2, total: 10, round_points: [0, 0, 0, 10] },
      { name: 'Kabir', place: 2, total: 10, round_points: [0, 0, 0, 10] },
    ]);
    host({ type: 'undo' });
    expect(room.phase).toBe('scores');
  });

  it('can stop early', () => {
    expect(host({ type: 'end' }).ok).toBe(false);
    next();
    host({ type: 'end' });
    expect(room.phase).toBe('finished');
    expect(join(room, 'new', 'New')).toEqual({ refused: 'ended' });
  });
});

it('shares a place between ties', () => {
  host({ type: 'adjust', team: people.Kabir.team, points: 10 });
  host({ type: 'adjust', team: people.Zoya.team, points: 10 });
  enter('Late');
  expect(ranking(room).map((r) => [r.team.name, r.place])).toEqual([['Kabir', 1], ['Zoya', 1], ['Priya', 3], ['Late', 3]]);
});

describe('practice', () => {
  it('plays with pretend people who answer by themselves', () => {
    room = createRoom(content, { kind: 'practice', code: 'KLMT', seed: 7 });
    expect([room.players.length, room.teams.length]).toEqual([8, 5]);
    goto(1); next();
    for (let i = 0; i < 40 && room.question!.stage === 'open'; i++) wait(1000);
    const given = Object.values(room.question!.answers);
    expect(given.length).toBeGreaterThan(2);
    expect(given.filter((a) => a.right === null)).toHaveLength(1); // always one to mark by hand
    host({ type: 'mark', key: 'frnace', right: true });
    next(); host({ type: 'skip' }); host({ type: 'skip' }); next(); next(); next();
    for (let i = 0; i < 20 && room.question!.stage === 'open'; i++) wait(1000);
    expect(answering(room)).not.toBeNull();
  });
});
