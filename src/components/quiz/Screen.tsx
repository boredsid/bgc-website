import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useCountdown, useQuizRoom, type RoomClient } from '../../lib/quiz-client';
import { cleanCode, PIECE_COLOURS, scoreText, type ScreenView, type TeamView } from '../../lib/quiz-protocol';
import { count, Disc, howItWorks, list, Mic, points } from './pieces';
import { qrPath } from './qr';
import { Board, Clues, Letters, NumberLine, ScoreTrack } from './ScreenRounds';
import { PounceStatus, Sound, SoundTile, Uncover, Wall } from './ScreenShows';

const API = (import.meta.env.PUBLIC_WORKER_URL || 'https://api.boardgamecompany.in').replace(/\/$/, '');
const HOST = 'boardgamecompany.in/play';

export default function Screen() {
  const [code, key] = location.hash.slice(1).split('.');
  const valid = cleanCode(code ?? '').length === 4 && !!key;
  const room = useQuizRoom(valid ? { api: API, code: cleanCode(code), hello: async () => ({ type: 'screen', key }) } : null, location.hash);
  const { view } = room;
  const message = !valid ? 'Open the big screen from Admin, using the button on the host controls.' : (room.refusal?.message ?? null);

  return (
    <Stage look={view?.quiz.look}>
      {message ? <Plain title={message} /> : view?.role === 'screen' && room.client
        ? <><Show view={view} client={room.client} offline={room.status === 'retrying'} /><Sound sound={view.sound} /></>
        : <Plain title="Connecting…" />}
    </Stage>
  );
}

/** 1280×720, scaled to whatever it's shown on, so it always looks as designed. */
function Stage({ look, children }: { look?: string; children: ReactNode }) {
  const fit = () => Math.min(innerWidth / 1280, innerHeight / 720);
  const [scale, setScale] = useState(fit);
  const [full, setFull] = useState(() => !!document.fullscreenElement);
  const [moving, setMoving] = useState(true);
  useEffect(() => {
    let still: ReturnType<typeof setTimeout>;
    const resize = () => setScale(fit());
    const change = () => setFull(!!document.fullscreenElement);
    const move = () => { setMoving(true); clearTimeout(still); still = setTimeout(() => setMoving(false), 2500); };
    move();
    addEventListener('resize', resize);
    addEventListener('mousemove', move);
    document.addEventListener('fullscreenchange', change);
    return () => { clearTimeout(still); removeEventListener('resize', resize); removeEventListener('mousemove', move); document.removeEventListener('fullscreenchange', change); };
  }, []);
  return (
    <div className="stage-wrap" data-look={look ?? 'felt'} style={{ cursor: moving ? undefined : 'none' }}>
      <div className="stage" style={{ transform: `scale(${scale}) translate(-50%, -50%)` }}>{children}</div>
      {!full && moving && document.fullscreenEnabled && (
        <button type="button" className="s-full" onClick={() => void document.documentElement.requestFullscreen()}>Full screen</button>
      )}
    </div>
  );
}

const Plain = ({ title }: { title: string }) => (
  <div className="s-main" style={{ textAlign: 'center' }} role="status"><p style={{ fontSize: 48, fontWeight: 700, lineHeight: 1.15, textWrap: 'balance' }}>{title}</p></div>
);

function Show({ view, client, offline }: { view: ScreenView; client: RoomClient; offline: boolean }) {
  const { phase } = view;
  if (phase === 'lobby') return <Lobby view={view} />;
  if (phase === 'finished') return <Winners view={view} />;
  if (phase === 'scores') return <Scores view={view} />;
  return (
    <>
      <Top view={view} middle={whereNow(view)} offline={offline} />
      <div className="s-main">
        <Fit on={`${view.round?.number}.${view.question?.number}.${view.question?.shown}.${view.stage}.${view.part}.${view.board?.left}`}>
          {phase === 'round_intro' ? <Intro view={view} /> : phase === 'board' ? <Board view={view} /> : view.stage === 'wager' ? <Wager view={view} /> : <Question view={view} client={client} />}
        </Fit>
      </div>
      <Strip view={view} />
    </>
  );
}

