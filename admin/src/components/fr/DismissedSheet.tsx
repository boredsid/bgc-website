import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { timeAgo } from '@/lib/instagram';
import { dismissedBy } from '@/lib/needsYou';
import type { Need } from '@/lib/types';
import { useWhoAmI } from '@/lib/whoami';

export interface DismissedCallout {
  title: string;
  needs: Need[];
}

/** Who dismissed what, and a way to undo it. Rises from the bottom on a phone. */
export function DismissedSheet({ open, items, onClose, onPutBack }: {
  open: boolean;
  items: DismissedCallout[];
  onClose: () => void;
  onPutBack: (needs: Need[]) => void;
}) {
  const me = useWhoAmI()?.email;

  function byLine(needs: Need[]): string {
    const last = needs.flatMap((n) => (n.dismissed ? [n.dismissed] : [])).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    // Just dismissed here, and not in a loaded summary yet.
    return last ? `By ${dismissedBy(last.by, me)}, ${timeAgo(last.at)}` : 'By you, just now';
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="sm:max-w-[460px] max-h-[85dvh] overflow-y-auto max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(1.75rem,env(safe-area-inset-bottom))]">
        <DialogHeader className="text-left gap-1 pr-10">
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A] leading-snug">Dismissed</DialogTitle>
          <DialogDescription className="text-[15px] text-[#5E574C]">
            Still unresolved, but hidden for every admin. Resolved ones drop off by themselves.
          </DialogDescription>
        </DialogHeader>
        <ul className="fr-card overflow-hidden">
          {items.map((item) => (
            <li key={item.needs[0].key} className="fr-row">
              <span className="min-w-0 flex-1">
                <span className="block text-[16px] font-semibold leading-snug">{item.title}</span>
                <span className="block text-[14px] text-[#5E574C]">{byLine(item.needs)}</span>
              </span>
              <Button type="button" variant="outline" aria-label={`Put back: ${item.title}`} onClick={() => onPutBack(item.needs)}>
                Put back
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
