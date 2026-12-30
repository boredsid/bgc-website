// The rules of a live quiz. No network, no database, no clock of its own: every
// function takes the time, so each rule can be tested directly.
//
// `room.ts` owns one RoomState per quiz, calls these, saves the result and
// sends everyone their view of it (views.ts).

import { markTyped, normalise } from './marking';
import {
  CLUES, LINK_SECONDS, MAX_TEAM_NAME, modesFor, readNumber, roundLabel, TIE_BREAKS, tilesOff, topPoints, UNCOVER_FROM, uncoverWorth,
  type AnswerMode, type HostAction, type Part, type Phase, type QuizContent, type QuizQuestion, type QuizRound, type RefusalReason, type Stage,
} from './protocol';

import { markLinks, newWall, solved, tapTile, wallPoints, type WallState } from './wall';

export const MAX_PLAYERS = 200;
export const MAX_NAME = 24;
/** How long the room waits for earlier presses that are still on their way. */
export const BUZZ_SETTLE_MS = 300;
/** After someone is named, presses already in flight still join the line. */
const BUZZ_LATE_MS = 900;
const COLOURS = 8;
const HISTORY = 10;
const BOT_NAMES = ['Aditi', 'Kabir', 'Meera', 'Nikhil', 'Sneha', 'Zoya', 'Farah', 'Rohan'];
/** Some practice players are in teams and the rest on their own, as on the night. */
const BOT_TEAMS: Array<[name: string, ...members: number[]]> = [['Meeple People', 0, 1, 2], ['Quizzly Bears', 3, 4]];

/**
 * A side: one person, or a team once somebody joins them. Everything in play
 * (answers, buzzes, points) belongs to a side, never to a person.
 */
export interface Team {
  id: string;
  name: string;
  colour: number;
  /** A playing piece, which only teams have. */
  piece: number | null;
  joined: number;
  /** Whose side it is. An unnamed team is called after them. */
  lead?: string;
  named?: boolean;
}
export interface Player {
  id: string; token: string; name: string; team: string; bot: boolean;
  /** Came in after the start. */
  late?: boolean;
}
export interface Answer {
  text: string;
  option: number | null;
  locked_at: number | null;
  /** Null until marked, and while it waits for the host. */
  right: boolean | null;
  auto: boolean;
  /** The player who last touched it. */
  by: string;
  /** What it was worth when it went in, for rounds where that drops with each clue. */
  worth: number | null;
}
interface BotMove { at: number; team: string; kind: 'lock' | 'buzz' | 'wall'; text: string; option: number | null }

export interface QuestionState {
  stage: Stage;
  opened_at: number | null;
  deadline: number | null;
  /** What was left when the host paused. */
  left_ms: number | null;
  total_ms: number;
  answers: Record<string, Answer>;
  /** Buzzes in order. The first is answering once `stage` is 'buzzed'. */
  queue: Array<{ team: string; at: number; by: string }>;
  settle_at: number | null;
  resolved_at: number | null;
  /** Teams that had their go and missed. */
  tried: string[];
  /** Out loud: teams still to have a go. The first is answering. */
  order: string[];
  /** Points given on this question, so a changed mark only moves the difference. */
  given: Record<string, number>;
  /** The last clue shown, counting from 0. -1 before the first. */
  clue: number;
  /** A secret wager: what the picking team bet. Only they get a go. */
  wager: number | null;
  /** Which half of a wall, or of a pounce-and-bounce question. */
  part: Part | null;
  walls: Record<string, WallState>;
  /** How long a hidden picture has been uncovering, up to the last buzz. */
  shown_ms: number;
  bots: BotMove[];
}
const freshQuestion = (seconds: number): QuestionState => ({
  stage: 'reading', opened_at: null, deadline: null, left_ms: null, total_ms: seconds * 1000,
  answers: {}, queue: [], settle_at: null, resolved_at: null, tried: [], order: [], given: {}, clue: -1, wager: null, part: null, walls: {}, shown_ms: 0, bots: [],
});

/** How many got a question, for the results page. */
export interface QuestionStat { round: number; number: number; right: number; of: number; mode: AnswerMode }

/** Where a clue board or a tie-break has got to. */
interface Progress {
  /** Squares already opened. */
  used: string[];
  /** The team choosing the next square. */
  picker: string | null;
  /** The teams playing a tie-break. `round` stays on the last round meanwhile. */
  tie: string[] | null;
  /** Settles level scores. Lower is better. */
  tie_rank: Record<string, number>;
  tie_used: number;
  /** By question, once its answer is out. */
  stats: Record<string, QuestionStat>;
}
const newProgress = (): Progress => ({ used: [], picker: null, tie: null, tie_rank: {}, tie_used: 0, stats: {} });
const progressOf = ({ used, picker, tie, tie_rank, tie_used, stats }: Progress): Progress =>
  ({ used: [...used], picker, tie: tie && [...tie], tie_rank: { ...tie_rank }, tie_used, stats: { ...stats } });

interface Snapshot extends Progress {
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

export interface RoomState extends Progress {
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
  /** This question's sound on the big screen. */
  sound: { id: number; playing: boolean };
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
    turn: 0, step: 1, sound: { id: 0, playing: false }, latecomers: true, history: [], seed: o.seed ?? 1, ...newProgress(),
  };
  if (o.kind === 'practice') {
    const bots = BOT_NAMES.map((name) => addPlayer(state, `bot:${name}`, name, true));
    for (const [name, lead, ...rest] of BOT_TEAMS) {
      const team = sideOf(state, bots[lead].team)!;
      rest.forEach((i) => place(state, bots[i], team));
      Object.assign(team, { name, named: true });
    }
  }
  return state;
}

/** Brings a room saved by an earlier version of this code up to date. */
export function upgradeRoom(state: RoomState, content: QuizContent): void {
  if ('stats' in state) return;
  const old = state as RoomState;
  // Undo can't go back to before the change.
  Object.assign(old, { ...newProgress(), sound: { id: 0, playing: false }, ...(state as object), history: [] });
  old.teams.forEach((t) => { t.piece ??= null; });
  if (old.question) old.question = { ...freshQuestion(content.rounds[old.round]?.config.seconds ?? 30), ...old.question };
  content.tie_break ??= null;
  content.cover_url ??= null;
}

// ---------------------------------------------------------------------------
// People and teams
// ---------------------------------------------------------------------------

