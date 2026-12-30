import { CLUES, topPoints, type QuizContent, type QuizLook, type QuizQuestion, type QuizRound, type RoundType } from './quizProtocol';

export interface QuizEvent {
  id: string;
  name: string;
  date: string;
  ends_at: string | null;
  is_online: boolean;
  venue_name: string | null;
}

export interface QuizListItem {
  id: string;
  name: string;
  theme: string | null;
  look: QuizLook;
  event_id: string | null;
  event: QuizEvent | null;
  updated_at: string;
  rounds: number;
  questions: number;
  minutes: number;
  unfinished: number;
  needs_round: { id: string; number: number; label: string; questions: number; unfinished: number; problem: string | null } | null;
  ready: boolean;
  live_code: string | null;
  last_played: string | null;
}

export type QuizRoundRow = QuizRound & { position: number; version: number };

export interface QuizFull extends Omit<QuizContent, 'rounds'> {
  event_id: string | null;
  event: QuizEvent | null;
  rounds: QuizRoundRow[];
  live_code: string | null;
  last_played: string | null;
}

export interface ResultRow { position: number; place: number; name: string; total: number; round_points: number[]; piece: number | null; colour: number; members: number; public_name: string | null }
/** `round` counts from 0 and `number` from 1. */
export interface QuestionStat { round: number; number: number; right: number; of: number; mode: 'phones' | 'buzz' | 'aloud' }
export interface QuizResults {
  session: { id: string; rounds: string[]; player_count: number; started_at: string; is_public: boolean; stats: QuestionStat[] } | null;
  sessions: Array<{ id: string; started_at: string; player_count: number }>;
  results: ResultRow[];
}

/** "Round 1, questions 1 and 2" for what nobody got, and what was too easy. */
export function forNextTime(stats: QuestionStat[]): { nobody: string[]; everybody: string[] } {
  const lines = (wanted: (s: QuestionStat) => boolean) => {
    const byRound = new Map<number, number[]>();
    for (const s of stats.filter(wanted)) byRound.set(s.round, [...(byRound.get(s.round) ?? []), s.number]);
    return [...byRound].map(([round, numbers]) => {
      const list = numbers.length < 2 ? String(numbers[0]) : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
      return `Round ${round + 1}, question${numbers.length > 1 ? 's' : ''} ${list}`;
    });
  };
  // Only one side can win a buzzer, so "everybody" only means something on phones.
  return { nobody: lines((s) => s.of > 0 && s.right === 0), everybody: lines((s) => s.mode === 'phones' && s.of > 1 && s.right === s.of) };
}

export function resultsCsv(rounds: string[], results: ResultRow[]): string {
  // A name starting with = or + would run as a formula in a spreadsheet.
  const cell = (v: string | number) => { const s = typeof v === 'string' && /^[=+\-@\t]/.test(v) ? `'${v}` : String(v); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  const rows = [['Place', 'Name', 'People', ...rounds, 'Total'], ...results.map((r) => [r.place, r.name, r.members, ...rounds.map((_, i) => r.round_points[i] ?? 0), r.total])];
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function quizStatus(q: QuizListItem): { label: string; tone: 'teal' | 'neutral' | 'needs' } {
  if (q.live_code) return { label: 'Live now', tone: 'needs' };
  if (q.last_played) return { label: 'Played', tone: 'neutral' };
  return q.ready ? { label: 'Ready to run', tone: 'teal' } : { label: 'Draft', tone: 'neutral' };
}

/** "Round 4 has 3 unfinished questions", or null when it's ready. */
export function whatsLeft(q: QuizListItem): string | null {
  if (!q.rounds) return 'No rounds yet';
  const r = q.needs_round;
  if (!r) return null;
  if (!r.questions) return `Round ${r.number} has no questions yet`;
  if (!r.unfinished) return `Round ${r.number} has a subject with no name`;
  return `Round ${r.number} has ${r.unfinished} unfinished ${r.unfinished === 1 ? 'question' : 'questions'}`;
}

export function blankQuestion(type: RoundType): QuizQuestion {
  return {
    id: crypto.randomUUID(), prompt: '', answer: '', accept: [], image_url: null, note: null,
    data: type === 'multiple_choice' ? { options: ['', '', '', ''], correct: null } : CLUES[type] ? { clues: Array(CLUES[type]).fill('') } : type === 'wall' ? { groups: [0, 1, 2, 3].map(() => ({ link: '', accept: [], words: ['', '', '', ''] })), shuffle: 0 } : {},
  };
}

/** What to call a question in a list. */
export function questionName(q: QuizQuestion, type: RoundType): string {
  const first = type === 'wall' ? q.data.groups?.map((g) => g.link.trim() || g.words.find((w) => w.trim())).find(Boolean) : type === 'missing_vowels' ? q.answer : CLUES[type] ? q.answer || q.data.clues?.find((c) => c.trim()) : q.prompt;
  return first?.trim() || (q.image_url ? 'Picture' : 'New question');
}

/** What each side could win in a round. When only one can score on a question, those points are shared out. */
export function pointsPerPlayer(round: Pick<QuizRound, 'type' | 'answer_mode' | 'config' | 'questions'>, players: number): number {
  const all = round.questions.reduce((n, q) => n + topPoints(round, q), 0);
  return everyoneScores(round) ? all : Math.round(all / Math.max(1, players));
}
export const everyoneScores = (round: Pick<QuizRound, 'type' | 'answer_mode'>): boolean => round.answer_mode === 'phones' && round.type !== 'nearest';

/** The one round worth far more than all the others, or -1. */
export function lopsidedRound(perPlayer: number[]): number {
  if (perPlayer.length < 2) return -1;
  const top = Math.max(...perPlayer);
  const rest = perPlayer.reduce((a, b) => a + b, 0) - top;
  return top > rest * 1.5 && top > 0 && rest > 0 ? perPlayer.indexOf(top) : -1;
}

const SEPARATORS = /\t+|\s+\|\s+|\s*=>\s*|\s+[-–—]\s+/;
const NUMBERED = /^\s*(?:q\s*)?\d{1,3}\s*[.):]\s+/i;
const ANSWER_LINE = /^\s*(?:a|ans|answer)\s*[:.)-]\s*/i;

