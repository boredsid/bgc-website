import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { questionProblem, type QuizQuestion, type RoundType } from '@/lib/quizProtocol';
import { parsePasted } from '@/lib/quizzes';
import { cn } from '@/lib/utils';

const HINT: Partial<Record<RoundType, { about: string; example: string }>> = {
  open: {
    about: 'Copy from a Google Doc or Sheet. One question per line, then its answer.',
    example: 'What is the currency of Japan? - Yen\nWhich river runs through Budapest? - Danube / The Danube',
  },
  multiple_choice: {
    about: 'Copy from a Google Doc or Sheet. One question per line, then its options, with a star on the right one.',
    example: 'How many train cars does each player start with? | 40 | *45 | 48 | 50',
  },
  link: {
    about: 'Copy from a Google Doc or Sheet. One set per line: four clues, then what links them.',
    example: 'Qwirkle | Hanabi | Dominion | Kingdomino | Spiel des Jahres winners',
  },
  sequence: {
    about: 'Copy from a Google Doc or Sheet. One per line: three in a row, then what comes fourth.',
    example: 'Rat | Ox | Tiger | Rabbit',
  },
  missing_vowels: {
    about: 'Copy from a Google Doc or Sheet. One answer per line, with its vowels in. You can put what kind of thing it is first.',
    example: 'Board games: Ticket to Ride\nBoard games: Carcassonne\nRivers: Brahmaputra',
  },
  pounce: {
    about: 'Copy from a Google Doc or Sheet. One question per line, then its answer.',
    example: 'In 1965 Howrah Bridge was renamed after which Nobel laureate? - Rabindranath Tagore / Tagore',
  },
  wall: {
    about: 'Copy from a Google Doc or Sheet. One group per line: what links it, then its four words. Every four lines make a wall.',
    example: 'Catan resources: Brick, Ore, Wool, Grain\nCluedo weapons: Rope, Dagger, Spanner, Candlestick\nMonopoly tokens: Iron, Boot, Thimble, Top hat\nRoads in Bengaluru: Brigade, Residency, Richmond, Cunningham',
  },
  nearest: {
    about: 'Copy from a Google Doc or Sheet. One question per line, then its number.',
    example: 'How tall is the Burj Khalifa, in metres? - 828',
  },
};

export function PasteDialog({ open, type, room, onAdd, onClose }: { open: boolean; type: RoundType; room: number; onAdd: (questions: QuizQuestion[]) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const hint = HINT[type] ?? HINT.open!;
  const found = useMemo(() => parsePasted(text, type).slice(0, room), [text, type, room]);
  const unfinished = found.filter((q) => questionProblem(type, q)).length;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[860px] max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Paste a list</DialogTitle>
          <DialogDescription>{hint.about}</DialogDescription>
        </DialogHeader>
        <div className="grid md:grid-cols-2 gap-4">
          <Textarea aria-label="Your questions" className="min-h-[180px] md:min-h-[340px] text-[15px]" placeholder={hint.example} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="space-y-2 md:max-h-[340px] overflow-y-auto" aria-live="polite">
            {found.length === 0 && <p className="text-[15px] text-[#5E574C] p-3">What we read will show up here.</p>}
            {found.map((q) => {
              const problem = questionProblem(type, q);
              return (
                <div key={q.id} className={cn('p-3 text-[15px]', problem ? 'fr-card-needs' : 'fr-card-teal')}>
                  <p className="font-semibold break-words">{q.data.groups ? q.data.groups.map((g) => g.link).filter(Boolean).join(', ') : q.data.clues ? q.data.clues.filter(Boolean).join(', ') : q.prompt}</p>
                  {type !== 'multiple_choice' ? <p className="break-words">{[q.answer, ...q.accept].filter(Boolean).join(', ')}</p>
                    : <p className="break-words">{q.data.options!.map((o, i) => <span key={i} className={i === q.data.correct ? 'font-bold' : 'text-[#5E574C]'}>{i > 0 && ' · '}{o}</span>)}</p>}
                  {problem && <p className="text-[#9A3F05] font-semibold">{problem === 'Add the answer' ? 'No answer found. You can add it next.' : `${problem}. You can fix it next.`}</p>}
                </div>
              );
            })}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!found.length} onClick={() => { onAdd(found); setText(''); }}>
            {found.length ? `Add ${found.length} ${found.length === 1 ? 'question' : 'questions'}${unfinished ? `, ${unfinished} to finish` : ''}` : 'Add questions'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
