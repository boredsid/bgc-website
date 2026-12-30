// The marker that stands for a team or a player, on phones, the big screen and
// host controls: a playing piece for a team, two letters on a disc for a person.
// Pieces differ in shape as well as colour, so nobody has to tell colours apart.
//
// Copied to admin/src/lib/quizPieces.tsx. Edit src/lib/quiz-pieces.tsx, then run
// `npm run quiz:sync` in worker/. A test compares them.
import type { ReactNode } from 'react';
import { initials, PIECE_COLOURS } from './quiz-protocol';

const dots = [[8, 8], [16, 8], [12, 12], [8, 16], [16, 16]];
/** By TeamView.piece. Drawn on a 24×24 square. */
const PIECES: Array<{ name: string; shape: ReactNode }> = [
  { name: 'meeple', shape: <path d="M12 2.4a3.6 3.6 0 0 1 3.5 4.7c2.6.7 6.1 2 6.1 4.2 0 1.2-1.5 1.6-4.5 1.6.7 1.9 2.4 4.4 3.4 6.4.5 1-.1 1.9-1.2 1.9h-3.9c-.7 0-1.1-.3-1.4-.9L12 16.8l-2 3.5c-.3.6-.7.9-1.4.9H4.7c-1.1 0-1.7-.9-1.2-1.9 1-2 2.7-4.5 3.4-6.4-3 0-4.5-.4-4.5-1.6 0-2.2 3.5-3.5 6.1-4.2A3.6 3.6 0 0 1 12 2.4z" /> },
  { name: 'die', shape: <><rect x="3" y="3" width="18" height="18" rx="4" /><g fill="#1A1A1A" stroke="none">{dots.map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.7" />)}</g></> },
  { name: 'hexagon', shape: <path d="M12 2l8.7 5v10L12 22l-8.7-5V7z" /> },
  { name: 'house', shape: <path d="M2.6 11L12 2.8 21.4 11H19v10H5V11z" /> },
  { name: 'counter', shape: <><path d="M2.5 9v6.5c0 2.6 4.2 4.7 9.5 4.7s9.5-2.1 9.5-4.7V9" /><ellipse cx="12" cy="8.7" rx="9.5" ry="4.9" /></> },
  { name: 'pawn', shape: <path d="M12 2.3a4.5 4.5 0 0 1 2.9 7.9c.3 3.2 1.5 5.6 3.7 7.4.8.7.9 1.5.9 3.6h-15c0-2.1.1-2.9.9-3.6 2.2-1.8 3.4-4.2 3.7-7.4A4.5 4.5 0 0 1 12 2.3z" /> },
  { name: 'tree', shape: <path d="M12 1.8l6 7.7h-2.8l5 7.5h-6v4.5H9.8V17h-6l5-7.5H6z" /> },
  { name: 'cube', shape: <><path d="M12 2.2l8.5 4.6v10.2L12 21.8l-8.5-4.8V6.8z" /><path d="M3.5 6.8L12 11.5l8.5-4.7M12 11.5v10.3" fill="none" /></> },
];

export interface Marked { name: string; colour: number; piece?: number | null }

export function Disc({ team, size = 38 }: { team: Marked | undefined; size?: number }) {
  const colour = team ? PIECE_COLOURS[team.colour % PIECE_COLOURS.length] : '#FFFFFF';
  if (team && typeof team.piece === 'number') {
    return (
      <svg className="pc" width={size} height={size} viewBox="0 0 24 24" fill={colour} stroke="#1A1A1A" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true" style={{ flex: 'none', display: 'block' }}>
        {PIECES[team.piece % PIECES.length].shape}
      </svg>
    );
  }
  return (
    <span aria-hidden="true" style={{
      width: size, height: size, flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', boxSizing: 'border-box',
      border: `${size < 34 ? 2 : 2.5}px solid #1A1A1A`, background: colour, color: '#1A1A1A', font: `700 ${Math.round(size * 0.4)}px/1 'Space Grotesk', system-ui, sans-serif`,
    }}>
      {team ? initials(team.name) : '?'}
    </span>
  );
}

/** What kind of piece it is, for people who can't see it. */
export const pieceName = (piece: number | null | undefined): string => (typeof piece === 'number' ? PIECES[piece % PIECES.length].name : '');
