import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RoomClient, RoomSnapshot } from '../../lib/quiz-client';
import { MAX_TEAM_NAME, type PickerView } from '../../lib/quiz-protocol';
import { Disc, list } from './pieces';

/** After the name, in a team quiz: join a team or start one. */
export function PickTeam({ view, client, offline, problem }: { view: PickerView; client: RoomClient; offline: boolean; problem: RoomSnapshot['problem'] }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const none = view.teams.length === 0;
  const open = naming || none;
  useEffect(() => { setBusy(false); }, [problem?.id]);
  useEffect(() => { if (naming) box.current?.focus(); }, [naming]);

  function start(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return box.current?.focus();
    setBusy(true);
    client.send({ type: 'new_team', name });
  }

  return (
    <div className="ph">
      {offline && <div className="notice" role="status">Connection lost. Getting you back in…</div>}
      <header className="ph-head"><div className="ph-in"><h1 className="ph-h1" style={{ fontSize: 26, padding: '6px 0' }}>Hi {view.name}, who are you with?</h1></div></header>
      <div className="ph-in ph-body">
        {view.teams.map((t) => (
          <button key={t.id} type="button" className="opt" disabled={busy} onClick={() => { setBusy(true); client.send({ type: 'team', team: t.id }); }}>
            <Disc team={t} size={38} />
            <span className="grow">
              {t.name}
              <span className="muted" style={{ display: 'block', font: '500 15px/1.35 Inter, sans-serif' }}>{t.members.length ? list(t.members) : 'Nobody yet'}</span>
            </span>
          </button>
        ))}
        {open && view.can_start ? (
          <form className="col" style={{ gap: 10 }} onSubmit={start}>
            <label htmlFor="quiz-team" style={{ fontWeight: 700 }}>{none ? 'You’re first in. Name your team' : 'Name your team'}</label>
            <input id="quiz-team" ref={box} className="field" value={name} maxLength={MAX_TEAM_NAME} autoComplete="off" onChange={(e) => setName(e.target.value)} />
            <button className="btn hot" disabled={busy || !name.trim()}>Start this team</button>
            {!none && <button type="button" className="btn" onClick={() => setNaming(false)}>Back to the list</button>}
          </form>
        ) : view.can_start && (
          <button type="button" className="btn" style={{ borderStyle: 'dashed' }} onClick={() => setNaming(true)}>+ Start a new team</button>
        )}
        {problem && <p role="alert" style={{ color: '#7F1D1D', fontWeight: 600 }}>{problem.message}</p>}
        <p className="muted" style={{ fontSize: 15 }}>Everyone on a team can use their own phone, or share one. You all send in one answer.</p>
      </div>
    </div>
  );
}