function whereNow(view: ScreenView): string {
  const { phase, question: q, board } = view;
  if (board) return `${board.left} ${board.left === 1 ? 'clue' : 'clues'} left`;
  if (phase !== 'question' || !q) return view.quiz.theme ?? view.quiz.name;
  if (view.tie) return view.tie.length > 4 ? `${view.tie.length} level` : list(view.tie.map((id) => view.names[id]));
  if (q.square) return q.square;
  if (view.round!.type === 'wall') return view.reveal ? 'The answers' : view.part === 'links' ? 'What links each group?' : 'Find four groups of four';
  return view.round!.type === 'missing_vowels' && q.prompt ? `${q.prompt}, ${q.number} of ${q.total}` : `Question ${q.number} of ${q.total}`;
}

/** Shrinks a very long question, or one with a tall picture, until it all fits. */
function Fit({ on, children }: { on: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const fit = () => {
      const room = el.parentElement!.clientHeight - 36; // its padding
      let zoom = 1;
      el.style.zoom = '1';
      // Smaller text wraps differently, so it takes a few goes to settle.
      for (let i = 0; i < 6 && el.offsetHeight * zoom > room + 1; i++) {
        zoom = Math.max(0.35, zoom * Math.max(0.8, room / (el.offsetHeight * zoom)) * 0.99);
        el.style.zoom = String(zoom);
      }
    };
    fit();
    // Pictures and fonts arrive late.
    const pictures = [...el.querySelectorAll('img')];
    pictures.forEach((img) => img.addEventListener('load', fit));
    void document.fonts?.ready.then(fit);
    return () => pictures.forEach((img) => img.removeEventListener('load', fit));
  }, [on]);
  return <div ref={box} className="s-fit">{children}</div>;
}

function Top({ view, middle, offline = false }: { view: ScreenView; middle: string; offline?: boolean }) {
  return (
    <div className="s-top">
      <span className="s-tag">{view.tie ? 'Tie-break' : view.round ? `Round ${view.round.number} · ${view.round.label}` : view.quiz.name}</span>
      <span className="grow">{offline ? 'Reconnecting…' : middle}</span>
      {view.practice ? <b>Practice run</b> : <><b>{HOST}</b><span className="s-tag" style={{ letterSpacing: '.08em' }}>{view.code}</span></>}
    </div>
  );
}

/** The top eight, best first. Everyone else sees their own score on their phone. */
function Strip({ view }: { view: ScreenView }) {
  const picker = view.board?.picker ?? null;
  const on = view.buzz?.first ?? view.turn?.team ?? view.wagering ?? picker;
  const best = view.teams.slice(0, 8);
  // Whoever has the floor is always in view.
  if (on && !best.some((t) => t.id === on)) best.splice(7, 1, view.teams.find((t) => t.id === on)!);
  return (
    <div className="s-strip">
      {best.filter(Boolean).map((t) => (
        <div key={t.id} className={`s-team num ${t.id === on ? 'on' : ''}`}>
          <Disc team={t} size={best.length > 6 ? 38 : 42} />
          <span style={{ minWidth: 0 }}><small style={best.length > 6 ? { fontSize: 15 } : undefined}>{t.name}</small>{scoreText(t.score)}</span>
        </div>
      ))}
    </div>
  );
}

