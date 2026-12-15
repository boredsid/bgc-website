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
    return 'Payment arrived after the checkout hold expired and the event is now at capacity.';
  }
  if (reason === 'late_auth_cancelled') {
    return 'Payment arrived after this booking had already been cancelled.';
  }
  return reason || 'Payment needs manual admin review.';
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

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Issue Razorpay refund</DialogTitle>
          <DialogDescription>
            {customerName} · {razorpayPaymentId}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant={partialMode === 'full' ? 'default' : 'outline'}
              onClick={() => { setPartialMode('full'); setAmountRupees(refundablePaise / 100); }}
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
              <Label>Amount (₹)</Label>
              <NumberInput value={amountRupees} onChange={setAmountRupees} allowRupees aria-label="Refund amount" />
              {invalid && (
                <div className="text-xs text-destructive mt-1">
                  Enter between ₹0.01 and {formatPaise(refundablePaise)} (max 2 decimal places).
                </div>
              )}
            </div>
          )}
          <div className="space-y-1.5">
            <Label>Speed</Label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSpeed('normal')}
                className={`rounded-md border p-2 text-left text-xs ${
                  speed === 'normal' ? 'border-primary bg-primary/5 font-medium' : 'text-muted-foreground'
                }`}
              >
                <div>Normal (Free)</div>
                <div className="text-[11px] font-normal text-muted-foreground">5–7 business days</div>
              </button>
              <button
                type="button"
                onClick={() => setSpeed('optimum')}
                className={`rounded-md border p-2 text-left text-xs ${
                  speed === 'optimum' ? 'border-primary bg-primary/5 font-medium' : 'text-muted-foreground'
                }`}
              >
                <div>Instant (Optimum)</div>
                <div className="text-[11px] font-normal text-muted-foreground">Minutes · extra fee</div>
              </button>
            </div>
          </div>
          <div>
            <Label>Reason (optional)</Label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Partial seat reduction or sold-out late payment"
              maxLength={200}
            />
          </div>
          <div className="rounded bg-amber-50 border border-amber-200 px-2.5 py-2 text-xs text-amber-900">
            Razorpay&apos;s original gateway processing fee is non-refundable. The refund will be logged in Finance once processed.
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="destructive" onClick={submit} disabled={saving || invalid}>
            {saving ? 'Refunding…' : 'Send refund'}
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
      toast.success('Squeezed in & confirmed! Confirmation email sent.');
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
    <div className="rounded-md border bg-muted/20 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium flex items-center gap-2">
          <span>Online Payment</span>
          {paymentProvider === 'razorpay' && (
            <span className="rounded-full bg-blue-100 text-blue-800 px-2 py-0.5 text-[11px] font-medium">
              Razorpay
            </span>
          )}
        </div>
        {paymentExpiresAt && status === 'pending' && (
          <span className="text-xs text-muted-foreground">
            Hold until {new Date(paymentExpiresAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {/* Attention alerts (e.g., late UPI authorization on a sold-out event) */}
      {attentionPayments.map((p) => {
        const payRefundable = Math.max(0, p.amount_paise - (p.amount_refunded_paise || 0));
        return (
          <div key={p.id} className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">Needs admin review ({formatPaise(p.amount_paise)} received)</div>
                <div>{describeAttentionReason(p.attention_reason)}</div>
                <div className="text-amber-800">
                  Payment ID: <code className="font-mono">{p.razorpay_payment_id}</code> ({describePaymentInstrument(p)})
                </div>
              </div>
            </div>
            {!isGuest && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => forceConfirm(p.razorpay_payment_id)}
                  disabled={forceConfirmingId === p.razorpay_payment_id}
                >
                  <Check className="h-3.5 w-3.5 mr-1" />
                  {forceConfirmingId === p.razorpay_payment_id ? 'Confirming…' : 'Squeeze in & Confirm'}
                </Button>
                {payRefundable > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => setRefundDialogPayment(p)}
                  >
                    <RotateCcw className="h-3.5 w-3.5 mr-1" />
                    Refund via Razorpay
                  </Button>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Captured payment breakdown */}
      {capturedPayment && (
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Method</span>
            <span className="font-medium">{describePaymentInstrument(capturedPayment)}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Payment ID</span>
            <span className="inline-flex items-center gap-1 font-mono">
              {capturedPayment.razorpay_payment_id}
              <button
                type="button"
                className="p-0.5 text-muted-foreground hover:text-foreground"
                title="Copy Payment ID"
                onClick={() => copyText(capturedPayment.razorpay_payment_id, 'Payment ID')}
              >
                <Copy className="h-3 w-3" />
              </button>
              {!isGuest && (
                <a
                  href={`https://dashboard.razorpay.com/app/payments/${encodeURIComponent(capturedPayment.razorpay_payment_id)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="p-0.5 text-muted-foreground hover:text-foreground"
                  title="Open in Razorpay Dashboard"
                >
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </span>
          </div>
          {capturedPayment.acquirer_rrn && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Bank RRN</span>
              <span className="font-mono">{capturedPayment.acquirer_rrn}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Captured</span>
            <span className="font-medium">
              {formatPaise(capturedPayment.amount_paise)}
              {capturedPayment.convenience_fee_paise > 0 && (
                <span className="text-muted-foreground font-normal">
                  {' '}(includes {formatPaise(capturedPayment.convenience_fee_paise)} convenience fee)
                </span>
              )}
            </span>
          </div>
          {capturedPayment.fee_paise != null && capturedPayment.fee_paise > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Razorpay fee</span>
              <span>
                {formatPaise(capturedPayment.fee_paise)}
                {capturedPayment.tax_paise != null && capturedPayment.tax_paise > 0 && (
                  <span className="text-muted-foreground"> (incl. {formatPaise(capturedPayment.tax_paise)} GST)</span>
                )}
              </span>
            </div>
          )}
          {!isGuest && refundablePaise > 0 && (
            <div className="pt-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setRefundDialogPayment(capturedPayment)}
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1" />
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
        <div className="border-t pt-2 space-y-1.5">
          <div className="text-xs font-medium">Razorpay refunds</div>
          {refunds.map((ref) => (
            <div key={ref.id} className="flex items-center justify-between gap-2 text-xs rounded border bg-background px-2.5 py-1.5">
              <div className="min-w-0">
                <div className="font-medium">
                  {formatPaise(ref.amount_paise)} · <span className="font-mono text-[11px] text-muted-foreground">{ref.razorpay_refund_id}</span>
                </div>
                <div className="text-[11px] text-muted-foreground truncate">
                  {ref.speed_processed || ref.speed_requested}
                  {ref.reason ? ` · ${ref.reason}` : ''}
                </div>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize shrink-0 ${
                  ref.status === 'processed'
                    ? 'bg-emerald-100 text-emerald-800'
                    : ref.status === 'failed'
                      ? 'bg-red-100 text-red-800'
                      : 'bg-amber-100 text-amber-800'
                }`}
              >
                {ref.status}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Pending payment actions for full admins */}
      {isPendingPaid && !isGuest && (
        <div className="space-y-2 border-t pt-2.5">
          {latestLinkOrder?.razorpay_payment_link_url && (
            <div className="rounded border bg-background p-2 space-y-1.5 text-xs">
              <div className="text-muted-foreground">Active payment link</div>
              <div className="font-mono text-[11px] break-all">{latestLinkOrder.razorpay_payment_link_url}</div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText(latestLinkOrder.razorpay_payment_link_url!, 'Payment link')}
                >
                  <Copy className="h-3 w-3 mr-1" /> Copy link
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyText(whatsappPaymentMessage(latestLinkOrder.razorpay_payment_link_url!), 'WhatsApp message')}
                >
                  <Copy className="h-3 w-3 mr-1" /> Copy WhatsApp text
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
              <Link2 className="h-3.5 w-3.5 mr-1" />
              {creatingLink ? 'Creating…' : latestLinkOrder ? 'New Payment Link (24h)' : 'Create Payment Link (24h)'}
            </Button>
            {customerEmail && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => createLink(true)}
                disabled={creatingLink}
              >
                <Mail className="h-3.5 w-3.5 mr-1" />
                Send Link via Email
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
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${reconciling ? 'animate-spin' : ''}`} />
                {reconciling ? 'Checking…' : 'Check Razorpay Status'}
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
