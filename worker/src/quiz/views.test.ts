import { describe, expect, it } from 'vitest';
import { answering, buzz, createRoom, hostAction, join, primaryAction, submit, tick, type Player } from './engine';
import type { AnswerMode, HostAction, QuizContent } from './protocol';
import { testContent } from './test-content';
import { frame, hostView, playerView, screenView } from './views';

/** Plays a whole quiz, handing every step to `look`. */
function play(content: QuizContent, look: (at: { revealed: boolean; question: number; round: number }, views: { screen: string; phones: string[] }) => void) {
  const room = createRoom(content, { kind: 'live', code: 'KLMT' });
  const people = ['Priya', 'Kabir', 'Zoya'].map((n) => (join(room, n, n) as { player: Player }).player);
  let now = 1_000_000;
  const show = () => {
    const f = frame(room, content);
    look({ revealed: room.question?.stage === 'revealed', question: room.index, round: room.round },
      { screen: JSON.stringify(screenView(f)), phones: people.map((p) => JSON.stringify(playerView(f, p))) });
  };
  const host = (a: Partial<HostAction>) => { const r = hostAction(room, content, { step: room.step, ...a } as HostAction, now); expect(r).toEqual({ ok: true }); show(); };
  show();
  for (let i = 0; i < 200 && room.phase !== 'finished'; i++) {
    now += 100;
    const q = room.question;
    const wanted = q && content.rounds[room.round].questions[room.index];
    if (q?.stage === 'open' && room.modes[room.round] === 'phones' && !Object.keys(q.answers).length) {
      submit(room, content, people[0], wanted!.id, { text: 'Paris', option: 1 }, false, now); show();
      submit(room, content, people[0], wanted!.id, { text: 'Paris', option: 1 }, true, now); show();
      submit(room, content, people[1], wanted!.id, { text: 'Rome', option: 0 }, true, now); show();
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
  it.each<AnswerMode | 'as written'>(['as written', 'phones', 'buzz', 'aloud'])('phones and the big screen never get an answer early (%s)', (mode) => {
    const content = testContent();
    if (mode !== 'as written') content.rounds.forEach((r) => { r.answer_mode = mode; });
    let steps = 0;
    play(content, ({ revealed, round, question }, { screen, phones }) => {
      steps++;
      for (const text of [screen, ...phones]) {
        expect(text).not.toContain('SECRET-ACCEPT');
        content.rounds.forEach((r, ri) => r.questions.forEach((q, qi) => {
          const now_ = ri === round && qi === question;
          if (q.note && !(now_ && revealed)) expect(text).not.toContain(q.note);
          // For multiple choice the text is one of the options, so check nothing marks it out.
          if (r.type === 'open' && !(now_ && revealed)) expect(text).not.toContain(q.answer);
          if (r.type === 'multiple_choice' && now_ && !revealed) expect(text).not.toMatch(/"correct"|"right":true/);
        }));
        if (!revealed) expect(JSON.parse(text).reveal).toBeNull();
      }
      for (const phone of phones) expect(phone).not.toContain('SECRET-NOTE'); // the note is for the big screen
      // Nobody's answer is shown to anyone else before the reveal.
      if (!revealed) { expect(screen).not.toMatch(/Paris|Rome/); expect(phones[1]).not.toContain('Paris'); }
    });
    expect(steps).toBeGreaterThan(20);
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
