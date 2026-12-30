import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Check, Plus, Shuffle, Trash2, X } from 'lucide-react';
import { PageHeader } from '@/components/fr';
import { MODE_ICONS } from '@/components/quizzes/AddRoundDialog';
import { ClueBoardEditor } from '@/components/quizzes/ClueBoardEditor';
import { PasteDialog } from '@/components/quizzes/PasteDialog';
import { Picture } from '@/components/quizzes/Picture';
import { Sound } from '@/components/quizzes/Sound';
import { WallFields } from '@/components/quizzes/WallFields';
import { WholeNumber } from '@/components/quizzes/WholeNumber';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { ANSWER_MODES, CLUES, isEmptySquare, MAX_CLUE, MAX_OPTIONS, MAX_QUESTIONS, modesFor, puzzleOf, questionProblem, roundLabel, UNCOVER_FROM, vowelPuzzle, type QuizQuestion, type RoundType } from '@/lib/quizProtocol';
import { blankQuestion, canPaste, questionName, type QuizFull, type QuizRoundRow } from '@/lib/quizzes';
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
      setRound(r.questions.length || r.type === 'clue_board' ? r : { ...r, questions: [blankQuestion(r.type)] });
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
  const board = round.type === 'clue_board';
  // These need the whole width, so their settings go underneath.
  const wide = board || round.type === 'wall';
  const filled = questions.filter((q) => !isEmptySquare(q)).length;
  const modes = ANSWER_MODES.filter((m) => modesFor(round.type).includes(m.key));
  const setQuestions = (next: QuizQuestion[]) => edit({ ...round, questions: next });
  const setConfig = (change: Partial<typeof config>) => edit({ ...round, config: { ...config, ...change } });

  function add() {
    if (questions.length >= MAX_QUESTIONS) return toast.error(`A round can have at most ${MAX_QUESTIONS} questions.`);
    const fresh = blankQuestion(round!.type);
    // The kind of thing is usually the same all the way through.
    if (round!.type === 'missing_vowels') fresh.prompt = questions[questions.length - 1]?.prompt ?? '';
    setQuestions([...questions, fresh]);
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
            {canPaste(round.type) && <Button variant="outline" onClick={() => setPasting(true)}>Paste a list</Button>}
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

      <div className={cn('grid gap-5 items-start', !wide && 'lg:grid-cols-[220px_1fr_270px]')}>
        {board ? (
          <div className="min-w-0 space-y-3">
            <p className="text-[14px] font-semibold text-[#5E574C]">{filled} of 25 squares filled</p>
            <ClueBoardEditor round={round} edit={edit} />
          </div>
        ) : <nav aria-label="Questions" className="min-w-0">
          <p className="text-[14px] font-semibold text-[#5E574C] mb-2">{written} of {questions.length} ready</p>
          <ol className={cn('flex gap-1.5 overflow-x-auto p-0.5 pb-1', !wide && 'lg:flex-col')}>
            {questions.map((q, i) => {
              const problem = questionProblem(round.type, q);
              return (
                <li key={q.id} className="shrink-0 lg:shrink">
                  <button type="button" onClick={() => setOpen(i)} aria-current={i === open}
                    aria-label={`Question ${i + 1}: ${questionName(q, round.type)}${problem ? `. ${problem}` : ''}`}
                    className={cn('w-full min-h-[44px] flex items-center gap-2 rounded-[10px] px-3 text-left text-[15px] cursor-pointer',
                      i === open ? 'bg-white ring-1 ring-[#1A1A1A] font-semibold' : 'hover:bg-[#F5EFE5]')}>
                    <span className="tabular-nums text-[#5E574C] w-5">{i + 1}</span>
                    <span className="hidden lg:block flex-1 min-w-0 truncate">{questionName(q, round.type)}</span>
                    {problem && <span aria-hidden="true" className="w-2 h-2 rounded-full bg-[#F47B20] shrink-0" />}
                  </button>
                </li>
              );
            })}
            <li className="shrink-0"><Button variant="outline" size="sm" className="border-dashed min-h-[44px]" style={wide ? undefined : { width: '100%' }} onClick={add}><Plus className="h-4 w-4" />{round.type === 'wall' ? 'Another wall' : 'Next question'}</Button></li>
          </ol>
        </nav>}

        {!board && current && (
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

        <aside className={wide ? 'grid md:grid-cols-2 xl:grid-cols-3 gap-6 items-start border-t border-[#E8DECF] pt-5' : 'space-y-5'}>
          {modes.length > 1 && <fieldset className="space-y-2">
            <legend className="text-[15px] font-semibold mb-2">How people answer</legend>
            {modes.map((m) => {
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
          </fieldset>}

          <div className="space-y-3">
            <h2 className="text-[15px] font-semibold">Points</h2>
            {board && (
              <>
                <div className="grid grid-cols-5 gap-2">
                  {config.values!.map((v, i) => <WholeNumber key={i} label={`Value of row ${i + 1}`} value={v} min={1} max={1000} onChange={(n) => setConfig({ values: config.values!.map((x, k) => (k === i ? n : x)) })} />)}
                </div>
                <div className="flex items-center justify-between gap-3"><Label htmlFor="lose">Lose the value if wrong</Label><Switch id="lose" checked={config.lose_value === true} onCheckedChange={(v) => setConfig({ lose_value: v })} /></div>
              </>
            )}
            {config.ladder && (
              <div className="grid grid-cols-4 lg:grid-cols-2 gap-2">
                {config.ladder.map((v, i) => <div key={i} className="space-y-1"><Label htmlFor={`step-${i}`}>At clue {i + 1}</Label><WholeNumber id={`step-${i}`} value={v} min={1} max={1000} onChange={(n) => setConfig({ ladder: config.ladder!.map((x, k) => (k === i ? n : x)) })} /></div>)}
              </div>
            )}
            {round.type === 'wall' && (
              <div className="grid grid-cols-3 lg:grid-cols-1 gap-3">
                <div className="space-y-1"><Label htmlFor="right">Each group</Label><WholeNumber id="right" value={config.points_right} min={1} max={1000} onChange={(v) => setConfig({ points_right: v })} /></div>
                <div className="space-y-1"><Label htmlFor="link-points">Each link named</Label><WholeNumber id="link-points" value={config.points_link ?? 0} min={0} max={1000} onChange={(v) => setConfig({ points_link: v })} /></div>
                <div className="space-y-1"><Label htmlFor="all-points">Extra for the lot</Label><WholeNumber id="all-points" value={config.points_all ?? 0} min={0} max={1000} onChange={(v) => setConfig({ points_all: v })} /></div>
              </div>
            )}
            {round.type === 'nearest' && <div className="space-y-1"><Label htmlFor="right">For the closest</Label><WholeNumber id="right" value={config.points_right} min={1} max={1000} onChange={(v) => setConfig({ points_right: v })} /></div>}
            {!board && !config.ladder && round.type !== 'nearest' && round.type !== 'wall' && <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="right">Right</Label><WholeNumber id="right" value={config.points_right} min={1} max={1000} onChange={(v) => setConfig({ points_right: v })} /></div>
              <div className="space-y-1"><Label htmlFor="wrong">{round.type === 'pounce' ? 'Lost on a wrong pounce' : 'Lost if wrong'}</Label><WholeNumber id="wrong" value={config.points_wrong} min={0} max={1000} onChange={(v) => setConfig({ points_wrong: v })} /></div>
            </div>}
            {round.type === 'open' && round.answer_mode === 'buzz' && questions.some((q) => q.data.uncover) && (
              <div className="flex items-center justify-between gap-3"><Label htmlFor="uncover-from">Hidden pictures start at</Label><div className="w-[84px]"><WholeNumber id="uncover-from" value={config.uncover_from ?? UNCOVER_FROM} min={config.points_right} max={1000} onChange={(v) => setConfig({ uncover_from: v })} /></div></div>
            )}
            {(round.answer_mode === 'phones' || round.type === 'pounce') && (
              <>
                <div className="flex items-center justify-between gap-3"><Label htmlFor="seconds">{config.ladder ? 'Seconds for each clue' : round.type === 'wall' ? 'Seconds to find the groups' : round.type === 'pounce' ? 'Seconds to pounce' : 'Seconds to answer'}</Label><div className="w-[84px]"><WholeNumber id="seconds" value={config.seconds} min={5} max={300} onChange={(v) => setConfig({ seconds: v })} /></div></div>
                {(round.type === 'multiple_choice' || round.type === 'open') && <div className="flex items-center justify-between gap-3"><Label htmlFor="quick">Extra for being quick</Label><Switch id="quick" checked={config.speed_bonus} onCheckedChange={(v) => setConfig({ speed_bonus: v })} /></div>}
              </>
            )}
          </div>

          <div className="space-y-5">
            <div className="fr-card-teal p-3.5 text-[15px] leading-snug">{inShort(round)}</div>
            <div className="space-y-1">
              <Label htmlFor="title">Your own name for this round (optional)</Label>
              <Input id="title" maxLength={80} placeholder={roundLabel(round.type, round.answer_mode)} value={round.title ?? ''} onChange={(e) => edit({ ...round, title: e.target.value || null })} />
            </div>
          </div>
        </aside>
      </div>

      <PasteDialog open={pasting} type={round.type} room={MAX_QUESTIONS - questions.length} onClose={() => setPasting(false)}
        onAdd={(found) => {
          // Don't leave an untouched blank in front of the pasted ones.
          const kept = questions.filter((q) => q.prompt.trim() || q.answer.trim() || q.image_url || [...(q.data.options ?? []), ...(q.data.clues ?? []), ...(q.data.groups ?? []).flatMap((g) => [g.link, ...g.words])].some((o) => o.trim()));
          setQuestions([...kept, ...found]);
          setOpen(Math.max(0, kept.length + found.findIndex((q) => questionProblem(round.type, q))));
          setPasting(false);
          toast.success(`${found.length} ${found.length === 1 ? 'question' : 'questions'} added`);
        }} />
    </div>
  );
}

/** The settings as one sentence, so nobody has to work out what they add up to. */
export function inShort({ type, answer_mode, config: c }: Pick<QuizRoundRow, 'type' | 'answer_mode' | 'config'>): string {
  const wrong = c.points_wrong ? `lose ${c.points_wrong} if you're wrong` : "nothing lost if you're wrong";
  if (type === 'nearest') return `In short: everyone has ${c.seconds} seconds to type a number. ${c.points_right} points to the closest, or to each if two are as close.`;
  if (type === 'wall') return `In short: everyone sorts the wall on their phone in ${c.seconds} seconds, then has 45 more to name the links. ${c.points_right} points a group, ${c.points_link} a link, and ${c.points_all} extra for getting everything.`;
  if (type === 'pounce') return `In short: everyone but the side it goes to has ${c.seconds} seconds to pounce in secret, for ${c.points_right} points or minus ${c.points_wrong}. Then it goes round out loud for ${c.points_right}, with nothing lost for a miss.`;
  if (type === 'clue_board') {
    const lose = c.lose_value ? 'A wrong answer loses its value' : 'Nothing is lost for a wrong answer';
    const how = answer_mode === 'phones' ? `everyone types an answer in ${c.seconds} seconds` : answer_mode === 'buzz' ? 'first to buzz answers out loud' : 'it goes round, one at a time';
    return `In short: someone picks a square, then ${how}. ${lose}, and whoever gets it right picks next.`;
  }
  if (c.ladder) {
    const drop = `${c.ladder.slice(0, -1).join(', ')} and then ${c.ladder[c.ladder.length - 1]} points`;
    if (answer_mode === 'phones') return `In short: a new clue every ${c.seconds} seconds. A right answer is worth ${drop}. One guess each.`;
    return `In short: you show each clue when you're ready. A right answer is worth ${drop}. ${answer_mode === 'buzz' ? 'First to buzz answers.' : 'One at a time, out loud.'}`;
  }
  if (answer_mode === 'phones') {
    return `In short: everyone has ${c.seconds} seconds. ${c.points_right} points if you're right${c.speed_bonus ? `, plus up to ${Math.round(c.points_right / 2)} for locking in early` : ''}, ${wrong}.`;
  }
  if (answer_mode === 'buzz') return `In short: first to buzz answers out loud. ${c.points_right} points if you're right, ${wrong}, and the next in line gets a go.`;
  return `In short: one at a time, out loud. ${c.points_right} points if you're right, ${wrong}, and it passes to the next.`;
}

// ---------------------------------------------------------------------------

function QuestionForm({ round, question: q, number, onChange, onNext, tools }: {
  round: QuizRoundRow; question: QuizQuestion; number: number; onChange: (q: QuizQuestion) => void; onNext: () => void; tools: React.ReactNode;
}) {
  const { type } = round;
  const problem = questionProblem(type, q);
  const touched = !!(q.prompt || q.answer || q.data.options?.some(Boolean) || q.data.clues?.some(Boolean) || q.data.groups?.some((g) => g.link || g.words.some(Boolean)));
  const silent = !!CLUES[type] || type === 'missing_vowels' || type === 'wall';
  // Enter in the last box goes to the next question once this one is done.
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && !problem) { e.preventDefault(); onNext(); } };

  return (
    <section className="fr-card p-4 lg:p-5 space-y-4 min-w-0" aria-label={`Question ${number}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="sg text-[19px] font-bold">{type === 'wall' ? 'Wall' : 'Question'} {number}</h2>
        {tools}
      </div>
      {type === 'wall' ? <WallFields question={q} onChange={onChange} />
        : CLUES[type] ? <ClueFields question={q} type={type} onChange={onChange} onKeyDown={enter} />
        : type === 'missing_vowels' ? <VowelFields question={q} onChange={onChange} onKeyDown={enter} /> : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="prompt">Question</Label>
              <Textarea id="prompt" rows={3} maxLength={500} autoFocus value={q.prompt} onChange={(e) => onChange({ ...q, prompt: e.target.value })} />
            </div>
            {type === 'multiple_choice' ? <Options question={q} onChange={onChange} /> : type === 'nearest' ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label htmlFor="answer">The number</Label><Input id="answer" className="h-11" inputMode="decimal" maxLength={40} value={q.answer} onChange={(e) => onChange({ ...q, answer: e.target.value })} onKeyDown={enter} /></div>
                <div className="space-y-1.5"><Label htmlFor="unit">Counted in (optional)</Label><Input id="unit" className="h-11" maxLength={20} placeholder="e.g. metres" value={q.data.unit ?? ''} onChange={(e) => onChange({ ...q, data: { ...q.data, unit: e.target.value } })} onKeyDown={enter} /></div>
              </div>
            ) : (
              <div className="space-y-1.5"><Label htmlFor="answer">Answer</Label><Input id="answer" className="h-11" maxLength={200} value={q.answer} onChange={(e) => onChange({ ...q, answer: e.target.value })} onKeyDown={enter} /></div>
            )}
          </>
        )}
      {(round.answer_mode === 'phones' || type === 'pounce') && type !== 'multiple_choice' && type !== 'nearest' && type !== 'wall' && <Accept values={q.accept} onChange={(accept) => onChange({ ...q, accept })} />}
      {!silent && (
        <div className="flex flex-wrap gap-2">
          <Picture url={q.image_url} onChange={(image_url) => onChange({ ...q, image_url, data: image_url ? q.data : { ...q.data, uncover: undefined } })} />
          <Sound url={q.data.sound_url} onChange={(sound_url) => onChange({ ...q, data: { ...q.data, sound_url } })} />
        </div>
      )}
      {type === 'open' && round.answer_mode === 'buzz' && q.image_url && (
        <div className="flex items-start justify-between gap-3">
          <div><Label htmlFor="uncover">Uncover it bit by bit</Label><p className="text-[14px] text-[#5E574C] leading-snug">It starts covered, and a tile comes off every three seconds. The sooner they buzz, the more it&rsquo;s worth.</p></div>
          <Switch id="uncover" checked={q.data.uncover === true} onCheckedChange={(on) => onChange({ ...q, data: { ...q.data, uncover: on || undefined } })} />
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="note">Say this after the answer (optional)</Label>
        <Textarea id="note" rows={2} maxLength={500} value={q.note ?? ''} onChange={(e) => onChange({ ...q, note: e.target.value || null })} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className={cn('text-[15px]', problem ? 'text-[#9A3F05] font-semibold' : 'text-[#1F5048]')} role="status">
          {problem ? (touched ? problem : '') : <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4" />Ready</span>}
        </p>
        <Button variant="outline" onClick={onNext}>{type === 'wall' ? 'Next wall' : 'Next question'}</Button>
      </div>
    </section>
  );
}

function ClueFields({ question: q, type, onChange, onKeyDown }: { question: QuizQuestion; type: RoundType; onChange: (q: QuizQuestion) => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const link = type === 'link';
  const clues = Array.from({ length: CLUES[type]! }, (_, i) => q.data.clues?.[i] ?? '');
  return (
    <>
      <fieldset className="space-y-2">
        <legend className="text-[15px] font-semibold mb-1.5">{link ? 'Four clues, hardest first' : 'The first three, in order'}</legend>
        {clues.map((c, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="sg w-6 text-center text-[17px] font-bold text-[#5E574C]">{i + 1}</span>
            <Input aria-label={`Clue ${i + 1}`} className="h-11" autoFocus={i === 0} maxLength={MAX_CLUE} value={c} onChange={(e) => onChange({ ...q, data: { clues: clues.map((x, k) => (k === i ? e.target.value : x)) } })} />
          </div>
        ))}
      </fieldset>
      <div className="space-y-1.5"><Label htmlFor="answer">{link ? 'What links them' : 'What comes fourth'}</Label><Input id="answer" className="h-11" maxLength={200} value={q.answer} onChange={(e) => onChange({ ...q, answer: e.target.value })} onKeyDown={onKeyDown} /></div>
    </>
  );
}

function VowelFields({ question: q, onChange, onKeyDown }: { question: QuizQuestion; onChange: (q: QuizQuestion) => void; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const tries = useRef(0);
  const puzzle = puzzleOf(q);
  function shuffle() {
    for (let i = 0; i < 8; i++) {
      const next = vowelPuzzle(q.answer, ++tries.current);
      if (next !== puzzle) return onChange({ ...q, data: { puzzle: next } });
    }
  }
  return (
    <>
      <div className="space-y-1.5"><Label htmlFor="answer">Answer, with its vowels in</Label><Input id="answer" className="h-11" autoFocus maxLength={200} placeholder="e.g. Ticket to Ride" value={q.answer} onChange={(e) => onChange({ ...q, answer: e.target.value })} onKeyDown={onKeyDown} /></div>
      {puzzle && (
        <div className="fr-card-teal p-3.5 flex items-center gap-3">
          <div className="flex-1 min-w-0"><p className="text-[14px] text-[#1F5048]">What people see</p><p className="sg text-[22px] font-bold tracking-[.1em] break-words">{puzzle}</p></div>
          <Button variant="outline" size="sm" className="min-h-[44px]" onClick={shuffle}><Shuffle className="h-4 w-4" />Move the gaps</Button>
        </div>
      )}
      <div className="space-y-1.5"><Label htmlFor="prompt">What kind of thing is it? (optional)</Label><Input id="prompt" className="h-11" maxLength={60} placeholder="e.g. Board games" value={q.prompt} onChange={(e) => onChange({ ...q, prompt: e.target.value })} /><p className="text-[14px] text-[#5E574C]">Shown before the letters appear.</p></div>
    </>
  );
}

function Options({ question: q, onChange }: { question: QuizQuestion; onChange: (q: QuizQuestion) => void }) {
  const options = q.data.options ?? [];
  const correct = q.data.correct ?? null;
  const set = (next: string[], right: number | null) => onChange({ ...q, data: { ...q.data, options: next, correct: right }, answer: right === null ? '' : (next[right] ?? '') });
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
