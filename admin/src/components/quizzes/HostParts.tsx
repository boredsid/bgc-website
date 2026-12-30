import { useState, type ReactNode } from 'react';
import { Check, Minus, Plus, UserX, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Disc as Piece, type Marked } from '@/lib/quizPieces';
import { scoreText, type HostAction, type HostView, type MarkGroup } from '@/lib/quizProtocol';
import { cn } from '@/lib/utils';
import { TeamPeople } from './HostTeams';

export type Send = (action: HostAction) => void;

export const Disc = ({ team, size = 28 }: { team: Marked | undefined; size?: number }) => <Piece team={team} size={size} />;

/** Names, up to four, then "and 3 more". */
export function names(view: HostView, ids: string[]): string {
  const all = ids.map((id) => view.teams.find((t) => t.id === id)?.name ?? '').filter(Boolean);
  if (all.length > 5) return `${all.slice(0, 4).join(', ')} and ${all.length - 4} more`;
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
}

export function Key({ children, light }: { children: ReactNode; light?: boolean }) {
  return <kbd aria-hidden="true" className={cn('hidden lg:inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-[6px] text-[13px] font-semibold font-sans', light ? 'bg-white/25' : 'bg-[#1A1A1A]/12')}>{children}</kbd>;
}

export function BigButton({ tone = 'plain', className, ...props }: React.ComponentProps<'button'> & { tone?: 'go' | 'right' | 'plain' }) {
  return (
    <button type="button" {...props}
      className={cn('sg min-h-[62px] w-full rounded-[14px] border px-3 text-[19px] leading-tight font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:cursor-default disabled:opacity-55 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#1A1A1A]',
        tone === 'go' ? 'bg-[#F47B20] border-[#F47B20] hover:bg-[#E16B12]' : tone === 'right' ? 'bg-[#2B6B61] border-[#2B6B61] text-white hover:bg-[#245A52]' : 'bg-white border-[#CDBFA9] hover:bg-[#FBF7F1]',
        className)} />
  );
}

/** It's known who goes first, but nobody has the floor: it's being read out, or pounces are open. */
export const notYet = (view: HostView) => view.part === 'pounce' || view.stage === 'reading';

/** Right / Wrong for whoever has the floor, buzzing or out loud. */
export function Judge({ view, send }: { view: HostView; send: Send }) {
  const id = notYet(view) ? undefined : view.buzz?.first ?? view.turn?.team;
  const team = view.teams.find((t) => t.id === id);
  if (!team) return null;
  const aloud = !!view.turn;
  const { right, wrong: off } = view.worth!;
  const eyebrow = view.wager !== null ? `Playing for ${view.wager}` : aloud ? 'Answering out loud' : view.buzz!.by ? `${view.buzz!.by} buzzed first` : 'Buzzed first';
  return (
    <section className="fr-card-needs p-4 space-y-3">
      <div className="flex items-center gap-3">
        <Disc team={team} size={48} />
        <div className="min-w-0"><p className="text-[15px] text-[#5E574C]">{eyebrow}</p><p className="sg text-[25px] font-bold leading-tight break-words">{team.name}</p></div>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <BigButton tone="right" onClick={() => send({ type: 'right', step: view.step })}><Check className="h-5 w-5" strokeWidth={3} />Right +{right}<Key light>R</Key></BigButton>
        <BigButton onClick={() => send({ type: 'wrong', step: view.step })}>{aloud && !off ? 'Pass it on' : <><X className="h-5 w-5" strokeWidth={3} />Wrong{off ? ` −${off}` : ''}</>}<Key>W</Key></BigButton>
      </div>
    </section>
  );
}

export function NextInLine({ view }: { view: HostView }) {
  const line = view.buzz?.line ?? [];
  if (view.wager !== null || notYet(view)) return null;
  if (view.buzz) {
    return (
      <section className="fr-card p-4 space-y-2">
        <h2 className="text-[15px] font-semibold text-[#5E574C]">{line.length ? "Next in line if that's wrong" : "Nobody else buzzed. If that's wrong, the buzzers open again"}</h2>
        {line.slice(0, 5).map((b) => {
          const t = view.teams.find((x) => x.id === b.team);
          return <div key={b.team} className="flex items-center gap-2.5 text-[16px]"><Disc team={t} /><span className="flex-1 truncate">{t?.name}</span><span className="tabular-nums text-[#5E574C]">+{(b.gap_ms / 1000).toFixed(2)} s</span></div>;
        })}
      </section>
    );
  }
  if (view.turn?.next.length) return <p className="text-[15px] text-[#5E574C]">Then {names(view, view.turn.next)}</p>;
  return null;
}

