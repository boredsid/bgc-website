import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useCountdown, useQuizRoom, type RoomClient } from '../../lib/quiz-client';
import { cleanCode, PIECE_COLOURS, scoreText, type AnswerMode, type ScreenView, type TeamView } from '../../lib/quiz-protocol';
import { Disc, list, Mic, points } from './pieces';
import { qrPath } from './qr';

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
        ? <Show view={view} client={room.client} offline={room.status === 'retrying'} />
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
      <Top view={view} middle={phase === 'question' && view.question ? `Question ${view.question.number} of ${view.question.total}` : view.quiz.theme ?? view.quiz.name} offline={offline} />
      <div className="s-main">
        <Fit on={`${view.round?.number}.${view.question?.number}.${view.stage}`}>{phase === 'round_intro' ? <Intro view={view} /> : <Question view={view} client={client} />}</Fit>
      </div>
      <Strip view={view} />
    </>
  );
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
      <span className="s-tag">{view.round ? `Round ${view.round.number} · ${view.round.label}` : view.quiz.name}</span>
      <span className="grow">{offline ? 'Reconnecting…' : middle}</span>
      {view.practice ? <b>Practice run</b> : <><b>{HOST}</b><span className="s-tag" style={{ letterSpacing: '.08em' }}>{view.code}</span></>}
    </div>
  );
}

/** The top eight, best first. Everyone else sees their own score on their phone. */
function Strip({ view }: { view: ScreenView }) {
  const on = view.buzz?.first ?? view.turn?.team ?? null;
  const best = view.teams.slice(0, 8);
  // Whoever has the floor is always in view.
  if (on && !best.some((t) => t.id === on)) best.splice(7, 1, view.teams.find((t) => t.id === on)!);
  return (
    <div className="s-strip">
      {best.filter(Boolean).map((t) => (
        <div key={t.id} className={`s-team num ${t.id === on ? 'on' : ''}`}>
          <Disc team={t} size={42} />
          <span style={{ minWidth: 0 }}><small>{t.name}</small>{scoreText(t.score)}</span>
        </div>
      ))}
    </div>
  );
}

