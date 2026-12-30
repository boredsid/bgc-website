import { initials, PIECE_COLOURS, scoreText, type TeamView } from '../../lib/quiz-protocol';

/** A player's disc: two letters on their colour. The letters matter, since colours repeat. */
export function Disc({ team, size = 38 }: { team: Pick<TeamView, 'name' | 'colour'>; size?: number }) {
  return (
    <span className="disc" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.4), background: PIECE_COLOURS[team.colour % PIECE_COLOURS.length] }}>
      {initials(team.name)}
    </span>
  );
}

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
