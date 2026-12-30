// What each surface may see. Phones and the big screen never receive the answer,
// the "also accept" list or the host's note before the reveal: they aren't
// hidden on the page, they aren't sent. views.test.ts checks every step.

import {
  answering, keyOf, labelOf, modeOf, primaryAction, questionOf, ranking, roundOf,
  type Player, type QuestionState, type RoomState,
} from './engine';
import type {
  BuzzView, HostView, MarkGroup, PickView, PlayerView, QuestionView, QuizContent, RevealView, ScreenView, TeamView, TimerView,
} from './protocol';

/** Worked out once per change and shared by everyone's view. */
export interface Frame {
  state: RoomState;
  content: QuizContent;
  teams: TeamView[];
}

export function frame(state: RoomState, content: QuizContent): Frame {
  return {
    state, content,
    teams: ranking(state).map(({ team, score, place }) => ({ id: team.id, name: team.name, colour: team.colour, score, place })),
  };
}

function base(f: Frame) {
  const { state, content } = f;
  const round = roundOf(state, content);
  return {
    phase: state.phase,
    stage: state.question?.stage ?? null,
    quiz: { name: content.name, theme: content.theme, look: content.look },
    practice: state.kind === 'practice',
    round: round && state.phase !== 'lobby' ? {
      number: state.round + 1, total: content.rounds.length, label: labelOf(state, content, state.round), mode: modeOf(state),
      questions: round.questions.length, points_right: round.config.points_right, points_wrong: round.config.points_wrong,
    } : null,
  };
}

function questionView(f: Frame): QuestionView | null {
  const q = questionOf(f.state, f.content);
  const round = roundOf(f.state, f.content);
  if (!q || !round) return null;
  return {
    number: f.state.index + 1, total: round.questions.length, prompt: q.prompt,
    options: round.type === 'multiple_choice' ? (q.data.options ?? []) : null, image_url: q.image_url,
  };
}

function timerView(q: QuestionState | null): TimerView | null {
  if (!q || q.stage !== 'open' || (q.deadline === null && q.left_ms === null)) return null;
  return { deadline: q.deadline, left_ms: q.left_ms, total_ms: q.total_ms };
}

function buzzView(q: QuestionState | null): BuzzView | null {
  if (!q || q.stage !== 'buzzed' || !q.queue.length) return null;
  const [first, ...line] = q.queue;
  return { first: first.team, line: line.map((b) => ({ team: b.team, gap_ms: Math.round(b.at - first.at) })) };
}

function turnView(state: RoomState): ScreenView['turn'] {
  const team = modeOf(state) === 'aloud' ? answering(state) : null;
  return team ? { team, next: state.question!.order.slice(1, 4) } : null;
}

const lockedTeams = (q: QuestionState | null) =>
  (q ? Object.entries(q.answers).filter(([, a]) => a.locked_at !== null).sort((a, b) => a[1].locked_at! - b[1].locked_at!).map(([t]) => t) : []);

function groups(f: Frame): MarkGroup[] {
  const q = f.state.question;
  const wanted = questionOf(f.state, f.content);
  if (!q || !wanted || modeOf(f.state) !== 'phones') return [];
  const byKey = new Map<string, MarkGroup>();
  for (const [team, a] of Object.entries(q.answers)) {
    const key = keyOf(a);
    const text = a.option !== null ? (wanted.data.options?.[a.option] ?? '') : a.text.trim();
    const group = byKey.get(key);
    if (group) group.teams.push(team);
    else byKey.set(key, { key, text, teams: [team], right: a.right, auto: a.auto });
  }
  const rank = (g: MarkGroup) => (g.right === null ? 0 : g.right ? 1 : 2);
  return [...byKey.values()].sort((a, b) => rank(a) - rank(b) || b.teams.length - a.teams.length);
}

/** Null until the host shows the answer. */
function revealView(f: Frame): RevealView | null {
  const q = f.state.question;
  const wanted = questionOf(f.state, f.content);
  if (!q || !wanted || q.stage !== 'revealed') return null;
  const picks: PickView[] = groups(f).map((g) => ({
    text: g.text, option: g.key.startsWith('#') ? Number(g.key.slice(1)) : null, teams: g.teams, right: g.right === true,
  }));
  return {
    answer: wanted.answer, option: wanted.data.options ? (wanted.data.correct ?? null) : null, note: wanted.note, picks,
    scored: Object.entries(q.given).filter(([, points]) => points !== 0).map(([team, points]) => ({ team, points })),
  };
}

