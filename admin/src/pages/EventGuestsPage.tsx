import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Bell, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { useSummary } from '@/lib/summary';
import { formatINR, formatPaise } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { copyWhatsAppBroadcast } from '@/lib/whatsapp';
import { FilterPills, PageHeader, SeatTrack, StatusChip } from '@/components/fr';
import { SeatLatePayerSheet } from '@/components/fr/SeatLatePayerSheet';
import { RefundPaymentSheet, type RefundSheetTarget } from '@/components/fr/RefundPaymentSheet';
import type { Event, NeedsYouLatePayment, Registration } from '@/lib/types';

type GuestFilter = 'all' | 'confirmed' | 'pending' | 'cancelled';

function guestSubline(r: Registration): string {
  if (r.is_community_host) return 'Host seat';
  const cancelledPart = r.original_seats && r.original_seats > r.seats && r.payment_status === 'confirmed'
    ? ` (${r.original_seats - r.seats} cancelled)`
    : '';
  const seatWord = `${r.seats} ${r.seats === 1 ? 'seat' : 'seats'}${cancelledPart}`;
  if (r.payment_status === 'pending') return `${seatWord} · paying now`;
  if (r.payment_status === 'cancelled') return `${seatWord} · cancelled`;
  if (r.total_amount === 0) {
    if (r.discount_applied === 'replay_pass') return `${seatWord} · free, REPLAY`;
    if (r.discount_applied === 'promo') return `${seatWord} · giveaway`;
    if (r.discount_applied) return `${seatWord} · free, Guild`;
    return `${seatWord} · free`;
  }
  return `${seatWord} · paid`;
}

