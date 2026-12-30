// The rules of a live quiz. No network, no database, no clock of its own: every
// function takes the time, so each rule can be tested directly.
//
// `room.ts` owns one RoomState per quiz, calls these, saves the result and
// sends everyone their view of it (views.ts).

import { markTyped, normalise } from './marking';
import {
  roundLabel,
  type AnswerMode, type HostAction, type Phase, type QuizContent, type QuizQuestion, type RefusalReason, type Stage,
} from './protocol';

export const MAX_PLAYERS = 200;
export const MAX_NAME = 24;
/** How long the room waits for earlier presses that are still on their way. */
export const BUZZ_SETTLE_MS = 300;
/** After someone is named, presses already in flight still join the line. */
const BUZZ_LATE_MS = 900;
const COLOURS = 8;
const HISTORY = 10;
const BOT_NAMES = ['Aditi', 'Kabir', 'Meera', 'Nikhil', 'Sneha', 'Zoya', 'Farah', 'Rohan'];

export interface Team { id: string; name: string; colour: number; joined: number }
export interface Player { id: string; token: string; name: string; team: string; bot: boolean }
export interface Answer {
  text: string;
  option: number | null;
  locked_at: number | null;
  /** Null until marked, and while it waits for the host. */
  right: boolean | null;
  auto: boolean;
}
interface BotMove { at: number; team: string; kind: 'lock' | 'buzz'; text: string; option: number | null }

export interface QuestionState {
  stage: Stage;
  opened_at: number | null;
  deadline: number | null;
  /** What was left when the host paused. */
  left_ms: number | null;
  total_ms: number;
  answers: Record<string, Answer>;
  /** Buzzes in order. The first is answering once `stage` is 'buzzed'. */
  queue: Array<{ team: string; at: number }>;
  settle_at: number | null;
  resolved_at: number | null;
  /** Teams that had their go and missed. */
  tried: string[];
  /** Out loud: teams still to have a go. The first is answering. */
  order: string[];
  /** Points given on this question, so a changed mark only moves the difference. */
  given: Record<string, number>;
  bots: BotMove[];
}

interface Snapshot {
  label: string;
  at: number;
  phase: Phase;
  round: number;
  index: number;
  question: QuestionState | null;
  modes: AnswerMode[];
  turn: number;
  log_length: number;
}

export interface RoomState {
  kind: 'live' | 'practice';
  code: string;
  phase: Phase;
  round: number;
  index: number;
  question: QuestionState | null;
  /** How each round is being answered tonight. The host can change it mid-quiz. */
  modes: AnswerMode[];
  teams: Team[];
  players: Player[];
  /** Tokens of people the host removed. */
  blocked: string[];
  next_id: number;
  /** [team, round, points]. Scores are always added up from this. */
  log: Array<[team: string, round: number, points: number]>;
  /** Whose turn comes first on the next out-loud question. Counts up. */
  turn: number;
  step: number;
  latecomers: boolean;
  history: Snapshot[];
  seed: number;
}

export type Outcome = { ok: true } | { ok: false; message: string };
const OK: Outcome = { ok: true };
const no = (message: string): Outcome => ({ ok: false, message });

export function createRoom(content: QuizContent, o: { kind: 'live' | 'practice'; code: string; seed?: number }): RoomState {
  const state: RoomState = {
    kind: o.kind, code: o.code, phase: 'lobby', round: 0, index: 0, question: null,
    modes: content.rounds.map((r) => r.answer_mode), teams: [], players: [], blocked: [], next_id: 1, log: [],
    turn: 0, step: 1, latecomers: true, history: [], seed: o.seed ?? 1,
  };
  if (o.kind === 'practice') BOT_NAMES.forEach((name) => addPlayer(state, `bot:${name}`, name, true));
  return state;
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

function addPlayer(state: RoomState, token: string, name: string, bot: boolean): Player {
  const id = `p${state.next_id++}`;
  // Playing solo, everyone is a team of one.
  const player: Player = { id, token, name, team: id, bot };
  state.teams.push({ id, name, colour: (state.teams.length) % COLOURS, joined: state.teams.length });
  state.players.push(player);
  return player;
}

export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  return name && /[\p{L}\p{N}]/u.test(name) ? Array.from(name).slice(0, MAX_NAME).join('').trim() : null;
}

