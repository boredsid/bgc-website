import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Link2, Mail, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NumberInput } from '@/components/NumberInput';
import { StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise, isValidDecimalRupee } from '@/lib/currency';
import { toast } from 'sonner';
import type {
  PaymentOrderSummary,
  RazorpayPaymentSummary,
  RazorpayRefundSummary,
} from '@/lib/types';

function describePaymentInstrument(p: RazorpayPaymentSummary): string {
  const method = (p.method || '').toLowerCase();
  if (method === 'upi') return p.vpa ? `UPI · ${p.vpa}` : 'UPI';
  if (method === 'card') {
    const parts = ['Card', p.card_network, p.card_last4 ? `•••• ${p.card_last4}` : null].filter(Boolean);
    return parts.join(' · ');
  }
  if (method === 'netbanking') return p.bank ? `Netbanking · ${p.bank}` : 'Netbanking';
  if (method === 'wallet') return p.wallet ? `Wallet · ${p.wallet}` : 'Wallet';
  if (method) return method.toUpperCase();
  return 'Razorpay';
}

function describeAttentionReason(reason: string | null): string {
  if (reason === 'late_auth_sold_out') {
    return 'Payment arrived after the checkout hold expired and the event is now full.';
  }
  if (reason === 'late_auth_cancelled') {
    return 'Payment arrived after this booking had already been cancelled.';
  }
  return reason || 'Payment needs a quick admin decision.';
}

