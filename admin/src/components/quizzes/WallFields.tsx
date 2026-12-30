import { useMemo, useState } from 'react';
import { Play, Shuffle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { MAX_TILE, questionProblem, wallTiles, type QuizQuestion, type WallGroup } from '@/lib/quizProtocol';
import { cn } from '@/lib/utils';

export const GROUP_COLOURS = ['#FFD166', '#A8E6CF', '#C3A6FF', '#9CC9FF'];
const EXAMPLES = ['e.g. Catan resources', 'e.g. Cluedo weapons', 'e.g. Monopoly tokens', 'e.g. Roads in Bengaluru'];
const blank = (): WallGroup => ({ link: '', accept: [], words: ['', '', '', ''] });

/** Four groups of four, written in order. People see them mixed up. */
export function WallFields({ question: q, onChange }: { question: QuizQuestion; onChange: (q: QuizQuestion) => void }) {
  const [trying, setTrying] = useState(false);
  const groups = [0, 1, 2, 3].map((i) => q.data.groups?.[i] ?? blank());
  const set = (i: number, change: Partial<WallGroup>) => onChange({ ...q, data: { ...q.data, groups: groups.map((g, k) => (k === i ? { ...g, ...change } : g)) } });
  const tiles = useMemo(() => wallTiles({ data: { ...q.data, groups } }), [q.data]);
  const ready = questionProblem('wall', q) === null;

  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_300px] gap-5 items-start">
      <div className="space-y-3">
        {groups.map((g, i) => (
          <fieldset key={i} className="rounded-[12px] border border-[#E8DECF] bg-[#FFFCF8] p-3 space-y-2">
            <legend className="sr-only">Group {i + 1}</legend>
            <div className="flex items-center gap-2.5">
              <span aria-hidden="true" className="size-5 rounded-[6px] border-2 border-[#1A1A1A] shrink-0" style={{ background: GROUP_COLOURS[i] }} />
              <Input aria-label={`What links group ${i + 1}`} className="h-11 font-semibold" autoFocus={i === 0} maxLength={120} placeholder={EXAMPLES[i]} value={g.link} onChange={(e) => set(i, { link: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {g.words.map((w, k) => <Input key={k} aria-label={`Group ${i + 1}, tile ${k + 1}`} className="h-11" maxLength={MAX_TILE} value={w} onChange={(e) => set(i, { words: g.words.map((x, n) => (n === k ? e.target.value : x)) })} />)}
            </div>
            <AlsoAccept values={g.accept} label={`Also accept for group ${i + 1}`} onChange={(accept) => set(i, { accept })} />
          </fieldset>
        ))}
      </div>
      <div className="space-y-3">
        <p className="text-[15px] font-semibold">How it will look, shuffled</p>
        <div className="grid grid-cols-4 gap-1.5 rounded-[12px] bg-[#1E4D45] p-2.5">
          {tiles.map((t, i) => <span key={i} className="sg min-h-[40px] flex items-center justify-center text-center rounded-[7px] border border-[#1A1A1A] bg-[#FFF8E7] px-0.5 leading-tight font-bold break-words overflow-hidden" style={{ fontSize: t.word.length > 9 ? 9.5 : 11.5 }}>{t.word}</span>)}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => onChange({ ...q, data: { ...q.data, groups, shuffle: ((q.data.shuffle ?? 0) + 1) % 10_000 } })}><Shuffle className="h-4 w-4" />Shuffle again</Button>
          <Button variant="outline" size="sm" className="min-h-[44px]" disabled={!ready} onClick={() => setTrying(true)}><Play className="h-4 w-4" />Try it yourself</Button>
        </div>
        <p className="text-[14px] text-[#5E574C] leading-snug"><b className="text-[#1A1A1A]">Make it trickier.</b> The best walls have a word that could sit in two groups. Iron looks like it belongs with Ore. Just check there&rsquo;s only one full answer.</p>
      </div>
      {trying && <TryWall question={q} onClose={() => setTrying(false)} />}
    </div>
  );
}

/** One box for the other ways to say it, split at each slash. */
function AlsoAccept({ values, label, onChange }: { values: string[]; label: string; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(values.join(' / '));
  return <Input aria-label={label} className="h-10 text-[14px]" placeholder="Also accept (optional), with / between" value={text}
    onChange={(e) => { setText(e.target.value); onChange(e.target.value.split('/').map((s) => s.trim()).filter(Boolean).slice(0, 20)); }} />;
}

/** The wall as a player gets it, without the clock. */
function TryWall({ question, onClose }: { question: QuizQuestion; onClose: () => void }) {
  const tiles = useMemo(() => wallTiles(question), [question]);
  const [picked, setPicked] = useState<number[]>([]);
  const [found, setFound] = useState<number[]>([]);
  const [wrong, setWrong] = useState(0);
  const tap = (i: number) => {
    const next = picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i];
    if (next.length < 4) return setPicked(next);
    setPicked([]);
    const group = tiles[next[0]].group;
    if (!next.every((x) => tiles[x].group === group)) return setWrong((n) => n + 1);
    const all = [...found, group];
    setFound(all.length === 3 ? [...all, [0, 1, 2, 3].find((g) => !all.includes(g))!] : all);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[560px] max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{found.length === 4 ? 'Solved' : 'Tap four that go together'}</DialogTitle>
          <DialogDescription>{wrong ? `${wrong} wrong ${wrong === 1 ? 'guess' : 'guesses'} so far.` : 'Only you can see this.'}</DialogDescription>
        </DialogHeader>
        {found.map((g) => <div key={g} className="rounded-[12px] border-2 border-[#1A1A1A] px-3 py-2 text-center text-[15px]" style={{ background: GROUP_COLOURS[g] }}><b className="sg block text-[17px]">{question.data.groups![g].link}</b>{question.data.groups![g].words.join(', ')}</div>)}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {tiles.map((t, i) => !found.includes(t.group) && (
            <button key={i} type="button" aria-pressed={picked.includes(i)} onClick={() => tap(i)}
              className={cn('sg min-h-[54px] rounded-[10px] border-2 border-[#1A1A1A] px-1.5 text-[15px] font-bold leading-tight break-words cursor-pointer', picked.includes(i) ? 'bg-[#1A1A1A] text-white' : 'bg-white')}>{t.word}</button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
