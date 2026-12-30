import { describe, expect, it } from 'vitest';
import { answering, buzz, createRoom, hostAction, join, joinSide, primaryAction, questionOf, submit, tap, tick, type Player } from './engine';
import type { AnswerMode, HostAction, QuizContent } from './protocol';
import { teamContent, testContent, wallContent } from './test-content';
import { wallTiles } from './protocol';
import { frame, hostView, playerView, screenView } from './views';

/** Plays a whole quiz, handing every step to `look`. */
function play(content: QuizContent, withTeam: boolean, look: (at: { revealed: boolean; question: string | null; stage: string | null; clue: number }, views: { screen: string; phones: string[] }) => void) {
  const room = createRoom(content, { kind: 'live', code: 'KLMT' });
  const people = ['Priya', 'Kabir', 'Zoya'].map((n) => (join(room, n, n) as { player: Player }).player);
  // Zoya plays with someone, and the others alone.
  if (withTeam) { const { player } = join(room, 'Dev', 'Dev') as { player: Player }; joinSide(room, player, people[2].team); }
  let now = 1_000_000;
  const show = () => {
    const f = frame(room, content);
    look({ revealed: room.question?.stage === 'revealed', question: questionOf(room, content)?.id ?? null, stage: room.question?.stage ?? null, clue: room.question?.clue ?? -1 },
      { screen: JSON.stringify(screenView(f)), phones: people.map((p) => JSON.stringify(playerView(f, p))) });
  };
  const host = (a: Partial<HostAction>) => { const r = hostAction(room, content, { step: room.step, ...a } as HostAction, now); expect(r).toEqual({ ok: true }); show(); };
  show();
  let solving = 0;
  for (let i = 0; i < 200 && room.phase !== 'finished'; i++) {
    now += 100;
    const q = room.question;
    const wanted = q && questionOf(room, content);
    if (room.phase === 'board') { host({ type: 'pick', question: content.rounds[room.round].questions.find((x) => !room.used.includes(x.id))!.id }); continue; }
    if (q?.stage === 'wager') { host({ type: 'wager', points: 10 }); continue; }
    if (q?.stage === 'open' && q.part === 'wall' && solving < 3) {
      // One side finds its groups while the others look on.
      wallTiles(wanted!).forEach((t, at) => { if (t.group === solving) { tap(room, content, people[0], wanted!.id, at); show(); } });
      solving++;
      continue;
    }
    if (q?.stage === 'open' && q.part === 'pounce' && !Object.keys(q.answers).length) {
      people.forEach((p, k) => submit(room, content, p, wanted!.id, { text: ['Paris', 'Rome', 'Oslo'][k] }, true, now));
      show();
    }
    const typed = content.rounds[room.round].type === 'nearest' ? ['555', '666'] : ['Paris', 'Rome'];
    if (q?.stage === 'open' && room.modes[room.round] === 'phones' && !Object.keys(q.answers).length) {
      submit(room, content, people[0], wanted!.id, { text: typed[0], option: 1 }, false, now); show();
      submit(room, content, people[0], wanted!.id, { text: typed[0], option: 1 }, true, now); show();
      submit(room, content, people[1], wanted!.id, { text: typed[1], option: 0 }, true, now); show();
    }
    if (q?.stage === 'open' && room.modes[room.round] === 'buzz') {
      const who = people.find((p) => !q.tried.includes(p.team))!;
      buzz(room, content, who, wanted!.id, now, 100, now); show();
      now += 400; tick(room, content, now); show();
    }
    if (answering(room)) { host({ type: q!.tried.length ? 'right' : 'wrong' }); continue; }
    expect(primaryAction(room, content)?.blocked).toBeNull();
    host({ type: 'next' });
  }
  expect(room.phase).toBe('finished');
}

