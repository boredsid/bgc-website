// The big screen's pictures for particular rounds. Screen.tsx puts them together.
import type { ReactNode } from 'react';
import { readNumber, scoreText, type ScreenView, type TeamView } from '../../lib/quiz-protocol';
import { Disc, list, points } from './pieces';

const teamOf = (view: ScreenView, id: string | null | undefined) => view.teams.find((t) => t.id === id);

/** A clue board, with a gap where a square has been used. */
export function Board({ view }: { view: ScreenView }) {
  const board = view.board!;
  const picker = teamOf(view, board.picker);
  const longest = Math.max(...board.columns.map((c) => c.name.length));
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row pop" key={board.picker} style={{ gap: 16, fontSize: 38, fontWeight: 700 }}>
        {picker && <Disc team={picker} size={50} />}{picker ? `${picker.name}, pick a clue` : 'Pick a clue'}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${board.columns.length}, minmax(0, 1fr))`, gap: '10px 14px' }}>
        {board.columns.map((c, i) => (
          <div key={i} style={{ gridRow: 1, gridColumn: i + 1, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', textAlign: 'center', minHeight: 34, fontSize: longest > 16 ? 22 : 27, fontWeight: 700, lineHeight: 1.1, overflowWrap: 'anywhere' }}>{c.name}</div>
        ))}
        {board.columns.flatMap((c, i) => c.squares.map((sq, k) => (
          <div key={`${i}.${k}`} className={sq ? 'tile y num' : 's-used'} style={{ gridRow: k + 2, gridColumn: i + 1, height: 64, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 38, fontWeight: 700 }}>{sq?.value}</div>
        )))}
      </div>
    </div>
  );
}

/** Find the link, and What comes fourth. */
export function Clues({ view }: { view: ScreenView }) {
  const q = view.question!;
  const fourth = view.round!.type === 'sequence';
  const size = (text: string) => (text.length <= 9 ? 44 : text.length <= 16 ? 36 : text.length <= 34 ? 28 : 22);
  const label = (i: number) => (q.ladder ? points(q.ladder[i]) : '');
  return (
    <div className="col" style={{ gap: 20 }}>
      <h1 style={{ fontSize: 44, lineHeight: 1.1, letterSpacing: '-.02em' }}>{q.prompt || (fourth ? 'What comes fourth?' : 'What links these?')}</h1>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '12px 18px' }}>
        {q.clues!.map((_, i) => (
          <div key={i} className="num" style={{ gridRow: 1, textAlign: 'center', fontSize: 28, fontWeight: 700, color: i === q.shown - 1 ? 'var(--loud)' : 'var(--on-2)' }}>{label(i)}</div>
        ))}
        {q.clues!.map((clue, i) => (
          <div key={i} className={clue === null ? 's-used' : `tile ${i === q.shown - 1 ? 'y pop' : ''}`} style={{ gridRow: 2, height: 220, padding: '0 16px', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontWeight: 700, lineHeight: 1.1, overflowWrap: 'anywhere', fontSize: clue === null ? 60 : size(clue) }}>
            {clue ?? <span style={{ opacity: 0.6 }}>{i + 1}</span>}
          </div>
        ))}
        {fourth && <div className="tile" style={{ gridRow: 2, gridColumn: 4, height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 120, fontWeight: 700, background: 'var(--buzzed)' }}>?</div>}
      </div>
    </div>
  );
}

/** Missing vowels. Words are the puzzle's own groups, which is what makes it hard. */
export function Letters({ view }: { view: ScreenView }) {
  const q = view.question!;
  if (!q.letters) {
    return (
      <div className="col" style={{ gap: 18 }}>
        <p style={{ fontSize: 34, fontWeight: 500, color: 'var(--on-2)' }}>{q.prompt ? 'The next one is from' : 'The vowels are gone and the gaps have moved'}</p>
        <h1 style={{ fontSize: 96, lineHeight: 1, letterSpacing: '-.035em' }}>{q.prompt || 'Get ready'}</h1>
      </div>
    );
  }
  const groups = q.letters.split(' ').filter(Boolean);
  const letters = groups.join('').length;
  // Two rows of tiles at most before they get smaller.
  const width = Math.max(40, Math.min(88, Math.floor((letters > 16 ? 2100 : 1150) / (letters + groups.length * 0.55))));
  return (
    <div className="col" style={{ gap: 26 }}>
      <p style={{ fontSize: 32, fontWeight: 500, color: 'var(--on-2)' }}>The vowels are gone and the gaps have moved. Buzz when you see it.</p>
      <h1 className="sr">{groups.map((g) => g.split('').join(' ')).join(', ')}</h1>
      <div aria-hidden="true" className="pop" style={{ display: 'flex', flexWrap: 'wrap', gap: `16px ${Math.round(width * 0.5)}px` }}>
        {groups.map((g, i) => (
          <span key={i} className="row" style={{ gap: 6 }}>
            {g.split('').map((letter, k) => <span key={k} className="tile y" style={{ width, height: width * 1.35, borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: width * 0.82, fontWeight: 700, lineHeight: 1 }}>{letter}</span>)}
          </span>
        ))}
      </div>
    </div>
  );
}

const LINE = 1190;
const GAP = 104;

/** Everyone's guess on a line, with the real number standing over it. */
export function NumberLine({ view }: { view: ScreenView }) {
  const { reveal, question } = view;
  const answer = reveal!.number!;
  const show = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  const guesses = reveal!.picks.map((p) => ({ ...p, value: readNumber(p.text) ?? 0 }));
  // One wild guess mustn't squash the rest together, so the far ones sit at the ends.
  const away = guesses.map((g) => Math.abs(g.value - answer)).sort((a, b) => a - b);
  const reach = Math.max((away[Math.floor(away.length / 2)] ?? 0) * 2.2, (away[0] ?? 0) * 1.3) || 1;
  const near = [...guesses].sort((a, b) => Math.abs(a.value - answer) - Math.abs(b.value - answer)).slice(0, 9);
  const spots = [...near.map((g) => ({ value: g.value, guess: g as typeof g | null })), { value: answer, guess: null }]
    .sort((a, b) => a.value - b.value || (a.guess ? -1 : 1));
  const clamp = (n: number) => Math.max(answer - reach, Math.min(answer + reach, n));
  const [lo, hi] = [clamp(spots[0].value), clamp(spots[spots.length - 1].value)];
  const xs = spots.map((s) => 60 + ((clamp(s.value) - lo) / (hi - lo || 1)) * (LINE - 120));
  if (hi === lo) xs.fill(LINE / 2);
  // Keep the order, but never let two pieces overlap.
  for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + GAP);
  xs[xs.length - 1] = Math.min(xs[xs.length - 1], LINE - 50);
  for (let i = xs.length - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - GAP);
  const at = xs[spots.findIndex((s) => !s.guess)];
  const flag = `${show(answer)}${question!.unit ? ` ${question!.unit}` : ''}`;
  const edge = at > LINE - 260 ? { right: LINE - at - 5 } : at < 260 ? { left: at - 5 } : { left: at, transform: 'translateX(-50%)' };
  const closest = near.filter((g) => g.right).flatMap((g) => g.teams).map((id) => teamOf(view, id)).filter((t): t is TeamView => !!t);
  const best = closest.map((t) => t.name);
  const out = away[0];
  return (
    <>
      <h1 className="s-q" style={{ fontSize: question!.prompt.length > 60 ? 40 : 52, padding: '24px 36px' }}>{question!.prompt}</h1>
      <div style={{ position: 'relative', height: 262, width: LINE }}>
        <div style={{ position: 'absolute', left: 0, right: 0, top: 176, height: 16, background: 'var(--cream)', border: '4px solid var(--ink)', borderRadius: 8 }} />
        <div style={{ position: 'absolute', left: at - 5, top: 40, width: 10, height: 152, background: 'var(--orange)', border: '3px solid var(--ink)' }} />
        <div className="tile num pop" style={{ position: 'absolute', top: 0, height: 74, padding: '0 22px', fontSize: 42, fontWeight: 700, lineHeight: '66px', borderRadius: 16, background: 'var(--buzzed)', whiteSpace: 'nowrap', ...edge }}>{flag}</div>
        {spots.map((s, i) => s.guess && (
          <div key={i} className="col num" style={{ position: 'absolute', left: xs[i] - GAP / 2, top: 120, width: GAP, alignItems: 'center', gap: 28, fontWeight: 700, color: s.guess.right ? 'var(--loud)' : undefined }}>
            <span className="row" style={{ height: 52, justifyContent: 'center' }}>
              {s.guess.teams.slice(0, 2).map((id, k) => <span key={id} style={{ marginLeft: k ? -20 : 0 }}><Disc team={teamOf(view, id)} size={s.guess!.right ? 56 : 46} /></span>)}
              {s.guess.teams.length > 2 && <b style={{ fontSize: 20 }}>+{s.guess.teams.length - 2}</b>}
            </span>
            <span style={{ fontSize: show(s.guess.value).length > 8 ? 18 : show(s.guess.value).length > 6 ? 21 : 25 }}>{show(s.guess.value)}</span>
          </div>
        ))}
      </div>
      <p style={{ fontSize: 34, fontWeight: 700, lineHeight: 1.2 }}>
        {!best.length ? 'Nobody guessed'
          : `${out === 0 ? 'Spot on' : `${show(out)}${question!.unit ? ` ${question!.unit}` : ''} out`}. ${best.length > 3 ? `${best.length} got closest` : `${list(best)} ${best.length > 1 || closest[0].piece !== null ? 'are' : 'is'} closest`}${view.tie || !view.reveal!.scored.length ? '' : `, for ${points(view.reveal!.scored[0].points)}${best.length > 1 ? ' each' : ''}`}`}
      </p>
      {reveal!.note && <p style={{ fontSize: 26, fontWeight: 500, lineHeight: 1.25 }}>{reveal!.note}</p>}
    </>
  );
}

const COLS = 20;
const ROWS = 11;
const CELL = 60;
const EDGE: Array<[number, number]> = [
  ...Array.from({ length: COLS }, (_, c) => [c, 0] as [number, number]),
  ...Array.from({ length: ROWS - 1 }, (_, r) => [COLS - 1, r + 1] as [number, number]),
  ...Array.from({ length: COLS - 1 }, (_, c) => [COLS - 2 - c, ROWS - 1] as [number, number]),
  ...Array.from({ length: ROWS - 2 }, (_, r) => [0, ROWS - 2 - r] as [number, number]),
];

/** The scores on a track round the edge, as on a board. One square is worth more as the scores grow. */
export function ScoreTrack({ view, children }: { view: ScreenView; children: ReactNode }) {
  const top = Math.max(0, ...view.teams.map((t) => t.score));
  const each = [1, 2, 5, 10, 20, 25, 50, 100, 250, 1000].find((n) => top / n <= EDGE.length - 1) ?? 5000;
  const here = new Map<number, TeamView[]>();
  for (const t of view.teams) {
    const i = Math.max(0, Math.min(EDGE.length - 1, Math.floor(t.score / each)));
    here.set(i, [...(here.get(i) ?? []), t]);
  }
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div aria-hidden="true">
        {EDGE.map(([c, r], i) => {
          const teams = here.get(i) ?? [];
          const tight = teams.length > 1;
          return (
            <div key={i} className={`s-cell num ${teams.length ? 'here' : i % 5 === 0 ? 'five' : i % 2 ? 'odd' : ''}`} style={{ left: 40 + c * CELL, top: 30 + r * CELL, width: CELL, height: CELL }}>
              {!teams.length && i % 5 === 0 && scoreText(i * each)}
              {teams.slice(0, 4).map((t, k) => (
                <span key={t.id} className="pop" style={{ position: 'absolute', left: tight ? 1 + (k % 2) * 20 : 7, top: tight ? 1 + (teams.length > 2 ? Math.floor(k / 2) * 20 : k * 18) : 7 }}><Disc team={t} size={tight ? 34 : 41} /></span>
              ))}
            </div>
          );
        })}
      </div>
      <div className="col" style={{ position: 'absolute', left: 126, top: 100, width: 1028, height: 520, justifyContent: 'center', gap: 16 }}>{children}</div>
    </div>
  );
}
