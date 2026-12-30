// What the quiz room, phones, big screen, host controls and Admin all agree on.
//
// Copied as is to src/lib/quiz-protocol.ts and admin/src/lib/quizProtocol.ts.
// Edit this one, then run `npm run quiz:sync` in worker/. A test compares them.

export type RoundType = 'multiple_choice' | 'open';
/** How people answer. Kept apart from the type, so one can change without the other. */
export type AnswerMode = 'phones' | 'buzz' | 'aloud';
export type QuizLook = 'felt' | 'lights_down' | 'sunset' | 'daylight';
export type PlayAs = 'solo' | 'teams';

export interface RoundConfig {
  points_right: number;
  /** Taken off for a wrong answer. Stored as a positive number. */
  points_wrong: number;
  /** Time to answer. Only used when everyone answers on phones. */
  seconds: number;
  /** Up to half as many points again for locking in early. Phones only. */
  speed_bonus: boolean;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  /** For multiple choice this is the text of the right option. */
  answer: string;
  accept: string[];
  image_url: string | null;
  note: string | null;
  data: { options?: string[]; correct?: number | null };
}

export interface QuizRound {
  id: string;
  type: RoundType;
  answer_mode: AnswerMode;
  title: string | null;
  config: RoundConfig;
  questions: QuizQuestion[];
}

/** Everything a room needs to play a quiz, copied from the database when it starts. */
export interface QuizContent {
  id: string;
  name: string;
  theme: string | null;
  look: QuizLook;
  play_as: PlayAs;
  question_on_phones: boolean;
  rounds: QuizRound[];
}

export const LOOKS: Array<{ key: QuizLook; label: string; hint: string }> = [
  { key: 'felt', label: 'Felt', hint: 'Our game table green.' },
  { key: 'lights_down', label: 'Lights down', hint: 'For a dark room and a projector.' },
  { key: 'sunset', label: 'Sunset', hint: 'BGC orange, for loud nights.' },
  { key: 'daylight', label: 'Daylight', hint: 'Easiest to read in a bright café.' },
];

export const ANSWER_MODES: Array<{ key: AnswerMode; label: string; hint: string }> = [
  { key: 'phones', label: 'Everyone, on phones', hint: 'Everyone answers at the same time' },
  { key: 'buzz', label: 'First to buzz', hint: 'Phones become buzzers' },
  { key: 'aloud', label: 'Out loud, in turn', hint: 'Phones stay down' },
];

/** The name people see for a round, unless an admin typed their own. */
export function roundLabel(type: RoundType, mode: AnswerMode): string {
  if (type === 'multiple_choice') return 'Multiple choice';
  return mode === 'phones' ? 'Type the answer' : mode === 'buzz' ? 'Buzzer' : 'Round the room';
}

/** Everyone's disc, by TeamView.colour. They repeat after eight, so initials go with them. */
export const PIECE_COLOURS = ['#F47B20', '#FFFFFF', '#FFD166', '#C3A6FF', '#4ECDC4', '#FF8080', '#A8E6CF', '#9CC9FF'];

export const MAX_OPTIONS = 6;
export const MAX_QUESTIONS = 60;
export const MAX_ROUNDS = 20;

export function defaultConfig(type: RoundType, mode: AnswerMode): RoundConfig {
  return {
    points_right: 10,
    points_wrong: mode === 'buzz' ? 5 : 0,
    seconds: type === 'multiple_choice' ? 20 : 30,
    speed_bonus: false,
  };
}

/** What still needs doing before this question can be played, or null. */
export function questionProblem(type: RoundType, q: Pick<QuizQuestion, 'prompt' | 'answer' | 'image_url' | 'data'>): string | null {
  if (!q.prompt.trim() && !q.image_url) return 'Write the question';
  if (type === 'open') return q.answer.trim() ? null : 'Add the answer';
  const options = (q.data.options ?? []).map((o) => o.trim());
  if (options.filter(Boolean).length < 2) return 'Add at least two options';
  if (options.some((o) => !o)) return 'Fill in or remove the empty option';
  if (new Set(options.map((o) => o.toLowerCase())).size < options.length) return 'Two options are the same';
  const correct = q.data.correct;
  if (typeof correct !== 'number' || !options[correct]) return 'Pick the right option';
  return null;
}

/** Rough minutes for a round, for the run sheet. */
export function roundMinutes(mode: AnswerMode, config: RoundConfig, questions: number): number {
  const perQuestion = mode === 'phones' ? config.seconds + 45 : mode === 'buzz' ? 50 : 60;
  return Math.max(1, Math.round((perQuestion * questions + 60) / 60));
}

// ---------------------------------------------------------------------------
// The live room
// ---------------------------------------------------------------------------

export type Phase = 'lobby' | 'round_intro' | 'question' | 'scores' | 'finished';
/**
 * reading: the host is reading it out. open: answers or buzzers are live, or
 * someone's turn. buzzed: somebody is answering. checking: closed, not shown yet.
 */
export type Stage = 'reading' | 'open' | 'buzzed' | 'checking' | 'revealed';

export interface TeamView {
  id: string;
  name: string;
  /** Index into the eight piece colours. */
  colour: number;
  score: number;
  /** Ties share a place: 1, 1, 3. */
  place: number;
}

export interface QuestionView {
  number: number;
  total: number;
  prompt: string;
  options: string[] | null;
  image_url: string | null;
}

