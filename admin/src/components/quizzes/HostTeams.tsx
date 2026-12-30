import { useEffect, useState } from 'react';
import { Pencil, Play, Square, UserX, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MAX_TEAM_NAME, scoreText, type HostView } from '@/lib/quizProtocol';
import { cn } from '@/lib/utils';
import { BigButton, Disc, type Send } from './HostParts';

const field = 'h-[48px] rounded-[10px] border border-[#CDBFA9] bg-white px-3 text-[16px] font-semibold';

/** The clue board: tap the square the team calls out, then the big button shows it. */
export function BoardPicker({ view, send, picked, onPick }: { view: HostView; send: Send; picked: string | null; onPick: (id: string) => void }) {
  const [changing, setChanging] = useState(false);
  const board = view.board!;
  const team = view.teams.find((t) => t.id === board.picker);
  return (
    <>
      <section className="fr-card-needs p-4 space-y-3">
        <div className="flex items-center gap-3">
          <Disc team={team} size={46} />
          <div className="flex-1 min-w-0"><p className="text-[15px] text-[#5E574C]">Picking now</p><p className="sg text-[23px] font-bold leading-tight break-words">{team?.name ?? 'Nobody'}</p></div>
          {!changing && <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => setChanging(true)}>Change</Button>}
        </div>
        {changing && (
          <select aria-label="Who picks" autoFocus className={cn(field, 'w-full')} value={board.picker ?? ''}
            onChange={(e) => { send({ type: 'picker', team: e.target.value }); setChanging(false); }}>
            {view.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </section>
      <p className="text-[16px]">They say it out loud and you tap it.</p>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${board.columns.length}, minmax(0, 1fr))` }}>
        {board.columns.map((c, i) => (
          <div key={i} className="flex flex-col gap-1.5">
            <p className="min-h-[38px] flex items-end justify-center text-center text-[14px] lg:text-[16px] font-semibold leading-tight break-words hyphens-auto">{c.name}</p>
            {c.squares.map((sq, k) => sq ? (
              <button key={sq.id} type="button" aria-pressed={picked === sq.id} aria-label={`${c.name} for ${sq.value}`} onClick={() => onPick(sq.id)}
                className={cn('sg h-[52px] rounded-[10px] border text-[19px] font-bold tabular-nums cursor-pointer', picked === sq.id ? 'bg-[#1A1A1A] border-[#1A1A1A] text-white' : 'bg-white border-[#CDBFA9] hover:bg-[#FBF7F1]')}>{sq.value}</button>
            ) : <span key={k} className="h-[52px] rounded-[10px] border border-dashed border-[#CDBFA9]" />)}
          </div>
        ))}
      </div>
    </>
  );
}

/** They say their bet, the host types it. */
export function WagerForm({ view, send }: { view: HostView; send: Send }) {
  const [points, setPoints] = useState('');
  const team = view.teams.find((t) => t.id === view.wagering);
  const most = view.max_wager ?? 0;
  const bet = Number(points);
  const ok = Number.isInteger(bet) && bet >= 1 && bet <= most;
  return (
    <form className="fr-card-needs p-4 space-y-3" onSubmit={(e) => { e.preventDefault(); if (ok) send({ type: 'wager', step: view.step, points: bet }); }}>
      <div className="flex items-center gap-3">
        <Disc team={team} size={46} />
        <div className="min-w-0"><p className="text-[15px] text-[#5E574C]">Secret wager</p><p className="sg text-[23px] font-bold leading-tight break-words">{team?.name}</p></div>
      </div>
      <p className="text-[16px]">Ask how much they bet, from 1 to {most}. They have {scoreText(team?.score ?? 0)}. The clue comes up once they’ve bet, and only they get to answer it.</p>
      <label className="block text-[15px] font-semibold" htmlFor="wager">Their bet</label>
      <div className="flex gap-2">
        <input id="wager" inputMode="numeric" autoFocus value={points} onChange={(e) => setPoints(e.target.value.replace(/\D/g, '').slice(0, 4))} className={cn(field, 'flex-1 min-w-0 text-[20px] tabular-nums')} />
        <Button type="button" variant="outline" className="min-h-[48px]" onClick={() => setPoints(String(most))}>Most, {most}</Button>
      </div>
      {bet > most && <p className="text-[15px] font-semibold text-[#9A3F05]" role="alert">The most they can bet is {most}.</p>}
      <BigButton tone="go" type="submit" disabled={!ok}>{ok ? `Bet ${bet} and show the clue` : 'Type their bet'}</BigButton>
    </form>
  );
}

/** Level at the end: play one more question, just for them. */
export function TieCard({ view, send }: { view: HostView; send: Send }) {
  if (!view.can_break_tie) return null;
  const list = view.teams;
  const first = list.find((t, i) => t.place <= 3 && list[i + 1]?.place === t.place);
  const level = list.filter((t) => t.place === first?.place);
  const who = level.length > 3 ? `${level.length} are` : `${level.slice(0, -1).map((t) => t.name).join(', ')} and ${level[level.length - 1]?.name} are`;
  return (
    <section className="fr-card-needs p-4 space-y-3">
      <div><p className="sg text-[20px] font-bold leading-tight">{who} {view.tie ? 'still level' : `level${first && first.place > 1 ? ` for place ${first.place}` : ''}`}</p>
        <p className="text-[15px] text-[#5E574C]">One question, closest number wins. It settles their places and gives no points.</p></div>
      <Button variant="outline" className="w-full min-h-[50px]" onClick={() => send({ type: 'tie_break', step: view.step })}>{view.tie ? 'Play another tie-break' : 'Play a tie-break'}</Button>
    </section>
  );
}

/** Inside "People and scores", for one side: its name, and who plays together. */
export function TeamPeople({ team, view, send }: { team: HostView['teams'][number]; view: HostView; send: Send }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(team.name);
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => setName(team.name), [team.name]);
  const several = team.members.length > 1;
  const elsewhere = view.teams.filter((t) => t.id !== team.id);
  const move = (player: string, to: string) => { if (to !== team.id) send({ type: 'move', player, team: to || null }); };
  return (
    <section className="space-y-3 border-t border-[#E8DECF] pt-3">
      {naming ? (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { send({ type: 'rename', team: team.id, name }); setNaming(false); } }}>
          <Input aria-label="Name" autoFocus value={name} maxLength={MAX_TEAM_NAME} onChange={(e) => setName(e.target.value)} className="h-[48px] flex-1" />
          <Button type="submit" className="min-h-[48px]" disabled={!name.trim()}>Save</Button>
        </form>
      ) : <Button variant="outline" className="min-h-[44px]" onClick={() => setNaming(true)}><Pencil />Change the name</Button>}

      {!several && elsewhere.length > 0 && team.members.map((p) => (
        <div key={p.id} className="space-y-1.5">
          <label htmlFor="plays-with" className="block text-[15px] font-semibold">Playing with</label>
          <select id="plays-with" className={cn(field, 'w-full')} value="" onChange={(e) => move(p.id, e.target.value)}>
            <option value="">Nobody, on their own</option>
            {elsewhere.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {team.score !== 0 && <p className="text-[14px] text-[#5E574C]">If they join someone, their own {scoreText(team.score)} points don&rsquo;t go with them.</p>}
        </div>
      ))}
      {several && (
        <ul className="space-y-2">
          {team.members.map((p) => (
            <li key={p.id} className="flex items-center gap-2 text-[16px]">
              <span className="flex-1 min-w-0 truncate font-semibold">{p.name}{!p.online && <span className="font-normal text-[#5E574C]"> · dropped off</span>}</span>
              {leaving === p.id ? (
                <><Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => setLeaving(null)}>Keep</Button><Button size="sm" variant="destructive" className="min-h-[44px]" onClick={() => send({ type: 'remove_player', player: p.id })}>Take out</Button></>
              ) : (
                <>
                  <select aria-label={`Who ${p.name} plays with`} className={cn(field, 'h-[44px] max-w-[170px] text-[15px]')} value={team.id} onChange={(e) => move(p.id, e.target.value)}>
                    <option value={team.id}>{team.name}</option>
                    <option value="">On their own</option>
                    {elsewhere.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <Button size="icon" variant="ghost" aria-label={`Take ${p.name} out`} onClick={() => setLeaving(p.id)}><UserX /></Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const GROUPS = ['#FFD166', '#A8E6CF', '#C3A6FF', '#9CC9FF'];

/** A wall's solution, for the host alone. */
export function WallKey({ groups }: { groups: Array<{ link: string; words: string[] }> }) {
  return (
    <section className="rounded-[12px] bg-[#1F5048] text-white p-4 space-y-2.5">
      <p className="text-[15px] text-[#CFE3DE]">Only you can see this</p>
      {groups.map((g, i) => (
        <div key={i} className="flex gap-3"><span aria-hidden="true" className="mt-1.5 size-3.5 rounded-[4px] shrink-0" style={{ background: GROUPS[i] }} />
          <div><p className="sg text-[18px] font-bold leading-tight">{g.link}</p><p className="text-[15px] text-[#CFE3DE]">{g.words.join(', ')}</p></div></div>
      ))}
    </section>
  );
}

/** How everyone is getting on with their wall. */
export function WallProgress({ view }: { view: HostView }) {
  return (
    <ul className="space-y-1.5">
      {(view.walls ?? []).map((w) => {
        const team = view.teams.find((t) => t.id === w.team);
        return (
          <li key={w.team} className="flex items-center gap-2.5 text-[15px]">
            <Disc team={team} size={26} /><span className="flex-1 min-w-0 truncate">{team?.name}</span>
            <span className="tabular-nums text-[#5E574C]">{view.part === 'links' ? (w.done ? 'Links in' : 'Still typing') : w.done ? 'Done' : `${w.found} of 4`}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function SoundCard({ view, send }: { view: HostView; send: Send }) {
  if (!view.sound || view.stage === 'wager') return null;
  const { playing } = view.sound;
  return (
    <section className="fr-card p-4 flex items-center gap-3">
      <Volume2 className="h-6 w-6 shrink-0" />
      <div className="flex-1 min-w-0"><p className="text-[16px] font-semibold">This one has a sound</p><p className="text-[15px] text-[#5E574C]">It plays on the big screen. On a call, share that window with its sound on.</p></div>
      {playing ? <Button variant="outline" className="min-h-[48px]" onClick={() => send({ type: 'sound', play: false })}><Square />Stop</Button> : <Button className="min-h-[48px]" onClick={() => send({ type: 'sound', play: true })}><Play />Play</Button>}
    </section>
  );
}

/** Clues or letters, as the host sees them: everything, with what's up marked. */
export function HostPuzzle({ view }: { view: HostView }) {
  const q = view.question!;
  if (q.letters) return <p className="sg text-[26px] font-bold tracking-[.12em] break-words">{q.letters}</p>;
  if (!q.clues) return null;
  return (
    <ol className="space-y-1.5">
      {q.clues.map((c, i) => {
        const up = i < q.shown;
        return (
          <li key={i} className={cn('flex items-center gap-3 rounded-[10px] border px-3 py-2 text-[16px]', up ? 'bg-white border-[#CDBFA9] font-semibold' : 'border-dashed border-[#CDBFA9] text-[#5E574C]')}>
            <span className="flex-1 min-w-0 break-words">{c}</span>
            <span className="text-[14px] tabular-nums whitespace-nowrap">{up ? (i === q.shown - 1 && view.stage === 'open' ? `showing, ${q.ladder?.[i]} points` : `${q.ladder?.[i]}`) : `not yet, ${q.ladder?.[i]}`}</span>
          </li>
        );
      })}
    </ol>
  );
}
