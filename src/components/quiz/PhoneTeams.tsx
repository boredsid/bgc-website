import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RoomClient, RoomSnapshot } from '../../lib/quiz-client';
import { MAX_TEAM_NAME, type PlayerView } from '../../lib/quiz-protocol';
import { Disc, list, Middle } from './pieces';

type Problem = RoomSnapshot['problem'];
const Oops = ({ problem }: { problem: Problem }) => (problem ? <p role="alert" style={{ color: '#7F1D1D', fontWeight: 600 }}>{problem.message}</p> : null);

/** A problem from before this opened isn't about this. */
function useFresh(problem: Problem): Problem {
  const [seen] = useState(problem?.id ?? 0);
  return problem && problem.id > seen ? problem : null;
}

/** Before the start: you're in, on your own, until you join somebody or they join you. */
export function Lobby({ view, client, problem, onBrowse }: { view: PlayerView; client: RoomClient; problem: Problem; onBrowse: () => void }) {
  const { me } = view;
  const [naming, setNaming] = useState(false);
  const together = me.members.length > 0;
  // A nudge for the person who was joined, who is probably looking elsewhere.
  const before = useRef(me.members.length);
  useEffect(() => {
    if (me.members.length > before.current) navigator.vibrate?.(60);
    before.current = me.members.length;
    if (!me.members.length) setNaming(false);
  }, [me.members.length]);

  if (!together) {
    return (
      <>
        <Middle title={`You're in, ${me.name}`} picture={<Disc team={me.team} size={96} />}>
          You&rsquo;re playing on your own. Look for your name on the big screen.
        </Middle>
        {me.teams > 1 && (
          <div className="col" style={{ gap: 10 }}>
            <button type="button" className="btn" onClick={onBrowse}>Join a friend</button>
            <p className="muted" style={{ fontSize: 15, textAlign: 'center' }}>Playing together? One of you stays put and the rest tap this.</p>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <Middle title={me.team.name} picture={<Disc team={me.team} size={104} />}>
        You&rsquo;re with {list(me.members)}. This is your piece on the big screen, and you all send in one answer.
      </Middle>
      {naming ? <NameTeam now={me.team.name} client={client} problem={problem} onDone={() => setNaming(false)} /> : (
        <div className="col" style={{ gap: 10 }}>
          <button type="button" className="btn" onClick={() => setNaming(true)}>Change the team name</button>
          <button type="button" className="link" onClick={() => client.send({ type: 'leave_team' })}>Play on my own instead</button>
        </div>
      )}
    </>
  );
}

function NameTeam({ now, client, problem, onDone }: { now: string; client: RoomClient; problem: Problem; onDone: () => void }) {
  const [name, setName] = useState('');
  const [before] = useState(now);
  const fresh = useFresh(problem);
  // Done once it changes, whoever on the team changed it.
  useEffect(() => { if (now !== before) onDone(); }, [now]);
  function save(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) client.send({ type: 'name_team', name });
  }
  return (
    <form className="col" style={{ gap: 10 }} onSubmit={save}>
      <label htmlFor="quiz-team" style={{ fontWeight: 700 }}>Team name</label>
      <input id="quiz-team" className="field" autoFocus value={name} maxLength={MAX_TEAM_NAME} placeholder={now} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      <Oops problem={fresh} />
      <button className="btn hot" disabled={!name.trim()}>Save</button>
      <button type="button" className="link" onClick={onDone}>Keep {now}</button>
    </form>
  );
}

const SEARCH_FROM = 9;

/** Everyone there is to join: teams first, then people on their own. */
export function JoinFriend({ view, client, problem, onClose }: { view: PlayerView; client: RoomClient; problem: Problem; onClose: () => void }) {
  const { others } = view;
  const [find, setFind] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const fresh = useFresh(problem);

  // The room only sends the list to phones that ask, and has to be asked again after a dropped connection.
  useEffect(() => { if (!view.others) client.send({ type: 'browse', on: true }); }, [view, client]);
  useEffect(() => () => client.send({ type: 'browse', on: false }), [client]);
  useEffect(() => { setPicked(null); }, [problem?.id]);

  const wanted = find.trim().toLowerCase();
  const shown = (others ?? []).filter((o) => [o.name, ...o.members].some((n) => n.toLowerCase().includes(wanted)));
  return (
    <>
      <h1 className="ph-h1" style={{ paddingTop: 4 }}>Who are you with?</h1>
      {(others?.length ?? 0) >= SEARCH_FROM && (
        <input className="field" type="search" aria-label="Find a name" placeholder="Find a name" value={find} autoComplete="off" onChange={(e) => setFind(e.target.value)} />
      )}
      <Oops problem={fresh} />
      {shown.map((o) => (
        <button key={o.id} type="button" className="opt" disabled={picked !== null} aria-pressed={picked === o.id} onClick={() => { setPicked(o.id); client.send({ type: 'team', team: o.id }); }}>
          <Disc team={o} size={38} />
          <span className="grow">
            {o.name}
            {o.members.length > 0 && <span style={{ display: 'block', font: '500 15px/1.35 Inter, sans-serif', opacity: 0.75 }}>{list(o.members)}</span>}
          </span>
        </button>
      ))}
      {others && !shown.length && <p className="muted" role="status">{wanted ? `Nobody called ${find.trim()} has joined yet.` : 'Nobody else has joined yet. Their names show up here as they do.'}</p>}
      <button type="button" className="btn" onClick={onClose}>Back</button>
    </>
  );
}
