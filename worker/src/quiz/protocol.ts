// What the quiz room, phones, big screen, host controls and Admin all agree on.
//
// Copied as is to src/lib/quiz-protocol.ts and admin/src/lib/quizProtocol.ts.
// Edit this one, then run `npm run quiz:sync` in worker/. A test compares them.

export type RoundType = 'multiple_choice' | 'open' | 'clue_board' | 'link' | 'sequence' | 'missing_vowels' | 'nearest';
/** How people answer. Kept apart from the type, so one can change without the other. */
export type AnswerMode = 'phones' | 'buzz' | 'aloud';
export type QuizLook = 'felt' | 'lights_down' | 'sunset' | 'daylight';

export interface RoundConfig {
  points_right: number;
  /** Taken off for a wrong answer. Stored as a positive number. */
  points_wrong: number;
  /** Time to answer, or time per clue. Only used when everyone answers on phones. */
  seconds: number;
  /** Up to half as many points again for locking in early. Phones only. */
  speed_bonus: boolean;
  /** Find the link and What comes fourth: what a right answer is worth at each clue. */
  ladder?: number[];
  /** Clue board: the subjects, left to right, and the value of each row. */
  categories?: string[];
  values?: number[];
  /** Clue board: a wrong answer loses the clue's value. */
  lose_value?: boolean;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  /** For multiple choice this is the text of the right option. */
  answer: string;
  accept: string[];
  image_url: string | null;
  note: string | null;
  data: {
    options?: string[]; correct?: number | null;
    /** Find the link has four, What comes fourth has three. */
    clues?: string[];
    /** Missing vowels: "TCK TT RD". Made from the answer unless an admin changed it. */
    puzzle?: string;
    /** Nearest number: "metres". */
    unit?: string;
    /** Clue board: where the square is, counting from 0. */
    col?: number; row?: number;
    /** Clue board: whoever picks this one bets their own points. */
    wager?: boolean;
  };
}

export interface TieBreak { prompt: string; answer: string; unit: string | null }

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
  question_on_phones: boolean;
  tie_break: TieBreak | null;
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

export interface RoundKind {
  type: RoundType;
  mode: AnswerMode;
  label: string;
  about: string;
  /** Where it sits in "Add a round". */
  group: AnswerMode;
}

/** Everything "Add a round" offers. Free text appears three times, once per way of answering. */
export const ROUND_KINDS: RoundKind[] = [
  { type: 'multiple_choice', mode: 'phones', group: 'phones', label: 'Multiple choice', about: 'Tap A, B, C or D. The easiest way to warm people up.' },
  { type: 'open', mode: 'phones', group: 'phones', label: 'Type the answer', about: 'Free text. Near misses come to you to judge.' },
  { type: 'link', mode: 'phones', group: 'phones', label: 'Find the link', about: 'Four clues, one at a time. Guess early for more.' },
  { type: 'sequence', mode: 'phones', group: 'phones', label: 'What comes fourth?', about: 'Three in a sequence. Work out the next one.' },
  { type: 'nearest', mode: 'phones', group: 'phones', label: 'Nearest number', about: 'Closest guess wins.' },
  { type: 'clue_board', mode: 'buzz', group: 'buzz', label: 'Clue board', about: 'Pick a subject and a value. Wrong answers cost you.' },
  { type: 'open', mode: 'buzz', group: 'buzz', label: 'Buzzer', about: 'One question at a time. Works with pictures.' },
  { type: 'missing_vowels', mode: 'buzz', group: 'buzz', label: 'Missing vowels', about: 'Type the answers. We take the vowels out for you.' },
  { type: 'open', mode: 'aloud', group: 'aloud', label: 'Round the room', about: 'A question each. Miss it and it passes on. No phones needed.' },
];

/** The name people see for a round, unless an admin typed their own. */
export function roundLabel(type: RoundType, mode: AnswerMode): string {
  return (ROUND_KINDS.find((k) => k.type === type && k.mode === mode) ?? ROUND_KINDS.find((k) => k.type === type))!.label;
}

/** A nearest-number round only works when everyone types a number. */
export const modesFor = (type: RoundType): AnswerMode[] => (type === 'nearest' ? ['phones'] : ['phones', 'buzz', 'aloud']);

