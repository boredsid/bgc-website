import type { ReactNode } from 'react';
import { scoreText, type AnswerMode, type RoundType } from '../../lib/quiz-protocol';

export { Disc } from '../../lib/quiz-pieces';

export function Mic({ size = 76 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#1A1A1A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

export const list = (names: string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export const points = (n: number): string => `${scoreText(n)} ${Math.abs(n) === 1 ? 'point' : 'points'}`;

const WHAT: Partial<Record<RoundType, string>> = {
  clue_board: 'Pick a subject and a value off the board.',
  link: 'Four clues, one at a time. Name what links them.',
  sequence: 'Three clues, one at a time. Work out what comes fourth.',
  missing_vowels: 'The vowels are gone and the gaps have moved.',
  nearest: 'Every answer is a number, and the closest one wins.',
  wall: 'Sixteen tiles, four groups of four. Find the groups on your phone, then name what links each one.',
  pounce: 'Sure of it? Pounce with a secret answer on your phone. Otherwise it goes round out loud, and passes on if you miss.',
};

/** One for each group of a wall. */
export const GROUP_COLOURS = ['#FFD166', '#A8E6CF', '#C3A6FF', '#9CC9FF'];

export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const HOW: Record<AnswerMode, string> = {
  phones: 'Everyone answers on their phone, at the same time.',
  buzz: 'Your phone is a buzzer. First one in says the answer out loud.',
  aloud: 'One at a time, out loud. Miss it and it passes on.',
};

/** What to tell people as a round starts. */
export function howItWorks(type: RoundType, mode: AnswerMode): string {
  if (type === 'wall' || type === 'pounce') return WHAT[type]!;
  const how = mode === 'phones' && (type === 'link' || type === 'sequence') ? 'One guess each, worth less with every clue.' : HOW[mode];
  return [WHAT[type], how].filter(Boolean).join(' ');
}

/** "3 teams", "3 people", or "3 of you" when it's some of each. */
export function count(sides: Array<{ piece: number | null } | undefined>): string {
  const n = sides.length;
  const teams = sides.filter((s) => s && s.piece !== null).length;
  if (teams === n) return `${n} ${n === 1 ? 'team' : 'teams'}`;
  return teams ? `${n} of you` : `${n} ${n === 1 ? 'person' : 'people'}`;
}

/** A phone screen with one thing to say. */
export function Middle({ title, eyebrow, picture, children }: { title: string; eyebrow?: string; picture?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ph-mid" role="status">
      {picture}
      <div className="col" style={{ gap: 8 }}>
        {eyebrow && <p className="muted" style={{ fontWeight: 600 }}>{eyebrow}</p>}
        <p className="ph-h1">{title}</p>
      </div>
      {children && <p className="muted" style={{ maxWidth: 340 }}>{children}</p>}
    </div>
  );
}
