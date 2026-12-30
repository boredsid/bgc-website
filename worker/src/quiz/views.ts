// What each surface may see. Phones and the big screen never receive the answer,
// the "also accept" list or the host's note before the reveal: they aren't
// hidden on the page, they aren't sent. views.test.ts checks every step.

import {
  answering, canJoin, hasTeams, keyOf, labelOf, maxWager, membersOf, missBy, modeOf, primaryAction, questionOf, ranking, roundOf, squareName, stake, tieToBreak,
  type Player, type QuestionState, type RoomState,
} from './engine';
import {
  BOARD_COLS, BOARD_ROWS, CLUES, puzzleOf, readNumber, topPoints,
  type BoardView, type BuzzView, type HostView, type MarkGroup, type PickView, type PlayerView, type QuestionView,
  type QuizContent, type RevealView, type ScreenView, type TeamView, type TimerView,
} from './protocol';

/** Worked out once per change and shared by everyone's view. */
export interface Frame {
  state: RoomState;
  content: QuizContent;
  teams: TeamView[];
  /** Who is on each team. People on their own aren't in it. */
  members: Record<string, string[]>;
}

export function frame(state: RoomState, content: QuizContent): Frame {
  const members: Record<string, string[]> = {};
  for (const t of state.teams) if (t.piece !== null) members[t.id] = [];
  for (const p of state.players) members[p.team]?.push(p.name);
  return {
    state, content, members,
    teams: ranking(state).map(({ team, score, place }) => ({ id: team.id, name: team.name, colour: team.colour, piece: team.piece, score, place })),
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
    teams_on: hasTeams(state),
    tie: state.tie,
    names: Object.fromEntries((state.tie ?? []).map((id) => [id, state.teams.find((t) => t.id === id)?.name ?? ''])),
    round: round && state.phase !== 'lobby' ? {
      number: state.round + 1, total: content.rounds.length, label: state.tie ? 'Tie-break' : labelOf(state, content, state.round),
      type: round.type, mode: modeOf(state), questions: round.questions.length,
      points_right: Math.max(...round.questions.map((q) => topPoints(round, q)), 0), points_wrong: round.config.points_wrong,
    } : null,
    worth: stake(state, content),
    wager: state.question?.wager ?? null,
    board: boardView(f),
  };
}

/** `all` is for the host, who may read ahead. Everyone else gets only what's been shown. */
function questionView(f: Frame, all = false): QuestionView | null {
  const q = questionOf(f.state, f.content);
  const round = roundOf(f.state, f.content);
  if (!q || !round) return null;
  const { stage, clue } = f.state.question!;
  const over = all || stage === 'revealed';
  // They bet before they see it.
  const hidden = stage === 'wager' && !all;
  const count = CLUES[round.type];
  return {
    number: f.state.tie ? 1 : round.type === 'clue_board' ? f.state.used.filter((id) => round.questions.some((x) => x.id === id)).length : f.state.index + 1,
    total: f.state.tie ? 1 : round.questions.length,
    prompt: hidden ? '' : q.prompt,
    options: round.type === 'multiple_choice' ? (q.data.options ?? []) : null,
    image_url: hidden ? null : q.image_url,
    clues: count ? Array.from({ length: count }, (_, i) => (over || i <= clue ? (q.data.clues?.[i] ?? '') : null)) : null,
    shown: count ? clue + 1 : 0,
    ladder: count ? (round.config.ladder ?? null) : null,
    // The race starts when the letters appear.
    letters: round.type === 'missing_vowels' && (over || stage !== 'reading') ? puzzleOf(q) : null,
    unit: q.data.unit || null,
    square: squareName(round, q),
  };
}

function boardView(f: Frame): BoardView | null {
  const { state, content } = f;
  const round = roundOf(state, content);
  if (state.phase !== 'board' || !round) return null;
  const open = round.questions.filter((q) => !state.used.includes(q.id));
  return {
    columns: Array.from({ length: BOARD_COLS }, (_, col) => col).filter((col) => round.questions.some((q) => (q.data.col ?? 0) === col)).map((col) => ({
      name: round.config.categories?.[col]?.trim() ?? '',
      squares: Array.from({ length: BOARD_ROWS }, (_, row) => {
        const q = open.find((x) => (x.data.col ?? 0) === col && (x.data.row ?? 0) === row);
        return q ? { id: q.id, value: topPoints(round, q) } : null;
      }),
    })),
    picker: state.picker, left: open.length,
  };
}

