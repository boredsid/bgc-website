import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useSummary } from '@/lib/summary';
import { formatINR, formatPaise } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { DateStub, FilterPills, PageHeader, SeatTrack, StatusChip } from '@/components/fr';
import { SeatLatePayerSheet } from '@/components/fr/SeatLatePayerSheet';
import { RefundPaymentSheet, type RefundSheetTarget } from '@/components/fr/RefundPaymentSheet';
import { eventPlace } from '@/lib/onlineEvent';
import type { NeedsYouLatePayment, SummaryCard } from '@/lib/types';
import { toast } from 'sonner';

type DeskFilter = 'upcoming' | 'this_month' | 'drafts';

function isInCurrentMonthIST(iso: string): boolean {
  const fmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', timeZone: 'Asia/Kolkata' });
  return fmt.format(new Date(iso)) === fmt.format(new Date());
}

export default function EventsList() {
  const { summary, loading, refresh } = useSummary();
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [deskFilter, setDeskFilter] = useState<DeskFilter>('upcoming');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [seatTarget, setSeatTarget] = useState<NeedsYouLatePayment | null>(null);
  const [refundTarget, setRefundTarget] = useState<RefundSheetTarget | null>(null);

  const upcoming = summary?.upcoming ?? [];
  const latePayments = summary?.needs_you?.late_payments ?? [];
  const waitlistGroups = summary?.needs_you?.waitlist_groups ?? [];
  const dropOffGroups = summary?.needs_you?.drop_off_groups ?? [];
  const newEnquiries = summary?.needs_you?.enquiries ?? [];

  const lateByEvent = useMemo(() => {
    const m = new Map<string, NeedsYouLatePayment[]>();
    for (const p of latePayments) {
      const evId = p.registrations?.event_id;
      if (!evId) continue;
      const arr = m.get(evId) ?? [];
      arr.push(p);
      m.set(evId, arr);
    }
    return m;
  }, [latePayments]);

  const waitlistByEvent = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of waitlistGroups) m.set(g.event_id, g.count);
    return m;
  }, [waitlistGroups]);

  const dropOffsByEvent = useMemo(() => {
    const m = new Map<string, number>();
    for (const g of dropOffGroups) m.set(g.event_id, g.count);
    return m;
  }, [dropOffGroups]);

  const q = search.trim().toLowerCase();
  const matchesSearch = (c: SummaryCard) =>
    !q ||
    c.event.name.toLowerCase().includes(q) ||
    (c.event.venue_name || '').toLowerCase().includes(q) ||
    (c.event.venue_area || '').toLowerCase().includes(q);

  const publishedUpcoming = upcoming.filter((c) => c.event.is_published && matchesSearch(c));
  const draftUpcoming = upcoming.filter((c) => !c.event.is_published && matchesSearch(c));

  const thisMonthUpcoming = upcoming.filter((c) => isInCurrentMonthIST(c.event.date));
  const deskRows = useMemo(() => {
    const base =
      deskFilter === 'this_month'
        ? thisMonthUpcoming
        : deskFilter === 'drafts'
          ? upcoming.filter((c) => !c.event.is_published)
          : upcoming;
    return base.filter(matchesSearch);
  }, [deskFilter, upcoming, thisMonthUpcoming, q]);

  const selectedCard = useMemo(() => {
    if (deskRows.length === 0) return null;
    return deskRows.find((c) => c.event.id === selectedId) ?? deskRows[0];
  }, [deskRows, selectedId]);

  const latestEventId = upcoming[0]?.event.id ?? summary?.past?.[0]?.event.id ?? null;

  async function quickPublish(c: SummaryCard) {
    setPublishingId(c.event.id);
    try {
      await fetchAdmin(`/api/admin/events/${c.event.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_published: true }),
      });
      toast.success(`${c.event.name} is now live on the website`);
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setPublishingId(null);
    }
  }

  function openRefund(p: NeedsYouLatePayment) {
    setSeatTarget(null);
    const name = p.registrations?.name || 'Guest';
    setRefundTarget({
      razorpayPaymentId: p.razorpay_payment_id,
      customerName: name,
      refundablePaise: p.amount_paise,
      methodLabel: p.method === 'upi' ? 'UPI' : p.method?.toUpperCase() || 'Razorpay',
      rrnLast4: p.acquirer_rrn ? p.acquirer_rrn.slice(-4) : null,
      contextLine: 'Razorpay sends the money back and clears this held payment.',
    });
  }

  const hasNeedsOnScreen = latePayments.some((p) => Boolean(p.registrations?.event_id));

  if (loading && !summary) {
    return (
      <div className="space-y-4">
        <div className="h-9 w-48 rounded-lg bg-[#EDE3D3] animate-pulse" />
        <div className="h-56 rounded-[14px] bg-white border border-[#E8DECF] animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* PHONE VIEW (FR-Events-phone) */}
      <div className="lg:hidden space-y-5">
        <div className="flex items-end justify-between gap-3">
          <h1 className="sg text-[30px] font-bold leading-[1.1]">Events</h1>
          <Button asChild variant={hasNeedsOnScreen ? 'outline' : 'default'}>
            <Link to="/events/new">
              <Plus className="h-4 w-4" />
              New event
            </Link>
          </Button>
        </div>

        <label className="min-h-[48px] flex items-center gap-2.5 px-3.5 rounded-[12px] border border-[#E3D8C6] bg-white text-[#5E574C]">
          <Search className="h-5 w-5 shrink-0" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find an event"
            aria-label="Find an event"
            className="flex-1 min-w-0 h-11 bg-transparent text-[16px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
          />
        </label>

        {/* Upcoming published events */}
        <section className="space-y-2.5">
          <h2 className="sg text-[22px] font-bold">Upcoming</h2>
          {publishedUpcoming.length === 0 ? (
            <div className="fr-card p-5 text-[15px] text-[#5E574C]">
              No published upcoming events{q ? ' matching that search' : ''}.
            </div>
          ) : (
            <div className="space-y-3">
              {publishedUpcoming.map((c, idx) => {
                const evLate = lateByEvent.get(c.event.id) ?? [];
                const firstLate = evLate[0] ?? null;
                return (
                  <div key={c.event.id} className="fr-card p-3.5 space-y-3 overflow-hidden">
                    <Link to={`/events/${c.event.id}`} className="flex items-center gap-3">
                      <DateStub iso={c.event.date} dark={idx === 0} />
                      <div className="flex-1 min-w-0">
                        <div className="sg text-[21px] font-bold leading-snug truncate">
                          {c.event.name}
                        </div>
                        <div className="text-[15px] text-[#5E574C] truncate">
                          {formatEventDate(c.event)}
                          {eventPlace(c.event) ? ` · ${eventPlace(c.event)}` : ''}
                        </div>
                      </div>
                      <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
                    </Link>

                    {!c.event.externally_managed ? (
                      <SeatTrack
                        booked={c.totals.confirmed}
                        paying={c.totals.pending}
                        capacity={c.event.capacity}
                        isPublished={c.event.is_published}
                        showLegend
                      />
                    ) : (
                      <div className="text-[14px] text-[#5E574C]">Bookings managed by partner</div>
                    )}

                    {firstLate && (
                      <div className="-mx-3.5 -mb-3.5 mt-1 p-3.5 bg-[#FFF4EA] border-t border-[#F4C9A3] space-y-2.5">
                        <p className="text-[15px] leading-snug text-[#1A1A1A]">
                          <strong>
                            {(firstLate.registrations?.name || 'Someone').split(/\s+/)[0]} paid{' '}
                            <span className="sg">
                              {formatINR(Math.max(0, (firstLate.amount_paise - (firstLate.convenience_fee_paise || 0)) / 100))}
                            </span>{' '}
                            after it filled.
                          </strong>{' '}
                          Razorpay is holding it.
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <Button type="button" variant="decision" onClick={() => setSeatTarget(firstLate)}>
                            Seat {(firstLate.registrations?.name || 'guest').split(/\s+/)[0]}
                          </Button>
                          <Button type="button" variant="outline" onClick={() => openRefund(firstLate)}>
                            Refund{' '}
                            {formatPaise(Math.max(0, firstLate.amount_paise - (firstLate.convenience_fee_paise || 0)) || firstLate.amount_paise)}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* To finish (Drafts) */}
        {draftUpcoming.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="sg text-[22px] font-bold">To finish</h2>
            <div className="fr-card overflow-hidden">
              {draftUpcoming.map((c) => (
                <div key={c.event.id} className="fr-row">
                  <Link to={`/events/${c.event.id}`} className="flex-1 min-w-0">
                    <div className="text-[17px] font-semibold truncate">{c.event.name}</div>
                    <div className="text-[15px] text-[#5E574C] truncate">
                      {formatEventDate(c.event)} · draft
                    </div>
                  </Link>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={publishingId === c.event.id}
                    onClick={() => quickPublish(c)}
                  >
                    {publishingId === c.event.id ? 'Publishing…' : 'Publish'}
                  </Button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* More in Events */}
        <section className="space-y-2.5">
          <h2 className="sg text-[22px] font-bold">More in Events</h2>
          <nav aria-label="More in Events" className="fr-card overflow-hidden">
            <Link to="/bookings" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">All bookings</div>
                <div className="text-[14px] text-[#5E574C]">Every booking for every event, with filters</div>
              </div>
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
            <Link to="/tournaments" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">Tournaments</div>
                <div className="text-[14px] text-[#5E574C]">Rounds, table scores and public leaderboards</div>
              </div>
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
            <Link to="/events/quizzes" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">Quizzes</div>
                <div className="text-[14px] text-[#5E574C]">Write rounds, practise, and run them live</div>
              </div>
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
            <Link to="/events/past" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">Past events</div>
                <div className="text-[14px] text-[#5E574C]">What happened, who came, photo albums</div>
              </div>
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
            <Link to="/events/corporate" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">Corporate showcase</div>
                <div className="text-[14px] text-[#5E574C]">Company events shown on the website</div>
              </div>
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
            <Link to="/events/corporate/enquiries" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">Corporate enquiries</div>
                <div className="text-[14px] text-[#5E574C]">Companies asking us to run an event</div>
              </div>
              {/* Dismissing one from Home turns this grey. The enquiry is still new. */}
              {newEnquiries.length > 0 && (
                <StatusChip tone={newEnquiries.some((e) => !e.need?.dismissed) ? 'needs' : 'neutral'}>{newEnquiries.length} new</StatusChip>
              )}
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
            <Link to="/events/calendar" className="fr-row fr-row-interactive">
              <div className="flex-1 min-w-0">
                <div className="text-[17px] font-semibold">Calendar invites</div>
                <div className="text-[14px] text-[#5E574C]">Google Calendar for online events</div>
              </div>
              <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
            </Link>
          </nav>
        </section>
      </div>

      {/* DESKTOP VIEW (FR-Upcoming-desk) */}
      <div className="hidden lg:block space-y-5">
        <PageHeader
          room="Events"
          title="Upcoming events"
          actions={
            <>
              {latestEventId && (
                <Button asChild variant="outline">
                  <Link to={`/events/new?copy=${encodeURIComponent(latestEventId)}`}>Copy last event</Link>
                </Button>
              )}
              <Button asChild variant={hasNeedsOnScreen ? 'outline' : 'default'}>
                <Link to="/events/new">
                  <Plus className="h-4 w-4" />
                  New event
                </Link>
              </Button>
            </>
          }
        />

        <div className="flex items-center justify-between gap-4 flex-wrap">
          <FilterPills<DeskFilter>
            value={deskFilter}
            onChange={setDeskFilter}
            options={[
              { value: 'upcoming', label: 'Upcoming', count: upcoming.length },
              { value: 'this_month', label: 'This month', count: thisMonthUpcoming.length },
              { value: 'drafts', label: 'Drafts', count: upcoming.filter((c) => !c.event.is_published).length },
            ]}
          />
          <label className="w-[260px] min-h-[40px] flex items-center gap-2 px-3 rounded-[10px] border border-[#E3D8C6] bg-white text-[#5E574C]">
            <Search className="h-4 w-4 shrink-0" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Find an event"
              className="flex-1 min-w-0 bg-transparent text-[15px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
            />
          </label>
        </div>

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] items-start">
          {/* Table */}
          <div className="overflow-x-auto">
            {deskRows.length === 0 ? (
              <div className="fr-card p-8 text-center text-[#5E574C]">
                No events match this filter.
              </div>
            ) : (
              <table className="fr-tbl text-[15px]">
                <thead>
                  <tr>
                    <th className="w-[42%]">Event</th>
                    <th className="w-[28%]">Seats</th>
                    <th className="w-[16%]">Paid so far</th>
                    <th className="w-[14%]">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {deskRows.map((c, idx) => {
                    const isSelected = selectedCard?.event.id === c.event.id;
                    const isFull = c.event.capacity > 0 && c.capacity_used >= c.event.capacity;
                    return (
                      <tr
                        key={c.event.id}
                        onClick={() => setSelectedId(c.event.id)}
                        onDoubleClick={() => navigate(`/events/${c.event.id}`)}
                        className={`cursor-pointer transition-colors ${isSelected ? 'bg-[#FBF7F1]' : 'hover:bg-[#FBF7F1]/60'}`}
                      >
                        <td>
                          <div className="flex items-center gap-3">
                            <DateStub iso={c.event.date} dark={idx === 0 && deskFilter === 'upcoming'} size="sm" />
                            <div className="min-w-0">
                              <Link
                                to={`/events/${c.event.id}`}
                                onClick={(e) => e.stopPropagation()}
                                className="text-[16px] font-semibold text-[#1A1A1A] hover:underline block truncate"
                              >
                                {c.event.name}
                              </Link>
                              <div className="text-[14px] text-[#5E574C] truncate">
                                {formatEventDate(c.event)}
                                {eventPlace(c.event) ? ` · ${eventPlace(c.event)}` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          {c.event.externally_managed ? (
                            <span className="text-[#5E574C]">Partner site</span>
                          ) : !c.event.is_published ? (
                            <span className="text-[#5E574C]">
                              {c.event.capacity} seats{c.event.price === 0 ? ' · free' : ''}
                            </span>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="sg font-bold">
                                {c.capacity_used} / {c.event.capacity}
                              </div>
                              <SeatTrack
                                booked={c.totals.confirmed}
                                paying={c.totals.pending}
                                capacity={c.event.capacity}
                                compact
                              />
                            </div>
                          )}
                        </td>
                        <td className="sg font-semibold">
                          {c.event.is_published && (c.paid_so_far ?? 0) > 0
                            ? formatINR(c.paid_so_far ?? 0)
                            : '–'}
                        </td>
                        <td>
                          {!c.event.is_published ? (
                            <StatusChip tone="draft">Draft</StatusChip>
                          ) : isFull ? (
                            <StatusChip tone="full">Full</StatusChip>
                          ) : (
                            <StatusChip tone="confirmed">On sale</StatusChip>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Right detail panel */}
          {selectedCard && (
            <section className="fr-card p-5 space-y-4 sticky top-4" aria-label={selectedCard.event.name}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="sg text-[22px] font-bold leading-snug">{selectedCard.event.name}</h2>
                  <p className="text-[14px] text-[#5E574C] mt-0.5">
                    {formatEventDate(selectedCard.event)}
                    {eventPlace(selectedCard.event) ? ` · ${eventPlace(selectedCard.event)}` : ''}
                  </p>
                </div>
                <Link
                  to={`/events/${selectedCard.event.id}`}
                  className="text-[14px] font-semibold text-[#1A1A1A] hover:underline shrink-0"
                >
                  Open event
                </Link>
              </div>

              {!selectedCard.event.externally_managed && (
                <SeatTrack
                  booked={selectedCard.totals.confirmed}
                  paying={selectedCard.totals.pending}
                  capacity={selectedCard.event.capacity}
                  isPublished={selectedCard.event.is_published}
                  showLegend
                />
              )}

              {(lateByEvent.get(selectedCard.event.id) ?? []).slice(0, 1).map((p) => {
                const firstName = (p.registrations?.name || 'Someone').split(/\s+/)[0];
                const ticketPaise = Math.max(0, (p.amount_paise || 0) - (p.convenience_fee_paise || 0));
                const ticketLabel = ticketPaise > 0 ? formatINR(ticketPaise / 100) : formatPaise(p.amount_paise);
                return (
                  <div key={p.id} className="rounded-[12px] bg-[#FFF4EA] border border-[#F4C9A3] p-3.5 space-y-2.5">
                    <p className="text-[14px] leading-snug">
                      <strong>
                        {p.registrations?.name || 'Someone'} paid <span className="sg">{ticketLabel}</span> after the last seat went.
                      </strong>{' '}
                      {selectedCard.event.capacity > 0 && (
                        <>Seating them makes it {selectedCard.capacity_used + (p.registrations?.seats ?? 1)} of {selectedCard.event.capacity}.</>
                      )}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button type="button" variant="decision" size="sm" onClick={() => setSeatTarget(p)}>
                        Seat {firstName}
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => openRefund(p)}>
                        Refund {ticketLabel}
                      </Button>
                    </div>
                  </div>
                );
              })}

              <nav aria-label="This event" className="-mx-5 border-t border-[#F0E8DC]">
                <Link to={`/events/${selectedCard.event.id}?tab=guests`} className="fr-row fr-row-interactive px-5">
                  <span className="flex-1 font-semibold">Guest list</span>
                  <span className="sg text-[#5E574C]">{selectedCard.totals.confirmed}</span>
                  <ChevronRight className="h-4 w-4 text-[#5E574C]" />
                </Link>
                <Link to={`/bookings/new?event_id=${selectedCard.event.id}`} className="fr-row fr-row-interactive px-5">
                  <span className="flex-1 font-semibold">Add a guest or host seat</span>
                  <ChevronRight className="h-4 w-4 text-[#5E574C]" />
                </Link>
                <Link to={`/events/${selectedCard.event.id}?tab=waitlist`} className="fr-row fr-row-interactive px-5">
                  <span className="flex-1 font-semibold">Waitlist</span>
                  <span className="sg text-[#5E574C]">{waitlistByEvent.get(selectedCard.event.id) ?? 0}</span>
                  <ChevronRight className="h-4 w-4 text-[#5E574C]" />
                </Link>
                <Link to={`/events/${selectedCard.event.id}?tab=drop-offs`} className="fr-row fr-row-interactive px-5">
                  <span className="flex-1 font-semibold">Drop-offs to follow up</span>
                  <span className="sg text-[#5E574C]">{dropOffsByEvent.get(selectedCard.event.id) ?? 0}</span>
                  <ChevronRight className="h-4 w-4 text-[#5E574C]" />
                </Link>
                <Link to={`/events/${selectedCard.event.id}?tab=tournament`} className="fr-row fr-row-interactive px-5">
                  <span className="flex-1 font-semibold">Tournament</span>
                  <ChevronRight className="h-4 w-4 text-[#5E574C]" />
                </Link>
                <Link to={`/events/${selectedCard.event.id}/edit`} className="fr-row fr-row-interactive px-5">
                  <span className="flex-1 font-semibold">Edit event</span>
                  <ChevronRight className="h-4 w-4 text-[#5E574C]" />
                </Link>
              </nav>
            </section>
          )}
        </div>
      </div>

      <SeatLatePayerSheet
        payment={seatTarget}
        onClose={() => setSeatTarget(null)}
        onSwitchToRefund={openRefund}
        onResolved={refresh}
      />

      <RefundPaymentSheet
        target={refundTarget}
        onClose={() => setRefundTarget(null)}
        onRefunded={refresh}
      />
    </div>
  );
}