/** Out loud: someone else blurted out the answer. */
export function SomeoneElse({ view, send }: { view: HostView; send: Send }) {
  const others = view.teams.filter((t) => t.id !== view.turn?.team && !view.pounced.includes(t.id));
  if (!view.turn || notYet(view) || !others.length) return null;
  return (
    <section className="fr-card p-4 space-y-2.5">
      <h2 className="text-[15px] font-semibold text-[#5E574C]">Someone else said it? Tap them for {view.worth!.right}</h2>
      <div className="grid grid-cols-2 xl:grid-cols-3 gap-2">
        {[...others].sort((a, b) => a.name.localeCompare(b.name)).map((t) => (
          <button key={t.id} type="button" onClick={() => send({ type: 'award', step: view.step, team: t.id })}
            className="min-h-[46px] rounded-[10px] border border-[#CDBFA9] bg-white px-2.5 flex items-center gap-2 text-[15px] font-semibold min-w-0 cursor-pointer hover:bg-[#FBF7F1]">
            <Disc team={t} size={26} /><span className="truncate">{t.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Who can answer now. In a tie-break, only those in it. */
export const playingNow = (view: HostView) => (view.tie ? view.teams.filter((t) => view.tie!.includes(t.id)) : view.teams);

/** Everyone's answers, doubtful ones first. */
export function Marking({ view, send }: { view: HostView; send: Send }) {
  const pounce = view.round?.type === 'pounce';
  const ready = pounce ? view.part === 'bounce' && view.groups.length > 0 : view.round?.mode === 'phones' && view.wager === null && (view.stage === 'checking' || view.stage === 'revealed');
  if (!view.round || !ready) return null;
  const asks = view.groups.filter((g) => g.right === null).length;
  const answered = view.groups.reduce((n, g) => n + g.teams.length, 0);
  const missing = playingNow(view).filter((t) => !view.groups.some((g) => g.teams.includes(t.id)));
  const nearest = view.round.type === 'nearest';
  return (
    <section className="space-y-2.5">
      <h2 className="sg text-[20px] font-bold" role="status">
        {pounce && !asks ? `${answered} pounced` : nearest && answered ? 'Closest first' : asks ? `${asks} ${asks === 1 ? 'answer needs' : 'answers need'} you` : answered ? 'All marked' : 'Nobody answered'}
      </h2>
      {view.groups.map((g) => nearest ? (
        <div key={g.key} className={cn('px-3.5 py-2.5 flex items-baseline gap-3', g.right ? 'fr-card-teal' : 'fr-card')}>
          <b className="sg text-[20px] tabular-nums">{g.text}</b><span className="flex-1 min-w-0 text-[15px] text-[#5E574C]">{names(view, g.teams)}</span>
          {g.right && <span className="text-[15px] font-semibold text-[#1F5048]">Closest</span>}
        </div>
      ) : <Group key={g.key} group={g} view={view} send={send} />)}
      {pounce && view.stage !== 'revealed' && <p className="text-[15px] text-[#5E574C]">Their points go on when the answer is out.</p>}
      {!pounce && view.round.type !== 'wall' && missing.length > 0 && answered > 0 && <p className="text-[15px] text-[#5E574C]">Nothing from {names(view, missing.map((t) => t.id))}</p>}
    </section>
  );
}

function Group({ group: g, view, send }: { group: MarkGroup; view: HostView; send: Send }) {
  const mark = (right: boolean) => send({ type: 'mark', key: g.key, right });
  return (
    <div className={cn('p-3.5 space-y-2.5', g.right === null ? 'fr-card-needs' : g.right ? 'fr-card-teal' : 'fr-card')}>
      <div>
        <p className="sg text-[20px] font-bold leading-tight break-words">{g.text}</p>
        <p className="text-[15px] text-[#5E574C]">{names(view, g.teams)}{g.about && <> · for <b>{g.about}</b></>}</p>
      </div>
      {g.right === null ? (
        <div className="grid grid-cols-2 gap-2">
          <Button className="bg-[#2B6B61] border-[#2B6B61] hover:bg-[#245A52] text-white min-h-[48px]" onClick={() => mark(true)}><Check strokeWidth={3} />Accept</Button>
          <Button variant="outline" className="min-h-[48px]" onClick={() => mark(false)}><X strokeWidth={3} />Wrong</Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 text-[15px]">
          <span className={g.right ? 'text-[#1F5048] font-semibold' : 'text-[#5E574C]'}>{g.right ? 'Right' : 'Wrong'}{g.auto ? '' : ', marked by you'}</span>
          <button type="button" className="min-h-[36px] font-semibold underline underline-offset-4 cursor-pointer" onClick={() => mark(!g.right)}>{g.right ? 'Mark it wrong' : 'Mark it right'}</button>
        </div>
      )}
    </div>
  );
}

/** Change anyone's score, or take them out. */
export function ScoresDialog({ open, view, send, onClose }: { open: boolean; view: HostView; send: Send; onClose: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [points, setPoints] = useState('');
  const team = view.teams.find((t) => t.id === picked);
  const several = (team?.members.length ?? 0) > 1;
  const amount = Number(points);
  const close = () => { setPicked(null); setRemoving(false); setPoints(''); onClose(); };
  const give = (sign: 1 | -1) => { if (team && amount > 0) { send({ type: 'adjust', team: team.id, points: sign * amount }); setPoints(''); setPicked(null); } };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-h-[88dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{team ? team.name : 'People and scores'}</DialogTitle>
          <DialogDescription>{team ? `On ${scoreText(team.score)} points now.` : 'Tap anyone to change their score, their name or who they play with.'}</DialogDescription>
        </DialogHeader>
        {!team ? (
          <div className="fr-card overflow-hidden">
            {view.teams.map((t) => (
              <button key={t.id} type="button" onClick={() => setPicked(t.id)} className="fr-row fr-row-interactive w-full text-left cursor-pointer">
                <span className="w-6 text-[#5E574C] tabular-nums">{t.place}</span><Disc team={t} />
                <span className="flex-1 min-w-0 truncate text-[16px] font-semibold">{t.name}{!t.online && <span className="font-normal text-[#5E574C]"> · dropped off</span>}
                  {t.piece !== null && <span className="block text-[14px] font-normal text-[#5E574C] truncate">{t.members.map((m) => m.name).join(', ')}</span>}</span>
                <b className="sg text-[19px] tabular-nums">{scoreText(t.score)}</b>
              </button>
            ))}
            {!view.teams.length && <p className="p-4 text-[15px] text-[#5E574C]">Nobody has joined yet.</p>}
          </div>
        ) : removing ? (
          <div className="space-y-3">
            <p className="text-[16px]">{several ? `${team.name} loses its score, and ${team.members.map((m) => m.name).join(', ')} can’t come back in on those phones.` : `${team.name} loses their score and can’t come back in on that phone.`}</p>
            <div className="grid grid-cols-2 gap-2"><Button variant="outline" onClick={() => setRemoving(false)}>Keep them</Button><Button variant="destructive" onClick={() => { send({ type: 'remove', team: team.id }); close(); }}>{several ? 'Take them all out' : 'Take them out'}</Button></div>
          </div>
        ) : (
          <div className="space-y-3">
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); give(1); }}>
            <label className="block text-[15px] font-semibold" htmlFor="fix-points">Points</label>
            <input id="fix-points" inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value.replace(/\D/g, '').slice(0, 4))}
              className="w-full h-[52px] rounded-[10px] border border-[#CDBFA9] bg-white px-3 text-[20px] font-semibold tabular-nums" />
            <div className="grid grid-cols-2 gap-2">
              <Button type="submit" className="min-h-[50px]" disabled={!amount}><Plus />Add</Button>
              <Button variant="outline" className="min-h-[50px]" disabled={!amount} onClick={() => give(-1)}><Minus />Take off</Button>
            </div>
          </form>
            <TeamPeople team={team} view={view} send={send} />
            <div className="flex justify-between pt-1">
              <Button variant="ghost" onClick={() => setPicked(null)}>Back</Button>
              <Button variant="ghost" className="text-[#991B1B]" onClick={() => setRemoving(true)}><UserX />{several ? 'Take them all out' : 'Take them out'}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
