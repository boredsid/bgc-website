// Phase 3: the connecting wall, pounce and bounce, hidden pictures and sounds.
import { beforeEach, describe, expect, it } from 'vitest';
import { answering, buzz, createRoom, hostAction, join, joinSide, nameTeam, nextWake, primaryAction, results, scores, statsOf, submit, tap, tick, upgradeRoom, type Player, type RoomState } from './engine';
import { questionProblem, tilesOff, topPoints, uncoverOrder, uncoverWorth, UNCOVER_TILES, wallTiles, type HostAction, type QuizContent } from './protocol';
import { wallContent } from './test-content';
import { frame, hostView, playerView, screenView } from './views';

let content: QuizContent;
let room: RoomState;
let now: number;
const people: Record<string, Player> = {};
const host = (action: Omit<HostAction, 'step'> & Record<string, unknown>) => hostAction(room, content, { step: room.step, ...action } as HostAction, now);
const ok = (r: unknown) => expect(r).toEqual({ ok: true });
const next = () => ok(host({ type: 'next' }));
const enter = (name: string) => (people[name] = (join(room, `token-${name}`, name) as { player: Player }).player);
const score = (name: string) => scores(room).get(people[name].team);
const wanted = () => content.rounds[room.round].questions[room.index];
const label = () => primaryAction(room, content)?.label;
const wait = (ms: number) => { now += ms; tick(room, content, now); };
const phone = (name: string) => playerView(frame(room, content), people[name]);
const screen = () => screenView(frame(room, content));
const type = (name: string, text: string, lock = true, slot?: number) => submit(room, content, people[name], wanted().id, { text, slot }, lock, now);
const press = (name: string, ago = 0) => buzz(room, content, people[name], wanted().id, now - ago, 5000, now);
const place = (word: string) => wallTiles(wanted()).findIndex((t) => t.word === word);
const pick = (name: string, ...words: string[]) => words.map((w) => tap(room, content, people[name], wanted().id, place(w))).at(-1);
const GROUPS = () => wanted().data.groups!.map((g) => g.words);
const solve = (name: string, ...groups: number[]) => groups.map((g) => pick(name, ...GROUPS()[g]));
const goto = (round: number) => { next(); for (let r = 0; r < round; r++) { next(); while (room.phase === 'question') ok(host({ type: 'skip' })); next(); } next(); };

beforeEach(() => {
  content = wallContent();
  room = createRoom(content, { kind: 'live', code: 'KLMT' });
  now = 1_000_000;
  // Priya and Kabir together, Zoya and Meera on their own.
  ['Priya', 'Kabir', 'Zoya', 'Meera'].forEach(enter);
  ok(joinSide(room, people.Kabir, people.Priya.team));
});

