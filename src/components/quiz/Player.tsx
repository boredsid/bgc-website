import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useCountdown, useQuizRoom, type RoomClient } from '../../lib/quiz-client';
import { cleanCode, placeName, scoreText, type AnswerMode, type PlayerView } from '../../lib/quiz-protocol';
import { Disc, Mic, points } from './pieces';

const API = (import.meta.env.PUBLIC_WORKER_URL || 'https://api.boardgamecompany.in').replace(/\/$/, '');
const NAME_KEY = 'bgc_quiz_name';
const SEAT_KEY = 'bgc_quiz_seat';
/** Long enough for any quiz. After that the same code is a different one. */
const SEAT_HOURS = 12;

interface Seat { code: string; token: string; name: string; at: number }

function readSeat(): Seat | null {
  try {
    const seat = JSON.parse(localStorage.getItem(SEAT_KEY) ?? 'null') as Seat | null;
    return seat && Date.now() - seat.at < SEAT_HOURS * 3_600_000 ? seat : null;
  } catch {
    return null;
  }
}
function remember(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  } catch { /* private mode: they can still play, but a reload starts again */ }
}
function newToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export default function Player() {
  const linked = cleanCode(new URLSearchParams(location.search).get('c') ?? '');
  const [seat, setSeat] = useState<Seat | null>(() => {
    const kept = readSeat();
    // A link to another quiz wins over the one this phone was in.
    return kept && (linked.length !== 4 || linked === kept.code) ? kept : null;
  });
  const [error, setError] = useState<string | null>(null);

  const room = useQuizRoom(
    seat && { api: API, code: seat.code, hello: async () => ({ type: 'join', token: seat.token, name: seat.name }) },
    seat ? `${seat.code}:${seat.token}` : '',
  );
  const { view, refusal } = room;
  useAwake(seat !== null && view !== null && view.phase !== 'finished');

  useEffect(() => {
    // "Finished" and "no such quiz" both mean start again, with a reason.
    if (!seat || !refusal) return;
    setError(refusal.message);
    remember(SEAT_KEY, null);
    setSeat(null);
  }, [seat, refusal]);

  if (!seat) {
    return (
      <JoinForm
        code={linked} error={error}
        onJoin={(code, name) => {
          const next = { code, name, token: newToken(), at: Date.now() };
          remember(SEAT_KEY, JSON.stringify(next));
          remember(NAME_KEY, name);
          setError(null);
          setSeat(next);
        }}
      />
    );
  }
  if (!view || view.role !== 'player' || !room.client) {
    return <div className="ph dark"><div className="ph-in ph-body"><div className="ph-mid"><p className="ph-h1" role="status">Joining…</p></div></div></div>;
  }
  return <Game view={view} question={room.question} client={room.client} offline={room.status === 'retrying'} />;
}

// ---------------------------------------------------------------------------