export interface TimerView {
  /** Room time in ms. Null while paused. */
  deadline: number | null;
  /** What was left when it was paused. */
  left_ms: number | null;
  total_ms: number;
}

export interface BuzzView {
  first: string | null;
  line: Array<{ team: string; gap_ms: number }>;
}

/** One distinct answer and everyone who gave it. */
export interface PickView {
  text: string;
  option: number | null;
  teams: string[];
  right: boolean;
}

export interface RevealView {
  answer: string;
  option: number | null;
  note: string | null;
  picks: PickView[];
  /** Teams who got points, and how many. */
  scored: Array<{ team: string; points: number }>;
}

interface BaseView {
  phase: Phase;
  stage: Stage | null;
  quiz: { name: string; theme: string | null; look: QuizLook };
  practice: boolean;
  round: { number: number; total: number; label: string; mode: AnswerMode; questions: number; points_right: number; points_wrong: number } | null;
  question: QuestionView | null;
  timer: TimerView | null;
}

export interface ScreenView extends BaseView {
  role: 'screen';
  code: string;
  /** Best first. */
  teams: TeamView[];
  /** Teams whose answer is locked in. */
  locked: string[];
  buzz: BuzzView | null;
  turn: { team: string; next: string[] } | null;
  reveal: RevealView | null;
}

export interface PlayerView extends BaseView {
  role: 'player';
  code: string;
  me: { player: string; name: string; team: TeamView; tied_with: number; teams: number };
  /** What this team has picked or typed so far. */
  answer: { text: string; option: number | null; locked: boolean } | null;
  buzz: { state: 'asleep' | 'live' | 'first' | 'line' | 'other' | 'out'; first: string | null; place: number; gap_ms: number } | null;
  turn: { you: boolean; name: string; away: number } | null;
  reveal: { answer: string; option: number | null; right: boolean | null; points: number } | null;
}

export interface MarkGroup {
  key: string;
  text: string;
  teams: string[];
  /** Null means the host has to decide. */
  right: boolean | null;
  /** Marked by the room rather than by the host. */
  auto: boolean;
}

export interface HostView extends BaseView {
  role: 'host';
  code: string;
  /** The one thing to press next. `blocked` says why it can't be pressed yet. */
  primary: { label: string; blocked: string | null } | null;
  /** Goes up with every change. Sent back with each press, so a double press is ignored. */
  step: number;
  answer: { text: string; accept: string[]; note: string | null } | null;
  coming_up: string | null;
  teams: Array<TeamView & { online: boolean; bot: boolean }>;
  locked: string[];
  groups: MarkGroup[];
  buzz: BuzzView | null;
  turn: { team: string; next: string[] } | null;
  reveal: RevealView | null;
  undo: string | null;
  latecomers: boolean;
  run_sheet: Array<{ label: string; mode: AnswerMode; questions: number }>;
  /** Null until the quiz is finished. False if the scores couldn't be saved yet. */
  saved: boolean | null;
}

export type RoomView = ScreenView | PlayerView | HostView;

export type HostAction =
  | { type: 'next'; step: number }
  | { type: 'right'; step: number }
  | { type: 'wrong'; step: number }
  | { type: 'nobody'; step: number }
  | { type: 'skip'; step: number }
  | { type: 'award'; step: number; team: string }
  | { type: 'mark'; key: string; right: boolean }
  | { type: 'time'; seconds: number }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'mode'; mode: AnswerMode }
  | { type: 'adjust'; team: string; points: number }
  | { type: 'latecomers'; on: boolean }
  | { type: 'remove'; team: string }
  | { type: 'undo' }
  | { type: 'end' };

export type ClientMessage =
  | { type: 'join'; token: string; name: string }
  | { type: 'screen'; key: string }
  | { type: 'host'; ticket: string }
  /** `echo` is the room time from the pong this one answers, so the room can time the trip. */
  | { type: 'ping'; t: number; echo: number | null }
  | { type: 'draft'; question: string; text?: string; option?: number }
  | { type: 'lock'; question: string; text?: string; option?: number }
  /** `at` is when it was pressed, in room time. */
  | { type: 'buzz'; question: string; at: number }
  | { type: 'do'; action: HostAction };

export type RefusalReason = 'no_quiz' | 'closed' | 'full' | 'removed' | 'bad_name' | 'not_allowed' | 'ended';

export type ServerMessage =
  /** `now` is room time. `question` is what an answer or a press has to quote. */
  | { type: 'view'; now: number; question: string | null; view: RoomView }
  | { type: 'pong'; t: number; now: number }
  /** The room won't have this connection. Don't retry. */
  | { type: 'refused'; reason: RefusalReason; message: string }
  /** Something the host pressed didn't work. */
  | { type: 'problem'; message: string };

/** Letters that are hard to misread or mishear, and can't spell much. */
export const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

export function cleanCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

export function placeName(place: number): string {
  const tens = place % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][place % 10] ?? 'th');
  return `${place}${suffix}`;
}

/** A score with a proper minus sign. */
export const scoreText = (n: number): string => (n < 0 ? `−${-n}` : String(n));

/** Two letters for a player's disc: "Priya" → "Pr", "Mira K" → "MK". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return (Array.from(words[0])[0] + Array.from(words[words.length - 1])[0]).toUpperCase();
  const letters = Array.from(words[0] ?? '?');
  return (letters[0] ?? '?').toUpperCase() + (letters[1] ?? '').toLowerCase();
}
