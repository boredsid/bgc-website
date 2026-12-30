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
};
const HOW: Record<AnswerMode, string> = {
  phones: 'Everyone answers on their phone, at the same time.',
  buzz: 'Your phone is a buzzer. First one in says the answer out loud.',
  aloud: 'One at a time, out loud. Miss it and it passes on.',
};

/** What to tell people as a round starts. */
export function howItWorks(type: RoundType, mode: AnswerMode): string {
  const how = mode === 'phones' && (type === 'link' || type === 'sequence') ? 'One guess each, worth less with every clue.' : HOW[mode];
  return [WHAT[type], how].filter(Boolean).join(' ');
}

/** "teams" or "people", whichever is playing. */
export const sides = (teamsOn: boolean, n: number): string => (teamsOn ? (n === 1 ? 'team' : 'teams') : n === 1 ? 'person' : 'people');