function Lobby({ view }: { view: ScreenView }) {
  const { teams, teams_on, people } = view;
  const roomy = teams.length <= 8;
  // Team names are longer than people's, so they stay in two columns.
  const crowded = teams_on && teams.length > 16;
  const most = crowded ? 24 : 30;
  const three = !crowded && teams.length > 20;
  // The last place says how many more there are.
  const shown = teams.length <= most ? teams : teams.slice(0, most - 1);
  return (
    <>
      <div className="s-top">
        <span className="s-tag">{view.quiz.name}</span>
        <span className="grow">{view.quiz.theme}</span>
        <b>{people === 0 ? 'Nobody in yet' : `${people} ${people === 1 ? 'person' : 'people'} in`}</b>
      </div>
      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '700px 1fr', gap: 44, padding: '24px 0 26px', minHeight: 0 }}>
        <div className="tile y col" style={{ padding: '30px 36px 32px', borderRadius: 28, boxShadow: '8px 8px 0 #1A1A1A', justifyContent: 'space-between' }}>
          {view.practice ? (
            <div className="col" style={{ gap: 18, margin: 'auto 0' }}>
              <h1 style={{ fontSize: 76, lineHeight: 1, letterSpacing: '-.035em' }}>Practice run</h1>
              <p style={{ fontSize: 34, lineHeight: 1.25, fontWeight: 500 }}>These eight are pretend. Nothing here is saved.</p>
            </div>
          ) : (
            <>
              <div className="col" style={{ gap: 14 }}>
                <h1 style={{ fontSize: 69, lineHeight: 1, letterSpacing: '-.035em' }}>Join on your phone</h1>
                <div style={{ fontSize: 47, lineHeight: 1, fontWeight: 700, letterSpacing: '-.03em' }}>{HOST}</div>
                <div style={{ fontSize: 26, lineHeight: 1.2, fontWeight: 500, marginTop: 4 }}>With friends? Join, then tap <b>Join a friend</b></div>
              </div>
              <div className="row" style={{ gap: 32 }}>
                <Qr text={`https://${HOST}?c=${view.code}`} />
                <div className="col" style={{ gap: 14 }}>
                  <div style={{ fontSize: 34, fontWeight: 500, lineHeight: 1.2 }}>Scan this, or go there and type</div>
                  <div style={{ fontSize: 98, lineHeight: 0.95, fontWeight: 700, letterSpacing: '.04em' }}>{view.code}</div>
                </div>
              </div>
            </>
          )}
        </div>
        <div style={{ alignSelf: 'center', display: 'grid', gridTemplateColumns: roomy ? 'minmax(0, 1fr)' : `repeat(${three ? 3 : 2}, minmax(0, 1fr))`, gap: roomy ? 8 : crowded ? '3px 22px' : '10px 18px' }}>
          {!teams.length && view.cover_url && <img className="s-img pop" src={view.cover_url} alt="" style={{ width: '100%', height: 400, objectFit: 'cover' }} />}
          {!teams.length && <p style={{ fontSize: 30, fontWeight: 500, color: 'var(--on-2)', textAlign: 'center', textWrap: 'balance' }}>Names show up here as people join</p>}
          {shown.map((t) => (
            <div key={t.id} className="row pop" style={{ gap: three ? 10 : 14, height: roomy ? 62 : crowded ? 42 : 46, minWidth: 0, borderBottom: roomy ? '2px solid var(--dash)' : 0 }}>
              <Disc team={t} size={roomy ? 46 : crowded || three ? 32 : 36} />
              <span className="grow" style={{ fontSize: roomy ? 31 : crowded || three ? 21 : 24, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
              {t.piece !== null && roomy && <span className="num" style={{ fontSize: roomy ? 28 : 22, fontWeight: 500, color: 'var(--on-2)' }}>{view.members[t.id]?.length ?? 0}<span className="sr"> people</span></span>}
            </div>
          ))}
          {teams.length > shown.length && <b style={{ fontSize: 22, alignSelf: 'center', whiteSpace: 'nowrap' }}>+{teams.length - shown.length} more</b>}
        </div>
      </div>
    </>
  );
}

function Qr({ text }: { text: string }) {
  const { path, size } = qrPath(text);
  return (
    <svg role="img" aria-label="QR code to join" width={302} height={302} viewBox={`-2 -2 ${size + 4} ${size + 4}`} style={{ background: '#FFF8E7', border: '4px solid #1A1A1A', borderRadius: 20, flex: 'none' }} shapeRendering="crispEdges">
      <path d={path} fill="#1A1A1A" />
    </svg>
  );
}

