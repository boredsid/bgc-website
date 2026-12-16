import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NumberInput } from '@/components/NumberInput';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise, isValidDecimalRupee } from '@/lib/currency';
import { toast } from 'sonner';

type RefundMode = 'credit' | 'razorpay_refund' | 'none';

interface Props {
  open: boolean;
  entityType: 'registration' | 'guild';
  entityId: string;
  customerName: string;
  itemLabel: string;
  isPaid: boolean;
  baseAmountInr: number;
  creditsAppliedInr: number;
  convenienceFeePaise?: number | null;
  razorpayPaymentId?: string | null;
  capturedAmountPaise?: number | null;
  alreadyRefundedPaise?: number | null;
  allowRazorpayRefund: boolean;
  onClose: () => void;
  onCancelled: () => void;
}

export function CancelBookingDialog({
  open,
  entityType,
  entityId,
  customerName,
  itemLabel,
  isPaid,
  baseAmountInr,
  creditsAppliedInr,
  convenienceFeePaise = 0,
  razorpayPaymentId,
  capturedAmountPaise,
  alreadyRefundedPaise = 0,
  allowRazorpayRefund,
  onClose,
  onCancelled,
}: Props) {
  const totalCreditValue = Math.max(0, (baseAmountInr || 0) + (creditsAppliedInr || 0));
  const grossPaise = capturedAmountPaise ?? (Math.round((baseAmountInr || 0) * 100) + (convenienceFeePaise || 0));
  const refundablePaise = Math.max(0, grossPaise - (alreadyRefundedPaise || 0));
  const canRazorpayRefund = isPaid && allowRazorpayRefund && !!razorpayPaymentId && refundablePaise > 0;

  const defaultMode: RefundMode = isPaid && totalCreditValue > 0 ? 'credit' : 'none';
  const [mode, setMode] = useState<RefundMode>(defaultMode);
  const [partialMode, setPartialMode] = useState<'full' | 'partial'>('full');
  const [partialRupees, setPartialRupees] = useState<number | null>(refundablePaise / 100);
  const [speed, setSpeed] = useState<'normal' | 'optimum'>('normal');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(isPaid && totalCreditValue > 0 ? 'credit' : 'none');
    setPartialMode('full');
    setPartialRupees(refundablePaise / 100);
    setSpeed('normal');
    setReason('');
    setSubmitting(false);
  }, [open, isPaid, totalCreditValue, refundablePaise]);

  const partialInvalid =
    mode === 'razorpay_refund'
    && partialMode === 'partial'
    && (
      !isValidDecimalRupee(partialRupees)
      || Math.round((partialRupees || 0) * 100) > refundablePaise
    );

  async function handleConfirm() {
    if (partialInvalid) return;
    setSubmitting(true);
    try {
      const endpoint =
        entityType === 'registration'
          ? '/api/admin/cancel-registration'
          : '/api/admin/cancel-guild-membership';
      const idKey = entityType === 'registration' ? 'registration_id' : 'membership_id';

      const payload: Record<string, unknown> = {
        [idKey]: entityId,
        refund_mode: isPaid ? mode : 'none',
      };

      if (isPaid && mode === 'razorpay_refund') {
        payload.refund_speed = speed;
        if (partialMode === 'partial' && partialRupees) {
          payload.refund_amount_paise = Math.round(partialRupees * 100);
        }
        if (reason.trim()) payload.reason = reason.trim();
      } else if (reason.trim()) {
        payload.reason = reason.trim();
      }

      await fetchAdmin(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (!isPaid) {
        toast.success(`${entityType === 'registration' ? 'Booking' : 'Membership'} cancelled`);
      } else if (mode === 'razorpay_refund') {
        const refundedLabel = partialMode === 'partial' && partialRupees
          ? formatInr(partialRupees)
          : formatPaise(refundablePaise);
        toast.success(`Cancelled & initiated ${refundedLabel} Razorpay refund`);
      } else if (mode === 'credit' && totalCreditValue > 0) {
        toast.success(`Cancelled & added ${formatInr(totalCreditValue)} store credit`);
      } else {
        toast.success(`${entityType === 'registration' ? 'Booking' : 'Membership'} cancelled`);
      }
      onCancelled();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-[480px] max-h-[92vh] overflow-y-auto bg-[#FFF8F0] border-[#E8DECF] rounded-[16px]">
        <DialogHeader className="text-left space-y-1">
          <span className="fr-lbl">Cancel {entityType === 'registration' ? 'booking' : 'membership'}</span>
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A]">
            {customerName}
          </DialogTitle>
          <DialogDescription className="text-[15px] text-[#5E574C]">
            {itemLabel}
          </DialogDescription>
        </DialogHeader>

        {!isPaid ? (
          <div className="fr-card p-4 space-y-2 text-[15px] text-[#3B362F]">
            <p>
              This {entityType === 'registration' ? 'booking' : 'membership'} is still <strong>pending</strong>.
            </p>
            <p className="text-[#5E574C]">
              Cancelling releases the seats{entityType === 'registration' ? ', returns any credits, promos or REPLAY passes,' : ' and any credits,'} and expires any open payment link.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {totalCreditValue === 0 && !canRazorpayRefund ? (
              <div className="fr-card p-4 text-[15px] text-[#3B362F]">
                This was a ₹0 {entityType === 'registration' ? 'booking' : 'membership'}. Cancelling frees up the seats and restores any used perks.
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="fr-lbl">
                  The {formatInr(totalCreditValue)} goes back as
                </div>

                {totalCreditValue > 0 && (
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                      mode === 'credit'
                        ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                        : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel-refund-mode"
                      checked={mode === 'credit'}
                      onChange={() => setMode('credit')}
                      className="mt-1 accent-[#1A1A1A]"
                    />
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#1A1A1A]">
                        Issue BGC Store Credit ({formatInr(totalCreditValue)})
                      </div>
                      <div className="text-[14px] text-[#5E574C]">
                        Instant. {customerName} can use it on any future booking.
                        {(convenienceFeePaise || 0) > 0 && (
                          <> Excludes the {formatPaise(convenienceFeePaise)} convenience fee.</>
                        )}
                      </div>
                    </div>
                  </label>
                )}

                {canRazorpayRefund && (
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                      mode === 'razorpay_refund'
                        ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                        : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel-refund-mode"
                      checked={mode === 'razorpay_refund'}
                      onChange={() => setMode('razorpay_refund')}
                      className="mt-1 accent-[#1A1A1A]"
                    />
                    <div className="space-y-3 flex-1">
                      <div>
                        <div className="font-semibold text-[#1A1A1A]">
                          Refund via Razorpay (up to {formatPaise(refundablePaise)})
                        </div>
                        <div className="text-[14px] text-[#5E574C]">
                          Back to their original UPI / card. Ledger records the refund automatically.
                        </div>
                      </div>

                      {mode === 'razorpay_refund' && (
                        <div className="space-y-3 border-t border-[#E8DECF] pt-3" onClick={(e) => e.stopPropagation()}>
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant={partialMode === 'full' ? 'default' : 'outline'}
                              onClick={() => {
                                setPartialMode('full');
                                setPartialRupees(refundablePaise / 100);
                              }}
                            >
                              All of it ({formatPaise(refundablePaise)})
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={partialMode === 'partial' ? 'default' : 'outline'}
                              onClick={() => setPartialMode('partial')}
                            >
                              Part of it
                            </Button>
                          </div>

                          {partialMode === 'partial' && (
                            <div className="space-y-1">
                              <Label className="text-[14px]">Refund amount (₹)</Label>
                              <NumberInput
                                value={partialRupees}
                                onChange={setPartialRupees}
                                allowRupees
                                aria-label="Refund amount"
                              />
                              {partialInvalid && (
                                <div className="text-[13px] text-[#991B1B]">
                                  Enter an amount between ₹0.01 and {formatPaise(refundablePaise)}.
                                </div>
                              )}
                            </div>
                          )}

                          <div className="space-y-1.5">
                            <Label className="text-[14px]">How fast</Label>
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setSpeed('normal')}
                                className={`rounded-[10px] border p-2.5 text-left text-[14px] cursor-pointer ${
                                  speed === 'normal'
                                    ? 'border-[#1A1A1A] bg-white font-semibold'
                                    : 'border-[#E8DECF] bg-white/60 text-[#5E574C]'
                                }`}
                              >
                                <div>Normal · free</div>
                                <div className="text-[13px] font-normal text-[#5E574C]">5–7 working days</div>
                              </button>
                              <button
                                type="button"
                                onClick={() => setSpeed('optimum')}
                                className={`rounded-[10px] border p-2.5 text-left text-[14px] cursor-pointer ${
                                  speed === 'optimum'
                                    ? 'border-[#1A1A1A] bg-white font-semibold'
                                    : 'border-[#E8DECF] bg-white/60 text-[#5E574C]'
                                }`}
                              >
                                <div>Instant</div>
                                <div className="text-[13px] font-normal text-[#5E574C]">Minutes · Razorpay fee</div>
                              </button>
                            </div>
                          </div>

                          <div className="rounded-[10px] bg-[#FFF4EA] border border-[#F4C9A3] px-3 py-2 text-[13px] text-[#7A3806] space-y-1">
                            <div>Razorpay&apos;s original gateway processing fee is non-refundable.</div>
                            {creditsAppliedInr > 0 && (
                              <div>
                                The {formatInr(creditsAppliedInr)} store credit applied will also return to their wallet.
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </label>
                )}

                <label
                  className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                    mode === 'none'
                      ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                      : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                  }`}
                >
                  <input
                    type="radio"
                    name="cancel-refund-mode"
                    checked={mode === 'none'}
                    onChange={() => setMode('none')}
                    className="mt-1 accent-[#1A1A1A]"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-[#1A1A1A]">Cancel without credit or refund</div>
                    <div className="text-[14px] text-[#5E574C]">
                      For test bookings or corrections — nothing is returned.
                    </div>
                  </div>
                </label>

                <div className="space-y-1 pt-1">
                  <Label className="text-[14px]">Reason (optional)</Label>
                  <Input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. They asked, travelling"
                    maxLength={200}
                    className="bg-white border-[#CDBFA9] min-h-[44px]"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        <p className="text-[14px] text-[#5E574C]">
          {entityType === 'registration'
            ? 'The seats go back on sale straight away.'
            : 'The membership stops immediately.'}
        </p>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            Keep booking
          </Button>
          <Button
            type="button"
            variant="default"
            onClick={handleConfirm}
            disabled={submitting || partialInvalid}
          >
            {submitting
              ? 'Cancelling…'
              : isPaid && mode === 'razorpay_refund'
                ? 'Cancel & Refund'
                : 'Confirm cancellation'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
