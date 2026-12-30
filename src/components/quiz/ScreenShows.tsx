// The big screen's bigger set pieces: the connecting wall, the pounce, a hidden
// picture and sounds. Screen.tsx decides when each is up.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useCountdown, type RoomClient } from '../../lib/quiz-client';
import { tilesOff, UNCOVER_COLS, UNCOVER_ROWS, uncoverOrder, uncoverWorth, type ScreenView, type TeamView } from '../../lib/quiz-protocol';
import { clock, Disc, GROUP_COLOURS, list, points } from './pieces';

const sides = (view: ScreenView, ids: string[]) => ids.map((id) => view.teams.find((t) => t.id === id)).filter((t): t is TeamView => !!t);
const tileFont = (word: string) => (word.length <= 9 ? 29 : word.length <= 14 ? 24 : 19);

export function Wall({ view, client }: { view: ScreenView; client: RoomClient }) {
  const left = useCountdown(view, client);
  const q = view.question!;
  if (view.reveal?.groups) return <WallAnswer view={view} />;
  if (!q.tiles) {
    return (
      <div className="col" style={{ gap: 18 }}>
        <h1 style={{ fontSize: 96, lineHeight: 1, letterSpacing: '-.035em' }}>Sixteen tiles</h1>
        <p style={{ fontSize: 38, fontWeight: 500, lineHeight: 1.25, maxWidth: 980 }}>Four groups of four. Some tiles look like they belong in more than one.</p>
      </div>
    );
  }
  const linking = view.part === 'links';
  const walls = view.walls ?? [];
  const shown = walls.slice(0, 8);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 34, alignItems: 'center' }}>
      {linking && q.sorted ? (
        <div className="col" style={{ gap: 14 }}>
          {q.sorted.map((words, i) => <div key={i} className="tile" style={{ height: 112, padding: '0 28px', background: GROUP_COLOURS[i], display: 'flex', alignItems: 'center', fontSize: 30, fontWeight: 700, lineHeight: 1.15 }}>{list(words)}</div>)}
        </div>
      ) : <div className="s-wall">{q.tiles.map((word, i) => <div key={i} className="tile" style={{ fontSize: tileFont(word) }}>{word}</div>)}</div>}
      <div className="col num" style={{ gap: 14 }}>
        <div style={{ fontSize: 84, fontWeight: 700, lineHeight: 1, letterSpacing: '-.03em' }}>{view.stage === 'checking' ? 'Time' : view.timer?.deadline === null ? 'Paused' : left === null ? '' : clock(left)}</div>
        <p style={{ fontSize: 25, fontWeight: 500, lineHeight: 1.2, color: 'var(--on-2)' }}>{view.stage === 'checking' ? 'Checking the links' : linking ? 'Now, what links each group?' : 'Groups found so far'}</p>
        {shown.map((w) => {
          const team = view.teams.find((t) => t.id === w.team);
          return (
            <div key={w.team} className="row" style={{ gap: 12, fontSize: 23, fontWeight: 700 }}>
              <Disc team={team} size={34} />
              {linking ? <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>{team?.name}</span>
                : <span className="s-pips" aria-label={`${team?.name}: ${w.found} of 4`}>{[0, 1, 2, 3].map((i) => <i key={i} className={i < w.found ? '' : 'x'} />)}</span>}
              {w.done && <span>{linking ? 'In' : 'Done'}</span>}
            </div>
          );
        })}
        {walls.length > shown.length && <span style={{ fontSize: 22, color: 'var(--on-2)' }}>and {walls.length - shown.length} more</span>}
      </div>
    </div>
  );
}

function WallAnswer({ view }: { view: ScreenView }) {
  const r = view.reveal!;
  const best = Math.max(0, ...r.scored.map((s) => s.points));
  const top = sides(view, r.scored.filter((s) => s.points === best).map((s) => s.team));
  return (
    <>
      <div className="col" style={{ gap: 14 }}>
        {r.groups!.map((g, i) => (
          <div key={i} className="tile pop row" style={{ minHeight: 104, padding: '10px 28px', gap: 24, background: GROUP_COLOURS[i] }}>
            <div className="grow">
              <div style={{ fontSize: g.link.length > 34 ? 28 : 38, fontWeight: 700, lineHeight: 1.08 }}>{g.link}</div>
              <div style={{ fontSize: 23, fontWeight: 500, lineHeight: 1.25 }}>{list(g.words)}</div>
            </div>
            <div className="row" style={{ gap: 6, flex: 'none', fontSize: 22, fontWeight: 500 }}>
              {g.named.length ? <>Named by {sides(view, g.named).slice(0, 5).map((t) => <Disc key={t.id} team={t} size={40} />)}{g.named.length > 5 && <b>+{g.named.length - 5}</b>}<span className="sr">{list(sides(view, g.named).map((t) => t.name))}</span></> : 'Nobody named it'}
            </div>
          </div>
        ))}
      </div>
      <p style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.25 }}>{r.note ?? (best ? `${top.length > 3 ? `${top.length} of you` : list(top.map((t) => t.name))} did best, with ${points(best)}` : 'Nobody got a group')}</p>
    </>
  );
}

