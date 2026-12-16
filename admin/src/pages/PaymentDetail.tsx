import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RefundPaymentSheet, SeatLatePayerSheet, StatusChip } from '@/components/fr';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { formatPaise } from '@/lib/currency';
import { useSummary } from '@/lib/summary';
import type { NeedsYouLatePayment, PaymentDetailResponse } from '@/lib/types';

function formatTimestamp(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

export default function PaymentDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { refresh: refreshSummary } = useSummary();

  const [detail, setDetail] = useState<PaymentDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [seatOpen, setSeatOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await fetchAdmin<PaymentDetailResponse>(`/api/admin/payments/${encodeURIComponent(id)}`);
      setDetail(r);
      setNotFound(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotFound(true);
      else showApiError(e);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  if (loading) return <div className="fr-card p-6 text-sm text-[#5E574C]">Loading payment…</div>;

  if (notFound || !detail) {
    return (
      <div className="fr-card p-8 text-center space-y-3">
        <div className="sg text-xl font-bold text-[#1A1A1A]">Payment not found</div>
        <Button variant="outline" onClick={() => navigate('/money/payments')}>
          Back to Payments
        </Button>
      </div>
    );
  }

  const p = detail.payment;
  const reg = p.registrations;
  const guild = p.guild_path_members;
  const manualLink = p.manual_payment_links;
  const buyerName =
    reg?.name
    || guild?.users?.name
    || manualLink?.customer_name
    || reg?.phone
    || guild?.users?.phone
    || 'Customer';
  const itemLabel =
    reg?.events?.name
    || (guild ? `Guild · ${guild.tier}` : null)
    || manualLink?.title
    || 'Payment';
  const ticketPaise = Math.max(0, p.amount_paise - (p.convenience_fee_paise || 0));
  const refundablePaise = Math.max(0, p.amount_paise - (p.amount_refunded_paise || 0));
  const firstName = buyerName.split(' ')[0];

  const statusChip = p.needs_attention
    ? { tone: 'pending' as const, label: 'Held' }
    : p.status === 'refunded'
      ? { tone: 'teal' as const, label: 'Refunded' }
      : p.status === 'captured'
        ? { tone: 'confirmed' as const, label: 'Paid' }
        : p.status === 'failed'
          ? { tone: 'cancelled' as const, label: 'Failed' }
          : { tone: 'draft' as const, label: p.status };

  return (
    <div className="space-y-6 pb-6 max-w-3xl">
      <div className="space-y-2">
        <Link
          to="/money/payments"
          className="inline-flex items-center gap-1 text-sm font-semibold text-[#5E574C] hover:text-[#1A1A1A]"
        >
          <ChevronLeft className="w-4 h-4" />
          Payments
        </Link>
        <h1 className="sg text-[26px] lg:text-[32px] font-bold tracking-tight text-[#1A1A1A]">
          {formatPaise(ticketPaise)} from {buyerName}
        </h1>
        <div className="flex flex-wrap gap-1.5">
          <StatusChip tone={statusChip.tone}>{statusChip.label}</StatusChip>
          {p.method && <StatusChip tone="neutral">{p.method.toUpperCase()}</StatusChip>}
          <StatusChip tone="neutral">{itemLabel}</StatusChip>
        </div>
      </div>

      {/* Inline Needs-you banner */}
      {p.needs_attention && (
        <div className="fr-card-needs p-4 space-y-3">
          <p className="text-sm text-[#1A1A1A]">
            {p.attention_reason || `The event filled while ${firstName} was paying.`}
            {detail.event_taken !== null && detail.event_capacity !== null && (
              <> Seating {firstName} makes it {detail.event_taken + (reg?.seats ?? 1)} of {detail.event_capacity}.</>
            )}
          </p>
          <div className="grid grid-cols-2 gap-2.5 max-w-md">
            <Button variant="decision" onClick={() => setSeatOpen(true)}>
              Seat {firstName}
            </Button>
            {refundablePaise > 0 && (
              <Button variant="outline" onClick={() => setRefundOpen(true)}>
                Refund {formatPaise(refundablePaise)}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* What happened vertical timeline */}
      <section className="space-y-2.5">
        <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">What happened</h2>
        <div className="fr-card p-5 space-y-4">
          {detail.order && (
            <div className="flex gap-3">
              <div className="flex flex-col items-center pt-1">
                <span className="w-3 h-3 rounded-full bg-[#9C9286]" />
                <span className="w-0.5 flex-1 bg-[#E3D8C6] mt-1" />
              </div>
              <div className="pb-2">
                <div className="font-semibold text-sm text-[#1A1A1A]">Seat held for checkout</div>
                <div className="text-xs text-[#5E574C]">{formatTimestamp(detail.order.created_at)}</div>
              </div>
            </div>
          )}

          {p.needs_attention && detail.order?.expires_at && (
            <div className="flex gap-3">
              <div className="flex flex-col items-center pt-1">
                <span className="w-3 h-3 rounded-full bg-[#9C9286]" />
                <span className="w-0.5 flex-1 bg-[#E3D8C6] mt-1" />
              </div>
              <div className="pb-2">
                <div className="font-semibold text-sm text-[#1A1A1A]">Hold ran out</div>
                <div className="text-xs text-[#5E574C]">{formatTimestamp(detail.order.expires_at)}</div>
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <div className="flex flex-col items-center pt-1">
              <span className="w-3 h-3 rounded-full bg-[#3B362F]" />
              {p.needs_attention && <span className="w-0.5 flex-1 bg-[#E3D8C6] mt-1" />}
            </div>
            <div className={p.needs_attention ? 'pb-2' : ''}>
              <div className="font-semibold text-sm text-[#1A1A1A]">
                {buyerName} paid {formatPaise(ticketPaise)}
              </div>
              <div className="text-xs text-[#5E574C]">
                {formatTimestamp(p.captured_at || p.created_at)}
                {p.method ? ` · ${p.method.toUpperCase()}` : ''}
              </div>
            </div>
          </div>

          {p.needs_attention && (
            <div className="flex gap-3">
              <div className="flex flex-col items-center pt-1">
                <span className="w-3 h-3 rounded-full bg-[#F47B20]" />
              </div>
              <div>
                <div className="font-semibold text-sm text-[#1A1A1A]">Waiting for you</div>
                <div className="text-xs text-[#5E574C]">Seat {firstName} or refund</div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Payment breakdown */}
      <section className="space-y-2.5">
        <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Payment</h2>
        <div className="fr-card p-5 space-y-2.5 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Ticket / plan</span>
            <span className="font-semibold text-[#1A1A1A]">{formatPaise(ticketPaise)}</span>
          </div>
          {(p.convenience_fee_paise || 0) > 0 && (
            <div className="flex justify-between gap-4">
              <span className="text-[#5E574C]">Convenience fee, paid by {firstName}</span>
              <span className="font-semibold text-[#1A1A1A]">{formatPaise(p.convenience_fee_paise)}</span>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Method</span>
            <span className="font-semibold text-[#1A1A1A]">
              {p.method ? p.method.toUpperCase() : 'Razorpay'}
              {p.vpa ? ` · ${p.vpa}` : p.card_last4 ? ` · •••• ${p.card_last4}` : ''}
            </span>
          </div>
          {p.acquirer_rrn && (
            <div className="flex justify-between gap-4">
              <span className="text-[#5E574C]">Bank reference</span>
              <span className="font-semibold text-[#1A1A1A]">ending {p.acquirer_rrn.slice(-4)}</span>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <span className="text-[#5E574C]">Razorpay ID</span>
            <span className="font-mono text-xs text-[#1A1A1A]">{p.razorpay_payment_id}</span>
          </div>
        </div>
      </section>

      {/* Refunds list if any */}
      {detail.refunds.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Refunds</h2>
          <div className="fr-card overflow-hidden">
            {detail.refunds.map((rf) => (
              <div key={rf.id} className="fr-row justify-between text-sm">
                <div>
                  <div className="font-semibold text-[#1A1A1A]">{formatPaise(rf.amount_paise)}</div>
                  <div className="text-xs text-[#5E574C]">
                    {(rf.speed_processed === 'instant' || rf.speed_requested === 'optimum') ? 'Instant refund' : 'Normal refund'} · {formatTimestamp(rf.created_at)}
                  </div>
                </div>
                <StatusChip tone="teal">{rf.status}</StatusChip>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Actions */}
      <div className="flex flex-wrap gap-2.5">
        {!p.needs_attention && p.status === 'captured' && refundablePaise > 0 && (
          <Button variant="outline" onClick={() => setRefundOpen(true)}>
            Refund {formatPaise(refundablePaise)}
          </Button>
        )}
        {reg && (
          <Button variant="outline" asChild>
            <Link to={`/bookings/${reg.id}`}>Open booking</Link>
          </Button>
        )}
        {guild && (
          <Button variant="outline" asChild>
            <Link to={`/people/guild/${guild.id}`}>Open membership</Link>
          </Button>
        )}
        <Button variant="outline" asChild>
          <a
            href={`https://dashboard.razorpay.com/app/payments/${p.razorpay_payment_id}`}
            target="_blank"
            rel="noreferrer"
          >
            Open in Razorpay
            <ExternalLink className="w-4 h-4 ml-1.5" />
          </a>
        </Button>
      </div>

      <SeatLatePayerSheet
        payment={
          seatOpen
            ? ({
                ...p,
                event_taken: detail.event_taken,
                event_capacity: detail.event_capacity,
              } as NeedsYouLatePayment)
            : null
        }
        onClose={() => setSeatOpen(false)}
        onResolved={() => {
          setSeatOpen(false);
          load();
          refreshSummary();
        }}
        onSwitchToRefund={() => {
          setSeatOpen(false);
          setRefundOpen(true);
        }}
      />

      <RefundPaymentSheet
        target={
          refundOpen
            ? {
                razorpayPaymentId: p.razorpay_payment_id,
                customerName: buyerName,
                methodLabel: p.method?.toUpperCase() || 'Razorpay',
                rrnLast4: p.acquirer_rrn?.slice(-4) || null,
                refundablePaise,
              }
            : null
        }
        onClose={() => setRefundOpen(false)}
        onRefunded={() => {
          setRefundOpen(false);
          load();
          refreshSummary();
        }}
      />
    </div>
  );
}
