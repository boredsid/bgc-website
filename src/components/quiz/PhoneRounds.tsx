// The connecting wall and the pounce, on a phone.
import { useEffect, useRef, useState } from 'react';
import type { RoomClient } from '../../lib/quiz-client';
import type { PlayerView } from '../../lib/quiz-protocol';
import { clock, GROUP_COLOURS, list, Mic, Middle } from './pieces';

interface Props { view: PlayerView; question: string; client: RoomClient }

/**
 * A box the whole team types in. A teammate's words show up here, but never
 * while this phone is being typed on. `flush` sends what's waiting.
 */
function useShared(theirs: string, by: string | null, send: (text: string) => void) {
  const [text, setText] = useState(theirs);
  const typedAt = useRef(0);
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; text: string } | null>(null);
  const latest = useRef(send);
  latest.current = send;
  const flush = () => { if (waiting.current) { clearTimeout(waiting.current.timer); latest.current(waiting.current.text); waiting.current = null; } };
  useEffect(() => () => { if (waiting.current) clearTimeout(waiting.current.timer); }, []);
  useEffect(() => {
    if (by === null) return;
    const quiet = setTimeout(() => setText(theirs), Math.max(0, 700 - (Date.now() - typedAt.current)));
    return () => clearTimeout(quiet);
  }, [theirs, by]);
  const type = (next: string) => {
    typedAt.current = Date.now();
    setText(next);
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = { text: next, timer: setTimeout(flush, 250) };
  };
  return { text, type, flush };
}

export function Wall({ view, question, client, left }: Props & { left: number | null }) {
  const wall = view.wall;
  const [picked, setPicked] = useState(wall?.picked ?? []);
  const [wrong, setWrong] = useState(false);
  const misses = useRef(wall?.misses ?? 0);
  // Taps show at once here, and the room has the last word.
  useEffect(() => { setPicked(wall?.picked ?? []); }, [wall?.picked.join(), wall?.misses, wall?.found.length]);
  useEffect(() => {
    if (!wall || wall.misses <= misses.current) return;
    misses.current = wall.misses;
    navigator.vibrate?.([40, 60, 40]);
    setWrong(true);
    const id = setTimeout(() => setWrong(false), 1800);
    return () => clearTimeout(id);
  }, [wall?.misses]);

  if (view.stage === 'reading' || !wall) return <Middle title="Get ready">Sixteen tiles are coming up. Tap four that go together.</Middle>;
  if (wall.sent || view.stage === 'checking') return <Middle title={wall.sent ? 'Links sent' : 'Time’s up'}>{view.stage === 'checking' ? 'The groups are coming up.' : 'Waiting for everyone else.'}</Middle>;
  if (wall.linking) return <Links view={view} question={question} client={client} left={left} />;

  const time = left === null ? null : <span className="num" style={{ color: left <= 15 ? '#9A3F05' : undefined }}>{view.timer?.deadline === null ? 'Paused' : clock(left)}</span>;
  if (wall.tries === 0) {
    return <Middle title="Out of tries" eyebrow={left === null ? undefined : clock(left)}>You found {wall.found.length} groups. When the wall closes you&rsquo;ll see the rest, and you can still name what links them.</Middle>;
  }
  const tap = (i: number) => {
    setPicked((now) => (now.includes(i) ? now.filter((x) => x !== i) : [...now, i]));
    client.send({ type: 'tap', question, tile: i });
  };
  return (
    <>
      <div className="row g" style={{ justifyContent: 'space-between', gap: 12, fontWeight: 700, fontSize: 20 }}><h1 style={{ font: 'inherit' }}>Tap four that go together</h1>{time}</div>
      {wall.found.map((g) => (
        <div key={g.group} className="ph-group pop" style={{ background: GROUP_COLOURS[g.group] }}><b>{list(g.words)}</b></div>
      ))}
      <div className={`ph-tiles ${wrong ? 'shake' : ''}`}>
        {wall.tiles.map((t) => <button key={t.i} type="button" className="ph-tile" aria-pressed={picked.includes(t.i)} onClick={() => tap(t.i)}>{t.word}</button>)}
      </div>
      <p className="muted" role="status" style={{ minHeight: 22 }}>
        {wrong ? <b style={{ color: '#7F1D1D' }}>Those four don&rsquo;t go together.</b>
          : wall.last ? `${wall.last.by} ${wall.last.on ? 'tapped' : 'took back'} ${wall.last.word}. Your whole team is moving the same tiles.`
            : view.me.members.length ? 'Your whole team is moving the same tiles.' : ''}
      </p>
      {wall.tries !== null && (
        <div className="panel row" style={{ gap: 14, marginTop: 'auto' }}>
          <span className="grow"><b>{wall.tries} {wall.tries === 1 ? 'try' : 'tries'} left</b><br />Two groups to go, so wrong guesses count now</span>
          <span className="ph-tries" aria-hidden="true">{[0, 1, 2].map((i) => <i key={i} className={i < wall.tries! ? '' : 'x'} />)}</span>
        </div>
      )}
    </>
  );
}

