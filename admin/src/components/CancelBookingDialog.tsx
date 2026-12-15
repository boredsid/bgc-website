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
      }

      await fetchAdmin(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (!isPaid) {
        toast.success(`${entityType === 'registration' ? 'Registration' : 'Membership'} cancelled`);
      } else if (mode === 'razorpay_refund') {
        const refundedLabel = partialMode === 'partial' && partialRupees
          ? formatInr(partialRupees)
          : formatPaise(refundablePaise);
        toast.success(`Cancelled & initiated ${refundedLabel} Razorpay refund`);
      } else if (mode === 'credit' && totalCreditValue > 0) {
        toast.success(`Cancelled & added ${formatInr(totalCreditValue)} BGC credit`);
      } else {
        toast.success(`${entityType === 'registration' ? 'Registration' : 'Membership'} cancelled`);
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
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Cancel {entityType === 'registration' ? 'registration' : 'membership'}?
          </DialogTitle>
          <DialogDescription>
            {customerName} · {itemLabel}
          </DialogDescription>
        </DialogHeader>

        {!isPaid ? (
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>
              This {entityType === 'registration' ? 'registration' : 'membership'} is still <strong>pending</strong>.
            </p>
            <p>
              Cancelling will release the seat{entityType === 'registration' ? ', restore any applied credits, promos, or REPLAY passes,' : ' and any applied credits,'} and expire any open Razorpay payment link.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {totalCreditValue === 0 && !canRazorpayRefund ? (
              <p className="text-sm text-muted-foreground">
                This was a ₹0 {entityType === 'registration' ? 'registration' : 'membership'}. Cancelling frees up the seat and restores any used perks.
              </p>
            ) : (
              <div className="space-y-2">
                <Label>How should we handle the payment?</Label>

                {totalCreditValue > 0 && (
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm transition-colors ${
                      mode === 'credit' ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel-refund-mode"
                      checked={mode === 'credit'}
                      onChange={() => setMode('credit')}
                      className="mt-1"
                    />
                    <div className="space-y-0.5">
                      <div className="font-medium">
                        Issue BGC Store Credit ({formatInr(totalCreditValue)})
                        <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                          Default
                        </span>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Instant credit in {customerName}&apos;s BGC wallet — auto-applies to their next booking with zero gateway fee loss.
                        {(convenienceFeePaise || 0) > 0 && (
                          <> Excludes the {formatPaise(convenienceFeePaise)} payment convenience fee.</>
                        )}
                      </div>
                    </div>
                  </label>
                )}

                {canRazorpayRefund && (
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm transition-colors ${
                      mode === 'razorpay_refund' ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel-refund-mode"
                      checked={mode === 'razorpay_refund'}
                      onChange={() => setMode('razorpay_refund')}
                      className="mt-1"
                    />
                    <div className="space-y-2 flex-1">
                      <div>
                        <div className="font-medium">Refund via Razorpay (up to {formatPaise(refundablePaise)})</div>
                        <div className="text-xs text-muted-foreground">
                          Sends money back to their original UPI / card / bank account and records the refund in Finance.
                        </div>
                      </div>

                      {mode === 'razorpay_refund' && (
                        <div className="space-y-3 border-t pt-2.5" onClick={(e) => e.stopPropagation()}>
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
                              Full ({formatPaise(refundablePaise)})
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={partialMode === 'partial' ? 'default' : 'outline'}
                              onClick={() => setPartialMode('partial')}
                            >
                              Partial amount
                            </Button>
                          </div>

                          {partialMode === 'partial' && (
                            <div>
                              <Label className="text-xs">Refund amount (₹)</Label>
                              <NumberInput
                                value={partialRupees}
                                onChange={setPartialRupees}
                                allowRupees
                                aria-label="Refund amount"
                              />
                              {partialInvalid && (
                                <div className="text-xs text-destructive mt-1">
                                  Enter an amount between ₹0.01 and {formatPaise(refundablePaise)} (max 2 decimals).
                                </div>
                              )}
                            </div>
                          )}

                          <div className="space-y-1.5">
                            <Label className="text-xs">Refund speed</Label>
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setSpeed('normal')}
                                className={`rounded-md border p-2 text-left text-xs ${
                                  speed === 'normal' ? 'border-primary bg-background font-medium' : 'text-muted-foreground'
                                }`}
                              >
                                <div>Normal (Free)</div>
                                <div className="text-[11px] font-normal text-muted-foreground">5–7 business days</div>
                              </button>
                              <button
                                type="button"
                                onClick={() => setSpeed('optimum')}
                                className={`rounded-md border p-2 text-left text-xs ${
                                  speed === 'optimum' ? 'border-primary bg-background font-medium' : 'text-muted-foreground'
                                }`}
                              >
                                <div>Instant (Optimum)</div>
                                <div className="text-[11px] font-normal text-muted-foreground">Minutes · small fee</div>
                              </button>
                            </div>
                          </div>

                          <div>
                            <Label className="text-xs">Reason (optional)</Label>
                            <Input
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              placeholder="e.g. Event cancelled or customer requested bank refund"
                              maxLength={200}
                            />
                          </div>

                          <div className="rounded bg-amber-50 border border-amber-200 px-2.5 py-2 text-xs text-amber-900 space-y-1">
                            <div>Note: Razorpay&apos;s original gateway processing fee is non-refundable.</div>
                            {creditsAppliedInr > 0 && (
                              <div>
                                The {formatInr(creditsAppliedInr)} in BGC credits applied on this booking will be returned to their BGC wallet.
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </label>
                )}

                <label
                  className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm transition-colors ${
                    mode === 'none' ? 'border-primary bg-primary/5' : 'hover:bg-muted/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="cancel-refund-mode"
                    checked={mode === 'none'}
                    onChange={() => setMode('none')}
                    className="mt-1"
                  />
                  <div className="space-y-0.5">
                    <div className="font-medium">Cancel without refund or credit</div>
                    <div className="text-xs text-muted-foreground">
                      Use only for test bookings or corrections — no money or BGC credit is returned.
                    </div>
                  </div>
                </label>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            Keep active
          </Button>
          <Button
            variant="destructive"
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
