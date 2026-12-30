import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Check, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { PageHeader } from '@/components/fr';
import { MODE_ICONS } from '@/components/quizzes/AddRoundDialog';
import { PasteDialog } from '@/components/quizzes/PasteDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { ANSWER_MODES, MAX_OPTIONS, MAX_QUESTIONS, questionProblem, roundLabel, type QuizQuestion } from '@/lib/quizProtocol';
import { blankQuestion, preparePicture, type QuizFull, type QuizRoundRow } from '@/lib/quizzes';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

type SaveState = 'saved' | 'waiting' | 'saving' | 'failed' | 'stale';
const SAVE_AFTER_MS = 900;

/** One round and its questions. Everything saves by itself. */
export default function QuizRoundEditor() {
  const { id = '', roundId = '' } = useParams();
  const navigate = useNavigate();
  const [quiz, setQuiz] = useState<QuizFull | null>(null);
  const [round, setRound] = useState<QuizRoundRow | null>(null);
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState(0);
  const [pasting, setPasting] = useState(false);
  const { state, edit, flush } = useAutosave(`/api/admin/quizzes/${id}/rounds/${roundId}`, round, setRound);

  const load = useCallback(async () => {
    try {
      const { quiz: q } = await fetchAdmin<{ quiz: QuizFull }>(`/api/admin/quizzes/${id}`);
      const r = q.rounds.find((x) => x.id === roundId);
      if (!r) return setGone(true);
      setQuiz(q);
      // A new round opens ready to type into.
      setRound(r.questions.length ? r : { ...r, questions: [blankQuestion(r.type)] });
      const first = r.questions.findIndex((x) => questionProblem(r.type, x));
      setOpen(Math.max(0, first));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setGone(true);
      else showApiError(err);
    }
  }, [id, roundId]);
  useEffect(() => { void load(); }, [load]);

  if (gone) return <PageHeader back={{ to: `/events/quizzes/${id}`, label: 'Quiz' }} title="This round has been deleted" />;
  if (!quiz || !round) return <div className="h-64 fr-card animate-pulse" />;

  const { questions, config } = round;
  const current = questions[open] ?? null;
  const number = quiz.rounds.findIndex((r) => r.id === roundId) + 1;
  const written = questions.filter((q) => !questionProblem(round.type, q)).length;
  const setQuestions = (next: QuizQuestion[]) => edit({ ...round, questions: next });
  const setConfig = (change: Partial<typeof config>) => edit({ ...round, config: { ...config, ...change } });

  function add() {
    if (questions.length >= MAX_QUESTIONS) return toast.error(`A round can have at most ${MAX_QUESTIONS} questions.`);
    setQuestions([...questions, blankQuestion(round!.type)]);
    setOpen(questions.length);
  }
  function move(to: number) {
    const next = [...questions];
    next.splice(to, 0, next.splice(open, 1)[0]);
    setQuestions(next);
    setOpen(to);
  }
  function remove() {
    const next = questions.filter((_, i) => i !== open);
    setQuestions(next.length ? next : [blankQuestion(round!.type)]);
    setOpen(Math.max(0, Math.min(open, next.length - 1)));
  }

  return (
    <div className="space-y-5">
      <PageHeader
        room={quiz.name} back={{ to: `/events/quizzes/${id}`, label: quiz.name }}
        title={`Round ${number}: ${round.title || roundLabel(round.type, round.answer_mode)}`}
        subtitle={<span role="status">{state === 'saved' ? 'All changes saved' : state === 'failed' ? 'Not saved yet. Trying again…' : state === 'stale' ? 'Not saved' : 'Saving…'}</span>}
        actions={(
          <>
            <Button variant="outline" onClick={() => setPasting(true)}>Paste a list</Button>
            <Button onClick={async () => { if (await flush()) navigate(`/events/quizzes/${id}`); }}>Done</Button>
          </>
        )}
      />

      {state === 'stale' && (
        <div className="fr-card-needs p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <p className="flex-1 text-[15px]"><b>Someone else changed this round while you had it open.</b> Copy anything you want to keep, then load their version.</p>
          <Button variant="decision" onClick={() => location.reload()}>Load their version</Button>
        </div>
      )}

      <div className="grid lg:grid-cols-[220px_1fr_270px] gap-5 items-start">
        <nav aria-label="Questions" className="min-w-0">
          <p className="text-[14px] font-semibold text-[#5E574C] mb-2">{written} of {questions.length} ready</p>
          <ol className="flex lg:flex-col gap-1.5 overflow-x-auto p-0.5 pb-1">
            {questions.map((q, i) => {
              const problem = questionProblem(round.type, q);
              return (
                <li key={q.id} className="shrink-0 lg:shrink">
                  <button type="button" onClick={() => setOpen(i)} aria-current={i === open}
                    aria-label={`Question ${i + 1}: ${q.prompt || 'empty'}${problem ? `. ${problem}` : ''}`}
                    className={cn('w-full min-h-[44px] flex items-center gap-2 rounded-[10px] px-3 text-left text-[15px] cursor-pointer',
                      i === open ? 'bg-white ring-1 ring-[#1A1A1A] font-semibold' : 'hover:bg-[#F5EFE5]')}>
                    <span className="tabular-nums text-[#5E574C] w-5">{i + 1}</span>
                    <span className="hidden lg:block flex-1 min-w-0 truncate">{q.prompt || (q.image_url ? 'Picture' : 'New question')}</span>
                    {problem && <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#F47B20] shrink-0" />}
                  </button>
                </li>
              );
            })}
            <li className="shrink-0"><Button variant="outline" size="sm" className="border-dashed min-h-[44px] lg:w-full" onClick={add}><Plus className="h-4 w-4" />Next question</Button></li>
          </ol>
        </nav>

        {current && (
          <QuestionForm
            key={current.id} round={round} question={current} number={open + 1}
            onChange={(q) => setQuestions(questions.map((x, i) => (i === open ? q : x)))}
            onNext={open === questions.length - 1 ? add : () => setOpen(open + 1)}
            tools={(
              <div className="flex">
                <Button variant="ghost" size="icon-sm" aria-label="Move question up" disabled={open === 0} onClick={() => move(open - 1)}><ArrowUp /></Button>
                <Button variant="ghost" size="icon-sm" aria-label="Move question down" disabled={open === questions.length - 1} onClick={() => move(open + 1)}><ArrowDown /></Button>
                <Button variant="ghost" size="icon-sm" aria-label="Delete question" onClick={remove}><Trash2 /></Button>
              </div>
            )}
          />
        )}

        <aside className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="text-[15px] font-semibold mb-2">How people answer</legend>
            {ANSWER_MODES.map((m) => {
              const Icon = MODE_ICONS[m.key];
              const on = round.answer_mode === m.key;
              return (
                <button key={m.key} type="button" aria-pressed={on} onClick={() => edit({ ...round, answer_mode: m.key })}
                  className={cn('w-full text-left rounded-[12px] border bg-white p-3 flex items-center gap-3 cursor-pointer', on ? 'border-[#1A1A1A] ring-1 ring-[#1A1A1A]' : 'border-[#E8DECF] hover:bg-[#FBF7F1]')}>
                  <Icon className="h-[18px] w-[18px] shrink-0" />
                  <span><span className="block text-[15px] font-semibold">{m.label}</span><span className="block text-[14px] text-[#5E574C]">{m.hint}</span></span>
                </button>
              );
            })}
          </fieldset>

          <div className="space-y-3">
            <h2 className="text-[15px] font-semibold">Points</h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="right">Right</Label><WholeNumber id="right" value={config.points_right} min={1} max={1000} onChange={(v) => setConfig({ points_right: v })} /></div>
              <div className="space-y-1"><Label htmlFor="wrong">Lost if wrong</Label><WholeNumber id="wrong" value={config.points_wrong} min={0} max={1000} onChange={(v) => setConfig({ points_wrong: v })} /></div>
            </div>
            {round.answer_mode === 'phones' && (
              <>
                <div className="flex items-center justify-between gap-3"><Label htmlFor="seconds">Seconds to answer</Label><div className="w-[84px]"><WholeNumber id="seconds" value={config.seconds} min={5} max={300} onChange={(v) => setConfig({ seconds: v })} /></div></div>
                <div className="flex items-center justify-between gap-3"><Label htmlFor="quick">Extra for being quick</Label><Switch id="quick" checked={config.speed_bonus} onCheckedChange={(v) => setConfig({ speed_bonus: v })} /></div>
              </>
            )}
          </div>

          <div className="fr-card-teal p-3.5 text-[15px] leading-snug">{inShort(round)}</div>

          <div className="space-y-1">
            <Label htmlFor="title">Your own name for this round (optional)</Label>
            <Input id="title" maxLength={80} placeholder={roundLabel(round.type, round.answer_mode)} value={round.title ?? ''} onChange={(e) => edit({ ...round, title: e.target.value || null })} />
          </div>
        </aside>
      </div>

      <PasteDialog open={pasting} type={round.type} room={MAX_QUESTIONS - questions.length} onClose={() => setPasting(false)}
        onAdd={(found) => {
          // Don't leave an untouched blank in front of the pasted ones.
          const kept = questions.filter((q) => q.prompt.trim() || q.answer.trim() || q.image_url || q.data.options?.some((o) => o.trim()));
          setQuestions([...kept, ...found]);
          setOpen(Math.max(0, kept.length + found.findIndex((q) => questionProblem(round.type, q))));
          setPasting(false);
          toast.success(`${found.length} ${found.length === 1 ? 'question' : 'questions'} added`);
        }} />
    </div>
  );
}

/** Only passes on numbers that make sense, so "2" on the way to "25" never gets saved. */
function WholeNumber({ value, min, max, onChange, id }: { id: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const parsed = /^\d+$/.test(text.trim()) ? Number(text) : NaN;
  const ok = parsed >= min && parsed <= max;
  return (
    <Input id={id} inputMode="numeric" className="h-11 tabular-nums" value={text} aria-invalid={!ok}
      onChange={(e) => { setText(e.target.value); const n = /^\d+$/.test(e.target.value.trim()) ? Number(e.target.value) : NaN; if (n >= min && n <= max && n !== value) onChange(n); }}
      onBlur={() => { if (!ok) { setText(String(value)); toast.error(`Pick a whole number from ${min} to ${max}.`); } }} />
  );
}

/** The settings as one sentence, so nobody has to work out what they add up to. */
export function inShort({ answer_mode, config: c }: Pick<QuizRoundRow, 'answer_mode' | 'config'>): string {
  const wrong = c.points_wrong ? `lose ${c.points_wrong} if you're wrong` : "nothing lost if you're wrong";
  if (answer_mode === 'phones') {
    return `In short: everyone has ${c.seconds} seconds. ${c.points_right} points if you're right${c.speed_bonus ? `, plus up to ${Math.round(c.points_right / 2)} for locking in early` : ''}, ${wrong}.`;
  }
  if (answer_mode === 'buzz') return `In short: first to buzz answers out loud. ${c.points_right} points if you're right, ${wrong}, and the next in line gets a go.`;
  return `In short: one person at a time, out loud. ${c.points_right} points if you're right, ${wrong}, and it passes to the next person.`;
}

// ---------------------------------------------------------------------------

function QuestionForm({ round, question: q, number, onChange, onNext, tools }: {
  round: QuizRoundRow; question: QuizQuestion; number: number; onChange: (q: QuizQuestion) => void; onNext: () => void; tools: React.ReactNode;
}) {
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(q);
  latest.current = q;
  const problem = questionProblem(round.type, q);
  const touched = !!(q.prompt || q.answer || q.data.options?.some(Boolean));

  async function upload(picked: File | undefined) {
    if (!picked) return;
    setUploading(true);
    try {
      const { url } = await fetchAdmin<{ url: string }>('/api/admin/quizzes/image', { method: 'POST', body: JSON.stringify(await preparePicture(picked)) });
      onChange({ ...latest.current, image_url: url });
    } catch (err) {
      if (err instanceof ApiError) showApiError(err);
      else toast.error('That picture couldn’t be read. Try a PNG or JPG.');
    } finally {
      setUploading(false);
      if (file.current) file.current.value = '';
    }
  }

  return (
    <section className="fr-card p-4 lg:p-5 space-y-4 min-w-0" aria-label={`Question ${number}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="sg text-[19px] font-bold">Question {number}</h2>
        {tools}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="prompt">Question</Label>
        <Textarea id="prompt" rows={3} maxLength={500} autoFocus value={q.prompt} onChange={(e) => onChange({ ...q, prompt: e.target.value })} />
      </div>

      {round.type === 'multiple_choice' ? <Options question={q} onChange={onChange} /> : (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="answer">Answer</Label>
            <Input id="answer" className="h-11" maxLength={200} value={q.answer} onChange={(e) => onChange({ ...q, answer: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter' && !problem) { e.preventDefault(); onNext(); } }} />
          </div>
          {round.answer_mode === 'phones' && <Accept values={q.accept} onChange={(accept) => onChange({ ...q, accept })} />}
        </>
      )}

      {q.image_url ? (
        <div className="relative inline-block">
          <img src={q.image_url} alt="Picture for this question" className="max-h-[220px] rounded-[12px] border border-[#E8DECF]" />
          <Button variant="outline" size="icon-sm" className="absolute top-2 right-2" aria-label="Remove picture" onClick={() => onChange({ ...q, image_url: null })}><X /></Button>
        </div>
      ) : (
        <>
          <input ref={file} type="file" accept="image/*" className="sr-only" aria-label="Picture" tabIndex={-1} onChange={(e) => void upload(e.target.files?.[0])} />
          <Button variant="outline" size="sm" disabled={uploading} onClick={() => file.current?.click()}><ImagePlus className="h-4 w-4" />{uploading ? 'Adding…' : 'Add a picture'}</Button>
        </>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="note">Say this after the answer (optional)</Label>
        <Textarea id="note" rows={2} maxLength={500} value={q.note ?? ''} onChange={(e) => onChange({ ...q, note: e.target.value || null })} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className={cn('text-[15px]', problem ? 'text-[#9A3F05] font-semibold' : 'text-[#1F5048]')} role="status">
          {problem ? (touched ? problem : '') : <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4" />Ready</span>}
        </p>
        <Button variant="outline" onClick={onNext}>Next question</Button>
      </div>
    </section>
  );
}

function Options({ question: q, onChange }: { question: QuizQuestion; onChange: (q: QuizQuestion) => void }) {
  const options = q.data.options ?? [];
  const correct = q.data.correct ?? null;
  const set = (next: string[], right: number | null) => onChange({ ...q, data: { options: next, correct: right }, answer: right === null ? '' : (next[right] ?? '') });
  return (
    <fieldset className="space-y-2">
      <legend className="text-[15px] font-semibold mb-1.5">Options. Tap the letter of the right one</legend>
      {options.map((o, i) => (
        <div key={i} className="flex items-center gap-2">
          <button type="button" aria-pressed={correct === i} aria-label={`${'ABCDEF'[i]} is the right answer`} onClick={() => set(options, i)}
            className={cn('sg size-11 shrink-0 rounded-[10px] border text-[17px] font-bold cursor-pointer', correct === i ? 'bg-[#2B6B61] border-[#2B6B61] text-white' : 'bg-white border-[#CDBFA9] hover:bg-[#FBF7F1]')}>
            {'ABCDEF'[i]}
          </button>
          <Input aria-label={`Option ${'ABCDEF'[i]}`} className="h-11" maxLength={120} value={o} onChange={(e) => set(options.map((x, j) => (j === i ? e.target.value : x)), correct)} />
          <Button variant="ghost" size="icon-sm" aria-label={`Remove option ${'ABCDEF'[i]}`} disabled={options.length <= 2}
            onClick={() => set(options.filter((_, j) => j !== i), correct === null || correct === i ? null : correct > i ? correct - 1 : correct)}><X /></Button>
        </div>
      ))}
      {options.length < MAX_OPTIONS && <Button variant="outline" size="sm" className="border-dashed" onClick={() => set([...options, ''], correct)}><Plus className="h-4 w-4" />Another option</Button>}
    </fieldset>
  );
}

function Accept({ values, onChange }: { values: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const add = () => { const v = text.trim(); if (v && !values.includes(v)) onChange([...values, v]); setText(''); };
  return (
    <div className="space-y-1.5">
      <Label htmlFor="accept">Also accept (optional)</Label>
      <div className="flex flex-wrap gap-2">
        {values.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-[9px] bg-[#F5EFE5] pl-2.5 pr-1 text-[15px] font-semibold">
            {v}<button type="button" aria-label={`Remove ${v}`} className="size-8 inline-flex items-center justify-center cursor-pointer" onClick={() => onChange(values.filter((x) => x !== v))}><X className="h-3.5 w-3.5" /></button>
          </span>
        ))}
        <Input id="accept" className="h-11 flex-1 min-w-[160px]" maxLength={200} placeholder="Type another answer, then Enter" value={text} onChange={(e) => setText(e.target.value)} onBlur={add}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
      </div>
      <p className="text-[14px] text-[#5E574C]">Capitals and accents don&rsquo;t matter. Close spellings come to you to check.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------

function useAutosave(path: string, round: QuizRoundRow | null, setRound: (r: QuizRoundRow) => void) {
  const [state, setState] = useState<SaveState>('saved');
  const latest = useRef(round);
  latest.current = round;
  const version = useRef(0);
  if (round && round.version > version.current) version.current = round.version;
  const dirty = useRef(false);
  const stale = useRef(false);
  const running = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Saves until nothing is left to save. One request at a time, so versions stay in step. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    running.current ??= (async () => {
      while (dirty.current && latest.current && !stale.current) {
        dirty.current = false;
        setState('saving');
        try {
          const { questions, type, answer_mode, title, config } = latest.current;
          const saved = await fetchAdmin<{ version: number }>(path, { method: 'PATCH', body: JSON.stringify({ questions, type, answer_mode, title, config, version: version.current }) });
          version.current = saved.version;
        } catch (err) {
          dirty.current = true;
          if (err instanceof ApiError && err.status === 409) { stale.current = true; setState('stale'); return false; }
          setState('failed');
          // A plain "fix this" from the server won't get better by itself.
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) showApiError(err);
          else timer.current = setTimeout(() => void flush(), 4000);
          return false;
        }
      }
      if (!stale.current) setState('saved');
      return !stale.current;
    })().finally(() => { running.current = null; });
    return running.current;
  }, [path]);

  const edit = useCallback((next: QuizRoundRow) => {
    latest.current = next;
    setRound(next);
    dirty.current = true;
    if (stale.current) return;
    setState('waiting');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
  }, [flush, setRound]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); };
    addEventListener('beforeunload', warn);
    // Leaving by any link still saves.
    return () => { removeEventListener('beforeunload', warn); if (dirty.current) void flush(); };
  }, [flush]);

  return { state, edit, flush };
}