export function join(state: RoomState, token: string, rawName: unknown): { player: Player } | { refused: RefusalReason } {
  if (state.blocked.includes(token)) return { refused: 'removed' };
  const known = state.players.find((p) => p.token === token);
  if (known) return { player: known };
  if (state.phase === 'finished') return { refused: 'ended' };
  if (state.phase !== 'lobby' && !state.latecomers) return { refused: 'closed' };
  if (state.players.length >= MAX_PLAYERS) return { refused: 'full' };
  const name = cleanName(rawName);
  if (!name) return { refused: 'bad_name' };
  const taken = new Set(state.teams.map((t) => t.name.toLowerCase()));
  let unique = name;
  for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name} ${n}`;
  const player = addPlayer(state, token, unique, false);
  // Someone who arrives during an out-loud question waits for the next one.
  return { player };
}

export function scores(state: RoomState): Map<string, number> {
  const totals = new Map(state.teams.map((t) => [t.id, 0]));
  for (const [team, , points] of state.log) totals.set(team, (totals.get(team) ?? 0) + points);
  return totals;
}

export interface Ranked { team: Team; score: number; place: number }
export function ranking(state: RoomState): Ranked[] {
  const totals = scores(state);
  const list = state.teams
    .map((team) => ({ team, score: totals.get(team.id) ?? 0, place: 0 }))
    .sort((a, b) => b.score - a.score || a.team.joined - b.team.joined);
  list.forEach((r, i) => { r.place = i > 0 && list[i - 1].score === r.score ? list[i - 1].place : i + 1; });
  return list;
}

/** What gets saved when the quiz ends. */
export function results(state: RoomState, content: QuizContent) {
  const perTeam = new Map(state.teams.map((t) => [t.id, content.rounds.map(() => 0)]));
  for (const [team, round, points] of state.log) {
    const row = perTeam.get(team);
    if (row) row[Math.min(round, row.length - 1)] += points;
  }
  return ranking(state).map((r) => ({ name: r.team.name, place: r.place, total: r.score, round_points: perTeam.get(r.team.id)! }));
}

// ---------------------------------------------------------------------------
// Where we are
// ---------------------------------------------------------------------------

export const roundOf = (state: RoomState, content: QuizContent) => content.rounds[state.round] ?? null;
export const modeOf = (state: RoomState): AnswerMode => state.modes[state.round] ?? 'phones';
export function questionOf(state: RoomState, content: QuizContent): QuizQuestion | null {
  return state.phase === 'question' ? (content.rounds[state.round]?.questions[state.index] ?? null) : null;
}
export const labelOf = (state: RoomState, content: QuizContent, round: number): string => {
  const r = content.rounds[round];
  return r ? r.title || roundLabel(r.type, state.modes[round] ?? r.answer_mode) : '';
};
const nameOf = (state: RoomState, team: string | undefined) => state.teams.find((t) => t.id === team)?.name ?? 'them';
/** The team that has the floor, buzzing or out loud. */
export function answering(state: RoomState): string | null {
  const q = state.question;
  if (!q) return null;
  if (modeOf(state) === 'buzz') return q.stage === 'buzzed' ? (q.queue[0]?.team ?? null) : null;
  if (modeOf(state) === 'aloud') return q.stage === 'open' ? (q.order[0] ?? null) : null;
  return null;
}

const short = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The label on the host's one big button, and why it can't be pressed yet. */
export function primaryAction(state: RoomState, content: QuizContent): { label: string; blocked: string | null } | null {
  const round = roundOf(state, content);
  const at = (label: string, blocked: string | null = null) => ({ label, blocked });
  const lastRound = state.round >= content.rounds.length - 1;
  switch (state.phase) {
    case 'lobby': return at('Start the quiz', state.teams.length ? null : 'Nobody has joined yet');
    case 'round_intro': return at('Show question 1');
    case 'scores': return at(lastRound ? 'Show the winners' : `Start round ${state.round + 2}`);
    case 'finished': return null;
  }
  const q = state.question!;
  const answer = questionOf(state, content)!.answer;
  const mode = modeOf(state);
  if (q.stage === 'reading') return at(mode === 'buzz' ? 'Open the buzzers' : 'Open answers');
  if (q.stage === 'open' && mode === 'phones') {
    return at(round!.type === 'multiple_choice' ? `Close answers and show ${short(answer)}` : 'Close answers');
  }
  if (q.stage === 'open' || q.stage === 'buzzed') return null;
  if (q.stage === 'checking') {
    const waiting = new Set(Object.values(q.answers).filter((a) => a.right === null).map((a) => keyOf(a))).size;
    return at(`Show ${short(answer)}`, waiting ? `Mark ${waiting === 1 ? 'the answer' : `the ${waiting} answers`} above first` : null);
  }
  return at(state.index >= round!.questions.length - 1 ? 'Show the scores' : 'Next question');
}

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

export const keyOf = (a: Pick<Answer, 'text' | 'option'>) => (a.option !== null ? `#${a.option}` : normalise(a.text) || '-');

