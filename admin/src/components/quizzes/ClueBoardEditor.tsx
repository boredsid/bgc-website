import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { BOARD_COLS, BOARD_ROWS, isEmptySquare, MAX_SUBJECT, questionProblem, type QuizQuestion } from '@/lib/quizProtocol';
import { blankQuestion, type QuizRoundRow } from '@/lib/quizzes';
import { cn } from '@/lib/utils';
import { Picture } from './Picture';
import { Sound } from './Sound';

const COLS = Array.from({ length: BOARD_COLS }, (_, i) => i);
const ROWS = Array.from({ length: BOARD_ROWS }, (_, i) => i);

/** Five subjects across, five values down. Tap a square to write its clue. */
export function ClueBoardEditor({ round, edit }: { round: QuizRoundRow; edit: (next: QuizRoundRow) => void }) {
  const { config, questions } = round;
  const subjects = config.categories ?? COLS.map(() => '');
  const values = config.values ?? [10, 20, 30, 40, 50];
  const find = (col: number, row: number) => questions.find((q) => q.data.col === col && q.data.row === row);
  const [[col, row], setOpen] = useState<[number, number]>(() => {
    const todo = questions.find((q) => questionProblem('clue_board', q));
    if (todo) return [todo.data.col ?? 0, todo.data.row ?? 0];
    for (const c of COLS) for (const r of ROWS) if (!find(c, r)) return [c, r];
    return [0, 0];
  });
  const current = find(col, row) ?? { ...blankQuestion('clue_board'), data: { col, row } };
  const form = useRef<HTMLElement>(null);
  const openSquare = (c: number, r: number) => {
    setOpen([c, r]);
    // On a phone the clue is below the board, so bring it up.
    if (innerWidth < 1024) requestAnimationFrame(() => form.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const change = (q: QuizQuestion) => edit({ ...round, questions: find(col, row) ? questions.map((x) => (x.id === q.id ? q : x)) : [...questions, q] });
  const name = (c: number) => subjects[c]?.trim() || `Subject ${c + 1}`;
  const problem = questionProblem('clue_board', current);
  const empty = isEmptySquare(current);
  const next = () => setOpen(row < BOARD_ROWS - 1 ? [col, row + 1] : col < BOARD_COLS - 1 ? [col + 1, 0] : [0, 0]);

  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_290px] gap-5 items-start min-w-0">
      <div className="space-y-3 min-w-0">
        <div className="lg:hidden space-y-2">
          <p className="text-[15px] font-semibold">Subjects</p>
          {COLS.map((c) => <Subject key={c} col={c} value={subjects[c] ?? ''} onChange={(v) => edit({ ...round, config: { ...config, categories: COLS.map((i) => (i === c ? v : subjects[i] ?? '')) } })} />)}
        </div>
        <div className="grid grid-cols-[34px_repeat(5,minmax(0,1fr))] lg:grid-cols-[42px_repeat(5,minmax(0,1fr))] gap-1.5 lg:gap-2">
          <span className="hidden lg:block" />
          {COLS.map((c) => (
            <div key={c} className="hidden lg:block"><Subject col={c} value={subjects[c] ?? ''} onChange={(v) => edit({ ...round, config: { ...config, categories: COLS.map((i) => (i === c ? v : subjects[i] ?? '')) } })} /></div>
          ))}
          <span className="lg:hidden" />
          {COLS.map((c) => <span key={c} className="lg:hidden text-[14px] font-semibold text-center leading-tight truncate self-end">{subjects[c]?.trim() || c + 1}</span>)}
          {ROWS.map((r) => (
            <div key={r} className="contents">
              <span className="sg text-[18px] font-bold tabular-nums self-center text-right pr-1">{values[r]}</span>
              {COLS.map((c) => {
                const q = find(c, r);
                const blank = !q || isEmptySquare(q);
                const todo = q ? questionProblem('clue_board', q) : null;
                const on = c === col && r === row;
                return (
                  <button key={c} type="button" onClick={() => openSquare(c, r)} aria-current={on} aria-label={`${name(c)} for ${values[r]}: ${blank ? 'empty' : todo ?? q!.answer}`}
                    className={cn('h-[52px] lg:h-[68px] min-w-0 rounded-[10px] border px-1 lg:px-2 text-[15px] leading-tight text-center lg:text-left cursor-pointer flex items-center justify-center lg:justify-start',
                      blank ? 'border-dashed border-[#CDBFA9] text-[#5E574C]' : todo ? 'bg-[#FFF1E4] border-[#F0C9A3]' : 'bg-white border-[#CDBFA9]', on && 'ring-2 ring-[#1A1A1A] border-[#1A1A1A] border-solid')}>
                    {blank ? <span className="hidden lg:inline">Empty</span> : <><Check className={cn('lg:hidden h-5 w-5', todo && 'opacity-30')} /><span className="hidden lg:block line-clamp-2 break-words">{todo ?? q!.answer}{q!.data.wager && !todo ? <span className="block text-[14px] text-[#9A3F05]">Wager</span> : null}</span></>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <p className="text-[15px] text-[#5E574C]">Leave a square empty and it shows as already used on the night.</p>
      </div>

      <section ref={form} className="fr-card p-4 space-y-4 min-w-0 scroll-mt-4" aria-label={`${name(col)} for ${values[row]}`}>
        <h2 className="sg text-[19px] font-bold break-words">{name(col)} for {values[row]}</h2>
        <div className="space-y-1.5"><Label htmlFor="clue">Clue</Label><Textarea id="clue" rows={4} maxLength={500} value={current.prompt} onChange={(e) => change({ ...current, prompt: e.target.value })} /></div>
        <div className="space-y-1.5">
          <Label htmlFor="clue-answer">Answer</Label>
          <Input id="clue-answer" className="h-11" maxLength={200} value={current.answer} onChange={(e) => change({ ...current, answer: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && !problem && !empty) { e.preventDefault(); next(); } }} />
        </div>
        <div className="flex flex-wrap gap-2"><Picture url={current.image_url} onChange={(image_url) => change({ ...current, image_url })} /><Sound url={current.data.sound_url} onChange={(sound_url) => change({ ...current, data: { ...current.data, sound_url } })} /></div>
        <div className="flex items-start justify-between gap-3">
          <div><Label htmlFor="wager">Secret wager</Label><p className="text-[14px] text-[#5E574C] leading-snug">Whoever picks it bets their own points, then answers alone.</p></div>
          <Switch id="wager" checked={current.data.wager === true} onCheckedChange={(on) => change({ ...current, data: { ...current.data, wager: on || undefined } })} />
        </div>
        <div className="space-y-1.5"><Label htmlFor="clue-note">Say this after the answer (optional)</Label><Textarea id="clue-note" rows={2} maxLength={500} value={current.note ?? ''} onChange={(e) => change({ ...current, note: e.target.value || null })} /></div>
        <div className="flex items-center justify-between gap-3">
          <p className={cn('text-[15px]', problem ? 'text-[#9A3F05] font-semibold' : 'text-[#1F5048]')} role="status">{problem ?? (empty ? '' : <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4" />Ready</span>)}</p>
          <Button variant="outline" onClick={next}>Next clue</Button>
        </div>
      </section>
    </div>
  );
}

function Subject({ col, value, onChange }: { col: number; value: string; onChange: (v: string) => void }) {
  return <Input aria-label={`Subject ${col + 1}`} placeholder={`Subject ${col + 1}`} maxLength={MAX_SUBJECT} className="h-11 px-2.5 text-[15px] font-semibold" value={value} onChange={(e) => onChange(e.target.value)} />;
}