export default function EventGuestsPage() {
  const { id } = useParams();
  const { summary, refresh: refreshSummary } = useSummary();
  const [event, setEvent] = useState<Event | null>(null);
  const [regs, setRegs] = useState<Registration[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<GuestFilter>('all');
  const [seatTarget, setSeatTarget] = useState<NeedsYouLatePayment | null>(null);
  const [refundTarget, setRefundTarget] = useState<RefundSheetTarget | null>(null);

  const refresh = useCallback(() => {
    if (!id) return;
    Promise.all([
      fetchAdmin<{ event: Event }>(`/api/admin/events/${id}`),
      fetchAdmin<{ registrations: Registration[] }>(`/api/admin/registrations?event_id=${encodeURIComponent(id)}`),
    ])
      .then(([eRes, rRes]) => {
        setEvent(eRes.event);
        setRegs(rRes.registrations || []);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const eventLatePayments = useMemo(
    () => (summary?.needs_you?.late_payments ?? []).filter((p) => p.registrations?.event_id === id),
    [summary, id],
  );

  const confirmedSeats = regs.filter((r) => r.payment_status === 'confirmed').reduce((s, r) => s + r.seats, 0);
  const payingSeats = regs.filter((r) => r.payment_status === 'pending').reduce((s, r) => s + r.seats, 0);
  const pendingRegs = regs.filter((r) => r.payment_status === 'pending');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return regs.filter((r) => {
      if (filter === 'all' && r.payment_status === 'cancelled') return false;
      if (filter !== 'all' && r.payment_status !== filter) return false;
      if (q && !r.name.toLowerCase().includes(q) && !r.phone.includes(q.replace(/\D/g, '') || q)) return false;
      return true;
    });
  }, [regs, filter, search]);

  function openRefund(p: NeedsYouLatePayment) {
    setSeatTarget(null);
    setRefundTarget({
      razorpayPaymentId: p.razorpay_payment_id,
      customerName: p.registrations?.name || 'Guest',
      refundablePaise: p.amount_paise,
      methodLabel: p.method === 'upi' ? 'UPI' : p.method?.toUpperCase() || 'Razorpay',
      rrnLast4: p.acquirer_rrn ? p.acquirer_rrn.slice(-4) : null,
      contextLine: 'Razorpay sends the money back and clears this held payment.',
    });
  }

  return (
    <div className="space-y-4 pb-16">
      <PageHeader
        room={event ? `Events › ${event.name}` : 'Events'}
        back={{ to: id ? `/events/${id}` : '/events', label: event?.name || 'Event' }}
        title="Guests"
        subtitle={event ? formatEventDate(event) : undefined}
        actions={
          <div className="hidden lg:flex items-center gap-2">
            {pendingRegs.length > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  copyWhatsAppBroadcast(
                    pendingRegs.map((r) => r.phone),
                    `Hi! Quick reminder to finish payment for ${event?.name || 'the event'} so your spot stays confirmed.`,
                  )
                }
              >
                <Bell className="h-4 w-4" />
                Nudge paying ({pendingRegs.length})
              </Button>
            )}
            <Button asChild>
              <Link to={`/bookings/new?event_id=${id}`}>
                <Plus className="h-4 w-4" />
                Book someone in
              </Link>
            </Button>
          </div>
        }
      />

      {event && !event.externally_managed && (
        <div className="fr-card p-4 space-y-2.5">
          <div className="flex items-baseline gap-2">
            <span className="sg text-[28px] font-bold text-[#1A1A1A] leading-none">{confirmedSeats} booked</span>
            <span className="text-[15px] text-[#5E574C]">of {event.capacity} seats</span>
          </div>
          <SeatTrack
            booked={confirmedSeats}
            paying={payingSeats}
            capacity={event.capacity}
            isPublished={event.is_published}
            showLegend
          />
        </div>
      )}

      <label className="min-h-[48px] flex items-center gap-2.5 px-3.5 rounded-[12px] border border-[#E3D8C6] bg-white text-[#5E574C]">
        <Search className="h-5 w-5 shrink-0" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find a guest by name or phone"
          aria-label="Find a guest by name or phone"
          className="flex-1 min-w-0 h-11 bg-transparent text-[16px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
        />
      </label>

      <FilterPills<GuestFilter>
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: 'Active', count: regs.filter((r) => r.payment_status !== 'cancelled').length },
          { value: 'confirmed', label: 'Confirmed', count: regs.filter((r) => r.payment_status === 'confirmed').length },
          { value: 'pending', label: 'Paying', count: pendingRegs.length },
          { value: 'cancelled', label: 'Cancelled', count: regs.filter((r) => r.payment_status === 'cancelled').length },
        ]}
      />

      {loading ? (
        <div className="h-48 fr-card animate-pulse" />
      ) : (
        <div className="fr-card overflow-hidden">
          {eventLatePayments.map((p) => {
            const name = p.registrations?.name || 'Guest';
            const first = name.split(/\s+/)[0];
            const amtPaise = Math.max(0, p.amount_paise - (p.convenience_fee_paise || 0)) || p.amount_paise;
            return (
              <div key={p.id} className="fr-row flex-col items-stretch gap-2.5 bg-[#FFF4EA]">
                <div>
                  <div className="text-[17px] font-semibold">{name}</div>
                  <div className="text-[15px] text-[#9A3F05]">
                    Paid {formatINR(amtPaise / 100)} after it filled · Razorpay is holding it
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" variant="decision" onClick={() => setSeatTarget(p)}>
                    Seat {first}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => openRefund(p)}>
                    Refund {formatPaise(amtPaise)}
                  </Button>
                </div>
              </div>
            );
          })}

          {filtered.length === 0 ? (
            <div className="p-6 text-center text-[#5E574C]">No guests in this view.</div>
          ) : (
            filtered.map((r) => (
              <Link key={r.id} to={`/bookings/${r.id}`} className="fr-row fr-row-interactive min-h-[66px]">
                <div className="flex-1 min-w-0">
                  <div className="text-[17px] font-semibold truncate">{r.name}</div>
                  <div className="text-[15px] text-[#5E574C] truncate">{guestSubline(r)}</div>
                </div>
                {r.payment_status === 'pending' ? (
                  <StatusChip tone="pending">Paying</StatusChip>
                ) : r.payment_status === 'cancelled' ? (
                  <StatusChip tone="cancelled">Cancelled</StatusChip>
                ) : r.is_community_host ? (
                  <StatusChip tone="teal">Host</StatusChip>
                ) : (
                  <StatusChip tone="confirmed">Confirmed</StatusChip>
                )}
              </Link>
            ))
          )}
        </div>
      )}

      {/* Mobile bottom action bar */}
      <div
        className="lg:hidden fixed inset-x-0 bottom-[var(--tab-bar-h)] z-30 bg-white border-t border-[#E8DECF] px-4 py-2.5 grid grid-cols-2 gap-2.5"
      >
        <Button asChild variant="outline">
          <Link to={`/bookings/new?event_id=${id}`}>
            <Plus className="h-4 w-4" />
            Walk-in
          </Link>
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pendingRegs.length === 0}
          onClick={() =>
            copyWhatsAppBroadcast(
              pendingRegs.map((r) => r.phone),
              `Hi! Quick reminder to finish payment for ${event?.name || 'the event'} so your spot stays confirmed.`,
            )
          }
        >
          <Bell className="h-4 w-4" />
          Nudge paying ({pendingRegs.length})
        </Button>
      </div>

      <SeatLatePayerSheet
        payment={seatTarget}
        onClose={() => setSeatTarget(null)}
        onSwitchToRefund={openRefund}
        onResolved={() => { refresh(); refreshSummary(); }}
      />

      <RefundPaymentSheet
        target={refundTarget}
        onClose={() => setRefundTarget(null)}
        onRefunded={() => { refresh(); refreshSummary(); }}
      />
    </div>
  );
}
