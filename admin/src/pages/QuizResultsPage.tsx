import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Copy, Download, Pencil } from 'lucide-react';
import { PageHeader } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { formatEventDateLabel } from '@/lib/eventDate';
import { Disc } from '@/lib/quizPieces';
import { scoreText } from '@/lib/quizProtocol';
import { forNextTime, resultsCsv, type QuizFull, type QuizResults, type ResultRow } from '@/lib/quizzes';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const field = 'w-full h-[48px] rounded-[10px] border border-[#CDBFA9] bg-white px-3 text-[16px] font-semibold';
const day = (at: string) => formatEventDateLabel({ date: at, end_date: null, is_all_day: false });

/** How a quiz went: everyone's points by round, and what to change next time. */
export default function QuizResultsPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [quiz, setQuiz] = useState<QuizFull | null>(null);
  const [data, setData] = useState<QuizResults | null>(null);
  const [gone, setGone] = useState(false);
  const [fixing, setFixing] = useState(false);
  const wanted = params.get('session');

  const load = useCallback(async () => {
    try {
      const [{ quiz: q }, results] = await Promise.all([
        fetchAdmin<{ quiz: QuizFull }>(`/api/admin/quizzes/${id}`),
        fetchAdmin<QuizResults>(`/api/admin/quizzes/${id}/results${wanted ? `?session=${wanted}` : ''}`),
      ]);
      setQuiz(q);
      setData(results);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setGone(true);
      else showApiError(err);
    }
  }, [id, wanted]);
  useEffect(() => { void load(); }, [load]);

  if (gone) return <PageHeader back={{ to: '/events/quizzes', label: 'Quizzes' }} title="This quiz has been deleted" />;
  if (!quiz || !data) return <div className="h-64 fr-card animate-pulse" />;
  const { session, sessions, results } = data;
  const back = { to: `/events/quizzes/${id}`, label: quiz.name };
  if (!session) return <PageHeader room={quiz.name} back={back} title="No scores yet" subtitle="They show up here after the quiz has been played." />;

  const teams = results.filter((r) => r.piece !== null).length;
  const alone = results.length - teams;
  const next = forNextTime(session.stats);
  const named = results.some((r) => r.public_name);

  async function share(on: boolean) {
    const before = data!;
    setData({ ...before, session: { ...session!, is_public: on } });
    try {
      await fetchAdmin(`/api/admin/quizzes/${id}/results/${session!.id}`, { method: 'PATCH', body: JSON.stringify({ is_public: on }) });
      toast.success(on ? 'On the leaderboard now' : 'Taken off the leaderboard');
    } catch (err) {
      setData(before);
      showApiError(err);
    }
  }
  function download() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([resultsCsv(session!.rounds, results)], { type: 'text/csv;charset=utf-8' }));
    link.download = `${quiz!.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}-scores.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }
  async function copy() {
    try {
      const created = await fetchAdmin<{ id: string }>(`/api/admin/quizzes/${id}/copy`, { method: 'POST' });
      toast.success('Copied. This one isn’t on an event yet.');
      navigate(`/events/quizzes/${created.id}`);
    } catch (err) {
      showApiError(err);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        room={quiz.name} back={back} title="Scores"
        subtitle={[day(session.started_at), `${session.player_count} ${session.player_count === 1 ? 'person' : 'people'}`, teams ? `${teams} ${teams === 1 ? 'team' : 'teams'}` : '', alone && teams ? `${alone} on their own` : ''].filter(Boolean).join(' · ')}
        actions={<><Button variant="outline" onClick={download}><Download className="h-4 w-4" />Download</Button><Button variant="outline" onClick={() => void copy()}><Copy className="h-4 w-4" />Copy for a new quiz</Button></>}
      />
      {sessions.length > 1 && (
        <select aria-label="Which night" className={cn(field, 'max-w-[320px]')} value={session.id} onChange={(e) => setParams({ session: e.target.value }, { replace: true })}>
          {sessions.map((s) => <option key={s.id} value={s.id}>{day(s.started_at)}, {s.player_count} {s.player_count === 1 ? 'person' : 'people'}</option>)}
        </select>
      )}

      <div className="grid lg:grid-cols-[minmax(0,1fr)_290px] gap-6 items-start">
        <div className="fr-card overflow-x-auto">
          <table className="w-full text-[15px] tabular-nums">
            <thead><tr className="text-left text-[14px] text-[#5E574C] border-b border-[#E8DECF]">
              <th scope="col" className="p-3 font-semibold w-10"><span className="sr-only">Place</span></th><th scope="col" className="p-3 font-semibold">Name</th>
              {session.rounds.map((r, i) => <th key={i} scope="col" className="p-3 font-semibold text-right" title={r}>R{i + 1}<span className="sr-only">, {r}</span></th>)}
              <th scope="col" className="p-3 font-semibold text-right">Total</th>
            </tr></thead>
            <tbody>
              {results.map((r, i) => (
                <tr key={r.position} className="border-b border-[#F0E8DC] last:border-0">
                  <td className="p-3 text-[#5E574C]">{r.place}</td>
                  <td className="p-3"><span className="flex items-center gap-2.5 min-w-[150px]"><Disc team={r} size={28} /><span><b className="block leading-tight">{r.name}</b>{wonTie(results, i) && <span className="text-[14px] text-[#5E574C]">Won the tie-break</span>}</span></span></td>
                  {session.rounds.map((_, k) => <td key={k} className="p-3 text-right">{scoreText(r.round_points[k] ?? 0)}</td>)}
                  <td className="p-3 text-right sg text-[18px] font-bold">{scoreText(r.total)}</td>
                </tr>
              ))}
              {!results.length && <tr><td className="p-4 text-[#5E574C]" colSpan={session.rounds.length + 3}>Nobody played.</td></tr>}
            </tbody>
          </table>
        </div>

        <aside className="space-y-4">
          {(next.nobody.length > 0 || next.everybody.length > 0) && (
            <section className="fr-card p-4 space-y-3">
              <h2 className="text-[15px] font-semibold">For next time</h2>
              {next.nobody.length > 0 && <div><p className="sg text-[18px] font-bold">Nobody got</p>{next.nobody.map((line) => <p key={line} className="text-[15px]">{line}</p>)}</div>}
              {next.everybody.length > 0 && <div><p className="sg text-[18px] font-bold">Everybody got</p>{next.everybody.map((line) => <p key={line} className="text-[15px]">{line}</p>)}</div>}
            </section>
          )}
          <section className="fr-card p-4 flex items-start justify-between gap-3">
            <div><Label htmlFor="public" className="text-[15px]">Show on the leaderboard</Label>
              <p className="text-[14px] text-[#5E574C] leading-snug mt-0.5">{named || session.is_public ? 'Anyone can see it. Only names teams chose are shown. Solo players and unnamed teams stay anonymous.' : 'No team chose a name, so there’s nothing to show without giving away people’s names.'}</p></div>
            <Switch id="public" checked={session.is_public} disabled={!named && !session.is_public} onCheckedChange={(on) => void share(on)} />
          </section>
          {results.length > 0 && <Button variant="outline" className="w-full min-h-[48px]" onClick={() => setFixing(true)}><Pencil className="h-4 w-4" />Change a score</Button>}
        </aside>
      </div>
      {fixing && <FixScore quizId={id} session={session} results={results} onClose={() => setFixing(false)} onSaved={(rows) => { setData({ ...data, results: rows }); setFixing(false); }} />}
    </div>
  );
}

/** Level with the next one down, but a place ahead: only a tie-break does that. */
const wonTie = (rows: ResultRow[], i: number) => rows[i + 1]?.total === rows[i].total && rows[i + 1].place !== rows[i].place;

function FixScore({ quizId, session, results, onClose, onSaved }: { quizId: string; session: NonNullable<QuizResults['session']>; results: ResultRow[]; onClose: () => void; onSaved: (rows: ResultRow[]) => void }) {
  const [position, setPosition] = useState(results[0].position);
  const [round, setRound] = useState(0);
  const row = results.find((r) => r.position === position)!;
  const now = row.round_points[round] ?? 0;
  const [text, setText] = useState(String(now));
  const [saving, setSaving] = useState(false);
  useEffect(() => setText(String(now)), [position, round]);
  const points = /^-?\d{1,5}$/.test(text.trim()) ? Number(text) : null;
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (points === null) return;
    setSaving(true);
    try {
      const saved = await fetchAdmin<{ results: ResultRow[] }>(`/api/admin/quizzes/${quizId}/results/${session.id}`, { method: 'PATCH', body: JSON.stringify({ position, round, points }) });
      toast.success('Score changed');
      onSaved(saved.results);
    } catch (err) {
      showApiError(err);
      setSaving(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Change a score</DialogTitle><DialogDescription>Places are worked out again for you.</DialogDescription></DialogHeader>
        <form className="space-y-3" onSubmit={(e) => void save(e)}>
          <div className="space-y-1.5"><Label htmlFor="fix-who">Whose</Label><select id="fix-who" className={field} value={position} onChange={(e) => setPosition(Number(e.target.value))}>{results.map((r) => <option key={r.position} value={r.position}>{r.name}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="fix-round">Round</Label><select id="fix-round" className={field} value={round} onChange={(e) => setRound(Number(e.target.value))}>{session.rounds.map((r, i) => <option key={i} value={i}>{i + 1}. {r}</option>)}</select></div>
          <div className="space-y-1.5"><Label htmlFor="fix-to">Points for that round</Label><input id="fix-to" inputMode="numeric" className={cn(field, 'tabular-nums')} value={text} onChange={(e) => setText(e.target.value.replace('−', '-'))} /></div>
          {points !== null && points !== now && <p className="text-[15px]">{row.name} goes from {scoreText(row.total)} to <b>{scoreText(row.total - now + points)}</b>.</p>}
          <Button type="submit" className="w-full min-h-[50px]" disabled={saving || points === null || points === now}>Save</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