const sideOf = (state: RoomState, id: string | null) => state.teams.find((t) => t.id === id);
export const membersOf = (state: RoomState, side: string): Player[] => state.players.filter((p) => p.team === side);
/** Whether anyone has joined anyone. */
export const hasTeams = (state: RoomState): boolean => state.teams.some((t) => t.piece !== null);

/** Somewhere for one person to play, on their own until somebody joins them. */
function addSide(state: RoomState, player: Pick<Player, 'id' | 'name'>): Team {
  const joined = Math.max(-1, ...state.teams.map((t) => t.joined)) + 1;
  const side: Team = { id: `t${state.next_id++}`, name: player.name, colour: joined % COLOURS, piece: null, joined, lead: player.id };
  state.teams.push(side);
  return side;
}

function addPlayer(state: RoomState, token: string, name: string, bot: boolean): Player {
  const id = `p${state.next_id++}`;
  const player: Player = { id, token, name, team: addSide(state, { id, name }).id, bot, late: state.phase !== 'lobby' };
  state.players.push(player);
  return player;
}

/** The first look no other team has: eight pieces in their own colours, then the same pieces in other colours. */
function freeLook(state: RoomState): Pick<Team, 'piece' | 'colour'> {
  const look = (n: number) => ({ piece: n % COLOURS, colour: (n + Math.floor(n / COLOURS) * 3) % COLOURS });
  const looks = Array.from({ length: COLOURS * COLOURS }, (_, n) => look(n));
  return looks.find((l) => !state.teams.some((t) => t.piece === l.piece && t.colour === l.colour)) ?? look(state.next_id % looks.length);
}

function nameTaken(state: RoomState, name: string, side?: Team): boolean {
  const same = (x: { name: string }) => x.name.toLowerCase() === name.toLowerCase();
  // Somebody on their own has the same name as their side.
  return state.teams.some((t) => t !== side && same(t)) || state.players.some((p) => same(p) && !(side?.piece === null && p.team === side.id));
}
function unique(state: RoomState, name: string, side?: Team): string {
  let out = name;
  for (let n = 2; nameTaken(state, out, side); n++) out = `${name} ${n}`;
  return out;
}

/**
 * Two people make a team, which gets a piece and a name. Before the start,
 * someone left alone goes back to being themselves. Afterwards a team stays a
 * team, so nobody loses track of it on the big screen.
 */
function reshape(state: RoomState, side: Team): void {
  const members = membersOf(state, side.id);
  if (!members.some((p) => p.id === side.lead)) side.lead = members[0].id;
  const { name } = members.find((p) => p.id === side.lead)!;
  if (members.length > 1) {
    const isNew = side.piece === null;
    if (isNew) Object.assign(side, freeLook(state));
    if (!side.named && (isNew || state.phase === 'lobby')) side.name = unique(state, `Team ${name}`, side);
  } else if (state.phase === 'lobby') {
    Object.assign(side, { piece: null, colour: side.joined % COLOURS, named: false });
    side.name = unique(state, name, side);
  }
}

/** Moves someone to another side, or to one of their own. A side nobody is left on goes, points and all. */
function place(state: RoomState, player: Player, to: Team | null): void {
  const from = sideOf(state, player.team);
  if (to ? to === from : from && membersOf(state, from.id).length === 1) return;
  const target = to ?? addSide(state, player);
  player.team = target.id;
  if (from) { if (membersOf(state, from.id).length) reshape(state, from); else dropSide(state, from.id); }
  reshape(state, target);
}

function dropSide(state: RoomState, id: string): void {
  state.teams = state.teams.filter((t) => t.id !== id);
  if (state.tie) state.tie = state.tie.filter((t) => t !== id);
  if (state.picker === id) state.picker = lastPlace(state);
  const q = state.question;
  if (!q) return;
  delete q.walls[id];
  delete q.answers[id];
  q.queue = q.queue.filter((b) => b.team !== id);
  q.order = q.order.filter((t) => t !== id);
  q.bots = q.bots.filter((b) => b.team !== id);
}

export function cleanName(raw: unknown, longest = MAX_NAME): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  return name && /[\p{L}\p{N}]/u.test(name) ? Array.from(name).slice(0, longest).join('').trim() : null;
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
  // Someone who arrives during an out-loud question waits for the next one.
  return { player: addPlayer(state, token, unique(state, name), false) };
}

/** Until the start. After that, only somebody who came late, is alone and hasn't scored: they may be looking for their friends. */
export function canJoin(state: RoomState, player: Player): boolean {
  if (state.phase === 'lobby') return true;
  return state.phase !== 'finished' && player.late === true && membersOf(state, player.team).length === 1 && !state.log.some(([team]) => team === player.team);
}

export function joinSide(state: RoomState, player: Player, to: unknown): Outcome {
  if (!canJoin(state, player)) return no('The quiz has started. Ask the host to move you.');
  const side = state.teams.find((t) => t.id === to);
  if (!side) return no("They've just moved. Pick again.");
  const q = state.question;
  if (q && (q.answers[player.team] || q.tried.includes(player.team) || q.queue.some((b) => b.team === player.team) || answering(state) === player.team)) {
    return no("You've answered this one. Join them when it's over.");
  }
  place(state, player, side);
  return OK;
}

export function leaveTeam(state: RoomState, player: Player): Outcome {
  if (state.phase !== 'lobby') return no('The quiz has started. Ask the host to move you.');
  place(state, player, null);
  return OK;
}

export function nameTeam(state: RoomState, player: Player, rawName: unknown): Outcome {
  const side = sideOf(state, player.team)!;
  if (state.phase !== 'lobby') return no('The quiz has started. Ask the host to change it.');
  if (side.piece === null) return no('You need somebody else on your team first.');
  return rename(state, side, rawName);
}

function rename(state: RoomState, side: Team, rawName: unknown): Outcome {
  const name = cleanName(rawName, side.piece === null ? MAX_NAME : MAX_TEAM_NAME);
  if (!name) return no('Type a name.');
  if (nameTaken(state, name, side)) return no(`Somebody is already called ${name}. Try another name.`);
  side.name = name;
  if (side.piece === null) membersOf(state, side.id).forEach((p) => { p.name = name; });
  else side.named = true;
  return OK;
}

/** Sides that can have a go now. In a tie-break, only the ones in it. */
export const playing = (state: RoomState): Team[] => (state.tie ? state.teams.filter((t) => state.tie!.includes(t.id)) : state.teams);