describe('connecting wall', () => {
  beforeEach(() => goto(0));

  it('is the same for everyone, mixed up, and never has a group already in a row', () => {
    expect(wallTiles(wanted())).toEqual(wallTiles(wanted()));
    const seen = new Set<string>();
    for (let shuffle = 0; shuffle < 200; shuffle++) {
      const tiles = wallTiles({ data: { ...wanted().data, shuffle } });
      expect(new Set(tiles.map((t) => t.word)).size).toBe(16);
      for (const i of [0, 4, 8, 12]) expect(new Set(tiles.slice(i, i + 4).map((t) => t.group)).size).toBeGreaterThan(1);
      seen.add(tiles.map((t) => t.word).join());
    }
    expect(seen.size).toBeGreaterThan(150);
  });
  it('waits for the host, then runs on the clock', () => {
    expect([label(), screen().question!.tiles, phone('Zoya').wall]).toEqual(['Show the wall', null, null]);
    next();
    expect(screen()).toMatchObject({ part: 'wall', question: { tiles: expect.arrayContaining(['Brick']) }, walls: [{ found: 0, done: false }, { found: 0 }, { found: 0 }] });
    expect(nextWake(room)).toBe(now + 150_000);
    expect(phone('Zoya').wall).toMatchObject({ tiles: { length: 16 }, picked: [], found: [], tries: null, linking: false });
  });
  it('shares taps with the team, and shows who tapped', () => {
    next();
    expect(pick('Priya', 'Brick', 'Iron')).toBe('tapped');
    expect(phone('Kabir').wall).toMatchObject({ picked: [place('Brick'), place('Iron')], last: { by: 'Priya', word: 'Iron', on: true } });
    expect(phone('Priya').wall!.last).toBeNull();
    pick('Kabir', 'Iron');
    expect(phone('Priya').wall).toMatchObject({ picked: [place('Brick')], last: { by: 'Kabir', on: false } });
    expect(phone('Zoya').wall!.picked).toEqual([]);
  });
  it('finds groups, and works out the last by itself', () => {
    next();
    expect(solve('Zoya', 2)).toEqual(['changed']);
    expect(phone('Zoya').wall).toMatchObject({ tiles: { length: 12 }, found: [{ group: 2, words: ['Iron', 'Boot', 'Thimble', 'Top hat'] }] });
    expect(pick('Zoya', 'Iron')).toBe('nothing');
    solve('Zoya', 0, 3);
    expect(phone('Zoya').wall).toMatchObject({ tiles: [], linking: true, found: { length: 4 } });
    expect(screen().walls![0]).toMatchObject({ team: people.Zoya.team, found: 4, done: true });
  });
  it('only counts wrong guesses once two groups are left, and then allows three', () => {
    next();
    for (let i = 0; i < 5; i++) pick('Zoya', 'Brick', 'Ore', 'Wool', 'Iron');
    expect(phone('Zoya').wall).toMatchObject({ misses: 5, tries: null, picked: [] });
    solve('Zoya', 0, 1);
    expect(phone('Zoya').wall!.tries).toBe(3);
    const wrong = () => pick('Zoya', 'Iron', 'Boot', 'Thimble', 'Brigade');
    expect([wrong(), wrong(), wrong()]).toEqual(['tapped', 'tapped', 'changed']);
    expect(phone('Zoya').wall).toMatchObject({ tries: 0, linking: false });
    expect(solve('Zoya', 2)).toEqual(['nothing']);
  });
  it('gives everyone the groups and a chance to name them when time runs out', () => {
    next();
    solve('Priya', 0, 1);
    expect(type('Zoya', 'Too soon', false, 0)).toBe(false);
    wait(150_000);
    expect(room.question).toMatchObject({ stage: 'open', part: 'links', deadline: now + 45_000 });
    expect(phone('Zoya').wall).toMatchObject({ linking: true, tiles: [], found: { length: 4 }, tries: null });
    expect(type('Zoya', 'Cluedo weapons', false, 1)).toBe(true);
    wait(45_000);
    expect(room.question!.stage).toBe('checking');
    next();
    // Two groups found, no links; no groups found, one link.
    expect([score('Priya'), score('Zoya'), score('Meera')]).toEqual([20, 10, 0]);
  });
  it('gives ten a group, ten a link and twenty for the lot', () => {
    next();
    solve('Priya', 0, 1, 2);
    ['catan resources', 'Cluedo weapons', 'monopoly tokens', 'roads in bengaluru'].forEach((t, i) => expect(type(i % 2 ? 'Kabir' : 'Priya', t, false, i)).toBe(true));
    expect(type('Kabir', '', true)).toBe(true);
    expect(phone('Priya').wall).toMatchObject({ sent: true, links: ['catan resources', 'Cluedo weapons', 'monopoly tokens', 'roads in bengaluru'] });
    expect(type('Priya', 'Changed my mind', false, 0)).toBe(false);
    solve('Zoya', 0, 1, 2); type('Zoya', '', true); solve('Meera', 3); solve('Meera', 2, 1); type('Meera', '', true);
    expect(label()).toBe('Close answers'); // everyone is in, so there's no second half to wait for
    next(); next();
    expect([score('Priya'), score('Zoya'), topPoints(content.rounds[0], wanted())]).toEqual([100, 40, 100]);
    expect(screen().reveal!.groups).toMatchObject([{ link: 'Catan resources', words: ['Brick', 'Ore', 'Wool', 'Grain'], found: { length: 3 }, named: [people.Priya.team] }, {}, {}, {}]);
    expect(phone('Zoya').reveal).toMatchObject({ right: true, points: 40, groups: [{ found: true, said: '', right: false }, {}, {}, {}] });
  });
  it('sends near misses to the host, separately for each group', () => {
    next(); next();
    expect(label()).toBe('Close answers');
    type('Zoya', 'Catan resorces', false, 0); type('Meera', 'Catan resorces', false, 1);
    next();
    expect(hostView(frame(room, content), new Set(), null).groups).toMatchObject([{ text: 'Catan resorces', about: 'Catan resources', right: null }, { about: 'Cluedo weapons', right: false }]);
    expect(primaryAction(room, content)).toMatchObject({ label: 'Show the groups', blocked: 'Mark the answer above first' });
    const key = hostView(frame(room, content), new Set(), null).groups[0].key;
    ok(host({ type: 'mark', key, right: true }));
    next();
    expect([score('Zoya'), score('Meera')]).toEqual([10, 0]);
    ok(host({ type: 'mark', key, right: false }));
    expect(score('Zoya')).toBe(0);
  });
  it('gives somebody who comes in late a wall of their own', () => {
    next();
    enter('Late');
    expect(phone('Late').wall).toMatchObject({ tiles: { length: 16 }, picked: [] });
    expect(pick('Late', 'Brick')).toBe('tapped');
    expect(phone('Late').wall!.picked).toHaveLength(1);
    wait(150_000);
    enter('Later');
    expect(phone('Later').wall).toMatchObject({ linking: true, found: { length: 4 } });
    expect(type('Later', 'Catan resources', false, 0)).toBe(true);
    next(); next();
    expect(score('Later')).toBe(10);
  });
  it('says what a wall still needs', () => {
    const data = structuredClone(wanted().data);
    const problem = () => questionProblem('wall', { prompt: '', answer: '', image_url: null, data });
    expect(problem()).toBeNull();
    data.groups![1].words[0] = 'ore ';
    expect(problem()).toBe('“Ore” is on two tiles');
    data.groups![1].words[0] = '';
    expect(problem()).toBe('Fill in 1 more tile');
    data.groups![1].words[0] = 'Rope'; data.groups![3].link = ' ';
    expect(problem()).toBe('Say what links each group');
  });
  it('is played to the end by practice players', () => {
    room = createRoom(content, { kind: 'practice', code: 'KLMT', seed: 3 });
    goto(0); next();
    for (let i = 0; i < 200 && room.question!.stage === 'open'; i++) wait(1000);
    next();
    expect(Math.max(...scores(room).values())).toBeGreaterThan(0);
  });
});