/** While pounces are open: who it goes to, who has pounced, and where it bounces. */
export function PounceStatus({ view, client, floor }: { view: ScreenView; client: RoomClient; floor: (team: TeamView, eyebrow: string) => ReactNode }) {
  const left = useCountdown(view, client);
  const first = view.teams.find((t) => t.id === view.turn?.team);
  const pounced = sides(view, view.pounced);
  const next = sides(view, view.turn?.next ?? []).filter((t) => !view.pounced.includes(t.id));
  return (
    <div className="col" style={{ gap: 20 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
        {first ? floor(first, 'This one goes to') : <div />}
        <div className="tile row" style={{ height: 132, padding: '0 28px', gap: 20 }}>
          <div className="grow">
            <div style={{ fontSize: 26, fontWeight: 500 }}>{pounced.length ? 'Pounced so far' : 'Nobody has pounced yet'}</div>
            <div className="row" style={{ gap: 8, minHeight: 50 }}>{pounced.slice(0, 7).map((t) => <span key={t.id} className="pop"><Disc team={t} size={46} /></span>)}{pounced.length > 7 && <b style={{ fontSize: 26 }}>+{pounced.length - 7}</b>}</div>
          </div>
          {left !== null && <div className="num" style={{ textAlign: 'center' }}><div style={{ fontSize: 58, fontWeight: 700, lineHeight: 1 }}>{left}</div><div style={{ fontSize: 24, fontWeight: 500 }}>{view.timer?.deadline === null ? 'paused' : left === 1 ? 'second' : 'seconds'}</div></div>}
        </div>
      </div>
      {next.length > 0 && <p className="row" style={{ gap: 12, fontSize: 28, fontWeight: 500 }}>If they miss, it bounces to <Disc team={next[0]} size={38} /><b>{next[0].name}</b>{next.length > 1 && <>then {next.slice(1).map((t) => <Disc key={t.id} team={t} size={34} />)}</>}</p>}
    </div>
  );
}

/** A picture under twenty-four tiles. One comes off every few seconds, until somebody buzzes. */
export function Uncover({ view, client, status }: { view: ScreenView; client: RoomClient; status: ReactNode }) {
  const q = view.question!;
  const u = q.uncover!;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (u.since === null) return;
    const id = setInterval(() => redraw((n) => n + 1), 200);
    return () => clearInterval(id);
  }, [u.since]);
  const started = view.stage !== 'reading';
  const off = started ? tilesOff(u.shown_ms + (u.since === null ? 0 : Math.max(0, client.now() - u.since))) : 0;
  const gone = new Set(uncoverOrder(u.id).slice(0, off));
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '690px minmax(0, 1fr)', gap: 40, alignItems: 'center' }}>
      <div className="s-cover" style={{ height: 462 }}>
        <img src={q.image_url!} alt="" />
        {Array.from({ length: UNCOVER_COLS * UNCOVER_ROWS }, (_, i) => {
          const [c, r] = [i % UNCOVER_COLS, Math.floor(i / UNCOVER_COLS)];
          return <i key={i} className={`${(c + r) % 2 ? 'alt' : ''} ${gone.has(i) ? 'off' : ''}`} style={{ left: `${(c / UNCOVER_COLS) * 100}%`, top: `${(r / UNCOVER_ROWS) * 100}%`, width: `${100 / UNCOVER_COLS}%`, height: `${100 / UNCOVER_ROWS}%` }} />;
        })}
      </div>
      <div className="col" style={{ gap: 20 }}>
        {q.prompt && <h1 style={{ fontSize: q.prompt.length > 40 ? 34 : 46, lineHeight: 1.1, letterSpacing: '-.02em' }}>{q.prompt}</h1>}
        {view.stage === 'buzzed' ? status : (
          <>
            <div><p style={{ fontSize: 28, fontWeight: 500, color: 'var(--on-2)' }}>{started ? 'Worth right now' : 'Starts at'}</p>
              <p className="num" style={{ fontSize: 150, fontWeight: 700, lineHeight: 0.95, letterSpacing: '-.04em', color: 'var(--loud)' }}>{uncoverWorth(Math.max(1, off), u.from, u.to)}</p></div>
            <p style={{ fontSize: 28, fontWeight: 500, lineHeight: 1.3, textWrap: 'balance' }}>{view.stage === 'checking' ? 'Nobody got it.' : 'A tile comes off every three seconds, and the points go with it.'}</p>
            {view.stage === 'open' && <p style={{ fontSize: 32, fontWeight: 700 }}>Buzz when you know it</p>}
          </>
        )}
      </div>
    </div>
  );
}

/** The preview inside host controls is this same page. Only the real screen makes a noise. */
const quiet = () => window.self !== window.top;

/** Plays a question's sound when the host says so. Browsers want a click on the page before the first one. */
export function Sound({ sound }: { sound: ScreenView['sound'] }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  const { url, id = 0, playing = false } = sound ?? {};
  useEffect(() => {
    const el = audio.current;
    if (!el || quiet()) return;
    if (!playing || !url) { el.pause(); setBlocked(false); return; }
    el.src = url;
    el.play().then(() => setBlocked(false), (err: DOMException) => { if (err.name === 'NotAllowedError') setBlocked(true); });
  }, [url, id, playing]);
  return (
    <>
      <audio ref={audio} preload="auto" />
      {blocked && <button type="button" className="s-unmute" onClick={() => void audio.current?.play().then(() => setBlocked(false))}>Click here to play the sound</button>}
    </>
  );
}

export function SoundTile({ playing }: { playing: boolean }) {
  return <div className={`tile y s-sound ${playing ? 'on' : ''}`}><span className="row" style={{ gap: 5, height: 36 }} aria-hidden="true"><i /><i /><i /></span>{playing ? 'Listen' : 'There’s a sound with this one'}</div>;
}