function JoinForm({ code: linked, error, onJoin }: { code: string; error: string | null; onJoin: (code: string, name: string) => void }) {
  const [code, setCode] = useState(linked);
  const [name, setName] = useState(() => { try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; } });
  const [missing, setMissing] = useState<string | null>(null);
  const nameBox = useRef<HTMLInputElement>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 4) return setMissing('Type the four letters on the big screen.');
    if (!/[\p{L}\p{N}]/u.test(name)) { setMissing('Type your name.'); nameBox.current?.focus(); return; }
    onJoin(code, name.trim());
  }

  return (
    <form className="ph dark" onSubmit={submit} noValidate>
      <div className="ph-in col" style={{ gap: 20, padding: '32px 24px 26px', flex: 1 }}>
        <div className="g" style={{ fontWeight: 700, fontSize: 20 }}>Board Game Company</div>
        <div className="col" style={{ gap: 8, marginTop: 14 }}>
          <h1 className="ph-h1" style={{ fontSize: 36 }}>Join the quiz</h1>
          <p style={{ color: 'var(--on-felt)' }}>Type the four letters on the big screen.</p>
        </div>
        <label className="code">
          <span className="sr" style={{ height: 1, border: 0 }}>Four-letter code</span>
          {[0, 1, 2, 3].map((i) => <span key={i} aria-hidden="true" className={i === Math.min(code.length, 3) && code.length < 4 ? 'next' : ''}>{code[i] ?? ''}</span>)}
          <input
            value={code} autoFocus={linked.length !== 4} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={8}
            onChange={(e) => { const next = cleanCode(e.target.value); setCode(next); setMissing(null); if (next.length === 4) nameBox.current?.focus(); }}
          />
        </label>
        <div className="col" style={{ gap: 8 }}>
          <label htmlFor="quiz-name" style={{ fontWeight: 700 }}>Your name</label>
          <input id="quiz-name" ref={nameBox} className="field" value={name} maxLength={24} autoComplete="given-name" autoFocus={linked.length === 4}
            onChange={(e) => { setName(e.target.value); setMissing(null); }} />
        </div>
        {(missing || error) && <p role="alert" style={{ background: 'var(--cream)', color: '#7F1D1D', borderRadius: 12, padding: '10px 14px', fontWeight: 600 }}>{missing ?? error}</p>}
        <button className="btn hot">Join the quiz</button>
        <p style={{ color: 'var(--on-felt)', marginTop: 'auto', fontSize: 15 }}>
          No app and no sign-up. If your phone locks or drops off, open this page again and you&rsquo;re straight back in.
        </p>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------

interface GameProps { view: PlayerView; question: string | null; client: RoomClient; offline: boolean }

function Game({ view, question, client, offline }: GameProps) {
  const { me, round, phase } = view;
  return (
    <div className="ph">
      {offline && <div className="notice" role="status">Connection lost. Getting you back in…</div>}
      <header className="ph-head">
        <div className="ph-in">
          <Disc team={me.team} size={42} />
          <div className="grow">
            <div className="name">{me.name}</div>
            <div className="sub">{round && phase !== 'finished' ? `Round ${round.number} · ${round.label}` : view.quiz.name}</div>
          </div>
          <div className="score num" aria-label={points(me.team.score)}>{scoreText(me.team.score)}</div>
        </div>
      </header>
      <div className="ph-in ph-body">
        {phase === 'lobby' && <Middle title={`You're in, ${me.name}`}>Look for your name on the big screen. {me.teams > 1 ? `${me.teams}\u00a0people have joined.` : ''}</Middle>}
        {phase === 'round_intro' && round && (
          <Middle eyebrow={`Round ${round.number} of ${round.total}`} title={round.label}>{HOW_IT_WORKS[round.mode]}</Middle>
        )}
        {phase === 'question' && question && <Question key={question} view={view} question={question} client={client} />}
        {phase === 'scores' && <Standing view={view} />}
        {phase === 'finished' && <Standing view={view} final />}
      </div>
    </div>
  );
}

const HOW_IT_WORKS: Record<AnswerMode, string> = {
  phones: 'Everyone answers here, at the same time.',
  buzz: 'Your phone is a buzzer. Press it first, then say the answer out loud.',
  aloud: 'Say your answer out loud when it’s your turn. Your phone tells you when.',
};

function Middle({ title, eyebrow, picture, children }: { title: string; eyebrow?: string; picture?: ReactNode; children?: ReactNode }) {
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

function Standing({ view, final = false }: { view: PlayerView; final?: boolean }) {
  const { team, tied_with, teams } = view.me;
  const won = final && team.place === 1 && team.score > 0;
  return (
    <div className="ph-mid" role="status">
      <div className={`tile ${team.place === 1 && team.score > 0 ? 'y' : ''} col pop`} style={{ padding: '26px 34px', gap: 6, minWidth: 230 }}>
        <span className="g" style={{ fontSize: 20, fontWeight: 600 }}>{won ? (tied_with ? 'You share the win' : 'You won') : final ? 'You finished' : 'You are'}</span>
        <span className="g num" style={{ fontSize: 84, fontWeight: 700, lineHeight: 1, letterSpacing: '-.04em' }}>{placeName(team.place)}</span>
        <span style={{ fontSize: 17 }}>{points(team.score)}</span>
      </div>
      <p className="muted" style={{ maxWidth: 320 }}>
        {tied_with > 0 ? `Level with ${tied_with} ${tied_with === 1 ? 'other person' : 'others'}, out of ${teams}.` : `Out of ${teams}.`}{' '}
        {final ? `Thanks for playing ${view.quiz.name}.` : 'The next round starts soon.'}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Question({ view, question, client }: { view: PlayerView; question: string; client: RoomClient }) {
  const left = useCountdown(view, client);
  const { question: q, round, stage, timer } = view;
  const body = view.reveal ? <Result view={view} />
    : round!.mode === 'buzz' ? <Buzzer view={view} question={question} client={client} />
      : round!.mode === 'aloud' ? <Turn view={view} />
        : <Answer view={view} question={question} client={client} />;
  return (
    <>
      {q && (
        <>
          <div className="row g" style={{ justifyContent: 'space-between', gap: 12, fontWeight: 700 }}>
            <span>Question {q.number} of {q.total}</span>
            {left !== null && stage === 'open' && (
              <span className="num" style={{ fontSize: 20, color: left <= 5 ? '#9A3F05' : undefined }}>
                {timer?.deadline === null ? 'Paused' : `${left} ${left === 1 ? 'second' : 'seconds'}`}
              </span>
            )}
          </div>
          {!view.reveal && q.image_url && <img className="ph-img" src={q.image_url} alt="Picture for this question" />}
          {q.prompt && <p className="ph-q">{q.prompt}</p>}
        </>
      )}
      {body}
    </>
  );
}

function Answer({ view, question, client }: { view: PlayerView; question: string; client: RoomClient }) {
  const { question: q, answer, stage } = view;
  const [text, setText] = useState(answer?.text ?? '');
  const [option, setOption] = useState<number | null>(answer?.option ?? null);
  const draft = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(draft.current), []);
  const locked = answer?.locked ?? false;
  const picked = locked ? (answer?.option ?? null) : option;

  if (stage === 'reading' && !q?.options) return <Middle title="Get ready">You can type as soon as the host opens answers.</Middle>;
  if (stage === 'checking') {
    const mine = answer && (answer.option !== null ? q?.options?.[answer.option] : answer.text);
    return <Middle title={mine ? `You said ${mine}` : 'No answer sent'}>The answer is coming up.</Middle>;
  }

  if (q?.options) {
    const open = stage === 'open' && !locked;
    return (
      <>
        <div className="col" style={{ gap: 12 }} role="group" aria-label="Options">
          {q.options.map((label, i) => (
            <button key={i} type="button" className="opt" aria-pressed={picked === i} disabled={!open}
              onClick={() => { setOption(i); client.send({ type: 'draft', question, option: i }); }}>
              <span className="letter" aria-hidden="true">{'ABCDEF'[i]}</span><span className="grow">{label}</span>
            </button>
          ))}
        </div>
        {stage === 'reading' ? <p className="muted" role="status">Answers open in a moment.</p>
          : locked ? <p className="panel" role="status"><b>Locked in.</b> Waiting for everyone else.</p>
            : (
              <>
                <button type="button" className="btn hot" disabled={option === null} onClick={() => client.send({ type: 'lock', question, option: option! })}>
                  {option === null ? 'Pick one' : `Lock in ${'ABCDEF'[option]}`}
                </button>
                <p className="muted">You can change it until you lock it in. If time runs out first, we send what&rsquo;s picked.</p>
              </>
            )}
      </>
    );
  }

  if (locked) return <Middle title={`Locked in: ${answer!.text}`}>Waiting for everyone else.</Middle>;
  return (
    <form className="col" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); clearTimeout(draft.current); if (text.trim()) client.send({ type: 'lock', question, text }); }}>
      <label htmlFor="quiz-answer" style={{ fontWeight: 700 }}>Your answer</label>
      <input
        id="quiz-answer" className="field big" value={text} maxLength={120} autoFocus autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="send"
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          clearTimeout(draft.current);
          draft.current = setTimeout(() => client.send({ type: 'draft', question, text: next }), 250);
        }}
      />
      <button className="btn hot" disabled={!text.trim()}>Lock it in</button>
      <p className="muted">If time runs out first, we send what&rsquo;s in the box. Spelling doesn&rsquo;t have to be perfect.</p>
    </form>
  );
}