describe('pounce and bounce', () => {
  beforeEach(() => goto(1)); // it goes to Priya and Kabir first

  it('takes secret answers from everyone but the side it goes to', () => {
    expect([label(), answering(room)]).toEqual(['Open the pounce', null]);
    next();
    expect(screen()).toMatchObject({ part: 'pounce', turn: { team: people.Priya.team }, pounced: [] });
    expect(phone('Priya').pounce).toMatchObject({ can: false, away: 0 });
    expect(phone('Meera').pounce).toEqual({ can: true, first: 'Team Priya', away: 2 });
    expect(phone('Meera').turn).toBeNull();
    expect(type('Kabir', 'Tagore')).toBe(false);
    expect(type('Zoya', 'Tagore')).toBe(true);
    expect(screen().pounced).toEqual([people.Zoya.team]);
    expect(phone('Meera').pounce!.away).toBe(1);
    expect(JSON.stringify([screen(), phone('Meera')])).not.toContain('Tagore');
  });
  it('then goes round out loud, without the ones who pounced, and adds it all up at the end', () => {
    next(); type('Zoya', 'Tagore');
    wait(20_000);
    expect(room.question!.part).toBe('bounce');
    expect(answering(room)).toBe(people.Priya.team);
    expect(hostView(frame(room, content), new Set(), null)).toMatchObject({ worth: { right: 10, wrong: 0 }, groups: [{ text: 'Tagore', right: true }] });
    ok(host({ type: 'wrong' }));
    expect(answering(room)).toBe(people.Meera.team);
    expect([score('Priya'), score('Zoya')]).toEqual([0, 0]); // the pounce stays quiet until the answer is out
    ok(host({ type: 'right' }));
    expect(room.question!.stage).toBe('revealed');
    expect([score('Priya'), score('Zoya'), score('Meera')]).toEqual([0, 10, 10]);
    expect(phone('Zoya').reveal).toMatchObject({ right: true, points: 10 });
    expect(phone('Priya').reveal).toMatchObject({ right: false, points: 0 });
  });
  it('costs points to pounce wrong, and nothing to half-type one', () => {
    next(); type('Zoya', 'C. V. Raman'); type('Meera', 'Tag', false);
    next();
    expect(room.question!.order).toEqual([people.Priya.team, people.Meera.team]);
    ok(host({ type: 'nobody' }));
    expect([score('Zoya'), score('Meera')]).toEqual([-5, 0]);
  });
  it('waits for a doubtful pounce to be marked before the answer goes up', () => {
    next(); type('Zoya', 'Rabindranath Tagor'); next();
    ok(host({ type: 'right' }));
    expect(room.question!.stage).toBe('checking');
    expect(primaryAction(room, content)!.blocked).toBe('Mark the answer above first');
    ok(host({ type: 'mark', key: 'rabindranath tagor', right: true }));
    next();
    expect([score('Priya'), score('Zoya')]).toEqual([10, 10]);
  });
  it('can be marked while the bounce goes on, and skips the bounce when everyone else pounced', () => {
    next(); type('Zoya', 'Rabindranath Tagor'); type('Meera', 'Nehru'); next();
    ok(host({ type: 'mark', key: 'rabindranath tagor', right: true }));
    expect(host({ type: 'award', team: people.Zoya.team })).toMatchObject({ ok: false });
    ok(host({ type: 'wrong' }));
    expect([room.question!.stage, label()]).toEqual(['checking', 'Show Rabindranath Tagore']);
  });
  it('goes to the next side first on the next question', () => {
    next(); next(); ok(host({ type: 'right' })); next();
    // Known while it's being read out, so they can listen up. Nobody has the floor yet.
    expect([screen().turn!.team, phone('Zoya').turn, answering(room)]).toEqual([people.Zoya.team, null, null]);
    next();
    expect(screen().turn!.team).toBe(people.Zoya.team);
  });
  it("can't be played another way", () => {
    expect(host({ type: 'mode', mode: 'buzz' })).toMatchObject({ ok: false, message: expect.stringContaining('Pounce and bounce') });
    next();
    expect(host({ type: 'nobody' })).toMatchObject({ ok: false });
  });
});