export function scores(state: RoomState): Map<string, number> {
  const totals = new Map(state.teams.map((t) => [t.id, 0]));
  for (const [team, , points] of state.log) totals.set(team, (totals.get(team) ?? 0) + points);
  return totals;
}

export interface Ranked { team: Team; score: number; place: number }
export function ranking(state: RoomState): Ranked[] {
  const totals = scores(state);
  const luck = (r: Ranked) => state.tie_rank[r.team.id] ?? 0;
  const list = state.teams
    .map((team) => ({ team, score: totals.get(team.id) ?? 0, place: 0 }))
    .sort((a, b) => b.score - a.score || luck(a) - luck(b) || a.team.joined - b.team.joined);
  list.forEach((r, i) => { r.place = i > 0 && list[i - 1].score === r.score && luck(list[i - 1]) === luck(r) ? list[i - 1].place : i + 1; });
  return list;
}

/** Teams level with each other for a place on the podium, best first, if there's a question left to settle it. */
export function tieToBreak(state: RoomState, content: QuizContent): string[] | null {
  const between = state.tie ? state.question?.stage === 'revealed' : state.phase === 'scores' && state.round >= content.rounds.length - 1;
  if (!between || state.tie_used >= tieRound(content).questions.length) return null;
  const list = ranking(state);
  const first = list.find((r, i) => r.place <= 3 && list[i + 1]?.place === r.place);
  return first ? list.filter((r) => r.place === first.place).map((r) => r.team.id) : null;
}

/** What gets saved when the quiz ends. */
export function results(state: RoomState, content: QuizContent) {
  const perTeam = new Map(state.teams.map((t) => [t.id, content.rounds.map(() => 0)]));
  for (const [team, round, points] of state.log) {
    const row = perTeam.get(team);
    if (row) row[Math.min(round, row.length - 1)] += points;
  }
  return ranking(state).map(({ team, score, place }) => ({
    name: team.name, place, total: score, round_points: perTeam.get(team.id)!,
    piece: team.piece, colour: team.colour, members: membersOf(state, team.id).length,
    // Only a name somebody chose for a team may ever be shown in public. The rest are people's own names.
    public_name: team.piece !== null && team.named ? team.name : null,
  }));
}

export const statsOf = (state: RoomState): QuestionStat[] => Object.values(state.stats).sort((a, b) => a.round - b.round || a.number - b.number);

// ---------------------------------------------------------------------------
// Where we are
// ---------------------------------------------------------------------------

/** A tie-break is a round of its own that isn't on the run sheet. It gives no points. */
function tieRound(content: QuizContent): QuizRound {
  return {
    id: 'tie', type: 'nearest', answer_mode: 'phones', title: 'Tie-break', config: { points_right: 0, points_wrong: 0, seconds: 30, speed_bonus: false },
    questions: [content.tie_break, ...TIE_BREAKS].filter((t) => t !== null).map((t, i) => ({
      id: `tie${i}`, prompt: t.prompt, answer: t.answer, accept: [], image_url: null, note: null, data: { unit: t.unit ?? undefined },
    })),
  };
}

export const roundOf = (state: RoomState, content: QuizContent): QuizRound | null => (state.tie ? tieRound(content) : (content.rounds[state.round] ?? null));
export const modeOf = (state: RoomState): AnswerMode => (state.tie ? 'phones' : (state.modes[state.round] ?? 'phones'));
export function questionOf(state: RoomState, content: QuizContent): QuizQuestion | null {
  return state.phase === 'question' ? (roundOf(state, content)?.questions[state.index] ?? null) : null;
}
/** What the question is worth right now. */
export function stake(state: RoomState, content: QuizContent): { right: number; wrong: number } | null {
  const round = roundOf(state, content);
  const wanted = questionOf(state, content);
  const q = state.question;
  if (!round || !wanted || !q) return null;
  const { config } = round;
  if (q.wager !== null) return { right: q.wager, wrong: q.wager };
  if (round.type === 'clue_board') {
    const value = topPoints(round, wanted);
    return { right: value, wrong: config.lose_value ? value : 0 };
  }
  if (round.type === 'wall') return { right: topPoints(round, wanted), wrong: 0 };
  // Pouncing is the risk. The bounce costs nothing.
  if (round.type === 'pounce') return { right: config.points_right, wrong: q.part === 'bounce' ? 0 : config.points_wrong };
  if (uncovering(state, content)) return { right: uncoverWorth(tilesOff(q.shown_ms), config.uncover_from ?? UNCOVER_FROM, config.points_right), wrong: config.points_wrong };
  return { right: config.ladder?.[Math.max(0, q.clue)] ?? config.points_right, wrong: config.points_wrong };
}
/** A picture that shows bit by bit. It only works when a buzz can stop it. */
export function uncovering(state: RoomState, content: QuizContent): boolean {
  const q = questionOf(state, content);
  return !!q?.data.uncover && !!q.image_url && roundOf(state, content)!.type === 'open' && modeOf(state) === 'buzz';
}
const isWall = (state: RoomState, content: QuizContent) => roundOf(state, content)?.type === 'wall';
/** This side can name what links the groups: it has found them all, or time is up. */
export const linking = (q: QuestionState, team: string): boolean => q.part === 'links' || (q.part === 'wall' && !!q.walls[team] && solved(q.walls[team]));
const moreClues = (state: RoomState, content: QuizContent) => state.question!.clue < (CLUES[roundOf(state, content)!.type] ?? 0) - 1;
const allIn = (state: RoomState) => playing(state).every((t) => state.question!.answers[t.id]?.locked_at || state.question!.walls[t.id]?.locked_at);
/** "Rivers for 30". */
export function squareName(round: QuizRound, q: QuizQuestion): string | null {
  return round.type === 'clue_board' ? `${round.config.categories?.[q.data.col ?? 0]?.trim() || 'Clue'} for ${topPoints(round, q)}` : null;
}
const boardDone = (state: RoomState, round: QuizRound) => round.questions.every((q) => state.used.includes(q.id));
export function maxWager(state: RoomState, content: QuizContent): number {
  return Math.max(state.picker ? (scores(state).get(state.picker) ?? 0) : 0, ...(roundOf(state, content)?.config.values ?? []), 10);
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
  if (q.wager !== null) return q.stage === 'buzzed' ? (q.queue[0]?.team ?? null) : null;
  if (modeOf(state) === 'buzz') return q.stage === 'buzzed' ? (q.queue[0]?.team ?? null) : null;
  if (modeOf(state) === 'aloud') return q.stage === 'open' && q.part !== 'pounce' ? (q.order[0] ?? null) : null;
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
    case 'round_intro': return at(round!.type === 'clue_board' ? 'Show the board' : 'Show question 1');
    case 'scores': return at(lastRound ? 'Show the winners' : `Start round ${state.round + 2}`);
    case 'board': case 'finished': return null;
  }
  const q = state.question!;
  const answer = questionOf(state, content)!.answer;
  const mode = modeOf(state);
  switch (q.stage) {
    case 'wager': case 'buzzed': return null;
    case 'reading':
      if (round!.type === 'missing_vowels') return at('Show the letters');
      if (CLUES[round!.type]) return at('Show clue 1');
      if (round!.type === 'wall') return at('Show the wall');
      if (round!.type === 'pounce') return at('Open the pounce');
      if (uncovering(state, content)) return at('Start uncovering');
      return at(mode === 'buzz' ? 'Open the buzzers' : 'Open answers');
    case 'open':
      if (moreClues(state, content) && !(mode === 'phones' && allIn(state))) return at(`Show clue ${q.clue + 2}`);
      if (q.part === 'pounce') return at('Close the pounce');
      if (q.part === 'wall') return at(allIn(state) ? 'Close answers' : 'Close the wall');
      if (mode !== 'phones') return null;
      return at(round!.type === 'multiple_choice' ? `Close answers and show ${short(answer)}` : 'Close answers');
    case 'checking': {
      const waiting = unmarked(q).size;
      return at(round!.type === 'wall' ? 'Show the groups' : `Show ${short(answer)}`, waiting ? `Mark ${waiting === 1 ? 'the answer' : `the ${waiting} answers`} above first` : null);
    }
    case 'revealed':
      if (state.tie) return at('Show the winners');
      if (round!.type === 'clue_board') return at(boardDone(state, round!) ? 'Show the scores' : 'Back to the board');
      return at(state.index >= round!.questions.length - 1 ? 'Show the scores' : 'Next question');
  }
}

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------