function Buzzer({ view, question, client }: { view: PlayerView; question: string; client: RoomClient }) {
  const { buzz } = view;
  const [pressed, setPressed] = useState(false);
  const live = buzz?.state === 'live';
  const press = useRef(() => {});
  press.current = () => {
    if (!live || pressed) return;
    client.send({ type: 'buzz', question, at: client.now() });
    setPressed(true);
    navigator.vibrate?.(40);
  };

  useEffect(() => {
    setPressed(false);
    if (!live) return;
    navigator.vibrate?.(60);
    const key = (e: KeyboardEvent) => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press.current(); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [live]);

  if (!buzz) return <Middle title="Hands off the buzzers">The answer is coming up.</Middle>;
  if (buzz.state === 'first') return <Middle picture={<div className="mic pop"><Mic /></div>} title="You're first. Say it out loud">Nothing to type. The host is listening.</Middle>;
  if (buzz.state === 'out') return <Middle title="You sit out the rest of this one">You&rsquo;ve had your go. The others can still buzz.</Middle>;
  if (buzz.state === 'line' || buzz.state === 'other') {
    return (
      <Middle title={`${buzz.first} got there first`}>
        {buzz.state === 'line'
          ? `You're ${buzz.place === 1 ? 'next' : placeName(buzz.place)} in line, ${(buzz.gap_ms / 1000).toFixed(2)} s behind. If they're wrong, ${buzz.place === 1 ? "it's your turn" : 'it moves along'}.`
          : "If they're wrong, you may get another chance."}
      </Middle>
    );
  }
  return (
    <div className="ph-mid">
      <button type="button" className={`buzz ${pressed ? 'down' : ''}`} disabled={!live}
        // On the way down, not on release: that's the moment that counts.
        onPointerDown={(e) => { e.preventDefault(); press.current(); }}
        onClick={() => press.current()}>
        {live ? 'BUZZ' : 'Wait'}
      </button>
      <p className="g" style={{ fontWeight: 700, fontSize: 20 }} role="status">
        {pressed ? 'Checking who was first…' : live ? 'Know it? Hit it' : 'Buzzers open when the host finishes reading'}
      </p>
    </div>
  );
}

function Turn({ view }: { view: PlayerView }) {
  const { turn } = view;
  if (!turn) return <Middle title="Nobody got it">The answer is coming up.</Middle>;
  if (turn.you) return <Middle picture={<div className="mic pop"><Mic /></div>} title="Your turn. Say it out loud">Nothing to press. The host is listening.</Middle>;
  return (
    <Middle title={`${turn.name} is answering`}>
      Put your phone down and listen.{turn.away === 1 ? " If they miss, you're next." : ''}
    </Middle>
  );
}

function Result({ view }: { view: PlayerView }) {
  const r = view.reveal!;
  const mine = view.answer && (view.answer.option !== null ? view.question?.options?.[view.answer.option] : view.answer.text);
  const title = r.right ? 'Right' : r.right === false ? 'Not this time' : view.round!.mode === 'phones' ? 'No answer sent' : 'The answer';
  return (
    <div className="col" style={{ gap: 14 }} role="status">
      <div className={`tile ${r.right ? 'y' : ''} col pop`} style={{ padding: '22px 24px', gap: 6 }}>
        <span className="g" style={{ fontSize: 21, fontWeight: 600 }}>{title}</span>
        {r.points !== 0 && <span className="g num" style={{ fontSize: 80, fontWeight: 700, lineHeight: 0.95, letterSpacing: '-.04em' }}>{r.points > 0 ? `+${r.points}` : `−${-r.points}`}</span>}
        <p style={{ fontSize: 18, overflowWrap: 'anywhere' }}><b>{r.answer}</b>{mine && !r.right ? `. You said ${mine}.` : ''}</p>
      </div>
      <div className="panel row" style={{ gap: 14 }}>
        <span className="g num" style={{ fontSize: 32, fontWeight: 700 }}>{placeName(view.me.team.place)}</span>
        <span className="grow">{view.me.tied_with > 0 ? `Level with ${view.me.tied_with === 1 ? '1 other' : `${view.me.tied_with} others`}` : `Out of ${view.me.teams}`}, on {points(view.me.team.score)}</span>
      </div>
    </div>
  );
}

/** Stops the phone locking itself in the middle of a question. */
function useAwake(on: boolean): void {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then((l) => { if (done) void l.release(); else lock = l; }, () => { /* low battery, or not allowed */ });
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => { done = true; document.removeEventListener('visibilitychange', ask); void lock?.release(); };
  }, [on]);
}