describe('hidden pictures', () => {
  beforeEach(() => goto(2));

  it('drops from fifty to ten as the tiles come off', () => {
    expect([0, 2999, 3000, 9000, 9e9].map(tilesOff)).toEqual([1, 1, 2, 4, UNCOVER_TILES]);
    expect([1, 8, 16, UNCOVER_TILES].map((n) => uncoverWorth(n, 50, 10))).toEqual([50, 40, 25, 10]);
    expect([...uncoverOrder('x')].sort((a, b) => a - b)).toEqual(Array.from({ length: UNCOVER_TILES }, (_, i) => i));
    expect(uncoverOrder('x')).not.toEqual(uncoverOrder('y'));
  });
  it('stops when somebody buzzes, for what it was worth then, and carries on if they are wrong', () => {
    expect(label()).toBe('Start uncovering');
    expect(screen().question!.uncover).toMatchObject({ since: null, shown_ms: 0, from: 50, to: 10 });
    next();
    expect(screen().question!.uncover!.since).toBe(now);
    now += 21_000; press('Zoya', 100); wait(300);
    expect(screen().question!.uncover).toMatchObject({ since: null, shown_ms: 20_900 });
    expect(hostView(frame(room, content), new Set(), null).worth).toEqual({ right: 40, wrong: 5 });
    ok(host({ type: 'wrong' }));
    expect(screen().question!.uncover).toMatchObject({ since: now, shown_ms: 20_900 });
    now += 24_100; press('Meera'); wait(300);
    ok(host({ type: 'right' }));
    expect([score('Zoya'), score('Meera')]).toEqual([-5, 25]);
    expect(screen().question).toMatchObject({ uncover: null, image_url: expect.stringContaining('HIDDEN-PICTURE') });
  });
  it('keeps the picture off phones until the answer is out', () => {
    next();
    expect(JSON.stringify(phone('Zoya'))).not.toContain('HIDDEN-PICTURE');
    press('Zoya'); wait(300); ok(host({ type: 'right' }));
    expect(phone('Zoya').question!.image_url).toContain('HIDDEN-PICTURE');
  });
  it('shows an ordinary picture when nobody can buzz to stop it', () => {
    ok(host({ type: 'mode', mode: 'phones' }));
    expect(screen().question!.uncover).toBeNull();
    next(); type('Zoya', 'Carcassonne'); next(); next();
    expect(score('Zoya')).toBe(10);
  });
});