/** Everyone's disc, by TeamView.colour. They repeat after eight, so initials go with them. */
export const PIECE_COLOURS = ['#F47B20', '#FFFFFF', '#FFD166', '#C3A6FF', '#4ECDC4', '#FF8080', '#A8E6CF', '#9CC9FF'];

export const MAX_OPTIONS = 6;
export const MAX_QUESTIONS = 60;
export const MAX_ROUNDS = 20;
export const MAX_TEAM_NAME = 28;
export const MAX_CLUE = 80;
export const MAX_SUBJECT = 32;
export const BOARD_COLS = 5;
export const BOARD_ROWS = 5;
export const CLUES: Partial<Record<RoundType, number>> = { link: 4, sequence: 3 };

/** For ties, after the quiz's own tie-break question if it has one. */
export const TIE_BREAKS: TieBreak[] = [
  { prompt: 'How tall is the Burj Khalifa, in metres?', answer: '828', unit: 'metres' },
  { prompt: 'How long is the main span of the Golden Gate Bridge, in metres?', answer: '1280', unit: 'metres' },
  { prompt: 'How high is Mount Kilimanjaro, in metres?', answer: '5895', unit: 'metres' },
];

export function defaultConfig(type: RoundType, mode: AnswerMode): RoundConfig {
  const base: RoundConfig = {
    points_right: 10,
    points_wrong: mode === 'buzz' ? 5 : 0,
    seconds: type === 'multiple_choice' || type === 'link' || type === 'sequence' ? 20 : 30,
    speed_bonus: false,
  };
  if (type === 'link') return { ...base, points_wrong: 0, ladder: [50, 30, 20, 10] };
  if (type === 'sequence') return { ...base, points_wrong: 0, ladder: [50, 30, 20] };
  if (type === 'clue_board') return { ...base, points_wrong: 0, categories: Array(BOARD_COLS).fill(''), values: [10, 20, 30, 40, 50], lose_value: true };
  return base;
}

/** A number typed any way people type them: "1,00,000", "828 m", "-3.5". Null when there isn't one. */
export function readNumber(text: string): number | null {
  const match = text.replace(/(\d)[,\s](?=\d)/g, '$1').replace('−', '-').match(/-?\d+(?:\.\d+)?|-?\.\d+/);
  const n = match ? Number(match[0]) : NaN;
  return Number.isFinite(n) && Math.abs(n) < 1e15 ? n : null;
}

const VOWELS = /[AEIOU]/g;

/** Takes the vowels out and moves the gaps. The same answer always gives the same puzzle for one `shuffle`. */
export function vowelPuzzle(answer: string, shuffle = 0): string {
  const plain = answer.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const words = plain.split(/[^A-Z0-9]+/).filter(Boolean).map((w) => w.replace(VOWELS, '')).filter(Boolean);
  const letters = words.join('');
  if (letters.length < 4) return letters;
  let seed = shuffle * 7919 + 17;
  for (const c of plain) seed = (seed * 31 + c.charCodeAt(0)) | 0;
  const next = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const honest = words.join(' ');
  let best = '';
  for (let tries = 0; tries < 12; tries++) {
    const groups: string[] = [];
    for (let i = 0; i < letters.length;) {
      let size = 2 + Math.floor(next() * 3);
      // Never leave one letter on its own at the end.
      if (letters.length - i - size === 1) size += size < 4 ? 1 : -1;
      groups.push(letters.slice(i, i + size));
      i += size;
    }
    best = groups.join(' ');
    if (best !== honest && groups.length > 1) break;
  }
  return best;
}

/** The letters to show. One an admin shuffled is kept until the answer changes. */
export function puzzleOf(q: Pick<QuizQuestion, 'answer' | 'data'>): string {
  const fresh = vowelPuzzle(q.answer);
  const kept = q.data.puzzle?.trim() ?? '';
  return kept && kept.replaceAll(' ', '') === fresh.replaceAll(' ', '') ? kept : fresh;
}

/** A clue-board square nobody has written anything in. It plays as already used. */
export const isEmptySquare = (q: Pick<QuizQuestion, 'prompt' | 'answer' | 'image_url'>): boolean => !q.prompt.trim() && !q.answer.trim() && !q.image_url;

