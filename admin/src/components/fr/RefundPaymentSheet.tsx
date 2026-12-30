import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/NumberInput';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise, isValidDecimalRupee } from '@/lib/currency';
import { toast } from 'sonner';

export interface RefundSheetTarget {
  razorpayPaymentId: string;
  customerName: string;
  refundablePaise: number;
  /** Start on this much, when it is less than everything that can be refunded. */
  defaultPaise?: number;
  methodLabel?: string | null;
  rrnLast4?: string | null;
  contextLine?: string;
}

interface Props {
  target: RefundSheetTarget | null;
  onClose: () => void;
  onRefunded: () => void;
}

export function RefundPaymentSheet({ target, onClose, onRefunded }: Props) {
  const [amountMode, setAmountMode] = useState<'full' | 'partial'>('full');
  const [partialRupees, setPartialRupees] = useState<number | null>(null);
  const [speed, setSpeed] = useState<'normal' | 'optimum'>('normal');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!target) return;
    const start = Math.min(target.defaultPaise ?? target.refundablePaise, target.refundablePaise);
    setAmountMode(start < target.refundablePaise ? 'partial' : 'full');
    setPartialRupees(start / 100);
    setSpeed('normal');
    setSubmitting(false);
  }, [target]);

  if (!target) return null;

  const firstName = target.customerName.split(/\s+/)[0] || target.customerName;
  const maxRupees = target.refundablePaise / 100;
  const partialInvalid =
    amountMode === 'partial' &&
    (!isValidDecimalRupee(partialRupees) || Math.round((partialRupees || 0) * 100) > target.refundablePaise);

  const chosenLabel =
    amountMode === 'partial' && partialRupees && !partialInvalid
      ? formatInr(partialRupees)
      : formatPaise(target.refundablePaise);

  async function handleSubmit() {
    if (!target || partialInvalid) return;
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = { speed };
      if (amountMode === 'partial' && partialRupees) {
        payload.amount_paise = Math.round(partialRupees * 100);
      }
      await fetchAdmin(`/api/admin/payments/${encodeURIComponent(target.razorpayPaymentId)}/refund`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast.success(`Refund of ${chosenLabel} sent via Razorpay`);
      onRefunded();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-[460px] bg-[#FFF8F0] border-[#E8DECF] rounded-[16px] p-5 gap-4 max-h-[92vh] overflow-y-auto">
        <DialogHeader className="text-left space-y-1">
          <span className="fr-lbl">Razorpay refund</span>
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A] leading-snug">
            Refund {firstName} by Razorpay
          </DialogTitle>
          <p className="text-[15px] text-[#5E574C]">
            Back to their {target.methodLabel || 'original payment method'}
            {target.rrnLast4 ? ` · bank reference ending ${target.rrnLast4}` : ''}
          </p>
        </DialogHeader>

        <div className="space-y-2.5">
          <div className="fr-lbl">How much</div>
          <button
            type="button"
            role="radio"
            aria-checked={amountMode === 'full'}
            onClick={() => { setAmountMode('full'); setPartialRupees(maxRupees); }}
            className={`w-full text-left rounded-[12px] border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
              amountMode === 'full' ? 'bg-[#FBF7F1] border-[#1A1A1A]' : 'bg-white border-[#E8DECF]'
            }`}
          >
            <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
              {amountMode === 'full' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
            </span>
            <div>
              <div className="text-[16px] font-semibold">All of it · <span className="sg">{formatPaise(target.refundablePaise)}</span></div>
              <div className="text-[14px] text-[#5E574C]">Full refundable amount.</div>
            </div>
          </button>

          <div
            role="radio"
            aria-checked={amountMode === 'partial'}
            onClick={() => setAmountMode('partial')}
            className={`w-full text-left rounded-[12px] border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
              amountMode === 'partial' ? 'bg-[#FBF7F1] border-[#1A1A1A]' : 'bg-white border-[#E8DECF]'
            }`}
          >
            <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
              {amountMode === 'partial' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
            </span>
            <div className="flex-1 space-y-2">
              <div>
                <div className="text-[16px] font-semibold">Part of it</div>
                <div className="text-[14px] text-[#5E574C]">Enter any amount up to {formatPaise(target.refundablePaise)}.</div>
              </div>
              {amountMode === 'partial' && (
                <div onClick={(e) => e.stopPropagation()}>
                  <NumberInput
                    value={partialRupees}
                    onChange={setPartialRupees}
                    allowRupees
                    placeholder={`₹ amount, up to ${maxRupees}`}
                    aria-label="Refund amount"
                  />
                  {partialInvalid && (
                    <p className="text-[13px] text-[#991B1B] mt-1">
                      Enter an amount between ₹0.01 and {formatPaise(target.refundablePaise)}.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="fr-lbl">How fast</div>
          <button
            type="button"
            role="radio"
            aria-checked={speed === 'normal'}
            onClick={() => setSpeed('normal')}
            className={`w-full text-left rounded-[12px] border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
              speed === 'normal' ? 'bg-[#FBF7F1] border-[#1A1A1A]' : 'bg-white border-[#E8DECF]'
            }`}
          >
            <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
              {speed === 'normal' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
            </span>
            <div>
              <div className="text-[16px] font-semibold">Normal · free</div>
              <div className="text-[14px] text-[#5E574C]">Arrives in 5–7 working days.</div>
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={speed === 'optimum'}
            onClick={() => setSpeed('optimum')}
            className={`w-full text-left rounded-[12px] border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
              speed === 'optimum' ? 'bg-[#FBF7F1] border-[#1A1A1A]' : 'bg-white border-[#E8DECF]'
            }`}
          >
            <span className="mt-0.5 w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
              {speed === 'optimum' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
            </span>
            <div>
              <div className="text-[16px] font-semibold">Instant</div>
              <div className="text-[14px] text-[#5E574C]">Arrives in minutes. Razorpay charges BGC a fee for it.</div>
            </div>
          </button>
        </div>

        <p className="text-[14px] text-[#5E574C]">
          {target.contextLine || 'The ledger records the refund by itself.'}
        </p>

        <div className="grid grid-cols-[1fr_1.6fr] gap-2.5 pt-1">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            Go back
          </Button>
          <Button type="button" onClick={handleSubmit} disabled={submitting || partialInvalid}>
            {submitting ? 'Refunding…' : `Refund ${chosenLabel}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
