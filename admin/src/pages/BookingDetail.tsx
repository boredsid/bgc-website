import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { MessageCircle, Phone, Edit3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { useWhoAmI } from '@/lib/whoami';
import { formatInr, formatPaise } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import { PageHeader, StatusChip } from '@/components/fr';
import { EmailStatusIcon, resolveEmailStatus } from '@/components/EmailStatusIcon';
import { RazorpayDetailsCard } from '@/components/RazorpayDetailsCard';
import { CancelBookingDialog } from '@/components/CancelBookingDialog';
import RegistrationDrawer from './RegistrationDrawer';
import type {
  CustomQuestion,
  Event,
  PaymentOrderSummary,
  RazorpayPaymentSummary,
  RazorpayRefundSummary,
  Registration,
  RegistrationRefundSummary,
  SeatCancellationRecord,
} from '@/lib/types';

interface RegistrationDetailResponse {
  registration: Registration;
  payment_orders?: PaymentOrderSummary[];
  razorpay_payments?: RazorpayPaymentSummary[];
  razorpay_refunds?: RazorpayRefundSummary[];
  seat_cancellations?: SeatCancellationRecord[];
  refund_summary?: RegistrationRefundSummary | null;
}

function formatDateTimeIST(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

export default function BookingDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const who = useWhoAmI();
  const isGuest = who?.role === 'guest';

  const [reg, setReg] = useState<Registration | null>(null);
  const [event, setEvent] = useState<Event | null>(null);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrderSummary[]>([]);
  const [razorpayPayments, setRazorpayPayments] = useState<RazorpayPaymentSummary[]>([]);
  const [razorpayRefunds, setRazorpayRefunds] = useState<RazorpayRefundSummary[]>([]);
  const [seatCancellations, setSeatCancellations] = useState<SeatCancellationRecord[]>([]);
  const [refundSummary, setRefundSummary] = useState<RegistrationRefundSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelScope, setCancelScope] = useState<'all' | 'partial'>('all');

  const load = useCallback(() => {
    if (!id) return;
    fetchAdmin<RegistrationDetailResponse>(`/api/admin/registrations/${id}`)
      .then((r) => {
        setReg(r.registration);
        setPaymentOrders(r.payment_orders || []);
        setRazorpayPayments(r.razorpay_payments || []);
        setRazorpayRefunds(r.razorpay_refunds || []);
        setSeatCancellations(r.seat_cancellations || []);
        setRefundSummary(r.refund_summary ?? null);
        if (isGuest) {
          const guestEvent = (who?.events ?? []).find((e) => e.id === r.registration.event_id);
          if (guestEvent) setEvent(guestEvent as unknown as Event);
          return null;
        }
        return fetchAdmin<{ event: Event }>(`/api/admin/events/${r.registration.event_id}`);
      })
      .then((ev) => { if (ev) setEvent(ev.event); })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [id, isGuest, who]);

  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  if (loading && !reg) {
    return (
      <div className="space-y-4">
        <div className="h-9 w-52 rounded-lg bg-[#EDE3D3] animate-pulse" />
        <div className="h-44 fr-card animate-pulse" />
      </div>
    );
  }

  if (!reg) {
    return (
      <div className="fr-card p-6 space-y-3">
        <p className="font-semibold">Booking not found.</p>
        <Button type="button" variant="outline" onClick={() => navigate(-1)}>
          Go back
        </Button>
      </div>
    );
  }

  const latestPayment = razorpayPayments[0] ?? null;
  const emailInfo = resolveEmailStatus({
    email_status: reg.email_status,
    email: reg.email,
    email_sent_at: reg.email_sent_at,
    email_error: reg.email_error,
    created_at: reg.created_at,
  });

  const questions: CustomQuestion[] = event?.custom_questions ?? [];
  const answers = reg.custom_answers ?? {};
  const answeredQuestions = questions.filter((q) => {
    const v = answers[q.id];
    return v !== undefined && v !== null && v !== '';
  });

  const backTarget = isGuest
    ? { to: '/', label: 'Guests' }
    : event
      ? { to: `/events/${event.id}/guests`, label: 'Guests' }
      : { to: '/bookings', label: 'Bookings' };

  const isAbandonedUnpaid =
    reg.payment_status === 'cancelled'
    && !latestPayment
    && !reg.razorpay_payment_id
    && (
      reg.cancellation_reason === 'payment_expired'
      || reg.cancellation_reason === 'payment_failed'
      || reg.cancellation_reason === 'user'
    );

  const statusTone =
    reg.payment_status === 'confirmed'
      ? 'confirmed'
      : reg.payment_status === 'cancelled'
        ? 'cancelled'
        : 'pending';
  const statusLabel =
    reg.payment_status === 'confirmed'
      ? 'Confirmed'
      : isAbandonedUnpaid
        ? reg.cancellation_reason === 'payment_failed'
          ? 'Payment failed'
          : reg.cancellation_reason === 'user'
            ? 'Checkout cancelled'
            : 'Checkout expired'
        : reg.payment_status === 'cancelled'
          ? 'Cancelled'
          : 'Paying';

  const convenienceFeePaise = latestPayment?.convenience_fee_paise ?? reg.convenience_fee_paise ?? 0;
  const originalSeats = reg.original_seats && reg.original_seats > reg.seats ? reg.original_seats : null;
  const partiallyCancelledSeats = originalSeats ? originalSeats - reg.seats : 0;
  const canPartialCancel = !isGuest && reg.payment_status === 'confirmed' && reg.seats > 1;
  const remainingCreditInr = refundSummary ? refundSummary.max_credit_inr : (reg.total_amount + reg.credits_applied);

  return (
    <div className="max-w-[720px] space-y-5">
      <PageHeader
        room={isGuest ? 'Partner view' : 'Events › Bookings'}
        back={backTarget}
        title={reg.name}
        subtitle={
          event ? (
            <>
              {event.name} · {formatEventDate(event)}
            </>
          ) : (
            formatPhoneDisplay(reg.phone)
          )
        }
      />

      <div className="flex items-center gap-2 flex-wrap -mt-2">
        <StatusChip tone={statusTone}>{statusLabel}</StatusChip>
        <StatusChip tone="neutral">
          {reg.seats} {reg.seats === 1 ? 'seat' : 'seats'}
        </StatusChip>
        {partiallyCancelledSeats > 0 && (
          <StatusChip tone="neutral">
            {partiallyCancelledSeats} cancelled
          </StatusChip>
        )}
        {reg.is_community_host && <StatusChip tone="teal">Host seat</StatusChip>}
        {reg.discount_applied && !reg.is_community_host && (
          <StatusChip tone="neutral">{reg.discount_applied.replace(/_/g, ' ')}</StatusChip>
        )}
      </div>

      {/* Quick actions */}
      <div className="grid grid-cols-2 sm:flex items-center gap-2.5">
        <Button asChild variant="outline">
          <a href={whatsappDirectUrl(reg.phone)} target="_blank" rel="noreferrer">
            <MessageCircle className="h-4 w-4" />
            WhatsApp
          </a>
        </Button>
        <Button asChild variant="outline">
          <a href={telHref(reg.phone)}>
            <Phone className="h-4 w-4" />
            Call
          </a>
        </Button>
        {!isGuest && reg.user_id && (
          <Button asChild variant="ghost" className="col-span-2 sm:col-span-1">
            <Link to={`/people/${reg.user_id}`}>View full profile</Link>
          </Button>
        )}
      </div>

      {/* Payment card (FR-Booking-phone) */}
      <section className="space-y-2.5">
        <h2 className="sg text-[22px] font-bold">Payment</h2>
        <div className="fr-card p-4 space-y-2.5 text-[15px]">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#5E574C]">
              {originalSeats
                ? `${originalSeats} seats originally (${reg.seats} active)`
                : `${reg.seats} ${reg.seats === 1 ? 'seat' : 'seats'}`}
              {!originalSeats && event && event.price > 0 && !reg.is_community_host ? ` × ${formatInr(event.price)}` : ''}
            </span>
            <span className="sg font-semibold">{formatInr(reg.total_amount)}</span>
          </div>

          {reg.credits_applied > 0 && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Store credit used</span>
              <span className="sg font-semibold">−{formatInr(reg.credits_applied)}</span>
            </div>
          )}

          {refundSummary && refundSummary.credited_amount_inr > 0 && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Store credit returned</span>
              <span className="sg font-semibold text-[#166534]">−{formatInr(refundSummary.credited_amount_inr)}</span>
            </div>
          )}

          {refundSummary && (refundSummary.razorpay_active_refunds_paise > 0 || refundSummary.manual_refunded_paise > 0) && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Cash refunded</span>
              <span className="sg font-semibold text-[#166534]">
                −{formatPaise(refundSummary.razorpay_active_refunds_paise + refundSummary.manual_refunded_paise)}
              </span>
            </div>
          )}

          {refundSummary && partiallyCancelledSeats > 0 && reg.payment_status === 'confirmed' && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Remaining value ({reg.seats} {reg.seats === 1 ? 'seat' : 'seats'})</span>
              <span className="sg font-semibold">{formatPaise(refundSummary.remaining_ticket_value_paise)}</span>
            </div>
          )}

          {convenienceFeePaise > 0 && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Convenience fee, paid by {reg.name.split(/\s+/)[0]}</span>
              <span className="sg font-semibold">{formatPaise(convenienceFeePaise)}</span>
            </div>
          )}

          <div className="flex items-baseline justify-between gap-3 pt-2 border-t border-[#F0E8DC]">
            <span className="text-[#5E574C]">Paid by</span>
            <span className="font-semibold text-right">
              {reg.is_community_host
                ? 'Free community host seat'
                : reg.total_amount === 0
                  ? '₹0 (free / covered)'
                  : reg.payment_provider === 'razorpay'
                    ? latestPayment && (latestPayment.status === 'captured' || latestPayment.status === 'refunded')
                      ? `Razorpay${latestPayment.method ? ` · ${latestPayment.method.toUpperCase()}` : ''}${latestPayment.captured_at ? ` · ${formatDateTimeIST(latestPayment.captured_at)}` : ''}`
                      : reg.payment_status === 'pending'
                        ? 'Awaiting Razorpay payment'
                        : reg.cancellation_reason === 'payment_expired'
                          ? 'Never paid · checkout hold expired'
                          : reg.cancellation_reason === 'payment_failed'
                            ? 'Never paid · payment failed'
                            : reg.payment_status === 'cancelled'
                              ? 'Never paid'
                              : 'Razorpay'
                    : reg.payment_method
                      ? `${reg.payment_method.toUpperCase()}${reg.paid_at ? ` · ${reg.paid_at}` : ''}`
                      : reg.payment_status === 'pending'
                        ? 'Awaiting payment'
                        : 'Recorded manually'}
            </span>
          </div>

          {latestPayment?.acquirer_rrn && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C]">Bank reference</span>
              <span className="font-semibold sg">ending {latestPayment.acquirer_rrn.slice(-4)}</span>
            </div>
          )}
        </div>

        {!isGuest && (
          <RazorpayDetailsCard
            entityType="registration"
            entityId={reg.id}
            status={reg.payment_status}
            baseAmountInr={reg.total_amount}
            customerName={reg.name}
            customerEmail={reg.email}
            itemLabel={event?.name || 'Event'}
            paymentProvider={reg.payment_provider}
            paymentExpiresAt={reg.payment_expires_at}
            orders={paymentOrders}
            payments={razorpayPayments}
            refunds={razorpayRefunds}
            isGuest={false}
            onChanged={load}
          />
        )}
      </section>

      {/* Answers */}
      {answeredQuestions.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="sg text-[22px] font-bold">Answers</h2>
          <div className="fr-card overflow-hidden">
            {answeredQuestions.map((q) => {
              const raw = answers[q.id];
              const display = typeof raw === 'boolean' ? (raw ? 'Yes' : 'No') : String(raw);
              return (
                <div key={q.id} className="fr-row flex-col items-start gap-0.5">
                  <span className="text-[14px] text-[#5E574C]">{q.label}</span>
                  <span className="text-[17px] font-semibold">{display}</span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* History */}
      <section className="space-y-2.5">
        <h2 className="sg text-[22px] font-bold">History</h2>
        <div className="fr-card p-4 space-y-2 text-[15px]">
          <div>
            {reg.source === 'admin'
              ? 'Booked by an admin'
              : reg.source === 'community_host'
                ? 'Added as community host'
                : 'Booked on the website'}{' '}
            · <span className="text-[#5E574C]">{formatDateTimeIST(reg.created_at)}</span>
          </div>
          {reg.email && (
            <div className="flex items-center gap-2 text-[#3B362F]">
              <EmailStatusIcon
                status={reg.email_status ?? null}
                email={reg.email}
                sentAt={reg.email_sent_at}
                error={reg.email_error}
                createdAt={reg.created_at}
              />
              <span>
                {emailInfo.state === 'sent'
                  ? `Confirmation email sent${reg.email_sent_at ? ` · ${formatDateTimeIST(reg.email_sent_at)}` : ''}`
                  : emailInfo.state === 'failed'
                    ? `Email failed: ${reg.email_error || 'delivery error'}`
                    : emailInfo.state === 'sending'
                      ? 'Sending confirmation email…'
                      : `Email: ${reg.email}`}
              </span>
            </div>
          )}
          {seatCancellations.length > 0 && (
            <div className="border-t border-[#F0E8DC] pt-2.5 space-y-2">
              <div className="fr-lbl">Seat cancellations</div>
              {seatCancellations.map((c) => {
                const outcomeParts: string[] = [];
                if (c.cash_refund_paise > 0) {
                  outcomeParts.push(
                    c.refund_mode === 'razorpay_refund'
                      ? `${formatPaise(c.cash_refund_paise)} Razorpay refund`
                      : `${formatPaise(c.cash_refund_paise)} ${c.refund_method ? c.refund_method.toUpperCase() : 'manual'} refund`,
                  );
                }
                if (c.credit_amount_inr > 0) {
                  outcomeParts.push(`${formatInr(c.credit_amount_inr)} store credit`);
                }
                if (outcomeParts.length === 0) outcomeParts.push('No refund');
                if (c.plus_ones_restored > 0) {
                  outcomeParts.push(`${c.plus_ones_restored} tag-along${c.plus_ones_restored === 1 ? '' : 's'} returned`);
                }
                if (c.promo_uses_restored > 0) {
                  outcomeParts.push(`${c.promo_uses_restored} promo${c.promo_uses_restored === 1 ? '' : 's'} returned`);
                }
                if (Array.isArray(c.replay_passes_released) && c.replay_passes_released.length > 0) {
                  outcomeParts.push(`${c.replay_passes_released.length} REPLAY pass${c.replay_passes_released.length === 1 ? '' : 'es'} released`);
                }
                return (
                  <div key={c.id} className="rounded-xl border border-[#E8DECF] bg-[#FBF7F1] px-3 py-2 text-[14px] space-y-0.5">
                    <div className="font-semibold text-[#1A1A1A]">
                      {c.seats_cancelled} of {c.seats_before} seats cancelled ({c.seats_after} left) ·{' '}
                      <span className="font-normal text-[#5E574C]">{formatDateTimeIST(c.created_at)}</span>
                    </div>
                    <div className="text-[13px] text-[#3B362F]">{outcomeParts.join(' · ')}</div>
                    {c.reason && <div className="text-[13px] text-[#5E574C]">Reason: {c.reason}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Actions */}
      <div className="space-y-2.5 pt-1">
        <Button type="button" variant="outline" className="w-full" onClick={() => setEditOpen(true)}>
          <Edit3 className="h-4 w-4" />
          Change seats, payment or answers
        </Button>

        {canPartialCancel && (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => {
              setCancelScope('partial');
              setCancelOpen(true);
            }}
          >
            Cancel some seats
          </Button>
        )}

        {reg.payment_status !== 'cancelled' && (
          <Button
            type="button"
            variant="destructive"
            className="w-full"
            onClick={() => {
              setCancelScope('all');
              setCancelOpen(true);
            }}
          >
            {canPartialCancel ? `Cancel entire booking (all ${reg.seats} seats)` : 'Cancel booking'}
          </Button>
        )}

        {reg.payment_status === 'confirmed' && remainingCreditInr > 0 && (
          <p className="text-[14px] text-[#5E574C]">
            Cancelling all {reg.seats} {reg.seats === 1 ? 'seat' : 'seats'} gives {reg.name.split(/\s+/)[0]} {formatInr(remainingCreditInr)} store credit by default.
            {!isGuest ? ' You can choose a cash/Razorpay refund instead.' : ' Refunds go through BGC.'}
          </p>
        )}
      </div>

      {editOpen && (
        <RegistrationDrawer
          embedded
          onCloseEmbedded={() => {
            setEditOpen(false);
            load();
          }}
        />
      )}

      <CancelBookingDialog
        open={cancelOpen}
        entityType="registration"
        entityId={reg.id}
        customerName={reg.name}
        customerEmail={reg.email}
        itemLabel={`${event?.name || 'Event'} · ${reg.seats} ${reg.seats === 1 ? 'seat' : 'seats'}`}
        isPaid={reg.payment_status === 'confirmed'}
        seats={reg.seats}
        initialScope={cancelScope}
        baseAmountInr={reg.total_amount}
        creditsAppliedInr={reg.credits_applied}
        convenienceFeePaise={convenienceFeePaise}
        paymentProvider={reg.payment_provider}
        razorpayPaymentId={latestPayment?.razorpay_payment_id ?? reg.razorpay_payment_id}
        capturedAmountPaise={latestPayment?.amount_paise ?? null}
        alreadyRefundedPaise={latestPayment?.amount_refunded_paise ?? reg.refunded_amount_paise ?? 0}
        refundSummary={refundSummary}
        defaultRefundAccountId={reg.payment_account_id}
        defaultRefundMethod={reg.payment_method}
        allowRazorpayRefund={!isGuest}
        onClose={() => setCancelOpen(false)}
        onCancelled={load}
      />
    </div>
  );
}