function Intro({ view }: { view: ScreenView }) {
  const r = view.round!;
  const cover = view.cover_url;
  const big = cover ? (r.label.length > 24 ? 54 : 76) : r.label.length > 24 ? 76 : 116;
  const words = (
    <div className="col pop" style={{ gap: 20 }}>
      <p style={{ fontSize: 34, fontWeight: 500, color: 'var(--on-2)' }}>Round {r.number} of {r.total}</p>
      <h1 style={{ fontSize: big, lineHeight: 1, letterSpacing: '-.035em', textWrap: 'balance' }}>{r.label}</h1>
      <p style={{ fontSize: cover ? 31 : 38, fontWeight: 500, lineHeight: 1.25, maxWidth: 980 }}>{howItWorks(r.type, r.mode)}</p>
      <p style={{ fontSize: 30, fontWeight: 700, color: 'var(--loud)' }}>
        {r.questions} {r.type === 'wall' ? (r.questions === 1 ? 'wall' : 'walls') : r.type === 'clue_board' ? (r.questions === 1 ? 'clue' : 'clues') : r.questions === 1 ? 'question' : 'questions'}
        {r.type === 'clue_board' || r.type === 'link' || r.type === 'sequence' || r.type === 'wall' ? `, worth up to ${points(r.points_right)}` : `, ${points(r.points_right)} ${r.type === 'nearest' ? 'to the closest' : 'each'}`}
        {r.points_wrong ? `, ${r.points_wrong} off if ${r.type === 'pounce' ? 'you pounce and miss' : 'you’re wrong'}` : ''}
      </p>
    </div>
  );
  if (!cover) return words;
  return <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 470px', gap: 48, alignItems: 'center' }}>{words}<img className="s-img pop" src={cover} alt="" style={{ width: 470, height: 440, objectFit: 'cover' }} /></div>;
}

const fontFor = (text: string, narrow: boolean): number => {
  const n = text.length * (narrow ? 1.7 : 1);
  return n <= 45 ? 72 : n <= 90 ? 60 : n <= 150 ? 50 : n <= 240 ? 41 : n <= 380 ? 33 : 27;
};

function Question({ view, client }: { view: ScreenView; client: RoomClient }) {
  const { question: q, reveal, round } = view;
  if (!q) return null;
  if (round!.type === 'wall') return <Wall view={view} client={client} />;
  if (q.uncover) return <Uncover view={view} client={client} status={<Buzz view={view} narrow />} />;
  const options = q.options;
  if (reveal?.number !== null && reveal) return <NumberLine view={view} />;
  if (reveal && !options) return <Answer view={view} />;
  if (q.clues || round!.type === 'missing_vowels') {
    return <>{q.clues ? <Clues view={view} /> : <Letters view={view} />}<Status view={view} client={client} /></>;
  }
  // Options need the height, so the question gets a little less.
  const size = Math.min(fontFor(q.prompt, !!q.image_url), options ? (options.length > 4 ? 42 : 54) : 72);
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: q.image_url && q.prompt ? '1fr 1fr' : '1fr', gap: 34, alignItems: 'center', justifyItems: q.prompt ? 'stretch' : 'center' }}>
        {q.prompt && <h1 className="s-q" style={{ fontSize: size }}>{q.prompt}</h1>}
        {q.image_url && <img className="s-img" src={q.image_url} alt="" style={{ maxHeight: options ? 210 : 330, justifySelf: 'center' }} />}
      </div>
      {options && <Options view={view} options={options} />}
      {!reveal && q.sound && <SoundTile playing={view.sound?.playing ?? false} />}
      {!reveal && <Status view={view} client={client} />}
      {reveal && options && <p style={{ fontSize: 30, fontWeight: 700 }}>{reveal.note ?? scoredLine(view)}</p>}
    </>
  );
}

/** Under the question: who's in, who buzzed, or whose turn it is. */
function Status({ view, client }: { view: ScreenView; client: RoomClient }) {
  const mode = view.round!.mode;
  if (view.part === 'pounce') return <PounceStatus view={view} client={client} floor={(team, eyebrow) => <Floor team={team} eyebrow={eyebrow} colour="#FFD166" />} />;
  if (mode === 'buzz' || view.wager !== null) return <Buzz view={view} />;
  return mode === 'aloud' ? <Turn view={view} /> : <Progress view={view} client={client} />;
}