export function screenView(f: Frame): ScreenView {
  const q = f.state.question;
  return {
    ...base(f), role: 'screen', code: f.state.code, question: questionView(f), timer: timerView(q), teams: f.teams,
    locked: q?.stage === 'open' ? lockedTeams(q) : [], buzz: buzzView(q), turn: turnView(f.state), reveal: revealView(f),
  };
}

function playerBuzz(f: Frame, team: string): PlayerView['buzz'] {
  const q = f.state.question;
  if (!q || modeOf(f.state) !== 'buzz' || q.stage === 'revealed' || q.stage === 'checking') return null;
  const nothing = { first: null, place: 0, gap_ms: 0 };
  if (q.tried.includes(team)) return { state: 'out', ...nothing };
  if (q.stage === 'reading') return { state: 'asleep', ...nothing };
  if (q.stage === 'open') return { state: 'live', ...nothing };
  const first = f.state.teams.find((t) => t.id === q.queue[0]?.team)?.name ?? null;
  const place = q.queue.findIndex((b) => b.team === team);
  if (place === 0) return { state: 'first', first, place: 0, gap_ms: 0 };
  if (place > 0) return { state: 'line', first, place, gap_ms: Math.round(q.queue[place].at - q.queue[0].at) };
  return { state: 'other', first, place: 0, gap_ms: 0 };
}

export function playerView(f: Frame, player: Player): PlayerView {
  const { state, content } = f;
  const q = state.question;
  const mode = modeOf(state);
  const mine = f.teams.find((t) => t.id === player.team)!;
  const a = q?.answers[player.team] ?? null;
  const wanted = questionOf(state, content);
  const turn = turnView(state);
  const shown = q?.stage === 'revealed';
  return {
    ...base(f), role: 'player', code: state.code,
    question: mode === 'phones' || content.question_on_phones ? questionView(f) : null,
    timer: timerView(q),
    me: {
      player: player.id, name: player.name, team: mine, teams: f.teams.length,
      tied_with: f.teams.filter((t) => t.place === mine.place).length - 1,
    },
    answer: a && { text: a.text, option: a.option, locked: a.locked_at !== null || q!.stage !== 'open' },
    buzz: playerBuzz(f, player.team),
    turn: turn && {
      you: turn.team === player.team,
      name: state.teams.find((t) => t.id === turn.team)?.name ?? '',
      away: Math.max(0, q!.order.indexOf(player.team)),
    },
    reveal: shown && wanted ? {
      answer: wanted.answer, option: wanted.data.options ? (wanted.data.correct ?? null) : null,
      right: mode === 'phones' ? (a ? a.right === true : null) : (q!.given[player.team] ?? 0) > 0 ? true : q!.tried.includes(player.team) ? false : null,
      points: q!.given[player.team] ?? 0,
    } : null,
  };
}

export function hostView(f: Frame, online: ReadonlySet<string>, saved: boolean | null): HostView {
  const { state, content } = f;
  const q = state.question;
  const wanted = questionOf(state, content);
  const round = roundOf(state, content);
  const upcoming = state.phase === 'question' ? round?.questions[state.index + 1] : state.phase === 'round_intro' ? round?.questions[0] : undefined;
  const nextRound = state.phase === 'scores' || (state.phase === 'question' && !upcoming) ? content.rounds[state.round + 1] : undefined;
  const live = new Set(state.players.filter((p) => p.bot || online.has(p.id)).map((p) => p.team));
  const bots = new Set(state.players.filter((p) => p.bot).map((p) => p.team));
  return {
    ...base(f), role: 'host', code: state.code, question: questionView(f), timer: timerView(q),
    primary: primaryAction(state, content), step: state.step,
    answer: wanted && { text: wanted.answer, accept: wanted.accept, note: wanted.note },
    coming_up: upcoming ? upcoming.prompt : nextRound ? `Round ${state.round + 2}: ${labelOf(state, content, state.round + 1)}` : null,
    teams: f.teams.map((t) => ({ ...t, online: live.has(t.id), bot: bots.has(t.id) })),
    locked: q?.stage === 'open' ? lockedTeams(q) : [],
    groups: q && (q.stage === 'checking' || q.stage === 'revealed') ? groups(f) : [],
    buzz: buzzView(q), turn: turnView(state), reveal: revealView(f),
    undo: state.history.length ? state.history[state.history.length - 1].label : null,
    latecomers: state.latecomers,
    run_sheet: content.rounds.map((r, i) => ({ label: labelOf(state, content, i), mode: state.modes[i], questions: r.questions.length })),
    saved,
  };
}
