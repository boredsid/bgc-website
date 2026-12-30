import { Bell, Mic, Smartphone, type LucideIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ROUND_KINDS, type AnswerMode, type RoundKind, type RoundType } from '@/lib/quizProtocol';

export const MODE_ICONS: Record<AnswerMode, LucideIcon> = { phones: Smartphone, buzz: Bell, aloud: Mic };

const GROUPS: Array<{ mode: AnswerMode; title: string }> = [
  { mode: 'phones', title: 'Everyone at once, on phones' },
  { mode: 'buzz', title: 'First to buzz' },
  { mode: 'aloud', title: 'Out loud, one at a time' },
];

export function AddRoundDialog({ open, busy, onPick, onClose }: { open: boolean; busy: boolean; onPick: (type: RoundType, mode: AnswerMode) => void; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-[760px] max-h-[90dvh] overflow-y-auto">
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
                  {ROUND_KINDS.filter((k) => k.group === g.mode).map((k) => (
                    <button key={k.label} type="button" disabled={busy} onClick={() => onPick(k.type, k.mode)}
                      className="fr-card p-3 text-left hover:bg-[#FBF7F1] cursor-pointer disabled:opacity-60 flex items-center gap-3">
                      <Sketch kind={k} />
                      <span className="min-w-0"><span className="sg block text-[17px] font-bold">{k.label}</span><span className="block text-[15px] text-[#5E574C] leading-snug mt-0.5">{k.about}</span></span>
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

/** What the round looks like on the big screen, in miniature. */
function Sketch({ kind }: { kind: RoundKind }) {
  const box = (x: number, y: number, w: number, h: number, fill = '#FFF8E7') => <rect key={`${x}.${y}`} x={x} y={y} width={w} height={h} rx="3" fill={fill} stroke="#1A1A1A" strokeWidth="1.5" />;
  const gap = (x: number, y: number, w: number, h: number) => <rect key={`${x}.${y}`} x={x} y={y} width={w} height={h} rx="3" fill="none" stroke="#BFD8D2" strokeWidth="1.2" strokeDasharray="3 2.5" />;
  const yellow = '#FFD166';
  const letter = (x: number, c: string) => <g key={x}>{box(x, 17, 12, 20, yellow)}<text x={x + 6} y="31" fontSize="12" fontWeight="700" textAnchor="middle" fill="#1A1A1A" fontFamily="Space Grotesk, sans-serif">{c}</text></g>;
  const key = `${kind.type}.${kind.mode}`;
  return (
    <svg aria-hidden="true" width="84" height="54" viewBox="0 0 84 54" className="shrink-0 rounded-[9px]" style={{ background: '#1E4D45' }}>
      {key === 'multiple_choice.phones' && [box(8, 7, 68, 14), box(8, 26, 32, 9), box(44, 26, 32, 9, yellow), box(8, 39, 32, 9), box(44, 39, 32, 9)]}
      {key === 'open.phones' && [box(8, 9, 68, 18), box(8, 34, 44, 11, yellow)]}
      {key === 'link.phones' && [box(7, 14, 15, 26), box(25, 14, 15, 26), box(43, 14, 15, 26, yellow), gap(61, 14, 15, 26)]}
      {key === 'sequence.phones' && [box(7, 14, 15, 26), box(25, 14, 15, 26), box(43, 14, 15, 26), box(61, 14, 15, 26, '#F47B20')]}
      {key === 'nearest.phones' && [box(8, 32, 68, 5), box(43, 9, 4, 28, '#F47B20'), ...[14, 30, 55, 68].map((x) => <circle key={x} cx={x} cy="26" r="4" fill={yellow} stroke="#1A1A1A" strokeWidth="1.5" />)]}
      {key === 'wall.phones' && [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => box(8 + c * 17.5, 6 + r * 11, 14, 8.5, ['#FFD166', '#A8E6CF', '#C3A6FF', '#9CC9FF'][(c * 3 + r) % 4])))}
      {key === 'pounce.aloud' && <g>{box(8, 8, 68, 13)}{box(8, 28, 26, 17, yellow)}<path d="M42 41q5-15 10-1q5-15 10-1q4-10 8-3" fill="none" stroke="#FFF8E7" strokeWidth="2.5" strokeLinecap="round" /></g>}
      {key === 'clue_board.buzz' && [0, 1, 2, 3].flatMap((c) => [0, 1, 2].map((r) => (r === 0 && c % 2 ? gap(8 + c * 17.5, 9 + r * 13, 14, 10) : box(8 + c * 17.5, 9 + r * 13, 14, 10, yellow))))}
      {key === 'open.buzz' && <g><path d="M22 41a20 18 0 0 1 40 0z" fill="#F47B20" stroke="#1A1A1A" strokeWidth="2" /><rect x="16" y="40" width="52" height="6" rx="3" fill="#FFF8E7" stroke="#1A1A1A" strokeWidth="1.5" /><circle cx="42" cy="19" r="4" fill={yellow} stroke="#1A1A1A" strokeWidth="1.5" /></g>}
      {key === 'missing_vowels.buzz' && [letter(9, 'T'), letter(23, 'C'), letter(37, 'K'), letter(58, 'T')]}
      {key === 'open.aloud' && <g>{[16, 42, 68].map((x, i) => <circle key={x} cx={x} cy="27" r="9" fill={i ? '#FFF8E7' : yellow} stroke="#1A1A1A" strokeWidth="1.8" />)}<path d="M27 27h4M53 27h4" stroke="#BFD8D2" strokeWidth="2.5" strokeLinecap="round" /></g>}
    </svg>
  );
}