function Links({ view, question, client, left }: Props & { left: number | null }) {
  const wall = view.wall!;
  const early = view.part === 'wall';
  const flushes = useRef<Record<number, () => void>>({});
  return (
    <form className="col" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); Object.values(flushes.current).forEach((f) => f()); client.send({ type: 'lock', question }); }}>
      <div className="row g" style={{ justifyContent: 'space-between', gap: 12, fontWeight: 700, fontSize: 20 }}>
        <h1 style={{ font: 'inherit' }}>{early ? 'All four found. Now, what links them?' : 'What links each of these?'}</h1>
        {left !== null && <span className="num">{clock(left)}</span>}
      </div>
      {wall.found.map((g, i) => (
        <LinkBox key={g.group} group={g.group} words={g.words} text={wall.links[g.group]} first={i === 0 && !view.me.members.length}
          by={view.me.members.length ? 'a teammate' : null}
          send={(text) => client.send({ type: 'draft', question, text, slot: g.group })}
          onFlush={(f) => { flushes.current[g.group] = f; }} />
      ))}
      <button className="btn hot">{view.me.members.length ? 'Send our links' : 'Send my links'}</button>
      <p className="muted">Leave a box empty if you don&rsquo;t know. If time runs out first, we send what&rsquo;s there.</p>
    </form>
  );
}

function LinkBox({ group, words, text: theirs, by, first, send, onFlush }: { group: number; words: string[]; text: string; by: string | null; first: boolean; send: (text: string) => void; onFlush: (f: () => void) => void }) {
  const { text, type, flush } = useShared(theirs, by, send);
  onFlush(flush);
  return (
    <label className="ph-group" style={{ background: GROUP_COLOURS[group], display: 'block' }}>
      <b>{list(words)}</b>
      <input className="field" value={text} maxLength={120} autoFocus={first} autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="Type the link" onChange={(e) => type(e.target.value)} />
    </label>
  );
}

export function Pounce({ view, question, client }: Props) {
  const { answer, pounce, worth } = view;
  const { text, type, flush } = useShared(answer?.text ?? '', answer?.by ?? null, (t) => client.send({ type: 'draft', question, text: t }));
  if (answer?.locked) {
    return <Middle title={`Pounced: ${answer.text}`}>{answer.by ? `${answer.by} sent it. ` : ''}You&rsquo;ll find out when everyone does. You sit out the bounce.</Middle>;
  }
  if (!pounce) return null;
  if (!pounce.can) {
    return (
      <Middle title="This one comes to you first" picture={<div className="mic pop"><Mic /></div>}>
        Get your answer ready. Once the pounces are in, say it out loud. A miss costs you nothing.
      </Middle>
    );
  }
  const before = pounce.away;
  return (
    <>
      <form className="tile y col" style={{ padding: '18px 18px 20px', gap: 12 }}
        onSubmit={(e) => { e.preventDefault(); flush(); if (text.trim()) client.send({ type: 'lock', question, text }); }}>
        <b className="g" style={{ fontSize: 22 }}>Pounce now?</b>
        <p>Right is +{worth!.right}. Wrong is −{worth!.wrong}. Nobody sees what you wrote until the end.</p>
        <input className="field" aria-label="Your secret answer" value={text} maxLength={120} autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="send" onChange={(e) => type(e.target.value)} />
        <button className="btn hot" disabled={!text.trim()}>Pounce with this answer</button>
      </form>
      <div className="panel" style={{ marginTop: 'auto' }}>
        <b>Or do nothing</b><br />
        It goes to {pounce.first} first, out loud. {before > 1 ? `If they miss it passes on, and there are ${before} before you.` : 'If they miss, you’re next.'} The bounce costs nothing if you&rsquo;re wrong.
      </div>
    </>
  );
}