describe('secrecy', () => {
  const each = [...(['as written', 'phones', 'buzz', 'aloud'] as const).flatMap((mode) => [['solo', mode], ['teams', mode]] as const), ['walls', 'as written'] as const];
  it.each(each)('phones and the big screen never get an answer early (%s, %s)', (kind, mode) => {
    const content = kind === 'walls' ? wallContent() : kind === 'teams' ? teamContent() : testContent();
    if (mode !== 'as written') content.rounds.forEach((r) => { if (r.type !== 'nearest') r.answer_mode = mode as AnswerMode; });
    let steps = 0;
    const seen = new Set<string>();
    play(content, kind === 'teams', ({ revealed, question, stage, clue }, { screen, phones }) => {
      steps++;
      for (const text of [screen, ...phones]) {
        const view = JSON.parse(text);
        expect(text).not.toContain('SECRET-ACCEPT');
        for (const r of content.rounds) {
          for (const q of r.questions) {
            const here = q.id === question;
            const out = here && revealed;
            if (here) seen.add(q.id);
            if (q.note && !out) expect(text).not.toContain(q.note);
            // For multiple choice the text is one of the options, so check nothing marks it out.
            if (r.type !== 'multiple_choice' && q.answer && !out) expect(text).not.toContain(q.answer);
            // Which tiles go together, and why, stay in the room. Only the side that found a group sees it.
            for (const g of q.data.groups ?? []) {
              if (!out) expect(text).not.toContain(g.link);
              if (!out && text !== phones[0] && view.part !== 'links') expect(text).not.toContain(JSON.stringify(g.words).slice(1, -1));
              if (!here) expect(text).not.toContain(g.words[0]);
            }
            if (q.data.uncover && !out) for (const phone of phones) expect(phone).not.toContain(q.image_url);
            if (q.data.sound_url) for (const phone of phones) expect(phone).not.toContain(q.data.sound_url);
            if (r.type === 'multiple_choice' && here && !revealed) expect(text).not.toMatch(/"correct"|"right":true/);
            // Clues come one at a time, squares are blank until they're picked, and bets go in blind.
            (q.data.clues ?? []).forEach((c, i) => { if (!out && !(here && i <= clue)) expect(text).not.toContain(c); });
            if (r.type === 'clue_board' && (!here || stage === 'wager')) expect(text).not.toContain(q.prompt);
            if (q.data.puzzle && (!here || stage === 'reading')) expect(text).not.toContain(q.data.puzzle);
            if (q.data.wager && !here) expect(text).not.toMatch(/wager":true/);
          }
        }
        if (!revealed) expect(view.reveal).toBeNull();
      }
      for (const phone of phones) expect(phone).not.toContain('SECRET-NOTE'); // the note is for the big screen
      // Nobody's answer is shown to anyone else before the reveal.
      if (!revealed) { expect(screen).not.toMatch(/Paris|Rome|555|666/); expect(phones[1]).not.toMatch(/Paris|555/); }
    });
    expect(steps).toBeGreaterThan(20);
    expect(seen.size).toBe(content.rounds.flatMap((r) => r.questions).length);
  });

  it('gives the host the answer from the start', () => {
    const content = testContent();
    const room = createRoom(content, { kind: 'practice', code: 'KLMT' });
    for (let i = 0; i < 2; i++) hostAction(room, content, { type: 'next', step: room.step }, 0);
    expect(hostView(frame(room, content), new Set(), null)).toMatchObject({
      answer: { text: 'Forty-five', note: 'SECRET-NOTE-1' }, coming_up: 'Which came first?', primary: { label: 'Open answers' }, undo: 'Showed question 1',
    });
  });

  it('never sends a token to anyone', () => {
    const content = testContent();
    const room = createRoom(content, { kind: 'live', code: 'KLMT' });
    const { player } = join(room, 'token-xyz', 'Priya') as { player: Player };
    const f = frame(room, content);
    expect(JSON.stringify([screenView(f), playerView(f, player), hostView(f, new Set([player.id]), null)])).not.toContain('token-xyz');
  });
});

it('keeps buzzer questions off phones when the quiz says so', () => {
  const content = { ...testContent(), question_on_phones: false };
  const room = createRoom(content, { kind: 'live', code: 'KLMT' });
  const { player } = join(room, 't', 'Priya') as { player: Player };
  const go = (type: 'next' | 'skip') => hostAction(room, content, { type, step: room.step }, 0);
  go('next'); go('next');
  expect(playerView(frame(room, content), player).question).not.toBeNull(); // options still need tapping
  go('skip'); go('skip'); go('next'); go('next'); go('skip'); go('skip'); go('next'); go('next');
  expect(room.round).toBe(2);
  expect(playerView(frame(room, content), player)).toMatchObject({ question: null, buzz: { state: 'asleep' } });
});

it('tells a phone where it stands', () => {
  const content = testContent();
  const room = createRoom(content, { kind: 'live', code: 'KLMT' });
  const [a, b, c] = ['A', 'B', 'C'].map((n) => (join(room, n, n) as { player: Player }).player);
  hostAction(room, content, { type: 'adjust', team: a.team, points: 10 }, 0);
  hostAction(room, content, { type: 'adjust', team: b.team, points: 10 }, 0);
  const f = frame(room, content);
  expect(playerView(f, b).me).toMatchObject({ team: { score: 10, place: 1 }, tied_with: 1, teams: 3 });
  expect(playerView(f, c).me).toMatchObject({ team: { score: 0, place: 3 }, tied_with: 0 });
});
