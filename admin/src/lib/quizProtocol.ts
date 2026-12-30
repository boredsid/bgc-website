// What the quiz room, phones, big screen, host controls and Admin all agree on.
//
// Copied as is to src/lib/quiz-protocol.ts and admin/src/lib/quizProtocol.ts.
// Edit this one, then run `npm run quiz:sync` in worker/. A test compares them.

export type RoundType = 'multiple_choice' | 'open' | 'clue_board' | 'link' | 'sequence' | 'missing_vowels' | 'nearest' | 'wall' | 'pounce';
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
  /** Connecting wall: for naming what links a group, and for getting everything. */
  points_link?: number;
  points_all?: number;
  /** What a hidden picture starts at, before it drops to points_right. */
  uncover_from?: number;
}

export interface WallGroup { link: string; accept: string[]; words: string[] }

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
    /** Connecting wall: four groups of four words, and how they're shuffled. */
    groups?: WallGroup[]; shuffle?: number;
    /** The picture starts covered and shows bit by bit. Buzzer rounds only. */
    uncover?: boolean;
    /** Played on the big screen when the host says so. */
    sound_url?: string;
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
  cover_url: string | null;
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
  { type: 'wall', mode: 'phones', group: 'phones', label: 'Connecting wall', about: 'Sort 16 tiles into four groups, against the clock.' },
  { type: 'clue_board', mode: 'buzz', group: 'buzz', label: 'Clue board', about: 'Pick a subject and a value. Wrong answers cost you.' },
  { type: 'open', mode: 'buzz', group: 'buzz', label: 'Buzzer', about: 'One question at a time. Works with pictures.' },
  { type: 'missing_vowels', mode: 'buzz', group: 'buzz', label: 'Missing vowels', about: 'Type the answers. We take the vowels out for you.' },
  { type: 'open', mode: 'aloud', group: 'aloud', label: 'Round the room', about: 'A question each. Miss it and it passes on. No phones needed.' },
  { type: 'pounce', mode: 'aloud', group: 'aloud', label: 'Pounce and bounce', about: 'Risk a secret answer on your phone, or wait for it to reach you.' },
];

/** The name people see for a round, unless an admin typed their own. */
export function roundLabel(type: RoundType, mode: AnswerMode): string {
  return (ROUND_KINDS.find((k) => k.type === type && k.mode === mode) ?? ROUND_KINDS.find((k) => k.type === type))!.label;
}

/** Some rounds only work one way: everyone types a number, sorts a wall, or takes their turn. */
export const modesFor = (type: RoundType): AnswerMode[] =>
  (type === 'nearest' || type === 'wall' ? ['phones'] : type === 'pounce' ? ['aloud'] : ['phones', 'buzz', 'aloud']);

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
/** Wrong guesses allowed once two groups are left. */
export const WALL_TRIES = 3;
/** To name what links each group, after the wall closes. */
export const LINK_SECONDS = 45;
export const MAX_TILE = 24;
export const UNCOVER_COLS = 6;
export const UNCOVER_ROWS = 4;
export const UNCOVER_TILES = UNCOVER_COLS * UNCOVER_ROWS;
export const UNCOVER_EVERY_MS = 3000;
export const UNCOVER_FROM = 50;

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
  if (type === 'wall') return { ...base, points_wrong: 0, seconds: 150, points_link: 10, points_all: 20 };
  if (type === 'pounce') return { ...base, points_wrong: 5, seconds: 20 };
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

const seeded = (text: string, start: number) => {
  let seed = start;
  for (const c of text) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) | 0;
  return () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
};
function shuffled<T>(items: T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) { const k = Math.floor(next() * (i + 1)); [out[i], out[k]] = [out[k], out[i]]; }
  return out;
}

/** The wall as people see it: the same for everyone, and never with a finished group in a row. */
export function wallTiles(q: Pick<QuizQuestion, 'data'>): Array<{ word: string; group: number }> {
  const tiles = (q.data.groups ?? []).flatMap((g, group) => g.words.map((word) => ({ word: word.trim(), group })));
  const next = seeded(tiles.map((t) => t.word).join('|'), (q.data.shuffle ?? 0) * 7919 + 17);
  let out = tiles;
  for (let tries = 0; tries < 20; tries++) {
    out = shuffled(tiles, next);
    if (![0, 4, 8, 12].some((i) => new Set(out.slice(i, i + 4).map((t) => t.group)).size === 1)) break;
  }
  return out;
}

/** The order a hidden picture's tiles come off. */
export const uncoverOrder = (id: string): number[] => shuffled(Array.from({ length: UNCOVER_TILES }, (_, i) => i), seeded(id, 7));
/** Tiles off after this long. The first goes at once, so there's always something to look at. */
export const tilesOff = (ms: number): number => Math.min(UNCOVER_TILES, 1 + Math.floor(Math.max(0, ms) / UNCOVER_EVERY_MS));
/** Drops evenly, in fives, from `from` to `to`. */
export const uncoverWorth = (off: number, from: number, to: number): number =>
  Math.max(to, Math.round((from - ((from - to) * (off - 1)) / (UNCOVER_TILES - 1)) / 5) * 5);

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
    case 'wall': {
      const groups = q.data.groups ?? [];
      const words = groups.flatMap((g) => g.words.map((w) => w.trim().toLowerCase()));
      const missing = 16 - words.filter(Boolean).length;
      if (missing > 0) return missing === 16 ? 'Fill in the tiles' : `Fill in ${missing} more ${missing === 1 ? 'tile' : 'tiles'}`;
      const twice = words.find((w, i) => words.indexOf(w) !== i);
      if (twice) return `“${groups.flatMap((g) => g.words).find((w) => w.trim().toLowerCase() === twice)!.trim()}” is on two tiles`;
      return groups.some((g) => !g.link.trim()) ? 'Say what links each group' : null;
    }
  }
  if (!q.prompt.trim() && !q.image_url) return 'Write the question';
  if (type === 'open' || type === 'pounce') return q.answer.trim() ? null : 'Add the answer';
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
export function topPoints(round: Pick<QuizRound, 'type' | 'config'> & { answer_mode?: AnswerMode }, q: Pick<QuizQuestion, 'data'>): number {
  const { config } = round;
  if (round.type === 'clue_board') return config.values?.[q.data.row ?? 0] ?? config.points_right;
  if (round.type === 'wall') return 4 * (config.points_right + (config.points_link ?? 0)) + (config.points_all ?? 0);
  if (q.data.uncover && round.answer_mode === 'buzz') return config.uncover_from ?? UNCOVER_FROM;
  return round.config.ladder?.[0] ?? round.config.points_right;
}