function timerView(q: QuestionState | null): TimerView | null {
  if (!q || q.stage !== 'open' || (q.deadline === null && q.left_ms === null)) return null;
  return { deadline: q.deadline, left_ms: q.left_ms, total_ms: q.total_ms };
}

/** Who it was, when they're one of a team. */
function teammate(state: RoomState, id: string | undefined): string | null {
  const player = state.players.find((p) => p.id === id);
  return player && state.teams.some((t) => t.id === player.team && t.piece !== null) ? player.name : null;
}

function buzzView(state: RoomState): BuzzView | null {
  const q = state.question;
  if (!q || q.stage !== 'buzzed' || !q.queue.length) return null;
  const [first, ...line] = q.queue;
  return { first: first.team, by: teammate(state, first.by), line: line.map((b) => ({ team: b.team, gap_ms: Math.round(b.at - first.at) })) };
}

function turnView(state: RoomState): ScreenView['turn'] {
  const team = modeOf(state) === 'aloud' && state.question?.wager === null ? answering(state) : null;
  return team ? { team, next: state.question!.order.slice(1, 4) } : null;
}

const lockedTeams = (q: QuestionState | null) =>
  (q ? Object.entries(q.answers).filter(([, a]) => a.locked_at !== null).sort((a, b) => a[1].locked_at! - b[1].locked_at!).map(([t]) => t) : []);

function groups(f: Frame): MarkGroup[] {
  const q = f.state.question;
  const wanted = questionOf(f.state, f.content);
  if (!q || !wanted || modeOf(f.state) !== 'phones') return [];
  const nearest = roundOf(f.state, f.content)!.type === 'nearest';
  const byKey = new Map<string, MarkGroup>();
  for (const [team, a] of Object.entries(q.answers)) {
    const key = keyOf(a);
    const text = a.option !== null ? (wanted.data.options?.[a.option] ?? '') : nearest ? String(readNumber(a.text) ?? '') : a.text.trim();
    const group = byKey.get(key);
    if (group) group.teams.push(team);
    else byKey.set(key, { key, text, teams: [team], right: a.right, auto: a.auto });
  }
  if (nearest) return [...byKey.values()].sort((a, b) => missBy(a, wanted) - missBy(b, wanted));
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
    number: roundOf(f.state, f.content)!.type === 'nearest' ? readNumber(wanted.answer) : null,
  };
}

export function screenView(f: Frame): ScreenView {
  const q = f.state.question;
  return {
    ...base(f), role: 'screen', code: f.state.code, question: questionView(f), timer: timerView(q), teams: f.teams,
    // Names only matter where they're read: before the start, and at the end.
    members: f.state.phase === 'lobby' || f.state.phase === 'finished' ? f.members : {}, people: f.state.players.length,
    locked: q?.stage === 'open' ? lockedTeams(q) : [], buzz: buzzView(f.state), turn: turnView(f.state),
    wagering: q?.stage === 'wager' ? f.state.picker : null, reveal: revealView(f),
  };
}

function playerBuzz(f: Frame, player: Player): PlayerView['buzz'] {
  const { state } = f;
  const q = state.question;
  const team = player.team;
  // A secret wager has no buzzers, but one team still has the floor.
  if (!q || (modeOf(state) !== 'buzz' && q.wager === null)) return null;
  if (q.stage === 'revealed' || q.stage === 'checking' || q.stage === 'wager') return null;
  const nothing = { first: null, by: null, place: 0, gap_ms: 0 };
  if (q.tried.includes(team)) return { state: 'out', ...nothing };
  if (q.stage === 'reading') return { state: 'asleep', ...nothing };
  if (q.stage === 'open') return { state: 'live', ...nothing };
  const first = state.teams.find((t) => t.id === q.queue[0]?.team)?.name ?? null;
  const place = q.queue.findIndex((b) => b.team === team);
  const by = place >= 0 && q.queue[place].by !== player.id ? teammate(state, q.queue[place].by) : null;
  if (place === 0) return { state: 'first', first, by, place: 0, gap_ms: 0 };
  if (place > 0) return { state: 'line', first, by, place, gap_ms: Math.round(q.queue[place].at - q.queue[0].at) };
  return { state: 'other', first, by: null, place: 0, gap_ms: 0 };
}

/** Who they could join: teams first, then people on their own. */
function othersView(f: Frame, player: Player): PlayerView['others'] {
  return f.state.teams.filter((t) => t.id !== player.team)
    .map((t) => ({ id: t.id, name: t.name, colour: t.colour, piece: t.piece, members: f.members[t.id] ?? [] }))
    .sort((a, b) => Number(a.piece === null) - Number(b.piece === null) || a.name.localeCompare(b.name));
}