/** They bet before anyone sees the clue. */
function Wager({ view }: { view: ScreenView }) {
  const team = view.teams.find((t) => t.id === view.wagering) ?? null;
  return (
    <div className="col pop" style={{ gap: 26 }}>
      <h1 style={{ fontSize: 124, lineHeight: 1, letterSpacing: '-.035em', color: 'var(--loud)' }}>Secret wager</h1>
      <p style={{ fontSize: 38, fontWeight: 500, lineHeight: 1.25, maxWidth: 1000, textWrap: 'balance' }}>Bet as much as you dare. You get the clue all to yourselves.</p>
      {team && <Floor team={team} eyebrow="How much will they bet?" colour="#FFD166" />}
    </div>
  );
}

function Options({ view, options }: { view: ScreenView; options: string[] }) {
  const { reveal } = view;
  const height = options.length > 4 ? 82 : 108;
  const longest = Math.max(...options.map((o) => o.length));
  return (
    <div className="s-opts">
      {options.map((label, i) => {
        const right = reveal?.option === i;
        const teams = reveal?.picks.find((p) => p.option === i)?.teams ?? [];
        return (
          <div key={i} className={`tile s-opt ${right ? 'y pop' : reveal ? 'faded' : ''}`} style={{ height, fontSize: longest > 40 ? 26 : longest > 18 ? 34 : 46 }}>
            <span className="letter">{'ABCDEF'[i]}</span>
            <span className="grow" style={{ overflow: 'hidden' }}>{label}</span>
            <Discs ids={teams} view={view} max={longest > 18 ? 3 : 5} />
          </div>
        );
      })}
    </div>
  );
}

function Discs({ ids, view, max, size = 44 }: { ids: string[]; view: ScreenView; max: number; size?: number }) {
  const teams = ids.map((id) => view.teams.find((t) => t.id === id)).filter((t): t is TeamView => !!t);
  if (!teams.length) return null;
  const shown = teams.length > max ? teams.slice(0, max - 1) : teams;
  return (
    <span className="row" style={{ gap: 6, flex: 'none' }}>
      {shown.map((t) => <Disc key={t.id} team={t} size={size} />)}
      {teams.length > shown.length && <b style={{ fontSize: 26 }}>+{teams.length - shown.length}</b>}
      <span className="sr">{list(teams.map((t) => t.name))}</span>
    </span>
  );
}

function Progress({ view, client }: { view: ScreenView; client: RoomClient }) {
  const left = useCountdown(view, client);
  const { stage, timer, locked, teams, tie, question } = view;
  if (stage === 'reading') return <p style={{ fontSize: 32, fontWeight: 500, color: 'var(--on-2)' }}>{question?.clues ? 'The first clue is worth the most' : 'Answers open in a moment'}</p>;
  if (stage === 'checking') return <p style={{ fontSize: 32, fontWeight: 700 }}>Checking answers</p>;
  const on = timer && left !== null ? Math.min(20, Math.ceil((left * 1000 / timer.total_ms) * 20)) : 0;
  return (
    <div className="row" style={{ gap: 26 }}>
      <div className="cubes" aria-hidden="true">{Array.from({ length: 20 }, (_, i) => <i key={i} className={i < on ? '' : 'x'} />)}</div>
      <b className="num" style={{ fontSize: 28, whiteSpace: 'nowrap' }}>{timer?.deadline === null ? 'Paused' : `${left} ${left === 1 ? 'second' : 'seconds'}`}</b>
      <span className="row" style={{ marginLeft: 'auto', gap: 10, fontSize: 25, fontWeight: 500, whiteSpace: 'nowrap' }}>
        {locked.length} of {tie?.length ?? teams.length} in <Discs ids={[...locked].reverse()} view={view} max={5} size={38} />
      </span>
    </div>
  );
}

const nameOf = (view: ScreenView, id: string | null | undefined) => view.teams.find((t) => t.id === id);