/** Answers waiting for the host, each once. */
const unmarked = (q: QuestionState): Set<string> => new Set([
  ...Object.values(q.answers).filter((a) => a.right === null).map((a) => keyOf(a)),
  ...Object.values(q.walls).flatMap((w) => w.marks.flatMap((m, i) => (m === null ? [linkKey(i, w.links[i])] : []))),
]);
/** The same words can be right for one group and wrong for another. */
export const linkKey = (group: number, text: string): string => `${group}:${normalise(text) || '-'}`;
export const keyOf = (a: Pick<Answer, 'text' | 'option'>) => (a.option !== null ? `#${a.option}` : normalise(a.text) || '-');

function random(state: RoomState): number {
  // mulberry32, so a practice run can be replayed in tests.
  state.seed = (state.seed + 0x6d2b79f5) | 0;
  let t = Math.imul(state.seed ^ (state.seed >>> 15), 1 | state.seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function startQuestion(state: RoomState, content: QuizContent, now: number): void {
  const round = roundOf(state, content)!;
  const board = round.type === 'clue_board';
  state.phase = 'question';
  const q = freshQuestion(round.config.seconds);
  // Whatever the last question was playing stops.
  state.sound.playing = false;
  state.question = q;
  if (board && round.questions[state.index].data.wager && state.picker) {
    q.stage = 'wager';
    return;
  }
  if (modeOf(state) !== 'aloud') return;
  const ids = playing(state).map((t) => t.id);
  if (!board) state.turn++;
  const start = !ids.length ? 0 : board ? Math.max(0, ids.indexOf(state.picker!)) : (state.turn - 1) % ids.length;
  q.order = [...ids.slice(start), ...ids.slice(0, start)];
  // Nothing to open: the host reads it out and that team answers. Clues and pounces still wait for the host.
  if (!CLUES[round.type] && round.type !== 'missing_vowels' && round.type !== 'pounce') open(state, content, now);
}

function open(state: RoomState, content: QuizContent, now: number): void {
  const q = state.question!;
  q.stage = 'open';
  q.opened_at = now;
  const { type } = roundOf(state, content)!;
  if (q.clue < 0 && CLUES[type]) q.clue = 0;
  if (type === 'wall') { q.part = 'wall'; for (const t of playing(state)) q.walls[t.id] ??= newWall(); }
  if (type === 'pounce') q.part = 'pounce';
  q.deadline = modeOf(state) === 'phones' || q.part === 'pounce' ? now + q.total_ms : null;
  planBots(state, content, now);
}

function showClue(state: RoomState, content: QuizContent, now: number): void {
  const q = state.question!;
  q.clue++;
  if (modeOf(state) !== 'phones') return;
  // Whoever would have answered in the time that's left does it that much sooner.
  const left = q.left_ms ?? Math.max(0, q.deadline! - now);
  q.bots.forEach((b) => { b.at -= left; });
  q.total_ms = roundOf(state, content)!.config.seconds * 1000;
  if (q.left_ms !== null) q.left_ms = q.total_ms; else q.deadline = now + q.total_ms;
}

/** The wall closes, and everyone sees all four groups. Now to say what links them. */
function closeWall(state: RoomState, now: number): void {
  const q = state.question!;
  q.part = 'links';
  q.total_ms = LINK_SECONDS * 1000;
  q.deadline = now + q.total_ms;
  q.left_ms = null;
  for (const t of playing(state)) (q.walls[t.id] ??= newWall()).picked = [];
  // Practice players who haven't finished get on with it.
  q.bots = q.bots.filter((b) => b.kind !== 'wall');
  for (const t of playing(state)) {
    if (!q.walls[t.id].locked_at && membersOf(state, t.id).some((p) => p.bot)) q.bots.push({ at: now + 3000 + random(state) * 12_000, team: t.id, kind: 'wall', text: '', option: null });
  }
}

/** Pounces are in. Whoever didn't gets the question out loud, in turn. */
function closePounce(state: RoomState, content: QuizContent): void {
  const q = state.question!;
  q.part = 'bounce';
  q.deadline = null;
  q.left_ms = null;
  q.bots = [];
  // Pouncing is a choice, so something half-typed doesn't count as one.
  for (const [team, a] of Object.entries(q.answers)) if (a.locked_at === null) delete q.answers[team];
  markAll(state, content);
  q.order = q.order.filter((t) => !q.answers[t]);
  if (!q.order.length) q.stage = 'checking';
}

/** The answer is known. It goes up at once, unless a pounce still needs marking. */
function settled(state: RoomState, content: QuizContent): void {
  if (unmarked(state.question!).size) state.question!.stage = 'checking';
  else reveal(state, content);
}

function planBots(state: RoomState, content: QuizContent, now: number): void {
  const q = state.question!;
  const round = roundOf(state, content)!;
  const wanted = questionOf(state, content)!;
  const mode = modeOf(state);
  q.bots = [];
  if (mode === 'aloud' && q.part !== 'pounce') return;
  // One of them speaks for each team.
  const bots = playing(state).filter((t) => !q.tried.includes(t.id) && !q.answers[t.id]?.locked_at && membersOf(state, t.id).some((p) => p.bot));
  if (mode === 'buzz') {
    for (const t of bots) {
      if (random(state) < 0.45) q.bots.push({ at: now + 2500 + random(state) * 6000, team: t.id, kind: 'buzz', text: '', option: null });
    }
    return;
  }
  if (round.type === 'wall') {
    for (const t of bots) for (let i = 0; i < 4; i++) q.bots.push({ at: now + (i + 1) * (6000 + random(state) * 14_000), team: t.id, kind: 'wall', text: '', option: null });
    return;
  }
  if (q.part === 'pounce') {
    for (const t of bots) {
      if (t.id === q.order[0] || random(state) > 0.4) continue;
      q.bots.push({ at: now + 3000 + random(state) * q.total_ms * 0.6, team: t.id, kind: 'lock', text: random(state) < 0.65 ? wanted.answer : 'No idea', option: null });
    }
    return;
  }
  const window = Math.min(q.total_ms * 0.8, 14_000) * (CLUES[round.type] ?? 1);
  const number = round.type === 'nearest' ? readNumber(wanted.answer) : null;
  bots.forEach((t, i) => {
    const luck = random(state);
    const move: BotMove = { at: now + 1500 + random(state) * window, team: t.id, kind: 'lock', text: '', option: null };
    if (number !== null) {
      const miss = (random(state) - 0.5) * 0.6 * Math.max(10, Math.abs(number));
      move.text = String(Math.round(number + miss));
    } else if (round.type === 'multiple_choice') {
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
  const round = roundOf(state, content)!;
  const { answers, walls } = state.question!;
  if (round.type === 'wall') { Object.values(walls).forEach((w) => markLinks(w, wanted)); return; }
  const nearest = round.type === 'nearest';
  for (const [team, a] of Object.entries(answers)) {
    if (nearest ? readNumber(a.text) === null : a.option === null && !a.text.trim()) { delete answers[team]; continue; }
    // Not locked in, so it goes in now, for what it's worth now.
    if (a.locked_at === null && round.config.ladder) a.worth = stake(state, content)!.right;
    if (a.right !== null || nearest) continue;
    a.right = a.option !== null ? a.option === wanted.data.correct : markTyped(a.text, wanted.answer, wanted.accept);
    a.auto = true;
  }
  if (!nearest) return;
  const best = Math.min(...Object.values(answers).map((a) => missBy(a, wanted)));
  for (const a of Object.values(answers)) { a.right = missBy(a, wanted) === best; a.auto = true; }
}

/** How far a guess is from the number. */
export const missBy = (a: Pick<Answer, 'text'>, wanted: QuizQuestion): number =>
  Number(Math.abs(readNumber(a.text)! - (readNumber(wanted.answer) ?? 0)).toPrecision(12));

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
  const { type, config } = roundOf(state, content)!;
  // The bounce costs nothing, but these pounced.
  const { right, wrong } = type === 'pounce' ? { right: config.points_right, wrong: config.points_wrong } : stake(state, content)!;
  if (!a.right) return a.right === false ? -wrong : 0;
  if (a.worth !== null) return a.worth;
  const q = state.question!;
  if (!config.speed_bonus || a.locked_at === null || q.opened_at === null) return right;
  const early = Math.min(1, Math.max(0, 1 - (a.locked_at - q.opened_at) / q.total_ms));
  return right + Math.round((right / 2) * early);
}

function reveal(state: RoomState, content: QuizContent): void {
  const q = state.question!;
  q.stage = 'revealed';
  q.deadline = null;
  q.left_ms = null;
  q.settle_at = null;
  q.bots = [];
  state.sound.playing = false;
  if (state.tie) return settleTie(state, content);
  const round = roundOf(state, content)!;
  if ((modeOf(state) === 'phones' || round.type === 'pounce') && q.wager === null) {
    for (const [team, a] of Object.entries(q.answers)) give(state, team, worth(state, content, a));
    for (const [team, w] of Object.entries(q.walls)) give(state, team, wallPoints(w, round.config));
  }
  count(state, content);
  if (modeOf(state) !== 'phones') return;
  // Everyone answered at once, so the quickest right answer picks next.
  if (round.type === 'clue_board' && q.wager === null) {
    const quickest = Object.entries(q.answers).filter(([, a]) => a.right).sort((x, y) => (x[1].locked_at ?? Infinity) - (y[1].locked_at ?? Infinity))[0];
    if (quickest) state.picker = quickest[0];
  }
}

/** Notes how many got it, for the results page. */
function count(state: RoomState, content: QuizContent): void {
  const q = state.question!;
  const wanted = questionOf(state, content)!;
  const right = playing(state).filter((t) => (q.walls[t.id] ? solved(q.walls[t.id]) : (q.given[t.id] ?? 0) > 0)).length;
  state.stats[wanted.id] = { round: state.round, number: state.index + 1, right, of: playing(state).length, mode: modeOf(state) };
}

/** Closest first. A second tie-break only reorders teams the first left level. */
function settleTie(state: RoomState, content: QuizContent): void {
  const wanted = questionOf(state, content)!;
  const { answers } = state.question!;
  const miss = (team: string) => (answers[team] ? missBy(answers[team], wanted) : Infinity);
  const order = [...new Set(state.tie!.map(miss))].sort((a, b) => a - b);
  for (const team of state.tie!) state.tie_rank[team] = (state.tie_rank[team] ?? 0) + order.indexOf(miss(team)) * 0.01 ** state.tie_used;
}

function nextQuestion(state: RoomState, content: QuizContent, now: number): void {
  const round = roundOf(state, content)!;
  const board = round.type === 'clue_board';
  if (board ? boardDone(state, round) : state.index >= round.questions.length - 1) {
    state.phase = 'scores';
    state.question = null;
  } else if (board) showBoard(state);
  else {
    state.index++;
    startQuestion(state, content, now);
  }
}

function showBoard(state: RoomState): void {
  state.phase = 'board';
  state.question = null;
  if (!playing(state).some((t) => t.id === state.picker)) state.picker = lastPlace(state);
}

/** Who picks first on a clue board: whoever is behind, or anyone of them if several are. */
function lastPlace(state: RoomState): string | null {
  const here = new Set(playing(state).map((t) => t.id));
  const list = ranking(state).filter((r) => here.has(r.team.id));
  const last = list.filter((r) => r.score === list[list.length - 1].score);
  return last.length ? last[Math.floor(random(state) * last.length)].team.id : null;
}

/** Whoever has the floor missed. Moves on to the next in line, or reopens. */
function missed(state: RoomState, content: QuizContent, now: number, penalty: number): void {
  const q = state.question!;
  const team = answering(state)!;
  if (penalty) give(state, team, (q.given[team] ?? 0) - penalty);
  q.tried.push(team);
  if (q.wager !== null) {
    q.queue = [];
    q.stage = 'checking';
    return;
  }
  if (modeOf(state) === 'aloud') {
    q.order.shift();
    if (!q.order.length) q.stage = 'checking';
    return;
  }
  q.queue.shift();
  if (q.queue.length) return;
  q.resolved_at = null;
  if (playing(state).every((t) => q.tried.includes(t.id))) q.stage = 'checking';
  else open(state, content, now);
}

/** What the big button just did, for the Undo label. */
function pressed(state: RoomState, content: QuizContent): string {
  const type = roundOf(state, content)?.type;
  if (state.phase === 'lobby') return 'Started the quiz';
  if (state.phase === 'round_intro') return type === 'clue_board' ? 'Showed the board' : 'Showed question 1';
  if (state.phase === 'scores' || state.tie && state.question!.stage === 'revealed') return 'Moved on';
  switch (state.question!.stage) {
    case 'reading':
      if (type === 'missing_vowels') return 'Showed the letters';
      if (CLUES[type!]) return 'Showed clue 1';
      if (type === 'wall') return 'Showed the wall';
      if (type === 'pounce') return 'Opened the pounce';
      return modeOf(state) === 'buzz' ? 'Opened the buzzers' : 'Opened answers';
    case 'open':
      if (state.question!.part === 'pounce') return 'Closed the pounce';
      if (state.question!.part === 'wall') return 'Closed the wall';
      return primaryAction(state, content)!.label.startsWith('Show clue') ? `Showed clue ${state.question!.clue + 2}` : 'Closed answers';
    case 'checking': return 'Showed the answer';
    default: return type === 'clue_board' ? 'Back to the board' : 'Next question';
  }
}

function remember(state: RoomState, label: string, now: number): void {
  state.history.push({
    label, at: now, phase: state.phase, round: state.round, index: state.index,
    question: state.question && structuredClone(state.question), modes: [...state.modes], turn: state.turn, log_length: state.log.length,
    ...progressOf(state),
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
  Object.assign(state, progressOf(last));
  // People may have left since.
  const here = new Set(state.teams.map((t) => t.id));
  if (state.picker && !here.has(state.picker)) state.picker = lastPlace(state);
  if (state.tie) state.tie = state.tie.filter((t) => here.has(t));
  const q = state.question;
  if (q) {
    q.queue = q.queue.filter((b) => here.has(b.team));
    q.order = q.order.filter((t) => here.has(t));
    for (const team of Object.keys(q.answers)) if (!here.has(team)) delete q.answers[team];
    for (const team of Object.keys(q.walls)) if (!here.has(team)) delete q.walls[team];
    q.bots = [];
    // Give people a fair amount of time back.
    if (q.stage === 'open' && q.deadline !== null) q.deadline = now + Math.min(q.total_ms, Math.max(10_000, q.deadline - last.at));
  }
  return OK;
}

const STEPPED = new Set(['next', 'right', 'wrong', 'nobody', 'skip', 'award', 'pick', 'wager', 'end_round', 'tie_break']);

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
      remember(state, pressed(state, content), now);
      if (state.phase === 'lobby') { state.phase = 'round_intro'; state.round = 0; state.index = 0; }
      else if (state.phase === 'round_intro') {
        state.index = 0;
        if (round!.type === 'clue_board') { state.picker = null; showBoard(state); } else startQuestion(state, content, now);
      }
      else if (state.phase === 'scores') {
        if (state.round >= content.rounds.length - 1) state.phase = 'finished';
        else { state.round++; state.index = 0; state.phase = 'round_intro'; }
      } else if (q!.stage === 'reading') open(state, content, now);
      else if (q!.stage === 'open') {
        if (primary.label.startsWith('Show clue')) showClue(state, content, now);
        else if (q!.part === 'pounce') closePounce(state, content);
        else if (q!.part === 'wall' && !allIn(state)) closeWall(state, now);
        else {
          close(state, content);
          if (round!.type === 'multiple_choice') reveal(state, content);
        }
      } else if (q!.stage === 'checking') reveal(state, content);
      else if (state.tie) { state.tie = null; state.question = null; state.phase = 'finished'; }
      else nextQuestion(state, content, now);
      return OK;
    }

    case 'right': {
      if (!floor) return no('Nobody is answering right now.');
      remember(state, `${nameOf(state, floor)} right`, now);
      give(state, floor, (q!.given[floor] ?? 0) + stake(state, content)!.right);
      if (round!.type === 'clue_board') state.picker = floor;
      settled(state, content);
      return OK;
    }

    case 'wrong': {
      if (!floor) return no('Nobody is answering right now.');
      remember(state, `${nameOf(state, floor)} wrong`, now);
      missed(state, content, now, stake(state, content)!.wrong);
      return OK;
    }

    case 'award': {
      if (mode !== 'aloud' || !q || q.wager !== null || (q.stage !== 'open' && q.stage !== 'checking') || q.part === 'pounce') return no('That only works while people answer out loud.');
      if (q.answers[action.team]) return no('They pounced, so they can’t answer again.');
      if (!state.teams.some((t) => t.id === action.team)) return no("They've left the quiz.");
      const { right } = stake(state, content)!;
      remember(state, `${right} to ${nameOf(state, action.team)}`, now);
      give(state, action.team, (q.given[action.team] ?? 0) + right);
      if (round!.type === 'clue_board') state.picker = action.team;
      settled(state, content);
      return OK;
    }

    case 'nobody': {
      if (!q || (mode === 'phones' && q.wager === null) || q.stage === 'revealed') return no('There is no answer to show.');
      if (q.part === 'pounce') return no('Close the pounce first.');
      remember(state, 'Nobody got it', now);
      settled(state, content);
      return OK;
    }

    case 'skip': {
      if (!q) return no('There is no question to skip.');
      remember(state, 'Skipped question', now);
      // Points already given or lost on it go back, or stay if the answer is out.
      if (q.stage !== 'revealed') for (const team of Object.keys(q.given)) give(state, team, 0);
      if (state.tie) { state.tie = null; state.question = null; state.phase = 'scores'; }
      else nextQuestion(state, content, now);
      return OK;
    }

    case 'pick': {
      if (state.phase !== 'board' || !round) return no('The board isn’t up right now.');
      const index = round.questions.findIndex((x) => x.id === action.question);
      if (index < 0 || state.used.includes(action.question)) return no('That square has been used.');
      remember(state, `Opened ${short(squareName(round, round.questions[index])!, 22)}`, now);
      state.index = index;
      state.used.push(action.question);
      startQuestion(state, content, now);
      return OK;
    }
    case 'picker': {
      if (state.phase !== 'board') return no('You can change who picks while the board is up.');
      if (!playing(state).some((t) => t.id === action.team)) return no('Nobody is on that team.');
      remember(state, 'Changed who picks', now);
      state.picker = action.team;
      return OK;
    }
    case 'wager': {
      const bet = Number(action.points);
      const most = maxWager(state, content);
      if (q?.stage !== 'wager' || !state.picker) return no('Nobody is betting right now.');
      if (!Number.isInteger(bet) || bet < 1 || bet > most) return no(`They can bet from 1 to ${most} points.`);
      remember(state, `${nameOf(state, state.picker)} bet ${bet}`, now);
      q.wager = bet;
      q.stage = 'buzzed';
      q.opened_at = now;
      q.queue = [{ team: state.picker, at: now, by: '' }];
      return OK;
    }
    case 'end_round': {
      if (state.phase !== 'board') return no('Finish this question first.');
      remember(state, 'Ended the round', now);
      state.phase = 'scores';
      return OK;
    }
    case 'tie_break': {
      const teams = tieToBreak(state, content);
      if (!teams) return no('There is no tie to break.');
      remember(state, 'Started a tie-break', now);
      state.tie = teams;
      state.index = state.tie_used++;
      startQuestion(state, content, now);
      return OK;
    }

    case 'mark': {
      if (!q || (q.part === 'bounce' ? false : mode !== 'phones' || (q.stage !== 'checking' && q.stage !== 'revealed'))) return no('There is nothing to mark.');
      if (round!.type === 'wall') return markLink(state, content, action.key, !!action.right, now);
      if (round!.type === 'nearest') return no('The closest guess wins, so there is nothing to mark.');
      const hits = Object.entries(q.answers).filter(([, a]) => keyOf(a) === action.key);
      if (!hits.length) return no('That answer is gone.');
      remember(state, `${short(hits[0][1].text || questionOf(state, content)!.data.options?.[hits[0][1].option ?? 0] || 'Answer', 16)} ${action.right ? 'right' : 'wrong'}`, now);
      for (const [team, a] of hits) {
        a.right = action.right;
        a.auto = false;
        if (q.stage === 'revealed') give(state, team, worth(state, content, a));
      }
      if (q.stage === 'revealed') count(state, content);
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
      if (state.phase !== 'round_intro' && state.phase !== 'question' && state.phase !== 'board') return no('Start the round first.');
      if (!['phones', 'buzz', 'aloud'].includes(action.mode)) return no('Pick how people answer.');
      if (state.tie || !modesFor(round!.type).includes(action.mode)) return no(round!.type === 'pounce' ? 'Pounce and bounce is always on phones first, then out loud.' : round!.type === 'wall' ? 'A wall is always on phones.' : 'The closest number wins here, so everyone has to answer on phones.');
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

    case 'sound': {
      if (!q || !questionOf(state, content)?.data.sound_url) return no('This question has no sound.');
      state.sound = { id: state.sound.id + (action.play ? 1 : 0), playing: !!action.play };
      return OK;
    }

    case 'latecomers':
      state.latecomers = !!action.on;
      return OK;

    case 'remove': {
      if (!state.teams.some((t) => t.id === action.team)) return OK;
      // Pass the floor on without taking points.
      if (floor === action.team) missed(state, content, now, 0);
      removePlayers(state, membersOf(state, action.team));
      dropSide(state, action.team);
      return OK;
    }
    case 'remove_player': {
      const player = state.players.find((p) => p.id === action.player);
      if (!player) return OK;
      if (membersOf(state, player.team).length === 1) return act(state, content, { type: 'remove', team: player.team }, now);
      removePlayers(state, [player]);
      reshape(state, sideOf(state, player.team)!);
      return OK;
    }
    case 'move': {
      const player = state.players.find((p) => p.id === action.player);
      const to = action.team === null ? null : sideOf(state, action.team);
      if (!player || to === undefined) return no("They've left the quiz.");
      if (to?.id === player.team) return OK;
      if (floor === player.team && to && membersOf(state, player.team).length === 1) missed(state, content, now, 0);
      place(state, player, to);
      return OK;
    }
    case 'rename': {
      const side = sideOf(state, action.team);
      return side ? rename(state, side, action.name) : no("They've left the quiz.");
    }

    case 'end': {
      if (state.phase === 'finished') return OK;
      if (state.phase === 'lobby') return no("The quiz hasn't started.");
      remember(state, 'Ended the quiz', now);
      state.phase = 'finished';
      state.question = null;
      state.tie = null;
      return OK;
    }

    case 'undo': return undo(state, now);
    default: return no("That button isn't known. Reload the page.");
  }
}

function markLink(state: RoomState, content: QuizContent, key: string, right: boolean, now: number): Outcome {
  const q = state.question!;
  const hits = Object.entries(q.walls).flatMap(([team, w]) => w.links.flatMap((text, i) => (text.trim() && linkKey(i, text) === key ? [{ team, w, i, text }] : [])));
  if (!hits.length) return no('That answer is gone.');
  remember(state, `${short(hits[0].text, 16)} ${right ? 'right' : 'wrong'}`, now);
  for (const { team, w, i } of hits) {
    w.marks[i] = right;
    w.hand[i] = true;
    if (q.stage === 'revealed') give(state, team, wallPoints(w, roundOf(state, content)!.config));
  }
  return OK;
}

function removePlayers(state: RoomState, gone: Player[]): void {
  state.blocked.push(...gone.filter((p) => !p.bot).map((p) => p.token));
  state.players = state.players.filter((p) => !gone.includes(p));
}

// ---------------------------------------------------------------------------
// What phones send
// ---------------------------------------------------------------------------

export interface GivenAnswer { text?: string; option?: number; slot?: number }
const typed = (text: string) => Array.from(text.replace(/\s+/g, ' ')).slice(0, 120).join('');

/** Saves what a team has typed or picked. `lock` sends it in. Returns false if it came too late. */
export function submit(state: RoomState, content: QuizContent, player: Player, questionId: string, given: GivenAnswer, lock: boolean, now: number): boolean {
  const q = state.question;
  const wanted = questionOf(state, content);
  const { team } = player;
  if (!q || wanted?.id !== questionId || q.stage !== 'open') return false;
  if (!playing(state).some((t) => t.id === team) || q.answers[team]?.locked_at) return false;
  const round = roundOf(state, content)!;
  if (round.type === 'wall') return submitLinks(q, player, given, lock, now);
  // The side it goes to first can't pounce on its own question.
  if (round.type === 'pounce' ? q.part !== 'pounce' || q.order[0] === team : modeOf(state) !== 'phones') return false;
  const answer: Answer = { text: '', option: null, locked_at: null, right: null, auto: true, by: player.id, worth: null };
  if (round.type === 'multiple_choice') {
    if (!Number.isInteger(given.option) || !(wanted.data.options ?? [])[given.option!]) return false;
    answer.option = given.option!;
  } else {
    if (typeof given.text !== 'string') return false;
    answer.text = typed(given.text);
    if (lock && (round.type === 'nearest' ? readNumber(answer.text) === null : !answer.text.trim())) return false;
  }
  if (lock) {
    answer.locked_at = now;
    if (round.config.ladder) answer.worth = stake(state, content)!.right;
  }
  q.answers[team] = answer;
  return true;
}

function submitLinks(q: QuestionState, player: Player, given: GivenAnswer, lock: boolean, now: number): boolean {
  if (!linking(q, player.team)) return false;
  const w = (q.walls[player.team] ??= newWall());
  if (w.locked_at !== null) return false;
  if (lock) { w.locked_at = now; w.by = player.id; return true; }
  if (typeof given.text !== 'string' || !Number.isInteger(given.slot) || given.slot! < 0 || given.slot! > 3) return false;
  w.links[given.slot!] = typed(given.text);
  w.by = player.id;
  return true;
}

/** Somebody tapped a tile. 'changed' means the rest of the room should hear about it. */
export function tap(state: RoomState, content: QuizContent, player: Player, questionId: string, tile: unknown): 'nothing' | 'tapped' | 'changed' {
  const q = state.question;
  const wanted = questionOf(state, content);
  if (!q || q.stage !== 'open' || q.part !== 'wall' || wanted?.id !== questionId || !Number.isInteger(tile)) return 'nothing';
  // Somebody who came in after it started gets a wall too.
  return tapTile(q.walls[player.team] ??= newWall(), wanted!, tile as number, player.id);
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
  if (!q || q.wager !== null || modeOf(state) !== 'buzz' || questionOf(state, content)?.id !== questionId) return false;
  const { team } = player;
  if (q.tried.includes(team) || q.queue.some((b) => b.team === team)) return false;
  const claimed = Number.isFinite(pressedAt) ? pressedAt : now;
  const at = Math.min(now, Math.max(claimed, now - Math.max(0, slowest), q.opened_at ?? now));

  if (q.stage === 'open') {
    q.queue.push({ team, at, by: player.id });
    q.settle_at ??= now + BUZZ_SETTLE_MS;
    return true;
  }
  // Already on its way when somebody else was named: join the line, not the front.
  if (q.stage === 'buzzed' && q.resolved_at !== null && now - q.resolved_at <= BUZZ_LATE_MS) {
    const [first, ...line] = q.queue;
    line.push({ team, at: Math.max(at, first.at), by: player.id });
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
      const bot = state.players.find((p) => p.bot && p.team === move.team);
      if (!bot) continue;
      if (move.kind === 'wall') { changed = botWall(state, bot, now) || changed; continue; }
      changed = (move.kind === 'buzz'
        ? buzz(state, content, bot, question.id, move.at, 10_000, now)
        : submit(state, content, bot, question.id, { text: move.text, option: move.option ?? undefined }, true, now)) || changed;
    }
  }

  // Everyone who had pressed has left.
  if (q.settle_at !== null && !q.queue.length) q.settle_at = null;
  if (q.settle_at !== null && q.settle_at <= now) {
    q.queue.sort((a, b) => a.at - b.at);
    // A hidden picture stops where it was when they pressed.
    if (uncovering(state, content)) q.shown_ms += Math.max(0, q.queue[0].at - (q.opened_at ?? now));
    q.stage = 'buzzed';
    state.sound.playing = false;
    q.settle_at = null;
    q.resolved_at = now;
    q.bots = [];
    state.step++;
    return true;
  }
  if (q.deadline !== null && q.deadline <= now) {
    if (q.part === 'pounce') closePounce(state, content);
    else if (q.part === 'wall' && !allIn(state)) closeWall(state, now);
    else if (moreClues(state, content) && !allIn(state)) showClue(state, content, now);
    else close(state, content);
    state.step++;
    return true;
  }
  return changed;
}

/** A practice player gets one more group, or sends its links once there are none left to find. */
function botWall(state: RoomState, bot: Player, now: number): boolean {
  const q = state.question!;
  const w = (q.walls[bot.team] ??= newWall());
  if (w.locked_at !== null) return false;
  if (q.part === 'links' || solved(w)) { w.locked_at = now; return true; }
  const next = [0, 1, 2, 3].find((g) => !w.found.includes(g))!;
  w.found.push(next);
  if (w.found.length === 3) w.found.push([0, 1, 2, 3].find((g) => !w.found.includes(g))!);
  return true;
}