export function playerView(f: Frame, player: Player, browsing = false): PlayerView {
  const { state, content } = f;
  const q = state.question;
  const mode = modeOf(state);
  const { team } = player;
  const mine = f.teams.find((t) => t.id === team)!;
  const a = q?.answers[team] ?? null;
  const wanted = questionOf(state, content);
  const turn = turnView(state);
  const shown = q?.stage === 'revealed';
  const nameOf = (id: string | null) => state.teams.find((t) => t.id === id)?.name ?? '';
  const typed = mode === 'phones' && q?.wager === null;
  const nearest = shown && roundOf(state, content)!.type === 'nearest' ? groups(f)[0] : undefined;
  return {
    ...base(f), role: 'player', code: state.code,
    question: mode === 'phones' || content.question_on_phones ? questionView(f) : null,
    timer: timerView(q),
    me: {
      player: player.id, name: player.name, team: mine, members: membersOf(state, team).filter((p) => p !== player).map((p) => p.name), teams: f.teams.length,
      tied_with: f.teams.filter((t) => t.place === mine.place).length - 1,
    },
    can_join: canJoin(state, player), others: browsing && canJoin(state, player) ? othersView(f, player) : null,
    answer: a && {
      text: a.text, option: a.option, locked: a.locked_at !== null || q!.stage !== 'open',
      by: a.by === player.id ? null : teammate(state, a.by), worth: a.worth,
    },
    buzz: playerBuzz(f, player),
    turn: turn && { you: turn.team === team, name: nameOf(turn.team), away: Math.max(0, q!.order.indexOf(team)) },
    picking: state.phase === 'board' || q?.stage === 'wager' ? { you: state.picker === team, name: nameOf(state.picker) } : null,
    reveal: shown && wanted ? {
      answer: wanted.answer, option: wanted.data.options ? (wanted.data.correct ?? null) : null,
      right: typed ? (a ? a.right === true : null) : (q!.given[team] ?? 0) > 0 ? true : q!.tried.includes(team) ? false : null,
      points: q!.given[team] ?? 0,
      nearest: nearest ? nearest.text : null,
    } : null,
  };
}

export function hostView(f: Frame, online: ReadonlySet<string>, saved: boolean | null): HostView {
  const { state, content } = f;
  const q = state.question;
  const wanted = questionOf(state, content);
  const round = roundOf(state, content);
  const board = round?.type === 'clue_board';
  const upcoming = state.tie || board ? undefined : state.phase === 'question' ? round?.questions[state.index + 1] : state.phase === 'round_intro' ? round?.questions[0] : undefined;
  const nextRound = !state.tie && (state.phase === 'scores' || (state.phase === 'question' && !board && !upcoming)) ? content.rounds[state.round + 1] : undefined;
  const live = new Set(state.players.filter((p) => p.bot || online.has(p.id)).map((p) => p.team));
  const bots = new Set(state.players.filter((p) => p.bot).map((p) => p.team));
  return {
    ...base(f), role: 'host', code: state.code, question: questionView(f, true), timer: timerView(q),
    primary: primaryAction(state, content), step: state.step,
    answer: wanted && { text: wanted.answer, accept: wanted.accept, note: wanted.note },
    coming_up: upcoming ? upcoming.prompt || upcoming.data.clues?.[0] || upcoming.answer : nextRound ? `Round ${state.round + 2}: ${labelOf(state, content, state.round + 1)}` : null,
    teams: f.teams.map((t) => ({
      ...t, online: live.has(t.id), bot: bots.has(t.id),
      members: membersOf(state, t.id).map((p) => ({ id: p.id, name: p.name, online: p.bot || online.has(p.id) })),
    })),
    people: state.players.filter((p) => p.bot || online.has(p.id)).length,
    locked: q?.stage === 'open' ? lockedTeams(q) : [],
    groups: q && (q.stage === 'checking' || q.stage === 'revealed') ? groups(f) : [],
    buzz: buzzView(state), turn: turnView(state), reveal: revealView(f),
    undo: state.history.length ? state.history[state.history.length - 1].label : null,
    latecomers: state.latecomers,
    run_sheet: content.rounds.map((r, i) => ({ label: labelOf(state, content, i), type: r.type, mode: state.modes[i], questions: r.questions.length })),
    saved,
    can_break_tie: tieToBreak(state, content) !== null,
    wagering: q?.stage === 'wager' ? state.picker : null,
    max_wager: q?.stage === 'wager' ? maxWager(state, content) : null,
  };
}
