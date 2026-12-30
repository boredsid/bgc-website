import { useEffect, useState } from 'react';
import { Pencil, UserX } from 'lucide-react';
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

/** Inside "People and scores", for one team: its name and who is on it. */
export function TeamPeople({ team, view, send }: { team: HostView['teams'][number]; view: HostView; send: Send }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(team.name);
  useEffect(() => setName(team.name), [team.name]);
  return (
    <section className="space-y-2.5 border-t border-[#E8DECF] pt-3">
      {naming ? (
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { send({ type: 'rename', team: team.id, name }); setNaming(false); } }}>
          <Input aria-label="Team name" autoFocus value={name} maxLength={MAX_TEAM_NAME} onChange={(e) => setName(e.target.value)} className="h-[48px] flex-1" />
          <Button type="submit" className="min-h-[48px]" disabled={!name.trim()}>Save</Button>
        </form>
      ) : <Button variant="outline" className="min-h-[44px]" onClick={() => setNaming(true)}><Pencil />Change the name</Button>}
      {view.teams_on && <PeopleList people={team.members} on={team.id} view={view} send={send} empty="Nobody is on this team now." />}
    </section>
  );
}

export function PeopleList({ people, on, view, send, empty }: { people: Array<{ id: string; name: string; online?: boolean }>; on: string | null; view: HostView; send: Send; empty?: string }) {
  const [leaving, setLeaving] = useState<string | null>(null);
  if (!people.length) return empty ? <p className="text-[15px] text-[#5E574C]">{empty}</p> : null;
  return (
    <ul className="space-y-2">
      {people.map((p) => (
        <li key={p.id} className="flex items-center gap-2 text-[16px]">
          <span className="flex-1 min-w-0 truncate font-semibold">{p.name}{p.online === false && <span className="font-normal text-[#5E574C]"> · dropped off</span>}</span>
          {leaving === p.id ? (
            <><Button size="sm" variant="outline" className="min-h-[44px]" onClick={() => setLeaving(null)}>Keep</Button><Button size="sm" variant="destructive" className="min-h-[44px]" onClick={() => send({ type: 'remove_player', player: p.id })}>Take out</Button></>
          ) : (
            <>
              <select aria-label={`Team for ${p.name}`} className={cn(field, 'h-[44px] max-w-[170px] text-[15px]')} value={on ?? ''} onChange={(e) => { if (e.target.value) send({ type: 'move', player: p.id, team: e.target.value }); }}>
                {!on && <option value="">Pick a team</option>}
                {view.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <Button size="icon" variant="ghost" aria-label={`Take ${p.name} out`} onClick={() => setLeaving(p.id)}><UserX /></Button>
            </>
          )}
        </li>
      ))}
    </ul>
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
