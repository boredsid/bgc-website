import { Bell, Mic, Smartphone, type LucideIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { type AnswerMode, type RoundType } from '@/lib/quizProtocol';

export const MODE_ICONS: Record<AnswerMode, LucideIcon> = { phones: Smartphone, buzz: Bell, aloud: Mic };

interface Kind { type: RoundType; mode: AnswerMode; name: string; about: string }
const GROUPS: Array<{ mode: AnswerMode; title: string; kinds: Kind[] }> = [
  {
    mode: 'phones', title: 'Everyone at once, on phones', kinds: [
      { type: 'multiple_choice', mode: 'phones', name: 'Multiple choice', about: 'Tap A, B, C or D. The easiest way to warm people up.' },
      { type: 'open', mode: 'phones', name: 'Type the answer', about: 'Free text. Near misses come to you to judge.' },
    ],
  },
  { mode: 'buzz', title: 'First to buzz', kinds: [{ type: 'open', mode: 'buzz', name: 'Buzzer', about: 'Phones become buzzers. The answer is said out loud. Works with pictures.' }] },
  { mode: 'aloud', title: 'Out loud, one at a time', kinds: [{ type: 'open', mode: 'aloud', name: 'Round the room', about: 'A question each. Miss it and it passes on. No phones needed.' }] },
];

export function AddRoundDialog({ open, busy, onPick, onClose }: { open: boolean; busy: boolean; onPick: (type: RoundType, mode: AnswerMode) => void; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[640px] max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add a round</DialogTitle>
          <DialogDescription>Points and timing are filled in for you. You can change how people answer later.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {GROUPS.map((g) => {
            const Icon = MODE_ICONS[g.mode];
            return (
              <section key={g.mode} className="space-y-2">
                <h3 className="sg text-[17px] font-bold flex items-center gap-2"><Icon className="h-[18px] w-[18px]" />{g.title}</h3>
                <div className="grid sm:grid-cols-2 gap-2.5">
                  {g.kinds.map((k) => (
                    <button key={k.name} type="button" disabled={busy} onClick={() => onPick(k.type, k.mode)}
                      className="fr-card p-3.5 text-left hover:bg-[#FBF7F1] cursor-pointer disabled:opacity-60">
                      <span className="sg block text-[17px] font-bold">{k.name}</span>
                      <span className="block text-[15px] text-[#5E574C] leading-snug mt-0.5">{k.about}</span>
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