function random(state: RoomState): number {
  // mulberry32, so a practice run can be replayed in tests.
  state.seed = (state.seed + 0x6d2b79f5) | 0;
  let t = Math.imul(state.seed ^ (state.seed >>> 15), 1 | state.seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function startQuestion(state: RoomState, content: QuizContent, now: number, sameTurn = false): void {
  const round = roundOf(state, content)!;
  const mode = modeOf(state);
  state.phase = 'question';
  const q: QuestionState = {
    stage: 'reading', opened_at: null, deadline: null, left_ms: null, total_ms: round.config.seconds * 1000,
    answers: {}, queue: [], settle_at: null, resolved_at: null, tried: [], order: [], given: {}, bots: [],
  };
  if (mode === 'aloud') {
    const ids = state.teams.map((t) => t.id);
    if (!sameTurn) state.turn++;
    const start = ids.length ? (state.turn - 1) % ids.length : 0;
    q.order = [...ids.slice(start), ...ids.slice(0, start)];
    // Nothing to open: the host reads it out and that team answers.
    q.stage = 'open';
    q.opened_at = now;
  }
  state.question = q;
}

function open(state: RoomState, content: QuizContent, now: number): void {
  const q = state.question!;
  q.stage = 'open';
  q.opened_at = now;
  q.deadline = modeOf(state) === 'phones' ? now + q.total_ms : null;
  planBots(state, content, now);
}

function planBots(state: RoomState, content: QuizContent, now: number): void {
  const q = state.question!;
  const round = roundOf(state, content)!;
  const wanted = questionOf(state, content)!;
  const mode = modeOf(state);
  q.bots = [];
  const bots = state.players.filter((p) => p.bot && !q.tried.includes(p.team));
  if (mode === 'buzz') {
    for (const p of bots) {
      if (random(state) < 0.45) q.bots.push({ at: now + 2500 + random(state) * 6000, team: p.team, kind: 'buzz', text: '', option: null });
    }
    return;
  }
  const window = Math.min(q.total_ms * 0.8, 14_000);
  bots.forEach((p, i) => {
    const luck = random(state);
    const move: BotMove = { at: now + 1500 + random(state) * window, team: p.team, kind: 'lock', text: '', option: null };
    if (round.type === 'multiple_choice') {
      const options = wanted.data.options ?? [];
      const correct = wanted.data.correct ?? 0;
      move.option = luck < 0.6 ? correct : Math.floor(random(state) * options.length);
    } else if (i === 0 && wanted.answer.length > 4 && !/\d/.test(wanted.answer)) {
      // Always one near miss, so the host gets to practise marking.
      const a = wanted.answer;
      move.text = a.slice(0, 2) + a[3] + a[2] + a.slice(4);
    } else if (luck < 0.55) move.text = wanted.answer;
    else if (luck < 0.85) move.text = 'No idea';
    else return;
    q.bots.push(move);
  });
}

function markAll(state: RoomState, content: QuizContent): void {
  const wanted = questionOf(state, content)!;
  for (const [team, a] of Object.entries(state.question!.answers)) {
    if (a.option === null && !a.text.trim()) { delete state.question!.answers[team]; continue; }
    if (a.right !== null) continue;
    a.right = a.option !== null ? a.option === wanted.data.correct : markTyped(a.text, wanted.answer, wanted.accept);
    a.auto = true;
  }
}

function close(state: RoomState, content: QuizContent): void {
  const q = state.question!;
  q.stage = 'checking';
  q.deadline = null;
  q.left_ms = null;
  q.bots = [];
  markAll(state, content);
}

/** Makes a team's points for this question exactly `points`, logging only the change. */
function give(state: RoomState, team: string, points: number): void {
  const q = state.question!;
  const change = points - (q.given[team] ?? 0);
  if (!change) return;
  q.given[team] = points;
  state.log.push([team, state.round, change]);
}

function worth(state: RoomState, content: QuizContent, a: Answer): number {
  const { config } = roundOf(state, content)!;
  if (!a.right) return a.right === false ? -config.points_wrong : 0;
  const q = state.question!;
  if (!config.speed_bonus || a.locked_at === null || q.opened_at === null) return config.points_right;
  const early = Math.min(1, Math.max(0, 1 - (a.locked_at - q.opened_at) / q.total_ms));
  return config.points_right + Math.round((config.points_right / 2) * early);
}

function reveal(state: RoomState, content: QuizContent): void {
  const q = state.question!;
  q.stage = 'revealed';
  q.deadline = null;
  q.left_ms = null;
  q.settle_at = null;
  q.bots = [];
  if (modeOf(state) === 'phones') {
    for (const [team, a] of Object.entries(q.answers)) give(state, team, worth(state, content, a));
  }
}

function nextQuestion(state: RoomState, content: QuizContent, now: number): void {
  if (state.index >= roundOf(state, content)!.questions.length - 1) {
    state.phase = 'scores';
    state.question = null;
    return;
  }
  state.index++;
  startQuestion(state, content, now);
}

/** Whoever has the floor missed. Moves on to the next in line, or reopens. */
function missed(state: RoomState, content: QuizContent, now: number, penalty: number): void {
  const q = state.question!;
  const team = answering(state)!;
  if (penalty) give(state, team, (q.given[team] ?? 0) - penalty);
  q.tried.push(team);
  if (modeOf(state) === 'aloud') {
    q.order.shift();
    if (!q.order.length) q.stage = 'checking';
    return;
  }
  q.queue.shift();
  if (q.queue.length) return;
  q.resolved_at = null;
  if (state.teams.every((t) => q.tried.includes(t.id))) q.stage = 'checking';
  else open(state, content, now);
}

/** What the big button just did, for the Undo label. */
function pressed(state: RoomState): string {
  if (state.phase === 'lobby') return 'Started the quiz';
  if (state.phase === 'round_intro') return 'Showed question 1';
  if (state.phase === 'scores') return 'Moved on';
  switch (state.question!.stage) {
    case 'reading': return modeOf(state) === 'buzz' ? 'Opened the buzzers' : 'Opened answers';
    case 'open': return 'Closed answers';
    case 'checking': return 'Showed the answer';
    default: return 'Next question';
  }
}

function remember(state: RoomState, label: string, now: number): void {
  state.history.push({
    label, at: now, phase: state.phase, round: state.round, index: state.index,
    question: state.question && structuredClone(state.question), modes: [...state.modes], turn: state.turn, log_length: state.log.length,
  });
  if (state.history.length > HISTORY) state.history.shift();
}

function undo(state: RoomState, now: number): Outcome {
  const last = state.history.pop();
  if (!last) return no("There's nothing to undo.");
  state.phase = last.phase;
  state.round = last.round;
  state.index = last.index;
  state.question = last.question;
  state.modes = last.modes;
  state.turn = last.turn;
  state.log.length = last.log_length;
  const q = state.question;
  if (q) {
    // People may have left since.
    const here = new Set(state.teams.map((t) => t.id));
    q.queue = q.queue.filter((b) => here.has(b.team));
    q.order = q.order.filter((t) => here.has(t));
    for (const team of Object.keys(q.answers)) if (!here.has(team)) delete q.answers[team];
    q.bots = [];
    // Give people a fair amount of time back.
    if (q.stage === 'open' && q.deadline !== null) q.deadline = now + Math.min(q.total_ms, Math.max(10_000, q.deadline - last.at));
  }
  return OK;
}

const STEPPED = new Set(['next', 'right', 'wrong', 'nobody', 'skip', 'award']);

export function hostAction(state: RoomState, content: QuizContent, action: HostAction, now: number): Outcome {
  // Two hosts, or one double tap: only the first press of a step counts.
  if (STEPPED.has(action.type) && (action as { step: number }).step !== state.step) return OK;
  const outcome = act(state, content, action, now);
  if (outcome.ok) state.step++;
  return outcome;
}

function act(state: RoomState, content: QuizContent, action: HostAction, now: number): Outcome {
  const q = state.question;
  const mode = modeOf(state);
  const round = roundOf(state, content);
  const floor = answering(state);

  switch (action.type) {
    case 'next': {
      const primary = primaryAction(state, content);
      if (!primary) return no(state.phase === 'finished' ? 'The quiz is over.' : 'Mark the answer right or wrong first.');
      if (primary.blocked) return no(`${primary.blocked}.`);
      remember(state, pressed(state), now);
      if (state.phase === 'lobby') { state.phase = 'round_intro'; state.round = 0; state.index = 0; }
      else if (state.phase === 'round_intro') { state.index = 0; startQuestion(state, content, now); }
      else if (state.phase === 'scores') {
        if (state.round >= content.rounds.length - 1) state.phase = 'finished';
        else { state.round++; state.index = 0; state.phase = 'round_intro'; }
      } else if (q!.stage === 'reading') open(state, content, now);
      else if (q!.stage === 'open') {
        close(state, content);
        if (round!.type === 'multiple_choice') reveal(state, content);
      } else if (q!.stage === 'checking') reveal(state, content);
      else nextQuestion(state, content, now);
      return OK;
    }

    case 'right': {
      if (!floor) return no('Nobody is answering right now.');
      remember(state, `${nameOf(state, floor)} right`, now);
      give(state, floor, (q!.given[floor] ?? 0) + round!.config.points_right);
      reveal(state, content);
      return OK;
    }

    case 'wrong': {
      if (!floor) return no('Nobody is answering right now.');
      remember(state, `${nameOf(state, floor)} wrong`, now);
      missed(state, content, now, round!.config.points_wrong);
      return OK;
    }

    case 'award': {
      if (mode !== 'aloud' || !q || q.stage === 'revealed') return no('That only works while people answer out loud.');
      if (!state.teams.some((t) => t.id === action.team)) return no("They've left the quiz.");
      remember(state, `10 to ${nameOf(state, action.team)}`.replace('10', String(round!.config.points_right)), now);
      give(state, action.team, (q.given[action.team] ?? 0) + round!.config.points_right);
      reveal(state, content);
      return OK;
    }

    case 'nobody': {
      if (!q || mode === 'phones' || q.stage === 'revealed') return no('There is no answer to show.');
      remember(state, 'Nobody got it', now);
      reveal(state, content);
      return OK;
    }

    case 'skip': {
      if (!q) return no('There is no question to skip.');
      remember(state, 'Skipped question', now);
      nextQuestion(state, content, now);
      return OK;
    }

    case 'mark': {
      if (!q || mode !== 'phones' || (q.stage !== 'checking' && q.stage !== 'revealed')) return no('There is nothing to mark.');
      const hits = Object.entries(q.answers).filter(([, a]) => keyOf(a) === action.key);
      if (!hits.length) return no('That answer is gone.');
      remember(state, `${short(hits[0][1].text || content.rounds[state.round].questions[state.index].data.options?.[hits[0][1].option ?? 0] || 'Answer', 16)} ${action.right ? 'right' : 'wrong'}`, now);
      for (const [team, a] of hits) {
        a.right = action.right;
        a.auto = false;
        if (q.stage === 'revealed') give(state, team, worth(state, content, a));
      }
      return OK;
    }

    case 'time': {
      if (!q || q.stage !== 'open' || (q.deadline === null && q.left_ms === null)) return no("There's no timer running.");
      const extra = Math.min(120, Math.max(5, Math.round(action.seconds))) * 1000;
      if (q.deadline !== null) q.deadline += extra; else q.left_ms! += extra;
      q.total_ms += extra;
      return OK;
    }
    case 'pause': {
      if (!q || q.stage !== 'open' || q.deadline === null) return no("There's no timer running.");
      q.left_ms = Math.max(1000, q.deadline - now);
      q.deadline = null;
      return OK;
    }
    case 'resume': {
      if (!q || q.left_ms === null) return no("The timer isn't paused.");
      q.deadline = now + q.left_ms;
      q.left_ms = null;
      return OK;
    }

    case 'mode': {
      if (state.phase !== 'round_intro' && state.phase !== 'question') return no('Start the round first.');
      if (!['phones', 'buzz', 'aloud'].includes(action.mode)) return no('Pick how people answer.');
      if (action.mode === mode) return OK;
      remember(state, 'Changed how people answer', now);
      state.modes[state.round] = action.mode;
      // A question that's still being played starts again the new way.
      if (q && q.stage !== 'revealed') {
        for (const team of Object.keys(q.given)) give(state, team, 0);
        startQuestion(state, content, now);
      }
      return OK;
    }

    case 'adjust': {
      const points = Math.round(Number(action.points));
      if (!Number.isFinite(points) || points === 0 || Math.abs(points) > 10_000) return no('Type how many points to add or take off.');
      if (!state.teams.some((t) => t.id === action.team)) return no("They've left the quiz.");
      remember(state, `${points > 0 ? '+' : '−'}${Math.abs(points)} ${nameOf(state, action.team)}`, now);
      state.log.push([action.team, state.round, points]);
      return OK;
    }

    case 'latecomers':
      state.latecomers = !!action.on;
      return OK;

    case 'remove': {
      const team = state.teams.find((t) => t.id === action.team);
      if (!team) return OK;
      if (floor === team.id) {
        // Pass the floor on without taking points.
        missed(state, content, now, 0);
      }
      state.blocked.push(...state.players.filter((p) => p.team === team.id && !p.bot).map((p) => p.token));
      state.players = state.players.filter((p) => p.team !== team.id);
      state.teams = state.teams.filter((t) => t.id !== team.id);
      if (state.question) {
        const now_ = state.question;
        delete now_.answers[team.id];
        now_.queue = now_.queue.filter((b) => b.team !== team.id);
        now_.order = now_.order.filter((t) => t !== team.id);
        now_.bots = now_.bots.filter((b) => b.team !== team.id);
      }
      return OK;
    }

    case 'end': {
      if (state.phase === 'finished') return OK;
      if (state.phase === 'lobby') return no("The quiz hasn't started.");
      remember(state, 'Ended the quiz', now);
      state.phase = 'finished';
      state.question = null;
      return OK;
    }

    case 'undo': return undo(state, now);
    default: return no("That button isn't known. Reload the page.");
  }
}

// ---------------------------------------------------------------------------
// What phones send
// ---------------------------------------------------------------------------

export interface GivenAnswer { text?: string; option?: number }

/** Saves what a team has typed or picked. `lock` sends it in. Returns false if it came too late. */
export function submit(state: RoomState, content: QuizContent, player: Player, questionId: string, given: GivenAnswer, lock: boolean, now: number): boolean {
  const q = state.question;
  const wanted = questionOf(state, content);
  if (!q || wanted?.id !== questionId || q.stage !== 'open' || modeOf(state) !== 'phones') return false;
  if (q.answers[player.team]?.locked_at) return false;
  const answer: Answer = { text: '', option: null, locked_at: null, right: null, auto: true };
  if (roundOf(state, content)!.type === 'multiple_choice') {
    if (!Number.isInteger(given.option) || !(wanted.data.options ?? [])[given.option!]) return false;
    answer.option = given.option!;
  } else {
    if (typeof given.text !== 'string') return false;
    answer.text = Array.from(given.text.replace(/\s+/g, ' ')).slice(0, 120).join('');
    if (lock && !answer.text.trim()) return false;
  }
  if (lock) answer.locked_at = now;
  q.answers[player.team] = answer;
  return true;
}

/**
 * A press, at a time the phone worked out on the room's clock.
 *
 * `slowest` is the longest this phone's message could have taken to arrive, as
 * measured by the room. A press can't be claimed earlier than that, so a phone
 * with a false clock gains nothing.
 */
export function buzz(state: RoomState, content: QuizContent, player: Player, questionId: string, pressedAt: number, slowest: number, now: number): boolean {
  const q = state.question;
  if (!q || modeOf(state) !== 'buzz' || questionOf(state, content)?.id !== questionId) return false;
  const team = player.team;
  if (q.tried.includes(team) || q.queue.some((b) => b.team === team)) return false;
  const claimed = Number.isFinite(pressedAt) ? pressedAt : now;
  const at = Math.min(now, Math.max(claimed, now - Math.max(0, slowest), q.opened_at ?? now));

  if (q.stage === 'open') {
    q.queue.push({ team, at });
    q.settle_at ??= now + BUZZ_SETTLE_MS;
    return true;
  }
  // Already on its way when somebody else was named: join the line, not the front.
  if (q.stage === 'buzzed' && q.resolved_at !== null && now - q.resolved_at <= BUZZ_LATE_MS) {
    const [first, ...line] = q.queue;
    line.push({ team, at: Math.max(at, first.at) });
    line.sort((a, b) => a.at - b.at);
    q.queue = [first, ...line];
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Things that happen by themselves
// ---------------------------------------------------------------------------

/** When the room next has to do something on its own, or null. */
export function nextWake(state: RoomState): number | null {
  const q = state.question;
  if (!q || q.stage !== 'open') return null;
  const times = [q.settle_at, q.deadline, ...(q.left_ms === null ? q.bots.map((b) => b.at) : [])].filter((t): t is number => t !== null);
  return times.length ? Math.min(...times) : null;
}

/** Does whatever is due. Returns true when something changed. */
export function tick(state: RoomState, content: QuizContent, now: number): boolean {
  const q = state.question;
  if (!q || q.stage !== 'open') return false;
  let changed = false;

  if (q.left_ms === null) {
    const due = q.bots.filter((b) => b.at <= now);
    q.bots = q.bots.filter((b) => b.at > now);
    const question = questionOf(state, content)!;
    for (const move of due) {
      const bot = state.players.find((p) => p.team === move.team);
      if (!bot) continue;
      changed = (move.kind === 'buzz'
        ? buzz(state, content, bot, question.id, move.at, 10_000, now)
        : submit(state, content, bot, question.id, { text: move.text, option: move.option ?? undefined }, true, now)) || changed;
    }
  }

  // Everyone who had pressed has left.
  if (q.settle_at !== null && !q.queue.length) q.settle_at = null;
  if (q.settle_at !== null && q.settle_at <= now) {
    q.queue.sort((a, b) => a.at - b.at);
    q.stage = 'buzzed';
    q.settle_at = null;
    q.resolved_at = now;
    q.bots = [];
    state.step++;
    return true;
  }
  if (q.deadline !== null && q.deadline <= now) {
    close(state, content);
    state.step++;
    return true;
  }
  return changed;
}
