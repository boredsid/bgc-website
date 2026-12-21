import { useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NumberInput } from '@/components/NumberInput';
import { PaymentDetailsFields, type PaymentDetailsValue } from '@/components/PaymentDetailsFields';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise, isValidDecimalRupee } from '@/lib/currency';
import { formatPhoneDisplay } from '@/lib/whatsapp';
import type {
  FinanceAccount,
  FinancePaymentMethod,
  PartialCancelPreview,
  RegistrationRefundSummary,
} from '@/lib/types';
import { toast } from 'sonner';

type RefundMode = 'credit' | 'razorpay_refund' | 'manual_refund' | 'none';
type CancelScope = 'all' | 'partial';

interface Props {
  open: boolean;
  entityType: 'registration' | 'guild';
  entityId: string;
  customerName: string;
  customerEmail?: string | null;
  itemLabel: string;
  isPaid: boolean;
  seats?: number;
  initialScope?: CancelScope;
  baseAmountInr: number;
  creditsAppliedInr: number;
  convenienceFeePaise?: number | null;
  paymentProvider?: string | null;
  razorpayPaymentId?: string | null;
  capturedAmountPaise?: number | null;
  alreadyRefundedPaise?: number | null;
  creditedAmountInr?: number | null;
  forfeitedAmountPaise?: number | null;
  refundSummary?: RegistrationRefundSummary | null;
  defaultRefundAccountId?: string | null;
  defaultRefundMethod?: FinancePaymentMethod | null;
  allowRazorpayRefund: boolean;
  onClose: () => void;
  onCancelled: () => void;
}

function todayIsoDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export function CancelBookingDialog({
  open,
  entityType,
  entityId,
  customerName,
  customerEmail,
  itemLabel,
  isPaid,
  seats = 1,
  initialScope = 'all',
  baseAmountInr,
  creditsAppliedInr,
  convenienceFeePaise = 0,
  paymentProvider,
  razorpayPaymentId,
  capturedAmountPaise,
  alreadyRefundedPaise = 0,
  creditedAmountInr = 0,
  forfeitedAmountPaise = 0,
  refundSummary,
  defaultRefundAccountId,
  defaultRefundMethod,
  allowRazorpayRefund,
  onClose,
  onCancelled,
}: Props) {
  const firstName = customerName.split(/\s+/)[0] || customerName;
  const canPartialCancel =
    entityType === 'registration'
    && isPaid
    && allowRazorpayRefund
    && seats > 1;

  // Full-cancel caps (uses authoritative refundSummary when provided, else falls back cleanly).
  const fallbackSettledPaise =
    Math.max(0, creditedAmountInr || 0) * 100
    + Math.max(0, forfeitedAmountPaise || 0)
    + Math.min(Math.max(0, alreadyRefundedPaise || 0), Math.round((baseAmountInr || 0) * 100));
  const fallbackRemainingPaise = Math.max(
    0,
    Math.round(((baseAmountInr || 0) + (creditsAppliedInr || 0)) * 100) - fallbackSettledPaise,
  );
  const totalCreditValue = refundSummary
    ? refundSummary.max_credit_inr
    : Math.floor(fallbackRemainingPaise / 100);
  const grossPaise = capturedAmountPaise ?? (Math.round((baseAmountInr || 0) * 100) + (convenienceFeePaise || 0));
  const refundablePaise = refundSummary
    ? refundSummary.max_full_razorpay_paise
    : Math.max(0, grossPaise - (alreadyRefundedPaise || 0));
  const canRazorpayRefund = isPaid && allowRazorpayRefund && !!razorpayPaymentId && refundablePaise > 0;
  const fullManualRefundablePaise = refundSummary
    ? refundSummary.max_manual_cash_paise
    : (!razorpayPaymentId && paymentProvider !== 'razorpay'
        ? Math.max(0, Math.round((baseAmountInr || 0) * 100) - (alreadyRefundedPaise || 0))
        : 0);
  const canFullManualRefund =
    entityType === 'registration'
    && isPaid
    && allowRazorpayRefund
    && !razorpayPaymentId
    && paymentProvider !== 'razorpay'
    && fullManualRefundablePaise > 0;
  const fullCashCreditReturnInr = refundSummary
    ? refundSummary.remaining_credits_on_cash_full_cancel_inr
    : Math.max(0, creditsAppliedInr || 0);

  const [scope, setScope] = useState<CancelScope>(canPartialCancel ? initialScope : 'all');

  // Shared state
  const [speed, setSpeed] = useState<'normal' | 'optimum'>('normal');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Full-cancel state
  const [mode, setMode] = useState<RefundMode>(isPaid && totalCreditValue > 0 ? 'credit' : 'none');
  const [partialMode, setPartialMode] = useState<'full' | 'partial'>('full');
  const [partialRupees, setPartialRupees] = useState<number | null>(refundablePaise / 100);

  // Partial-seat state
  const [seatsToCancel, setSeatsToCancel] = useState<number>(1);
  const [selectedReleaseIds, setSelectedReleaseIds] = useState<string[] | undefined>(undefined);
  const [preview, setPreview] = useState<PartialCancelPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [partialRefundMode, setPartialRefundMode] = useState<RefundMode>('credit');
  const [partialRefundRupees, setPartialRefundRupees] = useState<number | null>(null);
  const [customAmountDirty, setCustomAmountDirty] = useState(false);
  const previewSeqRef = useRef(0);

  // Finance accounts (loaded lazily only if admin selects manual_refund)
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [manualPayment, setManualPayment] = useState<PaymentDetailsValue>({
    payment_account_id: defaultRefundAccountId || '',
    paid_at: todayIsoDate(),
    payment_method: defaultRefundMethod || 'upi',
  });

  // Reset state whenever dialog opens
  useEffect(() => {
    if (!open) return;
    const nextScope: CancelScope = canPartialCancel ? initialScope : 'all';
    setScope(nextScope);
    setMode(isPaid && totalCreditValue > 0 ? 'credit' : 'none');
    setPartialMode('full');
    setPartialRupees((canRazorpayRefund ? refundablePaise : fullManualRefundablePaise) / 100);
    setSpeed('normal');
    setReason('');
    setSubmitting(false);

    setSeatsToCancel(1);
    setSelectedReleaseIds(undefined);
    setPreview(null);
    setPreviewError(null);
    setPartialRefundMode('credit');
    setPartialRefundRupees(null);
    setCustomAmountDirty(false);
    setManualPayment({
      payment_account_id: defaultRefundAccountId || '',
      paid_at: todayIsoDate(),
      payment_method: defaultRefundMethod || 'upi',
    });
  }, [
    open,
    canPartialCancel,
    initialScope,
    isPaid,
    totalCreditValue,
    canRazorpayRefund,
    refundablePaise,
    fullManualRefundablePaise,
    defaultRefundAccountId,
    defaultRefundMethod,
  ]);

  // Keep full-cancel cash input synced when switching between razorpay_refund and manual_refund
  useEffect(() => {
    if (!open || scope !== 'all') return;
    if (mode === 'razorpay_refund' && partialMode === 'full') {
      setPartialRupees(refundablePaise / 100);
    } else if (mode === 'manual_refund' && partialMode === 'full') {
      setPartialRupees(fullManualRefundablePaise / 100);
    }
  }, [open, scope, mode, partialMode, refundablePaise, fullManualRefundablePaise]);

  // Lazily load Finance accounts only when admin picks manual_refund
  const needsManualAccounts =
    open
    && ((scope === 'all' && mode === 'manual_refund')
      || (scope === 'partial' && partialRefundMode === 'manual_refund'));

  useEffect(() => {
    if (!needsManualAccounts || accountsLoaded || accountsLoading) return;
    setAccountsLoading(true);
    fetchAdmin<{ accounts: FinanceAccount[] }>('/api/admin/finance/bootstrap')
      .then((res) => {
        const list = res.accounts || [];
        setFinanceAccounts(list);
        setAccountsLoaded(true);
        setManualPayment((curr) => {
          if (curr.payment_account_id && list.some((a) => a.id === curr.payment_account_id && a.is_active)) {
            return curr;
          }
          const remembered = localStorage.getItem('admin.finance.lastAccountId');
          const fallback =
            list.find((a) => a.is_active && a.id === remembered)
            || list.find((a) => a.is_active && a.is_default)
            || list.find((a) => a.is_active && a.system_role !== 'razorpay_clearing');
          return { ...curr, payment_account_id: fallback?.id || '' };
        });
      })
      .catch(showApiError)
      .finally(() => setAccountsLoading(false));
  }, [needsManualAccounts, accountsLoaded, accountsLoading]);

  // Fetch server preview whenever partial scope is active and seat count / REPLAY checkboxes change
  useEffect(() => {
    if (!open || !canPartialCancel || scope !== 'partial') return;
    const seq = ++previewSeqRef.current;
    setPreviewLoading(true);
    setPreviewError(null);

    const payload: Record<string, unknown> = { seats_to_cancel: seatsToCancel };
    if (selectedReleaseIds !== undefined) {
      payload.release_replay_claim_ids = selectedReleaseIds;
    }

    fetchAdmin<{ preview: PartialCancelPreview }>(
      `/api/admin/registrations/${encodeURIComponent(entityId)}/partial-cancel-preview`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    )
      .then((res) => {
        if (seq !== previewSeqRef.current) return;
        const p = res.preview;
        setPreview(p);
        if (!customAmountDirty) {
          setPartialRefundRupees(p.suggested_refund_paise / 100);
        }
        if (p.refund_summary.remaining_ticket_value_paise === 0) {
          setPartialRefundMode('none');
        } else if (p.suggested_refund_paise === 0 && !customAmountDirty) {
          setPartialRefundMode('none');
        } else {
          setPartialRefundMode((curr) => {
            if (curr === 'none' && p.suggested_refund_paise > 0 && !customAmountDirty) return 'credit';
            if (curr === 'razorpay_refund' && p.refund_summary.max_partial_razorpay_paise <= 0) return 'credit';
            if (curr === 'manual_refund' && p.refund_summary.max_manual_cash_paise <= 0) return 'credit';
            return curr;
          });
        }
      })
      .catch((err) => {
        if (seq !== previewSeqRef.current) return;
        setPreviewError(err instanceof Error ? err.message : 'Could not calculate seat refund.');
      })
      .finally(() => {
        if (seq === previewSeqRef.current) setPreviewLoading(false);
      });
  }, [open, canPartialCancel, scope, entityId, seatsToCancel, selectedReleaseIds, customAmountDirty]);

  // ---- Validation: Full cancel ----
  const fullCashMaxPaise = mode === 'razorpay_refund' ? refundablePaise : fullManualRefundablePaise;
  const fullPartialInvalid =
    (mode === 'razorpay_refund' || mode === 'manual_refund')
    && partialMode === 'partial'
    && (
      !isValidDecimalRupee(partialRupees)
      || Math.round((partialRupees || 0) * 100) <= 0
      || Math.round((partialRupees || 0) * 100) > fullCashMaxPaise
    );
  const fullManualMissingDetails =
    mode === 'manual_refund'
    && (!manualPayment.payment_account_id || !manualPayment.paid_at || !manualPayment.payment_method);

  // ---- Validation & live split: Partial cancel ----
  const partialRemainingTicketPaise = preview?.refund_summary.remaining_ticket_value_paise ?? 0;
  const partialMaxRzpPaise = preview?.refund_summary.max_partial_razorpay_paise ?? 0;
  const partialMaxManualPaise = preview?.refund_summary.max_manual_cash_paise ?? 0;
  const canPartialRzp = Boolean(razorpayPaymentId && partialMaxRzpPaise > 0);
  const canPartialManual = !razorpayPaymentId && paymentProvider !== 'razorpay' && partialMaxManualPaise > 0;

  const partialTargetPaise =
    partialRefundMode === 'none'
      ? 0
      : Math.round((partialRefundRupees ?? 0) * 100);

  const partialAmountInvalid =
    scope === 'partial'
    && partialRefundMode !== 'none'
    && (
      partialRefundRupees === null
      || !isValidDecimalRupee(partialRefundRupees)
      || partialTargetPaise <= 0
      || partialTargetPaise > partialRemainingTicketPaise
      || (partialRefundMode === 'credit' && partialTargetPaise % 100 !== 0)
    );

  const partialManualMissingDetails =
    scope === 'partial'
    && partialRefundMode === 'manual_refund'
    && partialTargetPaise > 0
    && (!manualPayment.payment_account_id || !manualPayment.paid_at || !manualPayment.payment_method);

  const partialCashCap = partialRefundMode === 'razorpay_refund' ? partialMaxRzpPaise : partialMaxManualPaise;
  const partialCashPortionPaise =
    partialRefundMode === 'razorpay_refund' || partialRefundMode === 'manual_refund'
      ? Math.min(Math.max(0, partialTargetPaise), partialCashCap)
      : 0;
  const partialCreditOverflowInr =
    partialRefundMode === 'razorpay_refund' || partialRefundMode === 'manual_refund'
      ? Math.floor(Math.max(0, partialTargetPaise - partialCashPortionPaise) / 100)
      : 0;
  const partialForfeitedDiffPaise =
    preview && partialRefundMode !== 'none' && !partialAmountInvalid
      ? Math.max(0, preview.suggested_refund_paise - (partialRefundMode === 'credit' ? partialTargetPaise : partialCashPortionPaise + partialCreditOverflowInr * 100))
      : 0;

  const partialSubmitDisabled =
    submitting
    || previewLoading
    || !preview
    || !preview.replay_selection_valid
    || partialAmountInvalid
    || partialManualMissingDetails;

  const fullSubmitDisabled =
    submitting
    || fullPartialInvalid
    || fullManualMissingDetails;

  function toggleReplayClaim(claimId: string) {
    if (!preview) return;
    const currentSelected = new Set(preview.replay_claims.filter((c) => c.selected).map((c) => c.id));
    if (currentSelected.has(claimId)) currentSelected.delete(claimId);
    else currentSelected.add(claimId);
    setCustomAmountDirty(false);
    setSelectedReleaseIds([...currentSelected]);
  }

  function handleChangeSeatsToCancel(next: number) {
    const clamped = Math.max(1, Math.min(seats - 1, next));
    setSeatsToCancel(clamped);
    setSelectedReleaseIds(undefined);
    setCustomAmountDirty(false);
  }

  async function handleConfirmFull() {
    if (fullSubmitDisabled) return;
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
      } else if (isPaid && mode === 'manual_refund') {
        payload.refund_account_id = manualPayment.payment_account_id;
        payload.refund_method = manualPayment.payment_method;
        payload.refunded_on = manualPayment.paid_at;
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
      } else if (mode === 'manual_refund') {
        const refundedLabel = partialMode === 'partial' && partialRupees
          ? formatInr(partialRupees)
          : formatPaise(fullManualRefundablePaise);
        toast.success(`Cancelled & logged ${refundedLabel} refund in Finance`);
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

  async function handleConfirmPartial() {
    if (partialSubmitDisabled || !preview) return;
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        expected_seats: seats,
        seats_to_cancel: seatsToCancel,
        refund_mode: partialRefundMode,
        release_replay_claim_ids: preview.replay_claims.filter((c) => c.selected).map((c) => c.id),
      };

      if (partialRefundMode !== 'none') {
        payload.refund_amount_paise = partialTargetPaise;
      }
      if (partialRefundMode === 'razorpay_refund') {
        payload.refund_speed = speed;
      }
      if (partialRefundMode === 'manual_refund') {
        payload.refund_account_id = manualPayment.payment_account_id;
        payload.refund_method = manualPayment.payment_method;
        payload.refunded_on = manualPayment.paid_at;
      }
      if (reason.trim()) {
        payload.reason = reason.trim();
      }

      await fetchAdmin(`/api/admin/registrations/${encodeURIComponent(entityId)}/cancel-seats`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      const seatsWord = seatsToCancel === 1 ? '1 seat' : `${seatsToCancel} seats`;
      if (partialRefundMode === 'credit' && partialTargetPaise > 0) {
        toast.success(`Cancelled ${seatsWord} & added ${formatPaise(partialTargetPaise)} store credit`);
      } else if (partialRefundMode === 'razorpay_refund' && partialCashPortionPaise > 0) {
        const extra = partialCreditOverflowInr > 0 ? ` + ${formatInr(partialCreditOverflowInr)} credit` : '';
        toast.success(`Cancelled ${seatsWord} & initiated ${formatPaise(partialCashPortionPaise)} Razorpay refund${extra}`);
      } else if (partialRefundMode === 'manual_refund' && partialCashPortionPaise > 0) {
        const extra = partialCreditOverflowInr > 0 ? ` + ${formatInr(partialCreditOverflowInr)} credit` : '';
        toast.success(`Cancelled ${seatsWord} & logged ${formatPaise(partialCashPortionPaise)} refund in Finance${extra}`);
      } else {
        toast.success(`Cancelled ${seatsWord} · ${seats - seatsToCancel} remaining`);
      }

      onCancelled();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  const seatsAfter = Math.max(1, seats - seatsToCancel);

  const partialConfirmLabel = (() => {
    if (submitting) return 'Updating…';
    const seatsWord = seatsToCancel === 1 ? '1 seat' : `${seatsToCancel} seats`;
    if (partialRefundMode === 'credit' && partialTargetPaise > 0 && !partialAmountInvalid) {
      return `Cancel ${seatsWord} & credit ${formatPaise(partialTargetPaise)}`;
    }
    if (partialRefundMode === 'razorpay_refund' && partialCashPortionPaise > 0 && !partialAmountInvalid) {
      return `Cancel ${seatsWord} & refund ${formatPaise(partialCashPortionPaise)}`;
    }
    if (partialRefundMode === 'manual_refund' && partialCashPortionPaise > 0 && !partialAmountInvalid) {
      return `Cancel ${seatsWord} & log ${formatPaise(partialCashPortionPaise)} refund`;
    }
    return `Cancel ${seatsWord}`;
  })();

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-[500px] max-h-[92vh] overflow-y-auto bg-[#FFF8F0] border-[#E8DECF] rounded-[16px]">
        <DialogHeader className="text-left space-y-1">
          <span className="fr-lbl">
            {scope === 'partial'
              ? 'Cancel some seats'
              : `Cancel ${entityType === 'registration' ? 'booking' : 'membership'}`}
          </span>
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A]">
            {customerName}
          </DialogTitle>
          <DialogDescription className="text-[15px] text-[#5E574C]">
            {itemLabel}
          </DialogDescription>
        </DialogHeader>

        {canPartialCancel && (
          <div className="grid grid-cols-2 gap-1.5 rounded-[12px] bg-[#EFE5D6] p-1" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'partial'}
              onClick={() => setScope('partial')}
              className={`min-h-[40px] rounded-[9px] text-[14px] font-semibold transition-colors cursor-pointer ${
                scope === 'partial'
                  ? 'bg-white text-[#1A1A1A] shadow-xs'
                  : 'text-[#5E574C] hover:text-[#1A1A1A]'
              }`}
            >
              Some seats
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              onClick={() => setScope('all')}
              className={`min-h-[40px] rounded-[9px] text-[14px] font-semibold transition-colors cursor-pointer ${
                scope === 'all'
                  ? 'bg-white text-[#1A1A1A] shadow-xs'
                  : 'text-[#5E574C] hover:text-[#1A1A1A]'
              }`}
            >
              All {seats} seats
            </button>
          </div>
        )}

        {scope === 'partial' && canPartialCancel ? (
          <div className="space-y-4">
            {/* Step 1: How many seats */}
            <div className="fr-card p-4 space-y-3">
              <div className="fr-lbl">How many seats to cancel</div>
              {seats <= 5 ? (
                <div className="flex flex-wrap gap-2">
                  {Array.from({ length: seats - 1 }, (_, i) => i + 1).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => handleChangeSeatsToCancel(n)}
                      className={`min-h-[44px] px-4 rounded-[10px] border text-[15px] font-semibold transition-colors cursor-pointer ${
                        seatsToCancel === n
                          ? 'border-2 border-[#1A1A1A] bg-[#FBF7F1] text-[#1A1A1A]'
                          : 'border-[#CDBFA9] bg-white text-[#5E574C] hover:bg-[#FBF7F1]'
                      }`}
                    >
                      {n} {n === 1 ? 'seat' : 'seats'}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleChangeSeatsToCancel(seatsToCancel - 1)}
                    disabled={seatsToCancel <= 1}
                    aria-label="Fewer seats"
                  >
                    −
                  </Button>
                  <span className="sg text-[22px] font-bold min-w-[3ch] text-center">{seatsToCancel}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleChangeSeatsToCancel(seatsToCancel + 1)}
                    disabled={seatsToCancel >= seats - 1}
                    aria-label="More seats"
                  >
                    +
                  </Button>
                  <span className="text-[14px] text-[#5E574C]">of {seats} booked</span>
                </div>
              )}
              <p className="text-[14px] text-[#3B362F]">
                <strong>{seatsToCancel} {seatsToCancel === 1 ? 'seat goes' : 'seats go'}</strong> back on sale ·{' '}
                <strong>{firstName} keeps {seatsAfter} {seatsAfter === 1 ? 'seat' : 'seats'}</strong> confirmed.
              </p>
            </div>

            {previewLoading && !preview && (
              <div className="fr-card p-4 text-[14px] text-[#5E574C]">Calculating refund &amp; perks…</div>
            )}

            {previewError && (
              <div className="rounded-xl border border-[#E9B4B4] bg-[#FEE2E2] px-3.5 py-2.5 text-[14px] text-[#7F1D1D]">
                {previewError}
              </div>
            )}

            {preview && (
              <>
                {/* Step 2: Perks & REPLAY passes (only shown if any apply) */}
                {(preview.plus_ones_to_restore > 0
                  || preview.promo_uses_to_restore > 0
                  || preview.replay_claims.length > 0) && (
                  <div className="fr-card p-4 space-y-3">
                    <div className="fr-lbl">Perks to return</div>

                    {preview.plus_ones_to_restore > 0 && (
                      <div className="text-[14px] text-[#1A1A1A]">
                        • <strong>{preview.plus_ones_to_restore} Guild Path tag-along{preview.plus_ones_to_restore === 1 ? '' : 's'}</strong> will return to {firstName}&apos;s plan.
                      </div>
                    )}

                    {preview.promo_uses_to_restore > 0 && (
                      <div className="text-[14px] text-[#1A1A1A]">
                        • <strong>{preview.promo_uses_to_restore} giveaway free spot{preview.promo_uses_to_restore === 1 ? '' : 's'}</strong> will return to {firstName}&apos;s account.
                      </div>
                    )}

                    {preview.replay_claims.length > 0 && (
                      <div className="space-y-2 pt-1">
                        <div className="text-[14px] font-medium text-[#1A1A1A]">
                          REPLAY passes used on this booking — tick any that are cancelling:
                        </div>
                        <div className="space-y-1.5">
                          {preview.replay_claims.map((claim) => (
                            <label
                              key={claim.id}
                              className="flex items-center gap-2.5 rounded-[10px] border border-[#E8DECF] bg-white px-3 py-2 text-[14px] cursor-pointer"
                            >
                              <Checkbox
                                checked={claim.selected}
                                onCheckedChange={() => toggleReplayClaim(claim.id)}
                              />
                              <span className="font-medium text-[#1A1A1A]">{formatPhoneDisplay(claim.phone)}</span>
                              <span className="text-[13px] text-[#5E574C]">
                                ({claim.is_purchaser ? 'Purchaser' : 'Companion'})
                              </span>
                            </label>
                          ))}
                        </div>
                        {!preview.replay_selection_valid && (
                          <p className="text-[13px] text-[#991B1B]">
                            Select at least {preview.min_replay_claims_to_release} REPLAY pass
                            {preview.min_replay_claims_to_release === 1 ? '' : 'es'} to release ({seatsAfter}{' '}
                            {seatsAfter === 1 ? 'seat' : 'seats'} remaining).
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Step 3: Refund amount & method */}
                {partialRemainingTicketPaise === 0 ? (
                  <div className="fr-card p-4 text-[14px] text-[#3B362F]">
                    No paid ticket balance remains on this booking — cancelling these seats frees the spots and restores any perks above.
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="fr-card p-4 space-y-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="fr-lbl">Suggested refund</span>
                        <span className="sg text-[18px] font-bold text-[#1A1A1A]">
                          {formatPaise(preview.suggested_refund_paise)}
                        </span>
                      </div>
                      <p className="text-[13px] text-[#5E574C]">
                        Remaining {seatsAfter} {seatsAfter === 1 ? 'seat' : 'seats'}: {formatPaise(preview.remaining_seats_cost_paise)} · Max refundable: {formatPaise(partialRemainingTicketPaise)}
                      </p>
                      {preview.pricing_source === 'pro_rata' && (
                        <p className="text-[13px] text-[#7A3806]">
                          Estimated evenly across seats — adjust the amount below if needed.
                        </p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="fr-lbl">How it goes back</div>

                      {/* Option A: Store Credit */}
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                          partialRefundMode === 'credit'
                            ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                            : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="partial-cancel-refund-mode"
                          checked={partialRefundMode === 'credit'}
                          onChange={() => {
                            setPartialRefundMode('credit');
                            if (!customAmountDirty) setPartialRefundRupees(preview.suggested_refund_paise / 100);
                          }}
                          className="mt-1 accent-[#1A1A1A]"
                        />
                        <div className="space-y-0.5 flex-1">
                          <div className="font-semibold text-[#1A1A1A]">
                            Issue BGC Store Credit
                          </div>
                          <div className="text-[14px] text-[#5E574C]">
                            Instant. Auto-applies on {firstName}&apos;s next booking.
                          </div>
                        </div>
                      </label>

                      {/* Option B1: Razorpay Refund */}
                      {canPartialRzp && (
                        <label
                          className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                            partialRefundMode === 'razorpay_refund'
                              ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                              : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="partial-cancel-refund-mode"
                            checked={partialRefundMode === 'razorpay_refund'}
                            onChange={() => {
                              setPartialRefundMode('razorpay_refund');
                              if (!customAmountDirty) setPartialRefundRupees(preview.suggested_refund_paise / 100);
                            }}
                            className="mt-1 accent-[#1A1A1A]"
                          />
                          <div className="space-y-3 flex-1">
                            <div>
                              <div className="font-semibold text-[#1A1A1A]">
                                Refund via Razorpay (up to {formatPaise(partialMaxRzpPaise)})
                              </div>
                              <div className="text-[14px] text-[#5E574C]">
                                Back to their original UPI / card. Ledger records it automatically.
                              </div>
                            </div>

                            {partialRefundMode === 'razorpay_refund' && (
                              <div className="space-y-2.5 border-t border-[#E8DECF] pt-3" onClick={(e) => e.stopPropagation()}>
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
                                {partialCreditOverflowInr > 0 && !partialAmountInvalid && (
                                  <div className="rounded-[10px] bg-[#FFF4EA] border border-[#F4C9A3] px-3 py-2 text-[13px] text-[#7A3806]">
                                    Splits automatically: <strong>{formatPaise(partialCashPortionPaise)} via Razorpay</strong> +{' '}
                                    <strong>{formatInr(partialCreditOverflowInr)} Store Credit</strong> (only{' '}
                                    {formatPaise(partialMaxRzpPaise)} cash remains on Razorpay).
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </label>
                      )}

                      {/* Option B2: Manual Cash / UPI Refund */}
                      {canPartialManual && (
                        <label
                          className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                            partialRefundMode === 'manual_refund'
                              ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                              : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="partial-cancel-refund-mode"
                            checked={partialRefundMode === 'manual_refund'}
                            onChange={() => {
                              setPartialRefundMode('manual_refund');
                              if (!customAmountDirty) setPartialRefundRupees(preview.suggested_refund_paise / 100);
                            }}
                            className="mt-1 accent-[#1A1A1A]"
                          />
                          <div className="space-y-3 flex-1 min-w-0">
                            <div>
                              <div className="font-semibold text-[#1A1A1A]">
                                Record manual UPI / cash refund (up to {formatPaise(partialMaxManualPaise)})
                              </div>
                              <div className="text-[14px] text-[#5E574C]">
                                Logs a Refund expense in Finance automatically.
                              </div>
                            </div>

                            {partialRefundMode === 'manual_refund' && (
                              <div className="space-y-2.5 border-t border-[#E8DECF] pt-3" onClick={(e) => e.stopPropagation()}>
                                {accountsLoading ? (
                                  <div className="text-[13px] text-[#5E574C]">Loading finance accounts…</div>
                                ) : (
                                  <PaymentDetailsFields
                                    accounts={financeAccounts}
                                    value={manualPayment}
                                    onChange={(next) => {
                                      setManualPayment(next);
                                      if (next.payment_account_id) {
                                        localStorage.setItem('admin.finance.lastAccountId', next.payment_account_id);
                                      }
                                    }}
                                    accountLabel="Paid from"
                                    dateLabel="Refund date"
                                    methodLabel="Refund method"
                                  />
                                )}
                                {partialCreditOverflowInr > 0 && !partialAmountInvalid && (
                                  <div className="rounded-[10px] bg-[#FFF4EA] border border-[#F4C9A3] px-3 py-2 text-[13px] text-[#7A3806]">
                                    Splits automatically: <strong>{formatPaise(partialCashPortionPaise)} cash/UPI</strong> +{' '}
                                    <strong>{formatInr(partialCreditOverflowInr)} Store Credit</strong>.
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </label>
                      )}

                      {/* Option C: No refund */}
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                          partialRefundMode === 'none'
                            ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                            : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="partial-cancel-refund-mode"
                          checked={partialRefundMode === 'none'}
                          onChange={() => setPartialRefundMode('none')}
                          className="mt-1 accent-[#1A1A1A]"
                        />
                        <div className="space-y-0.5">
                          <div className="font-semibold text-[#1A1A1A]">Cancel seats without credit or refund</div>
                          <div className="text-[14px] text-[#5E574C]">
                            For no-shows or past cutoff — nothing is returned.
                          </div>
                        </div>
                      </label>
                    </div>

                    {partialRefundMode !== 'none' && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-[14px]">Refund amount (₹)</Label>
                          {customAmountDirty && (
                            <button
                              type="button"
                              onClick={() => {
                                setCustomAmountDirty(false);
                                setPartialRefundRupees(preview.suggested_refund_paise / 100);
                              }}
                              className="text-[13px] font-semibold text-[#1A1A1A] hover:underline cursor-pointer"
                            >
                              Reset to {formatPaise(preview.suggested_refund_paise)}
                            </button>
                          )}
                        </div>
                        <NumberInput
                          value={partialRefundRupees}
                          onChange={(val) => {
                            setCustomAmountDirty(true);
                            setPartialRefundRupees(val);
                          }}
                          allowRupees={partialRefundMode !== 'credit'}
                          aria-label="Partial refund amount"
                          className="bg-white border-[#CDBFA9] min-h-[44px]"
                        />
                        {partialAmountInvalid && (
                          <div className="text-[13px] text-[#991B1B]">
                            {partialRefundMode === 'credit'
                              ? `Enter a whole rupee amount between ₹1 and ${formatInr(preview.refund_summary.max_credit_inr)}.`
                              : `Enter an amount between ₹0.01 and ${formatPaise(partialRemainingTicketPaise)}.`}
                          </div>
                        )}
                        {!partialAmountInvalid && partialForfeitedDiffPaise > 0 && (
                          <div className="text-[13px] text-[#5E574C]">
                            {formatPaise(partialForfeitedDiffPaise)} difference won&apos;t be refunded later.
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1">
                  <Label className="text-[14px]">Reason (optional)</Label>
                  <Input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Two friends couldn't make it"
                    maxLength={200}
                    className="bg-white border-[#CDBFA9] min-h-[44px]"
                  />
                </div>

                {customerEmail && (
                  <p className="text-[13px] text-[#5E574C]">
                    We&apos;ll email {firstName} with their updated {seatsAfter}-seat booking and refund summary.
                  </p>
                )}
              </>
            )}
          </div>
        ) : !isPaid ? (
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
            {totalCreditValue === 0 && !canRazorpayRefund && !canFullManualRefund ? (
              <div className="fr-card p-4 text-[15px] text-[#3B362F]">
                This {entityType === 'registration' ? 'booking' : 'membership'} has ₹0 remaining balance. Cancelling frees up the seats and restores any used perks.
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
                              {fullPartialInvalid && (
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
                            {fullCashCreditReturnInr > 0 && (
                              <div>
                                The {formatInr(fullCashCreditReturnInr)} store credit applied will also return to their wallet.
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </label>
                )}

                {canFullManualRefund && (
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-[12px] border p-3.5 text-[15px] transition-colors ${
                      mode === 'manual_refund'
                        ? 'border-[#1A1A1A] bg-[#FBF7F1]'
                        : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel-refund-mode"
                      checked={mode === 'manual_refund'}
                      onChange={() => {
                        setMode('manual_refund');
                        setPartialMode('full');
                        setPartialRupees(fullManualRefundablePaise / 100);
                      }}
                      className="mt-1 accent-[#1A1A1A]"
                    />
                    <div className="space-y-3 flex-1 min-w-0">
                      <div>
                        <div className="font-semibold text-[#1A1A1A]">
                          Record manual UPI / cash refund (up to {formatPaise(fullManualRefundablePaise)})
                        </div>
                        <div className="text-[14px] text-[#5E574C]">
                          Logs a Refund expense in Finance automatically.
                        </div>
                      </div>

                      {mode === 'manual_refund' && (
                        <div className="space-y-3 border-t border-[#E8DECF] pt-3" onClick={(e) => e.stopPropagation()}>
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant={partialMode === 'full' ? 'default' : 'outline'}
                              onClick={() => {
                                setPartialMode('full');
                                setPartialRupees(fullManualRefundablePaise / 100);
                              }}
                            >
                              All of it ({formatPaise(fullManualRefundablePaise)})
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
                              {fullPartialInvalid && (
                                <div className="text-[13px] text-[#991B1B]">
                                  Enter an amount between ₹0.01 and {formatPaise(fullManualRefundablePaise)}.
                                </div>
                              )}
                            </div>
                          )}

                          {accountsLoading ? (
                            <div className="text-[13px] text-[#5E574C]">Loading finance accounts…</div>
                          ) : (
                            <PaymentDetailsFields
                              accounts={financeAccounts}
                              value={manualPayment}
                              onChange={(next) => {
                                setManualPayment(next);
                                if (next.payment_account_id) {
                                  localStorage.setItem('admin.finance.lastAccountId', next.payment_account_id);
                                }
                              }}
                              accountLabel="Paid from"
                              dateLabel="Refund date"
                              methodLabel="Refund method"
                            />
                          )}

                          {fullCashCreditReturnInr > 0 && (
                            <div className="rounded-[10px] bg-[#FFF4EA] border border-[#F4C9A3] px-3 py-2 text-[13px] text-[#7A3806]">
                              The {formatInr(fullCashCreditReturnInr)} store credit balance will also return to their wallet.
                            </div>
                          )}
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

        {scope === 'all' && (
          <p className="text-[14px] text-[#5E574C]">
            {entityType === 'registration'
              ? 'The seats go back on sale straight away.'
              : 'The membership stops immediately.'}
          </p>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            {scope === 'partial' ? `Keep ${seats} seats` : 'Keep booking'}
          </Button>
          {scope === 'partial' && canPartialCancel ? (
            <Button
              type="button"
              variant="default"
              onClick={handleConfirmPartial}
              disabled={partialSubmitDisabled}
            >
              {partialConfirmLabel}
            </Button>
          ) : (
            <Button
              type="button"
              variant="default"
              onClick={handleConfirmFull}
              disabled={fullSubmitDisabled}
            >
              {submitting
                ? 'Cancelling…'
                : isPaid && (mode === 'razorpay_refund' || mode === 'manual_refund')
                  ? 'Cancel & Refund'
                  : 'Confirm cancellation'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