/** A piece needs a pale box behind it, or it can match the tile it's on. */
const marker = (team: TeamView) => (team.piece === null ? <Disc team={team} size={90} /> : (
  <span style={{ flex: 'none', width: 92, height: 92, borderRadius: 22, background: 'var(--cream)', border: '3px solid var(--ink)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Disc team={team} size={66} /></span>
));

function Floor({ team, eyebrow, colour, children }: { team: TeamView; eyebrow: string; colour: string; children?: ReactNode }) {
  return (
    <div className="row pop" style={{ gap: 26 }}>
      <div className="tile row grow" style={{ height: 132, padding: '0 28px', gap: 22, background: colour }}>
        {marker(team)}
        <div className="grow">
          <div style={{ fontSize: 26, fontWeight: 500 }}>{eyebrow}</div>
          <div style={{ fontSize: team.name.length > 16 ? 40 : 52, fontWeight: 700, lineHeight: 1.1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{team.name}</div>
        </div>
      </div>
      {children}
    </div>
  );
}

function Buzz({ view, narrow = false }: { view: ScreenView; narrow?: boolean }) {
  const first = nameOf(view, view.buzz?.first);
  if (!first) {
    const { worth, round } = view;
    if (view.stage === 'open') {
      return (
        <p style={{ fontSize: 34, fontWeight: 700 }}>
          Buzzers are open
          {worth && <span style={{ fontWeight: 500, color: 'var(--on-2)', marginLeft: 22, fontSize: 28 }}>{points(worth.right)} if you&rsquo;re right{worth.wrong ? `, ${worth.wrong} off if you’re wrong` : ''}</span>}
        </p>
      );
    }
    if (view.stage === 'checking') return <p style={{ fontSize: 34, fontWeight: 700 }}>Nobody got it</p>;
    return <p style={{ fontSize: 34, fontWeight: 500, color: 'var(--on-2)' }}>{round!.type === 'missing_vowels' ? 'Thumbs ready' : round!.type === 'link' || round!.type === 'sequence' ? 'The first clue is worth the most' : 'Listen first'}</p>;
  }
  const line = narrow ? [] : view.buzz!.line.slice(0, 3);
  return (
    <Floor team={first} eyebrow={view.wager !== null ? `Playing for ${points(view.wager)}` : narrow ? `First, for ${points(view.worth!.right)}` : view.buzz!.by ? `First to buzz: ${view.buzz!.by}` : 'First to buzz'} colour="var(--buzzed)">
      {line.length > 0 && (
        <div className="col num" style={{ width: 380, gap: 8, fontSize: 25, fontWeight: 500 }}>
          {line.map((b) => {
            const t = nameOf(view, b.team);
            return t && <div key={b.team} className="row" style={{ gap: 12 }}><Disc team={t} size={36} /><span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span><span>+{(b.gap_ms / 1000).toFixed(2)} s</span></div>;
          })}
        </div>
      )}
    </Floor>
  );
}

function Turn({ view }: { view: ScreenView }) {
  const team = nameOf(view, view.turn?.team);
  if (!team) return <p style={{ fontSize: 34, fontWeight: 700 }}>Nobody got it</p>;
  const next = nameOf(view, view.turn!.next[0]);
  return (
    <Floor team={team} eyebrow="This one goes to" colour="#FFD166">
      <div className="col" style={{ alignItems: 'center', gap: 8, width: 300, fontSize: 25, fontWeight: 500, textAlign: 'center' }}>
        <span style={{ background: '#FFF8E7', borderRadius: '50%', padding: 8, lineHeight: 0, border: '3px solid #1A1A1A' }}><Mic size={44} /></span>
        {next ? `Then ${next.name}` : 'Last chance'}
      </div>
    </Floor>
  );
}

function scoredLine(view: ScreenView): string {
  const won = view.reveal!.scored.filter((s) => s.points > 0);
  if (!won.length) return 'Nobody got it';
  const same = won.every((s) => s.points === won[0].points);
  if (won.length === 1) return `${points(won[0].points)} to ${nameOf(view, won[0].team)?.name ?? 'one of you'}`;
  const who = count(won.map((s) => nameOf(view, s.team)));
  return same ? `${who} get ${points(won[0].points)} each` : `${who} got it`;
}

/** Typed, buzzed and spoken questions: the answer, then what everyone said. */
function Answer({ view }: { view: ScreenView }) {
  const r = view.reveal!;
  const q = view.question!;
  // Different clues are worth different points, so say who got what.
  const earned = (id: string) => (q.ladder ? r.scored.find((x) => x.team === id)?.points : undefined);
  const picks = r.picks.slice(0, 8);
  const size = r.answer.length <= 14 ? 120 : r.answer.length <= 28 ? 84 : r.answer.length <= 60 ? 58 : 42;
  // The picture in full, now that there's nothing left to give away.
  const picture = q.image_url && !picks.length;
  const answer = (
      <div className="col pop" style={{ gap: 14 }}>
        {q.clues && <p style={{ fontSize: 28, fontWeight: 500, color: 'var(--on-2)', lineHeight: 1.25 }}>{q.clues.join(', ')}{view.round!.type === 'sequence' ? ', and then' : ''}</p>}
        {q.letters && <p style={{ fontSize: 34, fontWeight: 700, color: 'var(--on-2)', letterSpacing: '.1em' }}>{q.letters}</p>}
        {!picks.length && !q.clues && !q.letters && view.question!.prompt && <p style={{ fontSize: 30, fontWeight: 500, color: 'var(--on-2)', lineHeight: 1.25 }}>{view.question!.prompt}</p>}
        <h1 style={{ fontSize: picks.length ? Math.min(size, 104) : size, lineHeight: 1.02, letterSpacing: '-.035em', color: 'var(--loud)', overflowWrap: 'anywhere', textWrap: 'balance' }}>{r.answer}</h1>
        {r.note && <p style={{ fontSize: 29, fontWeight: 500, lineHeight: 1.28, maxWidth: 1100 }}>{r.note}</p>}
      </div>
  );
  if (picture) {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 44, alignItems: 'center' }}>
        <div className="col" style={{ gap: 24 }}>{answer}<p style={{ fontSize: 34, fontWeight: 700 }}>{view.round!.mode === 'phones' ? 'Nobody answered' : scoredLine(view)}</p></div>
        <img className="s-img pop" src={q.image_url!} alt="" style={{ justifySelf: 'center' }} />
      </div>
    );
  }
  return (
    <>
      {answer}
      {picks.length > 0 ? (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(4, Math.max(2, picks.length))}, minmax(0, 1fr))`, gap: 16 }}>
          {picks.map((p) => (
            <div key={p.text} className={`tile s-pick ${p.right ? 'y' : 'faded'}`}>
              <b style={p.text.length > 17 ? { fontSize: 23, whiteSpace: 'normal', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } : undefined}>{p.text}</b>
              {p.teams.length === 1
                ? <span className="row" style={{ gap: 9, fontSize: 24, fontWeight: 500, minWidth: 0 }}><Disc team={nameOf(view, p.teams[0]) ?? { name: '?', colour: 0 }} size={38} /><span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(view, p.teams[0])?.name}</span>{earned(p.teams[0]) !== undefined && <b style={{ fontSize: 26 }}>+{earned(p.teams[0])}</b>}</span>
                : q.ladder && p.right && p.teams.length <= 3
                  ? <span className="row num" style={{ gap: 14, fontSize: 24, fontWeight: 700 }}>{p.teams.map((id) => <span key={id} className="row" style={{ gap: 4 }}><Disc team={nameOf(view, id)} size={34} />+{earned(id) ?? 0}</span>)}</span>
                  : <Discs ids={p.teams} view={view} max={5} size={38} />}
            </div>
          ))}
        </div>
      ) : <p style={{ fontSize: 34, fontWeight: 700 }}>{view.round!.mode === 'phones' ? 'Nobody answered' : scoredLine(view)}</p>}
      {picks.length > 0 && view.round!.type === 'pounce' && <p style={{ fontSize: 30, fontWeight: 700 }}>{scoredLine(view)}</p>}
    </>
  );
}

function Scores({ view }: { view: ScreenView }) {
  const r = view.round!;
  // Past this many, the pieces would only pile up.
  const track = view.teams_on && view.teams.length <= 24;
  const shown = view.teams.slice(0, 10);
  const half = Math.max(Math.ceil(shown.length / 2), Math.min(shown.length, 4));
  const left = r.total - r.number;
  const height = track && half > 4 ? 72 : 88;
  const table = (
    <>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h1 style={{ fontSize: track ? 46 : 56, lineHeight: 1, letterSpacing: '-.025em' }}>After round {r.number}</h1>
        <span style={{ fontSize: track ? 25 : 27, color: 'var(--on-2)' }}>{left === 0 ? 'That was the last round' : left === 1 ? 'One round to go' : `${left} rounds to go`}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: shown.length > half ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr)', gridTemplateRows: `repeat(${half}, ${height}px)`, gridAutoFlow: 'column', gap: '10px 30px' }}>
        {shown.map((t) => (
          <div key={t.id} className={`s-rank num ${t.place === 1 && t.score > 0 ? 'top' : ''}`} style={{ height }}>
            <span style={{ width: 36, fontSize: 31 }}>{t.place}</span>
            <Disc team={t} size={50} />
            <span className="grow" style={{ fontSize: t.name.length > 18 ? 25 : 31, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
            <span style={{ fontSize: 39 }}>{scoreText(t.score)}</span>
          </div>
        ))}
      </div>
      {view.teams.length > shown.length && <p style={{ fontSize: 24, color: 'var(--on-2)' }}>Everyone else: your place is on your phone.</p>}
    </>
  );
  if (track) return <ScoreTrack view={view}>{table}</ScoreTrack>;
  return (
    <>
      <Top view={view} middle={view.quiz.theme ?? view.quiz.name} />
      <div className="s-main" style={{ gap: 18 }}>{table}</div>
      <div style={{ height: 26 }} />
    </>
  );
}

function Winners({ view }: { view: ScreenView }) {
  const [a, b, c] = view.teams;
  if (!a) return <Plain title="Thanks for playing" />;
  const winners = view.teams.filter((t) => t.place === 1);
  const crew = winners.length === 1 ? (view.members[a.id] ?? []) : [];
  // Level on points but a place ahead: only a tie-break does that.
  const settled = (t: TeamView) => view.teams.some((o) => o.score === t.score && o.place > t.place);
  const step = (t: TeamView | undefined, height: number, colour: string, disc: number) => t && (
    <div className="col" style={{ alignItems: 'center', gap: 14, width: 270 }}>
      <Disc team={t} size={disc} />
      <div className="tile col num" style={{ width: '100%', height, alignItems: 'center', paddingTop: 22, background: colour, borderRadius: '22px 22px 0 0', borderBottom: 0, boxShadow: 'none', gap: 4, textAlign: 'center' }}>
        <span style={{ fontSize: disc > 120 ? 84 : 60, fontWeight: 700, lineHeight: 1 }}>{t.place}</span>
        <span style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.1, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
        <span style={{ fontSize: 26, fontWeight: 500 }}>{points(t.score)}</span>
        {settled(t) && <span style={{ fontSize: 22, fontWeight: 500 }}>Won the tie-break</span>}
      </div>
    </div>
  );
  return (
    <div className="row" style={{ flex: 1, alignItems: 'flex-end', gap: 40, justifyContent: 'space-between' }}>
      <div className="col" style={{ gap: 18, alignSelf: 'center', width: 340 }}>
        <h1 style={{ fontSize: winners.length > 2 ? 46 : 60, lineHeight: 1.02, letterSpacing: '-.03em', overflowWrap: 'anywhere' }}>
          {winners.length === 1 ? `${a.name} ${a.piece === null ? 'wins' : 'win'} it` : winners.length <= 3 ? `${list(winners.map((w) => w.name))} share it` : `${count(winners)} share it`}
        </h1>
        <p style={{ fontSize: 27, lineHeight: 1.3, color: 'var(--on-2)' }}>{crew.length > 0 && crew.length <= 8 ? `${list(crew)}. Take a bow.` : `Thanks for playing ${view.quiz.name}.`}</p>
      </div>
      <div className="row pop" style={{ alignItems: 'flex-end' }}>
        {step(b, 250, '#FFF8E7', 112)}{step(a, 350, PIECE_COLOURS[2], 160)}{step(c, 200, '#FFF8E7', 112)}
      </div>
    </div>
  );
}