/** Rough minutes for a round, for the run sheet. */
export function roundMinutes(mode: AnswerMode, config: RoundConfig, questions: number, type?: RoundType): number {
  if (type === 'wall') return Math.max(1, Math.round((questions * (config.seconds + LINK_SECONDS + 75) + 60) / 60));
  if (type === 'pounce') return Math.max(1, Math.round((questions * (config.seconds + 60) + 60) / 60));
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
/**
 * Rounds with two halves. wall: sorting the tiles, then links: naming each group.
 * pounce: secret answers on phones, then bounce: out loud, side by side.
 */
export type Part = 'wall' | 'links' | 'pounce' | 'bounce';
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
  /** Connecting wall: the sixteen words, in place. */
  tiles: string[] | null;
  /** The same words in their groups, once the wall has closed. */
  sorted: string[][] | null;
  /** A hidden picture. `since` is when tiles last started coming off, or null while they've stopped. */
  uncover: { id: string; shown_ms: number; since: number | null; from: number; to: number } | null;
  /** There's a sound to play. */
  sound: boolean;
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

/** One group of a wall, once it's over. */
export interface GroupView { link: string; words: string[]; found: string[]; named: string[] }

export interface RevealView {
  answer: string;
  option: number | null;
  note: string | null;
  picks: PickView[];
  /** Teams who got points, and how many. */
  scored: Array<{ team: string; points: number }>;
  /** Nearest number: the answer as a number, so guesses can go on a line. */
  number: number | null;
  groups: GroupView[] | null;
}

interface BaseView {
  phase: Phase;
  stage: Stage | null;
  part: Part | null;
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
  /** Shown behind the scenes: the lobby, and as each round starts. */
  cover_url: string | null;
  /** Pounce and bounce: who has pounced so far, first in first. */
  pounced: string[];
  /** Connecting wall: groups each side has found, most first. */
  walls: Array<{ team: string; found: number; done: boolean }> | null;
  /** `id` goes up each time it's to be played. */
  sound: { url: string; id: number; playing: boolean } | null;
  reveal: RevealView | null;
}

/** One side's own copy of the wall. */
export interface PlayerWall {
  /** Tiles still to sort, by place on the wall. */
  tiles: Array<{ i: number; word: string }>;
  picked: number[];
  /** In the order they were found. `group` picks the colour. */
  found: Array<{ group: number; words: string[] }>;
  /** Null until wrong guesses count. */
  tries: number | null;
  misses: number;
  /** What a teammate just tapped. */
  last: { by: string; word: string; on: boolean } | null;
  /** They can name the links now: they've found all four, or the wall has closed. */
  linking: boolean;
  /** By group, as typed so far. */
  links: string[];
  sent: boolean;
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
  wall: PlayerWall | null;
  /** Pounce and bounce, while pounces are open. `away` is how many are before you in the bounce. */
  pounce: { can: boolean; first: string; away: number } | null;
  /** Null while there's nothing to pick. */
  picking: { you: boolean; name: string } | null;
  reveal: { answer: string; option: number | null; right: boolean | null; points: number; nearest: string | null; groups: Array<{ link: string; words: string[]; found: boolean; said: string; right: boolean }> | null } | null;
}

export interface MarkGroup {
  key: string;
  text: string;
  teams: string[];
  /** Null means the host has to decide. */
  right: boolean | null;
  /** Marked by the room rather than by the host. */
  auto: boolean;
  /** Connecting wall: the group it's meant to name. */
  about: string | null;
}

export interface HostView extends BaseView {
  role: 'host';
  code: string;
  /** The one thing to press next. `blocked` says why it can't be pressed yet. */
  primary: { label: string; blocked: string | null } | null;
  /** Goes up with every change. Sent back with each press, so a double press is ignored. */
  step: number;
  /** `groups` is a wall's solution. */
  answer: { text: string; accept: string[]; note: string | null; groups: Array<{ link: string; words: string[] }> | null } | null;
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
  pounced: string[];
  walls: ScreenView['walls'];
  /** Null when this question has no sound. */
  sound: { playing: boolean } | null;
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
  /** Play this question's sound on the big screen, or stop it. */
  | { type: 'sound'; play: boolean }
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
  /** `slot` is which group of a wall the text is for. */
  | { type: 'draft'; question: string; text?: string; option?: number; slot?: number }
  | { type: 'lock'; question: string; text?: string; option?: number }
  /** Taps a tile of the wall on or off. */
  | { type: 'tap'; question: string; tile: number }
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
