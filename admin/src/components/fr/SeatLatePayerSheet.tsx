import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { whatsappDirectUrl } from '@/lib/whatsapp';
import type { NeedsYouLatePayment } from '@/lib/types';
import { toast } from 'sonner';

interface Props {
  payment: NeedsYouLatePayment | null;
  onClose: () => void;
  onSwitchToRefund: (payment: NeedsYouLatePayment) => void;
  onResolved: () => void;
}

export function SeatLatePayerSheet({ payment, onClose, onSwitchToRefund, onResolved }: Props) {
  const [submitting, setSubmitting] = useState(false);

  if (!payment) return null;

  const reg = payment.registrations;
  const fullName = reg?.name || payment.guild_path_members?.users?.name || payment.manual_payment_links?.customer_name || 'Guest';
  const firstName = fullName.split(/\s+/)[0] || fullName;
  const phone = reg?.phone || payment.guild_path_members?.users?.phone || payment.manual_payment_links?.customer_phone || null;
  const eventName = reg?.events?.name || 'this event';
  const eventDate = reg?.events?.date ? formatEventDate({ date: reg.events.date }) : null;
  const venue = reg?.events?.venue_name || null;
  const seats = reg?.seats ?? 1;
  const cap = payment.event_capacity ?? reg?.events?.capacity ?? null;
  const taken = payment.event_taken ?? null;
  const nextTaken = taken !== null ? taken + seats : null;
  const overCap = cap !== null && nextTaken !== null && nextTaken > cap;

  const ticketPaise = Math.max(0, (payment.amount_paise || 0) - (payment.convenience_fee_paise || 0));
  const ticketLabel = ticketPaise > 0 ? formatInr(ticketPaise / 100) : formatPaise(payment.amount_paise);
  const methodLabel = payment.method === 'upi' ? 'UPI' : payment.method ? payment.method.toUpperCase() : 'Razorpay';
  const refSuffix = payment.acquirer_rrn ? ` · ref ending ${payment.acquirer_rrn.slice(-4)}` : '';

  const seatBtnLabel = overCap && cap !== null && nextTaken !== null
    ? `Seat ${firstName} (${nextTaken} of ${cap})`
    : `Seat ${firstName}`;

  async function handleConfirm() {
    if (!payment) return;
    setSubmitting(true);
    try {
      await fetchAdmin(`/api/admin/payments/${encodeURIComponent(payment.razorpay_payment_id)}/force-confirm`, {
        method: 'POST',
      });
      toast.success(`${fullName} is now confirmed for ${eventName}`);
      onResolved();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={Boolean(payment)} onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-[460px] bg-[#FFF8F0] border-[#E8DECF] rounded-[16px] p-5 gap-4">
        <DialogHeader className="text-left space-y-1">
          <span className="fr-lbl">Late payment</span>
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A] leading-snug">
            Seat {firstName} on {eventName}?
          </DialogTitle>
        </DialogHeader>

        <div className="fr-card p-3.5 space-y-2 text-[15px]">
          {(eventDate || venue) && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Event</span>
              <span className="font-semibold text-right">
                {[eventDate, venue].filter(Boolean).join(' · ')}
              </span>
            </div>
          )}
          {cap !== null && taken !== null && nextTaken !== null && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Seats</span>
              <span className="font-semibold sg">
                {taken} of {cap} → <strong>{nextTaken} of {cap}</strong>
              </span>
            </div>
          )}
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#5E574C]">Paid</span>
            <span className="font-semibold text-right">
              <span className="sg">{ticketLabel}</span> by {methodLabel}{refSuffix}
            </span>
          </div>
        </div>

        <div className="space-y-1.5 text-[15px]">
          <div className="font-bold text-[#1A1A1A]">What happens</div>
          <ul className="list-disc pl-5 space-y-1 text-[#3B362F]">
            <li>{firstName} gets the usual booking confirmation</li>
            <li><span className="sg font-medium">{ticketLabel}</span> counts as {eventName} ticket income</li>
            {overCap && <li>The guest list shows {seats === 1 ? 'one extra seat' : `${seats} extra seats`} over capacity</li>}
          </ul>
        </div>

        <div className="flex items-center justify-between gap-3 pt-1 text-[15px] font-semibold">
          <button
            type="button"
            onClick={() => onSwitchToRefund(payment)}
            className="text-[#1A1A1A] underline underline-offset-4 hover:text-black cursor-pointer"
          >
            Refund {ticketLabel} instead
          </button>
          {phone && (
            <a
              href={whatsappDirectUrl(
                phone,
                `Hi ${firstName}, we received your ${ticketLabel} payment for ${eventName} right after it filled up. Would you like us to squeeze you in or refund you?`,
              )}
              target="_blank"
              rel="noreferrer"
              className="text-[#1A1A1A] underline underline-offset-4 hover:text-black"
            >
              Ask {firstName} first
            </a>
          )}
        </div>

        <div className="grid grid-cols-[1fr_2fr] gap-2.5 pt-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            Go back
          </Button>
          <Button type="button" variant="decision" onClick={handleConfirm} disabled={submitting}>
            {submitting ? 'Confirming…' : seatBtnLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