/**
 * Questions typed in a doc or sheet, one per line with the answer after a dash,
 * a bar or in the next column. Also takes the answer on its own line ("A: Yen"),
 * and "/" between other answers to accept.
 */
export function parsePasted(text: string, type: RoundType): QuizQuestion[] {
  const out: QuizQuestion[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const last = out[out.length - 1];
    if ((type === 'open' || type === 'nearest' || type === 'pounce') && ANSWER_LINE.test(raw) && last && !last.answer) {
      setAnswer(last, raw.replace(ANSWER_LINE, ''));
      continue;
    }
    if (type === 'wall') { addGroup(out, raw.replace(NUMBERED, '').trim()); continue; }
    const line = raw.replace(NUMBERED, '').replace(/^\s*q\s*[:.)]\s*/i, '').trim();
    const q = blankQuestion(type);
    if (type === 'multiple_choice') {
      const [prompt, ...options] = line.split(/\t+|\s*\|\s*/).map((s) => s.trim());
      q.prompt = prompt;
      const starred = options.findIndex((o) => /^\*|\*$/.test(o));
      q.data = { options: options.filter(Boolean).slice(0, 6).map((o) => o.replace(/^\*\s*|\s*\*$/g, '')), correct: starred === -1 ? null : starred };
      if (!q.data.options!.length) q.data.options = ['', ''];
    } else if (type === 'missing_vowels') {
      // Just the answers, or "Board games: Ticket to Ride" with what kind of thing it is.
      const [, kind, answer] = /^([^:|\t]{2,40})\s*[:|\t]\s*(\S.*)$/.exec(line) ?? [];
      q.prompt = kind?.trim() ?? '';
      q.answer = (answer ?? line).trim().slice(0, 200);
    } else if (CLUES[type]) {
      const parts = line.split(/\t+|\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
      const count = CLUES[type]!;
      q.data = { clues: Array.from({ length: count }, (_, i) => (parts[i] ?? '').slice(0, 80)) };
      setAnswer(q, parts.slice(count).join(' '));
    } else {
      const mark = line.lastIndexOf('?');
      const afterMark = mark > 0 ? line.slice(mark + 1).replace(/^\s*(?:[-–—|:]|=>)?\s*/, '').trim() : '';
      if (afterMark) {
        q.prompt = line.slice(0, mark + 1).trim();
        setAnswer(q, afterMark.split('\t')[0]);
      } else {
        const parts = line.split(SEPARATORS).filter(Boolean);
        if (parts.length > 1 && mark === -1) {
          // "The Eternal City - Rome": the answer is whatever comes last.
          const tabbed = line.includes('\t');
          q.prompt = tabbed ? parts[0].trim() : line.slice(0, line.lastIndexOf(parts[parts.length - 1])).replace(/\s*(?:\||=>|[-–—])\s*$/, '').trim();
          setAnswer(q, tabbed ? parts[1] : parts[parts.length - 1]);
        } else q.prompt = line;
      }
    }
    q.prompt = q.prompt.slice(0, 500);
    out.push(q);
  }
  return out;
}

/** "Catan resources: Brick, Ore, Wool, Grain". Every four lines make a wall. */
function addGroup(walls: QuizQuestion[], line: string): void {
  const at = line.search(/[:\t|]/);
  const link = at === -1 ? '' : line.slice(0, at).trim();
  const words = line.slice(at + 1).split(/[,\t|;]/).map((w) => w.trim()).filter(Boolean).slice(0, 4);
  let wall = walls[walls.length - 1];
  const used = wall?.data.groups!.filter((g) => g.link || g.words.some(Boolean)).length ?? 4;
  if (used === 4) { wall = blankQuestion('wall'); walls.push(wall); }
  wall.data.groups![used % 4] = { link: link.slice(0, 120), accept: [], words: [0, 1, 2, 3].map((i) => (words[i] ?? '').slice(0, 24)) };
}

/** Whether "Paste a list" makes sense. A clue board is filled in square by square. */
export const canPaste = (type: RoundType): boolean => type !== 'clue_board';

function setAnswer(q: QuizQuestion, text: string): void {
  const [answer, ...others] = text.split(/\s+\/\s+|\s*;\s*/).map((s) => s.trim().slice(0, 200)).filter(Boolean);
  q.answer = answer ?? '';
  q.accept = others;
}

/** Shrinks a photo to what a projector needs, so it loads quickly on café wi-fi. */
export async function preparePicture(file: File): Promise<{ content_type: string; data_base64: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const pen = canvas.getContext('2d')!;
  pen.fillStyle = '#FFFFFF';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.86);
  return { content_type: 'image/jpeg', data_base64: url.slice(url.indexOf(',') + 1) };
}