describe('sound', () => {
  it('plays when the host says so, on the big screen alone, and stops at a buzz', () => {
    goto(2);
    expect(host({ type: 'sound', play: true })).toMatchObject({ ok: false });
    ok(host({ type: 'skip' }));
    expect(screen().sound).toEqual({ url: 'https://files.test/SOUND.mp3', id: 0, playing: false });
    ok(host({ type: 'sound', play: true }));
    expect([screen().sound, hostView(frame(room, content), new Set(), null).sound]).toEqual([{ url: 'https://files.test/SOUND.mp3', id: 1, playing: true }, { playing: true }]);
    expect(JSON.stringify(phone('Zoya'))).not.toContain('SOUND.mp3');
    ok(host({ type: 'sound', play: true })); // from the start again
    expect(screen().sound!.id).toBe(2);
    next(); press('Zoya'); wait(300);
    expect(screen().sound!.playing).toBe(false);
  });
});

describe('what is kept for afterwards', () => {
  it('counts who got each question, and takes it back with Undo', () => {
    goto(1); next(); type('Zoya', 'Tagore'); next(); ok(host({ type: 'right' }));
    expect(statsOf(room)).toEqual([{ round: 1, number: 1, right: 2, of: 3, mode: 'aloud' }]);
    ok(host({ type: 'undo' }));
    expect(statsOf(room)).toEqual([]);
  });
  it('offers only a chosen team name for the public page', () => {
    expect(results(room, content).map((r) => [r.name, r.public_name, r.members, r.piece])).toEqual([['Team Priya', null, 2, 0], ['Zoya', null, 1, null], ['Meera', null, 1, null]]);
    ok(nameTeam(room, people.Priya, 'Meeple People'));
    expect(results(room, content)[0]).toMatchObject({ name: 'Meeple People', public_name: 'Meeple People' });
  });
  it('opens a room saved by the last version, in the middle of a question', () => {
    goto(1);
    const plain = JSON.parse(JSON.stringify(room));
    delete plain.stats; delete plain.sound;
    for (const key of ['part', 'walls', 'shown_ms']) delete plain.question[key];
    plain.tie_used = 2;
    delete (content as Partial<QuizContent>).cover_url;
    upgradeRoom(plain, content);
    room = plain;
    people.Zoya = room.players.find((p) => p.name === 'Zoya')!;
    expect(room).toMatchObject({ tie_used: 2, stats: {}, history: [], question: { walls: {}, order: { length: 3 } } });
    next();
    expect(type('Zoya', 'Tagore')).toBe(true);
    expect(screen().cover_url).toBeNull();
  });
});
