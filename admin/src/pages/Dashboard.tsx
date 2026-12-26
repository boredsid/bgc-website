import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Search, Sparkles, User, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useSummary } from '@/lib/summary';
import { useWhoAmI } from '@/lib/whoami';
import { useAdminShell } from '@/components/Layout';
import { DateStub, SeatTrack, StatusChip } from '@/components/fr';
import { NeedsYouSection } from '@/components/fr/NeedsYouSection';
import { ManualPaymentLinkDialog } from '@/components/ManualPaymentLinkDialog';
import { formatINR } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { eventPlace } from '@/lib/onlineEvent';
import type { FinanceCategory, LatestBookingItem, SummaryCard } from '@/lib/types';
import { fetchAdmin } from '@/lib/api';

function formatTodayHeading(): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(new Date());
}

function relativeTimeCompact(iso: string): string {
  const diff = Date.now() - Date.parse(iso);
  if (Number.isNaN(diff)) return '';
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'Yesterday';
  return `${days}d`;
}

function latestBookingSubtitle(item: LatestBookingItem): string {
  if (item.kind === 'guild') {
    return `Bought ${item.event_name} · ${formatINR(item.amount)}`;
  }
  if (item.is_community_host) return `${item.event_name} · host seat`;
  if (item.amount === 0) {
    if (item.discount_applied === 'replay_pass') return `${item.event_name} · free, REPLAY pass`;
    if (item.discount_applied === 'promo') return `${item.event_name} · giveaway`;
    if (item.discount_applied) return `${item.event_name} · free with Guild`;
    return `${item.event_name} · free`;
  }
  const via = item.payment_provider === 'razorpay' ? 'by Razorpay' : 'paid';
  return `${item.event_name} · ${formatINR(item.amount)} ${via}`;
}