function Lobby({ view }: { view: ScreenView }) {
  const { teams } = view;
  const roomy = teams.length <= 8;
  const shown = roomy ? teams : teams.slice(0, 30);
  return (
    <>
      <div className="s-top">
        <span className="s-tag">{view.quiz.name}</span>
        <span className="grow">{view.quiz.theme}</span>
        <b>{teams.length === 0 ? 'Nobody in yet' : `${teams.length} ${teams.length === 1 ? 'person' : 'people'} in`}</b>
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
        <div style={{ alignSelf: 'center', display: 'grid', gridTemplateColumns: roomy ? '1fr' : teams.length <= 20 ? '1fr 1fr' : '1fr 1fr 1fr', gap: roomy ? 8 : '10px 18px' }}>
          {!teams.length && <p style={{ fontSize: 30, fontWeight: 500, color: 'var(--on-2)', textAlign: 'center' }}>Names show up here as people join</p>}
          {shown.map((t) => (
            <div key={t.id} className="row pop" style={{ gap: 14, height: roomy ? 62 : 46, minWidth: 0, borderBottom: roomy ? '2px solid var(--dash)' : 0 }}>
              <Disc team={t} size={roomy ? 46 : 36} />
              <span style={{ fontSize: roomy ? 31 : 24, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
            </div>
          ))}
          {teams.length > shown.length && <b style={{ fontSize: 24 }}>and {teams.length - shown.length} more</b>}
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

const HOW: Record<AnswerMode, string> = {
  phones: 'Everyone answers on their phone, at the same time.',
  buzz: 'Your phone is a buzzer. First one in says the answer out loud.',
  aloud: 'One at a time, out loud. Miss it and it passes on.',
};

function Intro({ view }: { view: ScreenView }) {
  const r = view.round!;
  return (
    <div className="col pop" style={{ gap: 20 }}>
      <p style={{ fontSize: 34, fontWeight: 500, color: 'var(--on-2)' }}>Round {r.number} of {r.total}</p>
      <h1 style={{ fontSize: r.label.length > 24 ? 76 : 116, lineHeight: 1, letterSpacing: '-.035em', textWrap: 'balance' }}>{r.label}</h1>
      <p style={{ fontSize: 38, fontWeight: 500, lineHeight: 1.25, maxWidth: 980 }}>{HOW[r.mode]}</p>
      <p style={{ fontSize: 30, fontWeight: 700, color: 'var(--loud)' }}>
        {r.questions} {r.questions === 1 ? 'question' : 'questions'}, {points(r.points_right)} each{r.points_wrong ? `, ${r.points_wrong} off if you're wrong` : ''}
      </p>
    </div>
  );
}

const fontFor = (text: string, narrow: boolean): number => {
  const n = text.length * (narrow ? 1.7 : 1);
  return n <= 45 ? 72 : n <= 90 ? 60 : n <= 150 ? 50 : n <= 240 ? 41 : n <= 380 ? 33 : 27;
};

function Question({ view, client }: { view: ScreenView; client: RoomClient }) {
  const { question: q, reveal, round } = view;
  if (!q) return null;
  const options = q.options;
  if (reveal && !options) return <Answer view={view} />;
  // Options need the height, so the question gets a little less.
  const size = Math.min(fontFor(q.prompt, !!q.image_url), options ? (options.length > 4 ? 42 : 54) : 72);
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: q.image_url && q.prompt ? '1fr 1fr' : '1fr', gap: 34, alignItems: 'center', justifyItems: q.prompt ? 'stretch' : 'center' }}>
        {q.prompt && <h1 className="s-q" style={{ fontSize: size }}>{q.prompt}</h1>}
        {q.image_url && <img className="s-img" src={q.image_url} alt="" style={{ maxHeight: options ? 210 : 330, justifySelf: 'center' }} />}
      </div>
      {options && <Options view={view} options={options} />}
      {round!.mode === 'buzz' && !reveal && <Buzz view={view} />}
      {round!.mode === 'aloud' && !reveal && <Turn view={view} />}
      {round!.mode === 'phones' && !reveal && <Progress view={view} client={client} />}
      {reveal && options && <p style={{ fontSize: 30, fontWeight: 700 }}>{reveal.note ?? scoredLine(view)}</p>}
    </>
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
  const { stage, timer, locked, teams } = view;
  if (stage === 'reading') return <p style={{ fontSize: 32, fontWeight: 500, color: 'var(--on-2)' }}>Answers open in a moment</p>;
  if (stage === 'checking') return <p style={{ fontSize: 32, fontWeight: 700 }}>Checking answers</p>;
  const on = timer && left !== null ? Math.min(20, Math.ceil((left * 1000 / timer.total_ms) * 20)) : 0;
  return (
    <div className="row" style={{ gap: 26 }}>
      <div className="cubes" aria-hidden="true">{Array.from({ length: 20 }, (_, i) => <i key={i} className={i < on ? '' : 'x'} />)}</div>
      <b className="num" style={{ fontSize: 28, whiteSpace: 'nowrap' }}>{timer?.deadline === null ? 'Paused' : `${left} ${left === 1 ? 'second' : 'seconds'}`}</b>
      <span className="row" style={{ marginLeft: 'auto', gap: 10, fontSize: 25, fontWeight: 500, whiteSpace: 'nowrap' }}>
        {locked.length} of {teams.length} in <Discs ids={[...locked].reverse()} view={view} max={5} size={38} />
      </span>
    </div>
  );
}

const nameOf = (view: ScreenView, id: string | null | undefined) => view.teams.find((t) => t.id === id);

function Floor({ team, eyebrow, colour, children }: { team: TeamView; eyebrow: string; colour: string; children?: ReactNode }) {
  return (
    <div className="row pop" style={{ gap: 26 }}>
      <div className="tile row grow" style={{ height: 132, padding: '0 28px', gap: 22, background: colour }}>
        <Disc team={team} size={90} />
        <div className="grow">
          <div style={{ fontSize: 26, fontWeight: 500 }}>{eyebrow}</div>
          <div style={{ fontSize: team.name.length > 16 ? 40 : 52, fontWeight: 700, lineHeight: 1.1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{team.name}</div>
        </div>
      </div>
      {children}
    </div>
  );
}

function Buzz({ view }: { view: ScreenView }) {
  const first = nameOf(view, view.buzz?.first);
  if (!first) {
    return <p style={{ fontSize: 34, fontWeight: 700 }}>{view.stage === 'open' ? 'Buzzers are open' : view.stage === 'checking' ? 'Nobody got it' : <span style={{ color: 'var(--on-2)', fontWeight: 500 }}>Listen first</span>}</p>;
  }
  const line = view.buzz!.line.slice(0, 3);
  return (
    <Floor team={first} eyebrow="First to buzz" colour="var(--buzzed)">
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
  if (won.length === 1) return `${nameOf(view, won[0].team)?.name ?? 'One person'} gets ${points(won[0].points)}`;
  return same ? `${won.length} people get ${points(won[0].points)} each` : `${won.length} people got it`;
}

/** Typed, buzzed and spoken questions: the answer, then what everyone said. */
function Answer({ view }: { view: ScreenView }) {
  const r = view.reveal!;
  const picks = r.picks.slice(0, 8);
  const size = r.answer.length <= 14 ? 120 : r.answer.length <= 28 ? 84 : r.answer.length <= 60 ? 58 : 42;
  return (
    <>
      <div className="col pop" style={{ gap: 14 }}>
        {!picks.length && view.question!.prompt && <p style={{ fontSize: 30, fontWeight: 500, color: 'var(--on-2)', lineHeight: 1.25 }}>{view.question!.prompt}</p>}
        <h1 style={{ fontSize: picks.length ? Math.min(size, 104) : size, lineHeight: 1.02, letterSpacing: '-.035em', color: 'var(--loud)', overflowWrap: 'anywhere' }}>{r.answer}</h1>
        {r.note && <p style={{ fontSize: 29, fontWeight: 500, lineHeight: 1.28, maxWidth: 1100 }}>{r.note}</p>}
      </div>
      {picks.length > 0 ? (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(4, Math.max(2, picks.length))}, minmax(0, 1fr))`, gap: 16 }}>
          {picks.map((p) => (
            <div key={p.text} className={`tile s-pick ${p.right ? 'y' : 'faded'}`}>
              <b>{p.text}</b>
              {p.teams.length === 1
                ? <span className="row" style={{ gap: 9, fontSize: 24, fontWeight: 500, minWidth: 0 }}><Disc team={nameOf(view, p.teams[0]) ?? { name: '?', colour: 0 }} size={38} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nameOf(view, p.teams[0])?.name}</span></span>
                : <Discs ids={p.teams} view={view} max={5} size={38} />}
            </div>
          ))}
        </div>
      ) : <p style={{ fontSize: 34, fontWeight: 700 }}>{view.round!.mode === 'phones' ? 'Nobody answered' : scoredLine(view)}</p>}
    </>
  );
}

function Scores({ view }: { view: ScreenView }) {
  const r = view.round!;
  const shown = view.teams.slice(0, 10);
  const half = Math.ceil(shown.length / 2);
  const left = r.total - r.number;
  return (
    <>
      <Top view={view} middle={view.quiz.theme ?? view.quiz.name} />
      <div className="s-main" style={{ gap: 18 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
          <h1 style={{ fontSize: 56, lineHeight: 1, letterSpacing: '-.025em' }}>After round {r.number}</h1>
          <span style={{ fontSize: 27, color: 'var(--on-2)' }}>{left === 0 ? 'That was the last round' : left === 1 ? 'One round to go' : `${left} rounds to go`}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: `repeat(${half}, 88px)`, gridAutoFlow: 'column', gap: '10px 30px' }}>
          {shown.map((t) => (
            <div key={t.id} className={`s-rank num ${t.place === 1 && t.score > 0 ? 'top' : ''}`}>
              <span style={{ width: 40, fontSize: 32 }}>{t.place}</span>
              <Disc team={t} size={52} />
              <span className="grow" style={{ fontSize: 32, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
              <span style={{ fontSize: 40 }}>{scoreText(t.score)}</span>
            </div>
          ))}
        </div>
        {view.teams.length > shown.length && <p style={{ fontSize: 26, color: 'var(--on-2)' }}>Everyone else: your place is on your phone.</p>}
      </div>
      <div style={{ height: 26 }} />
    </>
  );
}

function Winners({ view }: { view: ScreenView }) {
  const [a, b, c] = view.teams;
  if (!a) return <Plain title="Thanks for playing" />;
  const winners = view.teams.filter((t) => t.place === 1);
  const step = (t: TeamView | undefined, height: number, colour: string, disc: number) => t && (
    <div className="col" style={{ alignItems: 'center', gap: 14, width: 270 }}>
      <Disc team={t} size={disc} />
      <div className="tile col num" style={{ width: '100%', height, alignItems: 'center', paddingTop: 22, background: colour, borderRadius: '22px 22px 0 0', borderBottom: 0, boxShadow: 'none', gap: 4, textAlign: 'center' }}>
        <span style={{ fontSize: disc > 120 ? 84 : 60, fontWeight: 700, lineHeight: 1 }}>{t.place}</span>
        <span style={{ fontSize: 28, fontWeight: 700, lineHeight: 1.1, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
        <span style={{ fontSize: 26, fontWeight: 500 }}>{points(t.score)}</span>
      </div>
    </div>
  );
  return (
    <div className="row" style={{ flex: 1, alignItems: 'flex-end', gap: 40, justifyContent: 'space-between' }}>
      <div className="col" style={{ gap: 18, alignSelf: 'center', width: 340 }}>
        <h1 style={{ fontSize: winners.length > 2 ? 46 : 60, lineHeight: 1.02, letterSpacing: '-.03em', overflowWrap: 'anywhere' }}>
          {winners.length === 1 ? `${a.name} wins it` : winners.length <= 3 ? `${list(winners.map((w) => w.name))} share it` : `${winners.length} people share it`}
        </h1>
        <p style={{ fontSize: 27, lineHeight: 1.3, color: 'var(--on-2)' }}>Thanks for playing {view.quiz.name}.</p>
      </div>
      <div className="row pop" style={{ alignItems: 'flex-end' }}>
        {step(b, 250, '#FFF8E7', 112)}{step(a, 350, PIECE_COLOURS[2], 160)}{step(c, 200, '#FFF8E7', 112)}
      </div>
    </div>
  );
}
