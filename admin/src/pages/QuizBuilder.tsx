import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronRight, Copy, Play, Plus, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { PageHeader, StatusChip } from '@/components/fr';
import { AddRoundDialog, MODE_ICONS } from '@/components/quizzes/AddRoundDialog';
import { Button } from '@/components/ui/button';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { formatEventDateLabel } from '@/lib/eventDate';
import { ANSWER_MODES, defaultConfig, LOOKS, questionProblem, readyQuestions, roundLabel, roundMinutes, roundProblem, scoreText, type AnswerMode, type RoundType } from '@/lib/quizProtocol';
import { everyoneScores, lopsidedRound, pointsPerPlayer, type QuizFull, type QuizResults, type QuizRoundRow } from '@/lib/quizzes';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const PLAYERS = 8;
const itemsIn = (r: QuizRoundRow) => `${r.questions.length} ${r.type === 'wall' ? (r.questions.length === 1 ? 'wall' : 'walls') : r.type === 'clue_board' ? (r.questions.length === 1 ? 'clue' : 'clues') : r.questions.length === 1 ? 'question' : 'questions'}`;
const nameOf = (r: QuizRoundRow) => r.title || roundLabel(r.type, r.answer_mode);

export default function QuizBuilder() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [quiz, setQuiz] = useState<QuizFull | null>(null);
  const [gone, setGone] = useState(false);
  const [results, setResults] = useState<QuizResults | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaveOut, setLeaveOut] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<'quiz' | QuizRoundRow | null>(null);
  const adding = params.get('add') === '1';

  const load = useCallback(async () => {
    try {
      const { quiz: q } = await fetchAdmin<{ quiz: QuizFull }>(`/api/admin/quizzes/${id}`);
      setQuiz(q);
      if (q.last_played) setResults(await fetchAdmin<QuizResults>(`/api/admin/quizzes/${id}/results`));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setGone(true);
      else showApiError(err);
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useRevalidate(load);

  if (gone) return <PageHeader back={{ to: '/events/quizzes', label: 'Quizzes' }} title="This quiz has been deleted" />;
  if (!quiz) return <div className="h-64 fr-card animate-pulse" />;

  const { rounds } = quiz;
  const perPlayer = rounds.map((r) => pointsPerPlayer(r, PLAYERS));
  const lopsided = lopsidedRound(perPlayer);
  const minutes = rounds.reduce((n, r) => n + roundMinutes(r.answer_mode, r.config, r.questions.length, r.type), 0);
  const hasQuestion = rounds.some((r) => readyQuestions(r).length > 0);

  async function run(kind: 'live' | 'practice', leave_out_unfinished = false) {
    setBusy(true);
    try {
      const { code } = await fetchAdmin<{ code: string }>(`/api/admin/quizzes/${id}/run`, { method: 'POST', body: JSON.stringify({ kind, leave_out_unfinished }) });
      navigate(`/events/quizzes/${id}/live?room=${code}`);
    } catch (err) {
      if (err instanceof ApiError && (err.data as { reason?: string } | null)?.reason === 'unfinished') setLeaveOut((err.data as { left_out: string }).left_out);
      else showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function addRound(type: RoundType, answer_mode: AnswerMode) {
    setBusy(true);
    try {
      const created = await fetchAdmin<{ id: string }>(`/api/admin/quizzes/${id}/rounds`, { method: 'POST', body: JSON.stringify({ type, answer_mode }) });
      navigate(`/events/quizzes/${id}/rounds/${created.id}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function move(from: number, to: number) {
    const ids = rounds.map((r) => r.id);
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    const before = quiz;
    setQuiz({ ...quiz!, rounds: ids.map((x) => rounds.find((r) => r.id === x)!) });
    try {
      await fetchAdmin(`/api/admin/quizzes/${id}/rounds/order`, { method: 'POST', body: JSON.stringify({ ids }) });
    } catch (err) {
      setQuiz(before);
      showApiError(err);
    }
  }

  async function evenOut(r: QuizRoundRow) {
    try {
      await fetchAdmin(`/api/admin/quizzes/${id}/rounds/${r.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ...r, config: { ...r.config, ...usualPoints(r), points_wrong: Math.min(r.config.points_wrong, 5) } }),
      });
      toast.success('Points changed');
      await load();
    } catch (err) {
      showApiError(err);
    }
  }

  /** The points a new round like this one starts with. */
  function usualPoints(r: QuizRoundRow) {
    const usual = defaultConfig(r.type, r.answer_mode);
    return r.type === 'clue_board' ? { values: usual.values } : usual.ladder ? { ladder: usual.ladder } : r.type === 'wall' ? { points_right: usual.points_right, points_link: usual.points_link, points_all: usual.points_all } : { points_right: usual.points_right };
  }

  async function remove() {
    const target = deleting;
    setDeleting(null);
    try {
      if (target === 'quiz') {
        await fetchAdmin(`/api/admin/quizzes/${id}`, { method: 'DELETE' });
        toast.success('Quiz deleted');
        navigate('/events/quizzes', { replace: true });
      } else if (target) await fetchAdmin(`/api/admin/quizzes/${id}/rounds/${target.id}`, { method: 'DELETE' });
    } catch (err) {
      showApiError(err);
    }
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

  const heavy = lopsided === -1 ? null : rounds[lopsided];
  const biggest = Math.max(1, ...perPlayer);

  return (
    <div className="space-y-5">
      <PageHeader
        room="Quizzes" back={{ to: '/events/quizzes', label: 'Quizzes' }} title={quiz.name}
        badges={quiz.live_code ? <StatusChip tone="needs">Live now</StatusChip> : undefined}
        subtitle={quiz.event
          ? <><Link to={`/events/${quiz.event.id}`} className="underline underline-offset-2">{quiz.event.name}</Link>, {formatEventDateLabel({ ...quiz.event, end_date: null, is_all_day: false })}{quiz.event.is_online ? `. Online, on ${quiz.event.venue_name ?? 'a call'}` : ''}</>
          : 'Not on an event yet'}
        actions={quiz.live_code ? (
          <Button variant="decision" onClick={() => navigate(`/events/quizzes/${id}/live?room=${quiz.live_code}`)}>Open host controls</Button>
        ) : (
          <>
            <Button variant="outline" disabled={busy || !hasQuestion} onClick={() => void run('practice')}><Play className="h-4 w-4" />Practise</Button>
            <Button disabled={busy || !hasQuestion} onClick={() => void run('live')}>Run it live</Button>
          </>
        )}
      />

      <div className="grid lg:grid-cols-[1fr_300px] gap-6 items-start">
        <div className="space-y-2.5">
          {rounds.length === 0 && (
            <div className="fr-card p-6 text-center">
              <p className="text-[16px] font-semibold">Start with a round</p>
              <p className="text-[15px] text-[#5E574C]">Three to five rounds make a good hour.</p>
            </div>
          )}
          {rounds.map((r, i) => {
            const Icon = MODE_ICONS[r.answer_mode];
            const left = r.questions.filter((q) => questionProblem(r.type, q)).length;
            const todo = r.questions.length && left ? `${left} of ${r.questions.length} still to finish` : roundProblem(r);
            return (
              <div key={r.id} className={cn('flex items-center gap-2 pr-2', todo ? 'fr-card-needs' : 'fr-card')}>
                <Link to={`/events/quizzes/${id}/rounds/${r.id}`} className="flex-1 min-w-0 flex items-center gap-3.5 p-3.5">
                  <span className="sg text-[21px] font-bold w-5 text-center shrink-0">{i + 1}</span>
                  <span className="flex-1 min-w-0">
                    <span className="sg block text-[18px] font-bold truncate">{nameOf(r)}</span>
                    <span className={cn('block text-[15px]', todo ? 'text-[#9A3F05] font-semibold' : 'text-[#5E574C]')}>
                      {todo ?? `${itemsIn(r)}, about ${roundMinutes(r.answer_mode, r.config, r.questions.length, r.type)} min`}
                    </span>
                  </span>
                  <span className="hidden sm:flex items-center gap-1.5 text-[15px] text-[#5E574C] w-[180px]"><Icon className="h-4 w-4" />{ANSWER_MODES.find((m) => m.key === r.answer_mode)!.label}</span>
                  <Icon className="sm:hidden h-[18px] w-[18px] text-[#5E574C]" aria-label={ANSWER_MODES.find((m) => m.key === r.answer_mode)!.label} />
                  <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
                </Link>
                <div className="flex shrink-0">
                  <Button variant="ghost" size="icon-sm" aria-label={`Move round ${i + 1} up`} disabled={i === 0} onClick={() => void move(i, i - 1)}><ArrowUp /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Move round ${i + 1} down`} disabled={i === rounds.length - 1} onClick={() => void move(i, i + 1)}><ArrowDown /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Delete round ${i + 1}`} onClick={() => setDeleting(r)}><Trash2 /></Button>
                </div>
              </div>
            );
          })}
          <Button variant="outline" className="w-full border-dashed min-h-[54px] lg:min-h-[54px]" onClick={() => setParams({ add: '1' }, { replace: true })}><Plus className="h-4 w-4" />Add a round</Button>
          {!hasQuestion && rounds.length > 0 && <p className="text-[15px] text-[#5E574C]">Finish one question and you can practise the quiz.</p>}
        </div>

        <aside className="space-y-4">
          <div className="fr-card p-4 space-y-1">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[15px] font-semibold">Theme and look</h2>
              <Link to={`/events/quizzes/${id}/details`} className="text-[15px] font-semibold underline underline-offset-4">Change</Link>
            </div>
            <p className="sg text-[18px] font-bold">{quiz.theme ?? 'No theme yet'}</p>
            <p className="text-[15px] text-[#5E574C]">{LOOKS.find((l) => l.key === quiz.look)!.label} look</p>
          </div>

          {rounds.length > 1 && (
            <div className={cn('p-4 space-y-3', heavy ? 'fr-card-needs' : 'fr-card')}>
              <div>
                <h2 className="text-[15px] font-semibold">{heavy ? `${nameOf(heavy)} would decide the night` : 'How the points spread'}</h2>
                <p className="text-[14px] text-[#5E574C]">Up for grabs for each player or team, if there are {PLAYERS}.</p>
              </div>
              {rounds.map((r, i) => (
                <div key={r.id} className="space-y-1">
                  <div className="flex justify-between gap-3 text-[14px]"><span className="truncate">{nameOf(r)}</span><span className="tabular-nums">{everyoneScores(r) ? '' : 'about '}{perPlayer[i]}</span></div>
                  <div className="h-2 rounded-full bg-[#EDE3D3]"><div className="h-2 rounded-full" style={{ width: `${Math.max(3, (perPlayer[i] / biggest) * 100)}%`, background: i === lopsided ? '#F47B20' : '#3B362F' }} /></div>
                </div>
              ))}
              {heavy && JSON.stringify({ ...heavy.config, ...usualPoints(heavy) }) !== JSON.stringify(heavy.config) && (
                <Button variant="outline" size="sm" className="w-full" onClick={() => void evenOut(heavy)}>{heavy.type === 'clue_board' ? 'Use 10 to 50 instead' : heavy.config.ladder ? `Use ${usualPoints(heavy).ladder!.join(', ')} instead` : heavy.type === 'wall' ? 'Use the usual points' : 'Make it 10 points a question'}</Button>
              )}
            </div>
          )}

          {rounds.length > 0 && <p className="text-[15px]">About <b>{minutes} minutes</b>, plus breaks</p>}

          {results?.session && (
            <div className="fr-card p-4 space-y-2">
              <h2 className="text-[15px] font-semibold">Last played {formatEventDateLabel({ date: results.session.started_at, end_date: null, is_all_day: false })}</h2>
              <ol className="text-[15px] space-y-1">
                {results.results.slice(0, 5).map((r) => <li key={r.position} className="flex gap-2"><span className="w-5 text-[#5E574C]">{r.place}</span><span className="flex-1 truncate">{r.name}</span><b className="tabular-nums">{scoreText(r.total)}</b></li>)}
              </ol>
              <p className="text-[14px] text-[#5E574C]">{results.session.player_count} {results.session.player_count === 1 ? 'person' : 'people'} played</p>
              <Link to={`/events/quizzes/${id}/results`} className="inline-block text-[15px] font-semibold underline underline-offset-4">See all the scores</Link>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void copy()}><Copy className="h-4 w-4" />Copy this quiz</Button>
            <Button variant="destructive" size="sm" onClick={() => setDeleting('quiz')}>Delete</Button>
          </div>
        </aside>
      </div>

      <AddRoundDialog open={adding} busy={busy} onPick={(t, m) => void addRound(t, m)} onClose={() => setParams({}, { replace: true })} />
      <ConfirmDialog
        open={leaveOut !== null} title="Run it without the unfinished parts?" confirmLabel="Run it" cancelLabel="Finish them first"
        description={`This quiz has ${leaveOut}. They'll be left out tonight. You can still finish them for next time.`}
        onConfirm={() => { setLeaveOut(null); void run('live', true); }} onCancel={() => setLeaveOut(null)}
      />
      <ConfirmDialog
        open={deleting !== null} destructive confirmLabel="Delete"
        title={deleting === 'quiz' ? `Delete ${quiz.name}?` : deleting ? `Delete ${nameOf(deleting)}?` : ''}
        description={deleting === 'quiz' ? 'This removes every round, question and past score. It can’t be undone.' : deleting ? `This removes the round and its ${itemsIn(deleting)}. It can’t be undone.` : ''}
        onConfirm={() => void remove()} onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