/** What still needs doing before this question can be played, or null. */
export function questionProblem(type: RoundType, q: Pick<QuizQuestion, 'prompt' | 'answer' | 'image_url' | 'data'>): string | null {
  switch (type) {
    case 'clue_board':
      if (isEmptySquare(q)) return null;
      if (!q.prompt.trim() && !q.image_url) return 'Write the clue';
      return q.answer.trim() ? null : 'Add the answer';
    case 'link':
    case 'sequence': {
      const clues = (q.data.clues ?? []).map((c) => c.trim());
      const missing = CLUES[type]! - clues.filter(Boolean).length;
      if (missing > 0) return missing === CLUES[type] ? 'Write the clues' : `Add ${missing} more ${missing === 1 ? 'clue' : 'clues'}`;
      if (!q.answer.trim()) return type === 'link' ? 'Add the link' : 'Add what comes fourth';
      return null;
    }
    case 'missing_vowels':
      if (!q.answer.trim()) return 'Type the answer';
      return vowelPuzzle(q.answer).replaceAll(' ', '').length < 3 ? 'Too few letters are left without the vowels' : null;
    case 'nearest':
      if (!q.prompt.trim() && !q.image_url) return 'Write the question';
      return readNumber(q.answer) === null ? 'Add the number' : null;
  }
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

/** Questions that will really be played. */
export const readyQuestions = <Q extends QuizQuestion>(round: { type: RoundType; questions: Q[] }): Q[] =>
  round.questions.filter((q) => questionProblem(round.type, q) === null && !(round.type === 'clue_board' && isEmptySquare(q)));

/** What is wrong with the round as a whole, or null. */
export function roundProblem(round: Pick<QuizRound, 'type' | 'config' | 'questions'>): string | null {
  if (round.type !== 'clue_board') return round.questions.length ? null : 'No questions yet';
  const filled = round.questions.filter((q) => !isEmptySquare(q));
  if (!filled.length) return 'No clues yet';
  const unnamed = new Set(filled.map((q) => q.data.col ?? 0).filter((col) => !round.config.categories?.[col]?.trim()));
  return unnamed.size ? `Name ${unnamed.size === 1 ? 'subject' : 'subjects'} ${[...unnamed].sort().map((c) => c + 1).join(', ')}` : null;
}

/** What a right answer can earn on one question, at best. */
export function topPoints(round: Pick<QuizRound, 'type' | 'config'>, q: Pick<QuizQuestion, 'data'>): number {
  if (round.type === 'clue_board') return round.config.values?.[q.data.row ?? 0] ?? round.config.points_right;
  return round.config.ladder?.[0] ?? round.config.points_right;
}

/** Rough minutes for a round, for the run sheet. */
export function roundMinutes(mode: AnswerMode, config: RoundConfig, questions: number): number {
  const answering = config.ladder ? config.seconds * config.ladder.length * 0.75 : config.seconds;
  const perQuestion = mode === 'phones' ? answering + 45 : mode === 'buzz' ? 50 : 60;
  return Math.max(1, Math.round((perQuestion * questions + 60) / 60));
}

// ---------------------------------------------------------------------------
// The live room
// ---------------------------------------------------------------------------

/** board: choosing the next square of a clue board. */
export type Phase = 'lobby' | 'round_intro' | 'board' | 'question' | 'scores' | 'finished';
/**
 * wager: a team is saying how much it bets. reading: the host is reading it out. open: answers or buzzers are live, or
 * someone's turn. buzzed: somebody is answering. checking: closed, not shown yet.
 */
export type Stage = 'wager' | 'reading' | 'open' | 'buzzed' | 'checking' | 'revealed';

export interface TeamView {
  id: string;
  name: string;
  /** Index into the eight piece colours. */
  colour: number;
  /** Index into the eight playing pieces. Null for someone playing on their own. */
  piece: number | null;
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
  /** Null for a clue that hasn't been shown. The host gets them all. */
  clues: Array<string | null> | null;
  /** How many clues are up. */
  shown: number;
  /** What each clue is worth. */
  ladder: number[] | null;
  /** Missing vowels. */
  letters: string | null;
  unit: string | null;
  /** Clue board: "Bengaluru for 30". */
  square: string | null;
}

/** A clue board, by column. Null squares are used or were never written. */
export interface BoardView {
  columns: Array<{ name: string; squares: Array<{ id: string; value: number } | null> }>;
  picker: string | null;
  left: number;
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
  /** Who pressed, when it's a team. */
  by: string | null;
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
  /** Nearest number: the answer as a number, so guesses can go on a line. */
  number: number | null;
}

interface BaseView {
  phase: Phase;
  stage: Stage | null;
  quiz: { name: string; theme: string | null; look: QuizLook };
  practice: boolean;
  /** Somebody has joined somebody else, so there's at least one team. */
  teams_on: boolean;
  /** Playing the tie-break, with only these teams. */
  tie: string[] | null;
  /** Their names, since phones aren't sent everyone's. */
  names: Record<string, string>;
  round: { number: number; total: number; label: string; type: RoundType; mode: AnswerMode; questions: number; points_right: number; points_wrong: number } | null;
  question: QuestionView | null;
  /** What this question is worth at this moment. */
  worth: { right: number; wrong: number } | null;
  /** A secret wager, once it's been placed. */
  wager: number | null;
  board: BoardView | null;
  timer: TimerView | null;
}

export interface ScreenView extends BaseView {
  role: 'screen';
  code: string;
  /** Best first. */
  teams: TeamView[];
  /** Who is on each team, for the lobby and the winners. People on their own aren't in it. */
  members: Record<string, string[]>;
  people: number;
  /** Teams whose answer is locked in. */
  locked: string[];
  buzz: BuzzView | null;
  turn: { team: string; next: string[] } | null;
  /** The team deciding how much to bet. */
  wagering: string | null;
  reveal: RevealView | null;
}

export interface PlayerView extends BaseView {
  role: 'player';
  code: string;
  /** `members` is everyone else on the team, so it's empty for someone on their own. */
  me: { player: string; name: string; team: TeamView; members: string[]; tied_with: number; teams: number };
  /** They may still join somebody. */
  can_join: boolean;
  /** Everyone they could join, only while they're looking at the list. */
  others: Array<{ id: string; name: string; colour: number; piece: number | null; members: string[] }> | null;
  /** What this team has picked or typed so far. `by` is the teammate who did it, or null if it was you. */
  answer: { text: string; option: number | null; locked: boolean; by: string | null; worth: number | null } | null;
  /** `by` is the teammate who pressed, or null if it was you. */
  buzz: { state: 'asleep' | 'live' | 'first' | 'line' | 'other' | 'out'; first: string | null; by: string | null; place: number; gap_ms: number } | null;
  turn: { you: boolean; name: string; away: number } | null;
  /** Null while there's nothing to pick. */
  picking: { you: boolean; name: string } | null;
  reveal: { answer: string; option: number | null; right: boolean | null; points: number; nearest: string | null } | null;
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
  teams: Array<TeamView & { online: boolean; bot: boolean; members: Array<{ id: string; name: string; online: boolean }> }>;
  people: number;
  locked: string[];
  groups: MarkGroup[];
  buzz: BuzzView | null;
  turn: { team: string; next: string[] } | null;
  reveal: RevealView | null;
  undo: string | null;
  latecomers: boolean;
  run_sheet: Array<{ label: string; type: RoundType; mode: AnswerMode; questions: number }>;
  /** Null until the quiz is finished. False if the scores couldn't be saved yet. */
  saved: boolean | null;
  /** Level at the top after the last round, so a tie-break is worth offering. */
  can_break_tie: boolean;
  /** The team deciding how much to bet, and the most they may. */
  wagering: string | null;
  max_wager: number | null;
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
  | { type: 'remove_player'; player: string }
  /** To another side, or null for one of their own. */
  | { type: 'move'; player: string; team: string | null }
  | { type: 'rename'; team: string; name: string }
  /** Clue board: open a square. */
  | { type: 'pick'; step: number; question: string }
  /** Clue board: whose turn it is to choose. */
  | { type: 'picker'; team: string }
  | { type: 'wager'; step: number; points: number }
  | { type: 'end_round'; step: number }
  | { type: 'tie_break'; step: number }
  | { type: 'undo' }
  | { type: 'end' };

export type ClientMessage =
  | { type: 'join'; token: string; name: string }
  /** Start or stop looking at who there is to join. */
  | { type: 'browse'; on: boolean }
  /** Join someone, or their team. */
  | { type: 'team'; team: string }
  | { type: 'leave_team' }
  | { type: 'name_team'; name: string }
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
