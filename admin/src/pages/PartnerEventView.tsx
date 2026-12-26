import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MoreHorizontal, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DateStub, SeatTrack, StatusChip } from '@/components/fr';
import { CancelBookingDialog } from '@/components/CancelBookingDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { useWhoAmI } from '@/lib/whoami';
import { formatEventDateLabel } from '@/lib/eventDate';
import { eventPlace } from '@/lib/onlineEvent';
import type { Event, Registration } from '@/lib/types';

export default function PartnerEventView() {
  const who = useWhoAmI();
  const events = useMemo(
    () => (who?.events ?? []) as unknown as Event[],
    [who],
  );
  const [selectedEventId, setSelectedEventId] = useState<string>(() => events[0]?.id ?? '');
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Registration | null>(null);

  useEffect(() => {
    if (!selectedEventId && events[0]?.id) {
      setSelectedEventId(events[0].id);
    }
  }, [events, selectedEventId]);

  const event = useMemo(
    () => events.find((e) => e.id === selectedEventId) ?? events[0] ?? null,
    [events, selectedEventId],
  );

  const refresh = useCallback(() => {
    if (!event?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    fetchAdmin<{ registrations: Registration[] }>(
      `/api/admin/registrations?event_id=${encodeURIComponent(event.id)}`,
    )
      .then((r) => setRegistrations(r.registrations ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [event?.id]);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const activeRegs = useMemo(
    () => registrations.filter((r) => r.payment_status !== 'cancelled'),
    [registrations],
  );

  const confirmedSeats = useMemo(
    () => activeRegs.filter((r) => r.payment_status === 'confirmed').reduce((s, r) => s + r.seats, 0),
    [activeRegs],
  );
  const payingSeats = useMemo(
    () => activeRegs.filter((r) => r.payment_status === 'pending').reduce((s, r) => s + r.seats, 0),
    [activeRegs],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeRegs;
    return activeRegs.filter(
      (r) => r.name.toLowerCase().includes(q) || r.phone.includes(q),
    );
  }, [activeRegs, search]);

  if (!event) {
    return (
      <div className="fr-card p-8 text-center space-y-1">
        <div className="sg text-lg font-bold text-[#1A1A1A]">No active collaboration events</div>
        <p className="text-sm text-[#5E574C]">Contact BGC if you think this is a mistake.</p>
      </div>
    );
  }

  const capacity = event.capacity ?? 0;
  const isFull = capacity > 0 && confirmedSeats + payingSeats >= capacity;
  const visible = showAll || search.trim() ? filtered : filtered.slice(0, 12);

  return (
    <div className="space-y-5">
      {/* Multi-event switcher if partner has >1 event */}
      {events.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {events.map((ev) => (
            <button
              key={ev.id}
              type="button"
              onClick={() => setSelectedEventId(ev.id)}
              className={`px-3.5 py-2 rounded-full text-sm font-semibold border whitespace-nowrap ${
                ev.id === event.id
                  ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                  : 'bg-white text-[#1A1A1A] border-[#CDBFA9]'
              }`}
            >
              {ev.name}
            </button>
          ))}
        </div>
      )}

      {/* Event hero */}
      <div className="flex items-center gap-3.5">
        <DateStub iso={event.date} dark size="hero" />
        <div className="min-w-0 flex-1">
          <h1 className="sg text-[24px] sm:text-[28px] font-bold text-[#1A1A1A] leading-tight">
            {event.name}
          </h1>
          <p className="text-sm text-[#5E574C] mt-0.5">
            {formatEventDateLabel(event)}
            {eventPlace(event) ? ` · ${eventPlace(event)}` : ''}
          </p>
        </div>
      </div>

      {/* SeatTrack card */}
      <div className="fr-card p-4 space-y-3">
        <SeatTrack booked={confirmedSeats} paying={payingSeats} capacity={capacity} />
        <div className="flex items-center justify-between gap-2 text-sm flex-wrap">
          <div className="flex items-center gap-4 text-[#3B362F]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#3B362F]" />
              {confirmedSeats} booked
            </span>
            {payingSeats > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#9C9286]" />
                {payingSeats} paying
              </span>
            )}
          </div>
          {capacity > 0 && (
            <StatusChip tone={isFull ? 'full' : 'neutral'}>
              {isFull ? 'Full' : `${Math.max(0, capacity - confirmedSeats)} left`}
            </StatusChip>
          )}
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find a guest"
          aria-label="Find a guest"
          className="pl-9 h-11 bg-white border-[#CDBFA9]"
        />
      </div>

      {/* Guest list */}
      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading guests…</div>
      ) : visible.length === 0 ? (
        <div className="fr-card p-8 text-center text-sm text-[#5E574C]">
          {search ? 'No guests match that name or number.' : 'No bookings yet.'}
        </div>
      ) : (
        <div className="fr-card overflow-hidden">
          {visible.map((r) => (
            <div key={r.id} className="fr-row justify-between">
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">{r.name}</div>
                <div className="text-sm text-[#5E574C]">
                  {r.is_community_host
                    ? 'Host seat'
                    : `${r.seats} seat${r.seats === 1 ? '' : 's'}`}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {r.is_community_host ? (
                  <StatusChip tone="teal">Host</StatusChip>
                ) : r.payment_status === 'confirmed' ? (
                  <StatusChip tone="confirmed">Confirmed</StatusChip>
                ) : (
                  <StatusChip tone="pending">Paying</StatusChip>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Options for ${r.name}, including cancel for credit`}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem asChild>
                      <Link to={`/bookings/${r.id}`}>View / edit booking</Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-[#991B1B]"
                      onClick={() => setCancelTarget(r)}
                    >
                      Cancel for store credit
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ))}
        </div>
      )}

      {!showAll && !search.trim() && filtered.length > 12 && (
        <Button variant="outline" className="w-full" onClick={() => setShowAll(true)}>
          Show all bookings · {confirmedSeats} seats
        </Button>
      )}

      <p className="text-sm text-[#5E574C]">
        Use ⋯ on a guest to cancel for store credit. Refunds go through BGC.
      </p>

      <Button variant="outline" className="w-full" asChild>
        <Link to={`/bookings/new?event_id=${encodeURIComponent(event.id)}`}>
          {isFull ? 'Add a guest (over capacity)' : 'Add a guest'}
        </Link>
      </Button>

      {cancelTarget && (
        <CancelBookingDialog
          open
          entityType="registration"
          entityId={cancelTarget.id}
          customerName={cancelTarget.name}
          itemLabel={event.name}
          isPaid={cancelTarget.payment_status === 'confirmed'}
          baseAmountInr={cancelTarget.total_amount}
          creditsAppliedInr={cancelTarget.credits_applied || 0}
          allowRazorpayRefund={false}
          onClose={() => setCancelTarget(null)}
          onCancelled={refresh}
        />
      )}
    </div>
  );
}
