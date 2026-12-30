import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Need } from '@/lib/types';

export interface MoneyDismissal {
  need: Need;
  label: string;
  /** What is still unsettled, in one line. */
  title: string;
  body: string;
  /** Where to find it afterwards. */
  where: string;
}

/** Money callouts ask first: hiding one could leave somebody out of pocket. */
export function DismissMoneyDialog({ asking, onKeep, onDismiss }: {
  asking: MoneyDismissal | null;
  onKeep: () => void;
  onDismiss: (need: Need) => void;
}) {
  if (!asking) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onKeep(); }}>
      <DialogContent className="sm:max-w-[460px]" showCloseButton={false}>
        <DialogHeader className="text-left gap-1">
          <span className="fr-lbl">{asking.label}</span>
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A] leading-snug">{asking.title}</DialogTitle>
        </DialogHeader>
        <DialogDescription asChild className="space-y-2.5 text-[16px] leading-normal text-[#3B362F]">
          <div>
            <p>{asking.body}</p>
            <p>{asking.where}</p>
          </div>
        </DialogDescription>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" onClick={onKeep}>Keep it here</Button>
          <Button type="button" onClick={() => onDismiss(asking.need)}>Dismiss anyway</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