export function RazorpayRefundDialog({
  open,
  razorpayPaymentId,
  customerName,
  refundablePaise,
  onClose,
  onRefunded,
}: {
  open: boolean;
  razorpayPaymentId: string;
  customerName: string;
  refundablePaise: number;
  onClose: () => void;
  onRefunded: () => void;
}) {
  const [partialMode, setPartialMode] = useState<'full' | 'partial'>('full');
  const [amountRupees, setAmountRupees] = useState<number | null>(refundablePaise / 100);
  const [speed, setSpeed] = useState<'normal' | 'optimum'>('normal');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPartialMode('full');
    setAmountRupees(refundablePaise / 100);
    setSpeed('normal');
    setReason('');
    setSaving(false);
  }, [open, refundablePaise]);

  const invalid =
    partialMode === 'partial'
    && (!isValidDecimalRupee(amountRupees) || Math.round((amountRupees || 0) * 100) > refundablePaise);

  async function submit() {
    if (invalid) return;
    setSaving(true);
    try {
      const targetPaise = partialMode === 'partial' && amountRupees
        ? Math.round(amountRupees * 100)
        : refundablePaise;
      await fetchAdmin(`/api/admin/payments/${encodeURIComponent(razorpayPaymentId)}/refund`, {
        method: 'POST',
        body: JSON.stringify({
          amount_paise: targetPaise,
          speed,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      toast.success(`Initiated ${formatPaise(targetPaise)} refund via Razorpay`);
      onRefunded();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  const targetAmountLabel = partialMode === 'partial' && amountRupees && !invalid
    ? formatInr(amountRupees)
    : formatPaise(refundablePaise);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-[460px] max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <span className="fr-lbl">Razorpay refund</span>
          <DialogTitle>Refund {customerName}</DialogTitle>
          <DialogDescription>
            Back to their original UPI / card · <span className="font-mono text-[13px]">{razorpayPaymentId}</span>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <div className="fr-lbl">How much</div>
            <div className="space-y-2">
              <button
                type="button"
                role="radio"
                aria-checked={partialMode === 'full'}
                onClick={() => { setPartialMode('full'); setAmountRupees(refundablePaise / 100); }}
                className={`w-full text-left rounded-[12px] border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
                  partialMode === 'full'
                    ? 'border-2 border-[#1A1A1A] bg-[#FBF7F1]'
                    : 'border-[#CDBFA9] bg-white hover:bg-[#FBF7F1]'
                }`}
              >
                <span className="mt-0.5 size-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                  {partialMode === 'full' && <span className="size-2.5 rounded-full bg-[#1A1A1A]" />}
                </span>
                <div>
                  <div className="text-[15px] font-semibold text-[#1A1A1A]">
                    All of it · {formatPaise(refundablePaise)}
                  </div>
                  <div className="text-[13px] text-[#5E574C]">Full refundable amount</div>
                </div>
              </button>

              <div
                onClick={() => setPartialMode('partial')}
                className={`w-full text-left rounded-[12px] border p-3.5 transition-colors cursor-pointer ${
                  partialMode === 'partial'
                    ? 'border-2 border-[#1A1A1A] bg-[#FBF7F1]'
                    : 'border-[#CDBFA9] bg-white hover:bg-[#FBF7F1]'
                }`}
              >
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 size-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                    {partialMode === 'partial' && <span className="size-2.5 rounded-full bg-[#1A1A1A]" />}
                  </span>
                  <div className="flex-1 min-w-0 space-y-2">
                    <div>
                      <div className="text-[15px] font-semibold text-[#1A1A1A]">Part of it</div>
                      <div className="text-[13px] text-[#5E574C]">Up to {formatPaise(refundablePaise)}</div>
                    </div>
                    {partialMode === 'partial' && (
                      <div className="space-y-1" onClick={(e) => e.stopPropagation()}>
                        <NumberInput
                          value={amountRupees}
                          onChange={setAmountRupees}
                          allowRupees
                          aria-label="Refund amount"
                        />
                        {invalid && (
                          <div className="text-[13px] text-[#991B1B]">
                            Enter between ₹0.01 and {formatPaise(refundablePaise)} (max 2 decimal places).
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="fr-lbl">How fast</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                role="radio"
                aria-checked={speed === 'normal'}
                onClick={() => setSpeed('normal')}
                className={`rounded-[12px] border p-3 text-left transition-colors cursor-pointer ${
                  speed === 'normal'
                    ? 'border-2 border-[#1A1A1A] bg-[#FBF7F1]'
                    : 'border-[#CDBFA9] bg-white hover:bg-[#FBF7F1]'
                }`}
              >
                <div className="text-[14px] font-semibold text-[#1A1A1A]">Normal · free</div>
                <div className="text-[12px] text-[#5E574C] mt-0.5">5–7 working days</div>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={speed === 'optimum'}
                onClick={() => setSpeed('optimum')}
                className={`rounded-[12px] border p-3 text-left transition-colors cursor-pointer ${
                  speed === 'optimum'
                    ? 'border-2 border-[#1A1A1A] bg-[#FBF7F1]'
                    : 'border-[#CDBFA9] bg-white hover:bg-[#FBF7F1]'
                }`}
              >
                <div className="text-[14px] font-semibold text-[#1A1A1A]">Instant</div>
                <div className="text-[12px] text-[#5E574C] mt-0.5">Minutes · Razorpay fee</div>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Reason (optional)</Label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Partial seat reduction or late payment"
              maxLength={200}
            />
          </div>

          <div className="fr-card-needs px-3.5 py-2.5 text-[13px] text-[#7A3806]">
            Razorpay’s original gateway fee is non-refundable. The ledger records this refund automatically once processed.
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} disabled={saving || invalid}>
            {saving ? 'Refunding…' : `Refund ${targetAmountLabel}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface Props {
  entityType: 'registration' | 'guild';
  entityId: string;
  customerName: string;
  customerEmail?: string | null;
  itemLabel: string;
  status: 'pending' | 'confirmed' | 'paid' | 'cancelled';
  baseAmountInr: number;
  paymentProvider?: string | null;
  paymentExpiresAt?: string | null;
  orders: PaymentOrderSummary[];
  payments: RazorpayPaymentSummary[];
  refunds: RazorpayRefundSummary[];
  isGuest: boolean;
  onChanged: () => void;
}

export function RazorpayDetailsCard({
  entityType,
  entityId,
  customerName,
  customerEmail,
  itemLabel,
  status,
  baseAmountInr,
  paymentProvider,
  paymentExpiresAt,
  orders,
  payments,
  refunds,
  isGuest,
  onChanged,
}: Props) {
  const [creatingLink, setCreatingLink] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [forceConfirmingId, setForceConfirmingId] = useState<string | null>(null);
  const [refundDialogPayment, setRefundDialogPayment] = useState<RazorpayPaymentSummary | null>(null);

  const attentionPayments = payments.filter((p) => p.needs_attention);
  const capturedPayment = payments.find((p) => p.status === 'captured' || p.status === 'refunded') ?? null;
  const openOrder = orders.find((o) => o.status === 'created' || o.status === 'attempted') ?? null;
  const latestLinkOrder = orders.find((o) => !!o.razorpay_payment_link_url && (o.status === 'created' || o.status === 'attempted')) ?? null;

  const isPendingPaid = status === 'pending' && baseAmountInr > 0;
  const hasAnyRazorpayData =
    paymentProvider === 'razorpay'
    || orders.length > 0
    || payments.length > 0
    || refunds.length > 0;

  if (!hasAnyRazorpayData && (!isPendingPaid || isGuest)) {
    return null;
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  function whatsappPaymentMessage(url: string): string {
    return `Hi ${customerName}! Here's your BGC payment link for ${itemLabel} (${formatInr(baseAmountInr)}): ${url}`;
  }

  async function createLink(sendEmail: boolean) {
    setCreatingLink(true);
    try {
      const path = entityType === 'registration'
        ? `/api/admin/registrations/${entityId}/payment-link`
        : `/api/admin/guild-members/${entityId}/payment-link`;
      const res = await fetchAdmin<{ payment_link_url: string }>(path, {
        method: 'POST',
        body: JSON.stringify({ send_email: sendEmail }),
      });
      if (res.payment_link_url) {
        navigator.clipboard?.writeText(res.payment_link_url).catch(() => {});
      }
      toast.success(
        sendEmail
          ? 'Payment link created, copied, and emailed'
          : 'Payment link created and copied to clipboard',
      );
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setCreatingLink(false);
    }
  }

  async function reconcileOpenOrder() {
    if (!openOrder) return;
    setReconciling(true);
    try {
      const res = await fetchAdmin<{ found_payment: boolean; message?: string }>(
        `/api/admin/payments/orders/${openOrder.id}/reconcile`,
        { method: 'POST' },
      );
      if (res.found_payment) {
        toast.success('Payment verified and synced from Razorpay');
        onChanged();
      } else {
        toast.info(res.message || 'No captured payment found on Razorpay yet.');
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setReconciling(false);
    }
  }

  async function forceConfirm(paymentId: string) {
    setForceConfirmingId(paymentId);
    try {
      await fetchAdmin(`/api/admin/payments/${encodeURIComponent(paymentId)}/force-confirm`, {
        method: 'POST',
      });
      toast.success('Seated & confirmed! Confirmation email sent.');
      onChanged();
    } catch (err) {
      showApiError(err);
    } finally {
      setForceConfirmingId(null);
    }
  }

  const refundablePaise = capturedPayment
    ? Math.max(0, capturedPayment.amount_paise - (capturedPayment.amount_refunded_paise || 0))
    : 0;

  return (
    <div className="fr-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="fr-lbl">Online payment</span>
          {paymentProvider === 'razorpay' && (
            <StatusChip tone="neutral">Razorpay</StatusChip>
          )}
        </div>
        {paymentExpiresAt && status === 'pending' && (
          <span className="text-[13px] text-[#5E574C]">
            Hold until {new Date(paymentExpiresAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {/* Attention alerts (e.g., late UPI authorization on a sold-out event) */}
      {attentionPayments.map((p) => {
        const payRefundable = Math.max(0, p.amount_paise - (p.amount_refunded_paise || 0));
        return (
          <div key={p.id} className="fr-card-needs p-3.5 space-y-2.5 text-[14px]">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#9A3F05] mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <div className="font-semibold text-[#1A1A1A]">
                  Needs you · {formatPaise(p.amount_paise)} held
                </div>
                <div className="text-[#3B362F] text-[13px]">{describeAttentionReason(p.attention_reason)}</div>
                <div className="text-[12px] text-[#5E574C] break-all">
                  <code className="font-mono">{p.razorpay_payment_id}</code> ({describePaymentInstrument(p)})
                </div>
              </div>
            </div>
            {!isGuest && (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="decision"
                  onClick={() => forceConfirm(p.razorpay_payment_id)}
                  disabled={forceConfirmingId === p.razorpay_payment_id}
                >
                  <Check className="h-3.5 w-3.5" />
                  {forceConfirmingId === p.razorpay_payment_id ? 'Confirming…' : 'Seat & confirm'}
                </Button>
                {payRefundable > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setRefundDialogPayment(p)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Refund {formatPaise(payRefundable)}
                  </Button>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Captured payment breakdown */}
      {capturedPayment && (
        <div className="space-y-2 text-[14px]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#5E574C]">Paid via</span>
            <span className="font-semibold text-[#1A1A1A] text-right">{describePaymentInstrument(capturedPayment)}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#5E574C]">Payment ID</span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[13px] text-[#1A1A1A]">
              {capturedPayment.razorpay_payment_id}
              <button
                type="button"
                className="p-1 text-[#5E574C] hover:text-[#1A1A1A] cursor-pointer"
                title="Copy Payment ID"
                onClick={() => copyText(capturedPayment.razorpay_payment_id, 'Payment ID')}
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              {!isGuest && (
                <a
                  href={`https://dashboard.razorpay.com/app/payments/${encodeURIComponent(capturedPayment.razorpay_payment_id)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="p-1 text-[#5E574C] hover:text-[#1A1A1A]"
                  title="Open in Razorpay Dashboard"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </span>
          </div>
          {capturedPayment.acquirer_rrn && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#5E574C]">Bank reference</span>
              <span className="font-mono text-[13px] text-[#1A1A1A]">{capturedPayment.acquirer_rrn}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#5E574C]">Captured</span>
            <span className="font-semibold text-[#1A1A1A] text-right tabular-nums">
              {formatPaise(capturedPayment.amount_paise)}
              {capturedPayment.convenience_fee_paise > 0 && (
                <span className="text-[#5E574C] font-normal text-[13px]">
                  {' '}(incl. {formatPaise(capturedPayment.convenience_fee_paise)} fee)
                </span>
              )}
            </span>
          </div>
          {capturedPayment.fee_paise != null && capturedPayment.fee_paise > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#5E574C]">Razorpay fee</span>
              <span className="text-[#1A1A1A] tabular-nums">
                {formatPaise(capturedPayment.fee_paise)}
                {capturedPayment.tax_paise != null && capturedPayment.tax_paise > 0 && (
                  <span className="text-[#5E574C] text-[13px]"> (incl. {formatPaise(capturedPayment.tax_paise)} GST)</span>
                )}
              </span>
            </div>
          )}
          {!isGuest && refundablePaise > 0 && (
            <div className="pt-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setRefundDialogPayment(capturedPayment)}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {capturedPayment.amount_refunded_paise > 0
                  ? `Refund remaining (${formatPaise(refundablePaise)})`
                  : 'Issue Razorpay refund'}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Refund history */}
      {refunds.length > 0 && (
        <div className="border-t border-[#F0E8DC] pt-3 space-y-2">
          <div className="fr-lbl">Refunds</div>
          {refunds.map((ref) => (
            <div
              key={ref.id}
              className="flex items-center justify-between gap-2 text-[13px] rounded-xl border border-[#E8DECF] bg-[#FBF7F1] px-3 py-2"
            >
              <div className="min-w-0">
                <div className="font-semibold text-[#1A1A1A] tabular-nums">
                  {formatPaise(ref.amount_paise)} ·{' '}
                  <span className="font-mono font-normal text-[12px] text-[#5E574C]">{ref.razorpay_refund_id}</span>
                </div>
                <div className="text-[12px] text-[#5E574C] truncate">
                  {ref.speed_processed || ref.speed_requested}
                  {ref.reason ? ` · ${ref.reason}` : ''}
                </div>
              </div>
              <StatusChip
                tone={ref.status === 'processed' ? 'confirmed' : ref.status === 'failed' ? 'cancelled' : 'pending'}
                className="capitalize shrink-0"
              >
                {ref.status}
              </StatusChip>
            </div>
          ))}
        </div>
      )}

      {/* Pending payment actions for full admins */}
      {isPendingPaid && !isGuest && (
        <div className="space-y-2.5 border-t border-[#F0E8DC] pt-3">
          {latestLinkOrder?.razorpay_payment_link_url && (
            <div className="rounded-xl border border-[#E8DECF] bg-[#FBF7F1] p-3 space-y-2 text-[13px]">
              <div className="text-[#5E574C] font-medium">Active payment link</div>
              <div className="font-mono text-[12px] text-[#1A1A1A] break-all">
                {latestLinkOrder.razorpay_payment_link_url}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText(latestLinkOrder.razorpay_payment_link_url!, 'Payment link')}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy link
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText(whatsappPaymentMessage(latestLinkOrder.razorpay_payment_link_url!), 'WhatsApp message')}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy WhatsApp text
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => createLink(false)}
              disabled={creatingLink}
            >
              <Link2 className="h-3.5 w-3.5" />
              {creatingLink ? 'Creating…' : latestLinkOrder ? 'New 24h link' : 'Create 24h link'}
            </Button>
            {customerEmail && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => createLink(true)}
                disabled={creatingLink}
              >
                <Mail className="h-3.5 w-3.5" />
                Email link
              </Button>
            )}
            {openOrder && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={reconcileOpenOrder}
                disabled={reconciling}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reconciling ? 'animate-spin' : ''}`} />
                {reconciling ? 'Checking…' : 'Check Razorpay'}
              </Button>
            )}
          </div>
        </div>
      )}

      {refundDialogPayment && (
        <RazorpayRefundDialog
          open
          razorpayPaymentId={refundDialogPayment.razorpay_payment_id}
          customerName={customerName}
          refundablePaise={Math.max(0, refundDialogPayment.amount_paise - (refundDialogPayment.amount_refunded_paise || 0))}
          onClose={() => setRefundDialogPayment(null)}
          onRefunded={onChanged}
        />
      )}
    </div>
  );
}