export default function Dashboard() {
  const { summary, loading, refresh } = useSummary();
  const who = useWhoAmI();
  const { openSearch } = useAdminShell();
  const navigate = useNavigate();

  const [accountOpen, setAccountOpen] = useState(false);
  const [payLinkOpen, setPayLinkOpen] = useState(false);
  const [incomeCategories, setIncomeCategories] = useState<FinanceCategory[]>([]);

  async function openPaymentLinkModal() {
    if (incomeCategories.length === 0) {
      try {
        const boot = await fetchAdmin<{ categories: FinanceCategory[] }>('/api/admin/finance/bootstrap');
        setIncomeCategories((boot.categories || []).filter((c) => c.transaction_type === 'income' && c.is_active));
      } catch {
        // dialog still opens gracefully
      }
    }
    setPayLinkOpen(true);
  }

  if (loading && !summary) {
    return (
      <div className="space-y-5">
        <div className="h-9 w-40 rounded-lg bg-[#EDE3D3] animate-pulse" />
        <div className="h-36 rounded-[14px] bg-white border border-[#E8DECF] animate-pulse" />
        <div className="h-48 rounded-[14px] bg-white border border-[#E8DECF] animate-pulse" />
      </div>
    );
  }

  const upcoming: SummaryCard[] = summary?.upcoming ?? [];
  const nextEvent = upcoming[0] ?? null;
  const needs = summary?.needs_you;
  const latestBookings = summary?.latest_bookings ?? [];
  const todayLabel = formatTodayHeading();

  return (
    <div className="space-y-6">
      {/* Phone header (matches FR-Home-phone) */}
      <header className="lg:hidden space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-[38px] h-[38px] rounded-[10px] bg-[#F47B20] text-[#1A1A1A] sg font-bold text-[12px] inline-flex items-center justify-center shrink-0">
              BGC
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[#5E574C] leading-tight">{todayLabel}</div>
              <h1 className="sg text-[30px] font-bold text-[#1A1A1A] leading-[1.08]">Home</h1>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              to="/ask"
              className="min-h-[44px] px-3 rounded-full bg-[#FFF4EA] border border-[#F4C9A3] inline-flex items-center gap-1.5 text-[14px] font-bold text-[#1A1A1A] hover:bg-[#FFEAD6] shrink-0"
            >
              <Sparkles className="h-4 w-4 text-[#F47B20]" />
              <span>Ask AI</span>
            </Link>
            <button
              type="button"
              aria-label="Your account"
              onClick={() => setAccountOpen(true)}
              className="w-11 h-11 rounded-full bg-white border border-[#E8DECF] inline-flex items-center justify-center text-[#1A1A1A] hover:bg-[#FBF7F1] cursor-pointer shrink-0"
            >
              <User className="h-5 w-5" />
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={openSearch}
          className="w-full min-h-[48px] px-3.5 rounded-[12px] border border-[#E3D8C6] bg-white text-[#5E574C] flex items-center gap-2.5 text-[16px] text-left cursor-pointer"
        >
          <Search className="h-5 w-5 shrink-0" />
          <span className="truncate">Search a name, phone or event</span>
        </button>
      </header>

      {/* Desktop header (matches FR-Home-desk) */}
      <header className="hidden lg:block space-y-0.5">
        <div className="text-[15px] text-[#5E574C]">{todayLabel}</div>
        <h1 className="sg text-[32px] font-bold text-[#1A1A1A] leading-[1.1]">Home</h1>
      </header>

      {/* Main layout: stacked on phone, 2-column on desktop xl */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px] items-start">
        <div className="space-y-6 min-w-0">
          {/* Needs you */}
          <NeedsYouSection
            id="needs-you"
            latePayments={needs?.late_payments}
            disputes={needs?.disputes}
            waitlistGroups={needs?.waitlist_groups}
            dropOffGroups={needs?.drop_off_groups}
            instagramChats={needs?.instagram_chats}
            onlineEvents={needs?.online_events}
            showRoomPrefix
            onResolved={refresh}
          />

          {(!needs || needs.total === 0) && (
            <div className="fr-card-teal px-4 py-3.5 text-[15px] text-[#1F5048] font-medium">
              All clear — no late payments, disputes, waitlist requests, drop-offs, or Instagram chats waiting right now.
            </div>
          )}

          {/* Coming up */}
          <section className="space-y-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="sg text-[22px] font-bold text-[#1A1A1A]">Coming up</h2>
              <Link to="/events" className="text-[15px] font-semibold text-[#1A1A1A] hover:underline">
                All events
              </Link>
            </div>

            {upcoming.length === 0 ? (
              <div className="fr-card p-6 text-center space-y-3">
                <p className="text-[16px] text-[#5E574C]">No upcoming events scheduled yet.</p>
                <Button asChild>
                  <Link to="/events/new">New event</Link>
                </Button>
              </div>
            ) : (
              <>
                {/* Phone: Featured next event card (matches FR-Home-phone) */}
                {nextEvent && (
                  <div className="lg:hidden fr-card p-4 space-y-3">
                    <Link to={`/events/${nextEvent.event.id}`} className="flex items-center gap-3">
                      <DateStub iso={nextEvent.event.date} dark />
                      <div className="flex-1 min-w-0">
                        <div className="sg text-[22px] font-bold leading-snug truncate">
                          {nextEvent.event.name}
                        </div>
                        <div className="text-[15px] text-[#5E574C] truncate">
                          {formatEventDate(nextEvent.event)}
                          {eventPlace(nextEvent.event) ? ` · ${eventPlace(nextEvent.event)}` : ''}
                        </div>
                      </div>
                      <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
                    </Link>

                    {!nextEvent.event.externally_managed && (
                      <SeatTrack
                        booked={nextEvent.totals.confirmed}
                        paying={nextEvent.totals.pending}
                        capacity={nextEvent.event.capacity}
                        isPublished={nextEvent.event.is_published}
                        showLegend
                      />
                    )}

                    <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                      <Button asChild variant="outline">
                        <Link to={`/events/${nextEvent.event.id}/guests`}>Guest list</Link>
                      </Button>
                      <Button asChild variant="outline">
                        <Link to={`/bookings/new?event_id=${nextEvent.event.id}`}>Add a guest</Link>
                      </Button>
                    </div>
                  </div>
                )}

                {/* Desktop: Coming up table (matches FR-Home-desk) */}
                <div className="hidden lg:block overflow-x-auto">
                  <table className="fr-tbl text-[15px]">
                    <thead>
                      <tr>
                        <th className="w-[44%]">Event</th>
                        <th className="w-[26%]">Seats</th>
                        <th className="w-[16%]">Paid so far</th>
                        <th className="w-[14%]">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {upcoming.slice(0, 6).map((c, idx) => {
                        const isFull = c.event.capacity > 0 && c.capacity_used >= c.event.capacity;
                        return (
                          <tr
                            key={c.event.id}
                            onClick={() => navigate(`/events/${c.event.id}`)}
                            className="hover:bg-[#FBF7F1] cursor-pointer transition-colors"
                          >
                            <td>
                              <div className="flex items-center gap-3">
                                <DateStub iso={c.event.date} dark={idx === 0} size="sm" />
                                <div className="min-w-0">
                                  <div className="text-[16px] font-semibold text-[#1A1A1A] truncate">
                                    {c.event.name}
                                  </div>
                                  <div className="text-[14px] text-[#5E574C] truncate">
                                    {formatEventDate(c.event)}
                                    {eventPlace(c.event) ? ` · ${eventPlace(c.event)}` : ''}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td>
                              {c.event.externally_managed ? (
                                <span className="text-[#5E574C]">Partner managed</span>
                              ) : !c.event.is_published ? (
                                <span className="text-[#5E574C]">
                                  {c.event.capacity} seats{c.event.price === 0 ? ' · free' : ''}
                                </span>
                              ) : (
                                <div className="space-y-1.5">
                                  <div className="sg font-bold text-[15px]">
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
                </div>
              </>
            )}
          </section>
        </div>

        {/* Right column on desktop / lower section on phone */}
        <div className="space-y-6">
          {/* Latest bookings (desktop prominent, also useful below shortcuts) */}
          {latestBookings.length > 0 && (
            <section className="hidden lg:block space-y-2.5">
              <h2 className="sg text-[22px] font-bold text-[#1A1A1A]">Latest bookings</h2>
              <div className="fr-card overflow-hidden">
                {latestBookings.map((item) => (
                  <Link
                    key={`${item.kind}-${item.id}`}
                    to={item.kind === 'guild' ? `/people/guild/${item.id}` : `/bookings/${item.id}`}
                    className="fr-row fr-row-interactive"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-[15px] truncate">
                        {item.name}
                        {item.seats ? ` · ${item.seats} ${item.seats === 1 ? 'seat' : 'seats'}` : ''}
                      </div>
                      <div className="text-[13px] text-[#5E574C] truncate">
                        {latestBookingSubtitle(item)}
                      </div>
                    </div>
                    <span className="text-[13px] text-[#5E574C] shrink-0">
                      {relativeTimeCompact(item.created_at)}
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* Shortcuts */}
          <section className="space-y-2.5">
            <h2 className="sg text-[22px] font-bold text-[#1A1A1A]">Shortcuts</h2>
            <div className="fr-card overflow-hidden">
              <Link to="/bookings/new" className="fr-row fr-row-interactive">
                <span className="flex-1 text-[17px] lg:text-[15px] font-semibold">Book someone in</span>
                <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
              </Link>
              <button
                type="button"
                onClick={openPaymentLinkModal}
                className="fr-row fr-row-interactive w-full text-left cursor-pointer"
              >
                <span className="flex-1 text-[17px] lg:text-[15px] font-semibold">Send a payment link</span>
                <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
              </button>
              <Link to="/money/ledger/new" className="fr-row fr-row-interactive">
                <span className="flex-1 text-[17px] lg:text-[15px] font-semibold">Record money in or out</span>
                <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
              </Link>
              <Link to="/people/giveaways?new=1" className="fr-row fr-row-interactive">
                <span className="flex-1 text-[17px] lg:text-[15px] font-semibold">Give someone a free spot</span>
                <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
              </Link>
            </div>
          </section>
        </div>
      </div>

      {/* Phone Account sheet */}
      <Sheet open={accountOpen} onOpenChange={setAccountOpen}>
        <SheetContent side="bottom" className="bg-[#FFF8F0] border-t border-[#E8DECF] rounded-t-[16px]">
          <SheetHeader>
            <SheetTitle className="sg text-[22px] font-bold">Your account</SheetTitle>
          </SheetHeader>
          <div className="py-4 space-y-4">
            <div className="fr-card p-4">
              <div className="fr-lbl">Signed in as</div>
              <div className="text-[16px] font-semibold mt-0.5 break-all">{who?.email || 'Admin'}</div>
            </div>
            <Button asChild variant="outline" className="w-full">
              <a href="/cdn-cgi/access/logout">
                <LogOut className="h-4 w-4" />
                Sign out
              </a>
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <ManualPaymentLinkDialog
        open={payLinkOpen}
        onClose={() => setPayLinkOpen(false)}
        categories={incomeCategories}
        events={upcoming.map((u) => u.event)}
        corporateEvents={[]}
        onCreated={refresh}
      />
    </div>
  );
}
