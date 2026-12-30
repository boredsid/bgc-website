import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChevronRight, Copy, ExternalLink, MessageCircle, MessageCircleQuestion, Phone, Plus, Search, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { useSummary } from '@/lib/summary';
import { formatINR, formatPaise } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { copyWhatsAppBroadcast, formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import {
  dropOffWhatsappMessage,
  leadDetailParts,
  leadStepMeta,
  sortLeadsByStageThenRecency,
} from '@/lib/leadSteps';
import { DateStub, FilterPills, LeadDetailSheet, PageHeader, SeatTrack, StatusChip, type MatchedLeadUser } from '@/components/fr';
import { NeedsYouSection } from '@/components/fr/NeedsYouSection';
import { OnlineInviteCard } from '@/components/OnlineInviteCard';
import { RelativeDate } from '@/components/RelativeDate';
import { eventPlace } from '@/lib/onlineEvent';
import { quizStatus, whatsLeft, type QuizListItem } from '@/lib/quizzes';
import type {
  Event,
  FinanceTransaction,
  Registration,
  TournamentListItem,
} from '@/lib/types';
import { toast } from 'sonner';

type EventTab = 'overview' | 'guests' | 'waitlist' | 'drop-offs' | 'money' | 'tournament' | 'partners';

interface EventWithGuests extends Event {
  guest_admins?: string[];
}

interface LeadRow {
  id: string;
  event_id: string;
  phone: string;
  name: string | null;
  email?: string | null;
  seats: number | null;
  last_step: string | null;
  checkout_amount_inr?: number | null;
  payment_error?: string | null;
  source?: Record<string, unknown> | null;
  waitlist_at: string | null;
  created_at: string;
  updated_at?: string | null;
  matched_user?: MatchedLeadUser | null;
}

function paidSummary(r: Registration): string {
  if (r.payment_status === 'cancelled') {
    return r.refund_status === 'credit' ? `${formatINR(r.total_amount)} to credit` : 'Cancelled';
  }
  if (r.payment_status === 'pending') return 'Paying now';
  if (r.is_community_host) return 'Host seat';
  if (r.total_amount === 0) {
    if (r.discount_applied === 'replay_pass') return 'Free · REPLAY pass';
    if (r.discount_applied === 'promo') return 'Free · giveaway';
    if (r.discount_applied) return 'Free · Guild';
    return 'Free';
  }
  const via = r.payment_provider === 'razorpay' ? 'Razorpay' : r.payment_method ? r.payment_method.toUpperCase() : 'Paid';
  return `${formatINR(r.total_amount)} · ${via}`;
}

function partnerExpiryLabel(endsAt: string): string {
  const d = new Date(Date.parse(endsAt) + 2 * 86400_000);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

export default function EventDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { summary, refresh: refreshSummary } = useSummary();

  const rawTab = (searchParams.get('tab') || 'overview') as EventTab;
  const tab: EventTab = ['overview', 'guests', 'waitlist', 'drop-offs', 'money', 'tournament', 'partners'].includes(rawTab)
    ? rawTab
    : 'overview';

  const [event, setEvent] = useState<EventWithGuests | null>(null);
  const [regs, setRegs] = useState<Registration[]>([]);
  const [dropOffRows, setDropOffRows] = useState<LeadRow[]>([]);
  const [waitlistRows, setWaitlistRows] = useState<LeadRow[]>([]);
  const [tournaments, setTournaments] = useState<TournamentListItem[]>([]);
  const [quiz, setQuiz] = useState<QuizListItem | null>(null);
  const [txns, setTxns] = useState<FinanceTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [guestSearch, setGuestSearch] = useState('');
  const [guestFilter, setGuestFilter] = useState<'active' | 'confirmed' | 'pending' | 'cancelled'>('active');
  const [leadDetail, setLeadDetail] = useState<{
    lead: LeadRow;
    kind: 'waitlist' | 'drop-off';
    queuePosition?: number;
  } | null>(null);

  const refresh = useCallback(() => {
    if (!id) return;
    const since90d = new Date(Date.now() - 90 * 86400_000).toISOString();
    Promise.all([
      fetchAdmin<{ event: EventWithGuests }>(`/api/admin/events/${id}`),
      fetchAdmin<{ registrations: Registration[] }>(`/api/admin/registrations?event_id=${encodeURIComponent(id)}`),
      fetchAdmin<{ leads: LeadRow[] }>(`/api/admin/leads?waitlist=exclude&event_id=${encodeURIComponent(id)}&since=${encodeURIComponent(since90d)}`).catch(() => ({ leads: [] })),
      fetchAdmin<{ leads: LeadRow[] }>(`/api/admin/leads?waitlist=only&event_id=${encodeURIComponent(id)}`).catch(() => ({ leads: [] })),
      fetchAdmin<{ tournaments: TournamentListItem[] }>(`/api/admin/tournaments?event_id=${encodeURIComponent(id)}`).catch(() => ({ tournaments: [] })),
      fetchAdmin<{ transactions: FinanceTransaction[] }>(`/api/admin/finance/transactions?event_id=${encodeURIComponent(id)}&limit=50`).catch(() => ({ transactions: [] })),
      fetchAdmin<{ quizzes: QuizListItem[] }>(`/api/admin/quizzes?event_id=${encodeURIComponent(id)}`).catch(() => ({ quizzes: [] })),
    ])
      .then(([evRes, regRes, dropOffRes, waitlistRes, tourRes, txnRes, quizRes]) => {
        setEvent(evRes.event);
        setRegs(regRes.registrations || []);
        setDropOffRows(dropOffRes.leads || []);
        setWaitlistRows(waitlistRes.leads || []);
        setTournaments(tourRes.tournaments || []);
        setTxns(txnRes.transactions || []);
        setQuiz(quizRes.quizzes?.[0] ?? null);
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

  const confirmedRegs = regs.filter((r) => r.payment_status === 'confirmed');
  const pendingRegs = regs.filter((r) => r.payment_status === 'pending');
  const cancelledRegs = regs.filter((r) => r.payment_status === 'cancelled');
  const activeRegs = regs.filter((r) => r.payment_status !== 'cancelled');

  const bookedSeats = confirmedRegs.reduce((s, r) => s + r.seats, 0);
  const payingSeats = pendingRegs.reduce((s, r) => s + r.seats, 0);
  const usedSeats = bookedSeats + payingSeats;
  const isFull = event ? event.capacity > 0 && usedSeats >= event.capacity : false;

  const paidSoFar = confirmedRegs.reduce((s, r) => s + Number(r.total_amount || 0), 0);
  const paidSeats = confirmedRegs.filter((r) => r.total_amount > 0).reduce((s, r) => s + r.seats, 0);
  const freeSeats = confirmedRegs.filter((r) => r.total_amount === 0).reduce((s, r) => s + r.seats, 0);
  const hostSeats = confirmedRegs.filter((r) => r.is_community_host).reduce((s, r) => s + r.seats, 0);
  const replaySeats = confirmedRegs.filter((r) => r.discount_applied === 'replay_pass' && r.total_amount === 0).reduce((s, r) => s + r.seats, 0);
  const guildFreeSeats = Math.max(0, freeSeats - hostSeats - replaySeats);
  const heldPaise = eventLatePayments.reduce((s, p) => s + Math.max(0, p.amount_paise - (p.convenience_fee_paise || 0)), 0);

  const isPastEvent = event ? Date.parse(event.ends_at || event.date) < Date.now() : false;
  const dropOffs = useMemo(
    () => sortLeadsByStageThenRecency(dropOffRows.filter((l) => !l.waitlist_at)),
    [dropOffRows],
  );
  const waitlist = useMemo(
    () => (
      isPastEvent
        ? []
        : [...waitlistRows]
          .filter((l) => Boolean(l.waitlist_at))
          .sort((a, b) => Date.parse(a.waitlist_at || a.created_at) - Date.parse(b.waitlist_at || b.created_at))
    ),
    [waitlistRows, isPastEvent],
  );
  const openSpots = event && event.capacity > 0 ? Math.max(0, event.capacity - usedSeats) : 0;

  const filteredGuests = useMemo(() => {
    const q = guestSearch.trim().toLowerCase();
    return regs.filter((r) => {
      if (guestFilter === 'active' && r.payment_status === 'cancelled') return false;
      if (guestFilter !== 'active' && r.payment_status !== guestFilter) return false;
      if (q && !r.name.toLowerCase().includes(q) && !r.phone.includes(q.replace(/\D/g, '') || q)) return false;
      return true;
    });
  }, [regs, guestFilter, guestSearch]);

  const eventExpenses = txns.filter((t) => t.transaction_type === 'expense' && !t.voided_at).reduce((s, t) => s + Number(t.amount || 0), 0);

  function setTab(next: EventTab) {
    const sp = new URLSearchParams(searchParams);
    if (next === 'overview') sp.delete('tab');
    else sp.set('tab', next);
    setSearchParams(sp, { replace: true });
  }

  function bookLeadIn(l: LeadRow) {
    if (!event) return;
    const qs = new URLSearchParams({ event_id: event.id, phone: l.phone });
    if (l.name) qs.set('name', l.name);
    if (l.email) qs.set('email', l.email);
    if (l.seats && l.seats > 1) qs.set('seats', String(l.seats));
    navigate(`/bookings/new?${qs.toString()}`);
  }

  async function removeLead(l: LeadRow, kind: 'waitlist' | 'drop-off') {
    try {
      await fetchAdmin(`/api/admin/leads/${l.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ junk: true }),
      });
      if (kind === 'waitlist') setWaitlistRows((cur) => cur.filter((x) => x.id !== l.id));
      else setDropOffRows((cur) => cur.filter((x) => x.id !== l.id));
      refreshSummary();
      toast.success(kind === 'waitlist' ? 'Removed from waitlist' : 'Drop-off dismissed');
    } catch (e) {
      showApiError(e);
    }
  }

  async function copyBookingLink() {
    const url = event?.externally_managed && event.external_registration_url
      ? event.external_registration_url
      : `https://boardgamecompany.in/calendar`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Booking link copied');
    } catch {
      toast.error('Could not copy link');
    }
  }

  if (loading && !event) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 rounded-lg bg-[#EDE3D3] animate-pulse" />
        <div className="h-40 fr-card animate-pulse" />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="fr-card p-6 space-y-3">
        <p className="text-[16px] font-semibold">Event not found</p>
        <Button asChild variant="outline">
          <Link to="/events">Back to Events</Link>
        </Button>
      </div>
    );
  }

  const primaryTournament = tournaments[0] ?? null;
  const quizLink = !quiz ? `/events/quizzes/new?event=${event.id}` : quiz.live_code ? `/events/quizzes/${quiz.id}/live?room=${quiz.live_code}` : `/events/quizzes/${quiz.id}`;
  const quizLine = quiz ? `${quiz.theme ?? quiz.name} · ${whatsLeft(quiz) ?? quizStatus(quiz).label}` : 'Write a quiz for this event';
  const partners = event.guest_admins ?? [];

  return (
    <div className="space-y-5">
      {/* PHONE LAYOUT (FR-Event-phone) */}
      <div className="lg:hidden space-y-5">
        <PageHeader
          back={{ to: '/events', label: 'Events' }}
          title={event.name}
          subtitle={
            <>
              {formatEventDate(event)}
              {eventPlace(event) ? ` · ${eventPlace(event)}` : ''}
              {!event.externally_managed ? ` · ${event.price > 0 ? formatINR(event.price) : 'Free'}` : ''}
            </>
          }
        />

        <div className="flex items-center gap-2 flex-wrap -mt-2">
          <StatusChip tone={event.is_published ? 'confirmed' : 'draft'}>
            {event.is_published ? 'On the website' : 'Draft'}
          </StatusChip>
          {primaryTournament && <StatusChip tone="teal">Tournament</StatusChip>}
          {event.guild_path_exclusive && <StatusChip tone="neutral">Guild only</StatusChip>}
          {event.is_online && <StatusChip tone="teal">Online</StatusChip>}
        </div>

        {/* Seat track + Paid so far */}
        <div className="fr-card p-4 space-y-3">
          {!event.externally_managed ? (
            <SeatTrack
              booked={bookedSeats}
              paying={payingSeats}
              capacity={event.capacity}
              isPublished={event.is_published}
              showLegend
            />
          ) : (
            <p className="text-[15px] text-[#5E574C]">Registrations are taken on the partner’s website.</p>
          )}
          <div className="pt-2.5 border-t border-[#F0E8DC] flex items-baseline justify-between">
            <span className="text-[15px] text-[#5E574C]">Paid so far</span>
            <span className="sg text-[20px] font-bold">{formatINR(paidSoFar)}</span>
          </div>
        </div>

        {event.is_online && !event.externally_managed && <OnlineInviteCard eventId={event.id} isPast={isPastEvent} />}

        {/* Needs you on this event */}
        {eventLatePayments.length > 0 && (
          <NeedsYouSection
            latePayments={eventLatePayments}
            dismissible={false}
            showRoomPrefix={false}
            onResolved={() => { refresh(); refreshSummary(); }}
          />
        )}

        {/* Section links matching FR-Event-phone */}
        <nav aria-label="This event" className="fr-card overflow-hidden">
          <Link to={`/events/${event.id}/guests`} className="fr-row fr-row-interactive">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Guest list</div>
              <div className="text-[14px] text-[#5E574C] truncate">
                {bookedSeats} booked
                {pendingRegs.length > 0 ? ` · ${pendingRegs[0].name.split(/\s+/)[0]} is paying now` : ''}
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>

          <Link to={`/bookings/new?event_id=${event.id}`} className="fr-row fr-row-interactive">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Add a guest or host seat</div>
              <div className="text-[14px] text-[#5E574C]">
                {isFull ? 'Full · you can still override capacity' : `${Math.max(0, event.capacity - usedSeats)} seats left`}
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>

          <Link to={`/people/waitlist?event_id=${event.id}`} className="fr-row fr-row-interactive">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Waitlist · {waitlist.length}</div>
              <div className="text-[14px] text-[#5E574C] truncate">
                {waitlist.length > 0 && openSpots > 0
                  ? `${openSpots} ${openSpots === 1 ? 'spot' : 'spots'} open · ${waitlist[0].name || formatPhoneDisplay(waitlist[0].phone)} is #1`
                  : waitlist.length > 0
                    ? `${waitlist.slice(0, 2).map((l) => l.name || formatPhoneDisplay(l.phone)).join(', ')}${waitlist.length > 2 ? ` and ${waitlist.length - 2} more` : ''}`
                    : 'No one on the waitlist'}
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>

          <Link to={`/people/drop-offs?event_id=${event.id}`} className="fr-row fr-row-interactive">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Drop-offs · {dropOffs.length}</div>
              <div className="text-[14px] text-[#5E574C] truncate">
                {dropOffs.length > 0
                  ? `${dropOffs.slice(0, 2).map((l) => l.name || formatPhoneDisplay(l.phone)).join(', ')}${dropOffs.length > 2 ? ` and ${dropOffs.length - 2} more` : ''}`
                  : 'No open drop-offs'}
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>

          <Link
            to={primaryTournament ? `/tournaments/${primaryTournament.id}` : `/tournaments/new?event=${event.id}`}
            className="fr-row fr-row-interactive"
          >
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Tournament</div>
              <div className="text-[14px] text-[#5E574C] truncate">
                {primaryTournament
                  ? `${primaryTournament.name} · ${primaryTournament.game_count} games · ${primaryTournament.active_player_count} players`
                  : 'Create a tournament for this event'}
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>

          <Link to={quizLink} className="fr-row fr-row-interactive">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Quiz</div>
              <div className="text-[14px] text-[#5E574C] truncate">{quizLine}</div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>

          <button type="button" onClick={copyBookingLink} className="fr-row fr-row-interactive w-full text-left cursor-pointer">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Share booking link</div>
              <div className="text-[14px] text-[#5E574C] truncate">boardgamecompany.in/calendar</div>
            </div>
            <Copy className="h-4 w-4 text-[#5E574C] shrink-0" />
          </button>

          <Link to={`/events/${event.id}/edit`} className="fr-row fr-row-interactive">
            <div className="flex-1 min-w-0">
              <div className="text-[17px] font-semibold">Edit event</div>
              <div className="text-[14px] text-[#5E574C]">Details, price, questions, partners</div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#5E574C] shrink-0" />
          </Link>
        </nav>

        {/* Partner access card */}
        <div className="fr-card p-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-semibold text-[16px]">Partner access</div>
            <div className="text-[14px] text-[#5E574C] truncate">
              {event.is_collaboration && partners.length > 0
                ? `${partners.length} ${partners.length === 1 ? 'partner sees' : 'partners see'} guests until ${partnerExpiryLabel(event.ends_at)}`
                : 'Only BGC admins can see this event'}
            </div>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link to={`/events/${event.id}/edit`}>Manage</Link>
          </Button>
        </div>
      </div>

      {/* DESKTOP LAYOUT (FR-Event-desk) */}
      <div className="hidden lg:block space-y-5">
        <PageHeader
          room="Events › Upcoming"
          leading={<DateStub iso={event.date} dark size="hero" />}
          title={event.name}
          badges={
            <>
              {isFull && <StatusChip tone="full">Full</StatusChip>}
              <StatusChip tone={event.is_published ? 'confirmed' : 'draft'}>
                {event.is_published ? 'On the website' : 'Draft'}
              </StatusChip>
              {event.is_online && <StatusChip tone="teal">Online</StatusChip>}
            </>
          }
          subtitle={
            <>
              {formatEventDate(event)}
              {eventPlace(event) ? ` · ${eventPlace(event)}` : ''}
              {!event.externally_managed ? ` · ${event.price > 0 ? `${formatINR(event.price)} a seat` : 'Free'} · ${event.capacity} seats` : ' · Partner managed'}
            </>
          }
          actions={
            <>
              <Button type="button" variant="outline" onClick={copyBookingLink}>
                <Copy className="h-4 w-4" />
                Copy booking link
              </Button>
              <Button asChild variant="outline">
                <Link to={`/events/${event.id}/edit`}>Edit event</Link>
              </Button>
            </>
          }
        />

        {/* Underline tab bar */}
        <nav aria-label="Event sections" className="flex items-center gap-6 border-b border-[#E8DECF]">
          {(
            [
              { id: 'overview', label: 'Overview' },
              { id: 'guests', label: `Guests · ${bookedSeats}` },
              { id: 'waitlist', label: `Waitlist · ${waitlist.length}` },
              { id: 'drop-offs', label: `Drop-offs · ${dropOffs.length}` },
              { id: 'money', label: 'Money' },
              { id: 'tournament', label: 'Tournament' },
              { id: 'partners', label: 'Partner access' },
            ] as Array<{ id: EventTab; label: string }>
          ).map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(t.id)}
                className={`pb-3 text-[15px] font-semibold border-b-2 -mb-px transition-colors cursor-pointer ${
                  active
                    ? 'border-[#1A1A1A] text-[#1A1A1A]'
                    : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>

        {/* TAB: OVERVIEW */}
        {tab === 'overview' && (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px] items-start">
            <div className="space-y-5 min-w-0">
              {!event.externally_managed && (
                <div className="fr-card p-5 space-y-3">
                  <SeatTrack
                    booked={bookedSeats}
                    paying={payingSeats}
                    capacity={event.capacity}
                    isPublished={event.is_published}
                    showLegend
                  />
                  {isFull && (
                    <div className="text-[14px] text-[#5E574C]">
                      Full · new website visitors join the waitlist automatically.
                    </div>
                  )}
                  {!isFull && openSpots > 0 && waitlist.length > 0 && (
                    <div className="flex items-center justify-between gap-3 pt-1 text-[14px] text-[#9A3F05]">
                      <span>
                        <strong>{openSpots} {openSpots === 1 ? 'spot' : 'spots'} open</strong> · {waitlist.length} waiting on the waitlist.
                      </span>
                      <button
                        type="button"
                        onClick={() => setTab('waitlist')}
                        className="font-semibold underline hover:text-[#1A1A1A] shrink-0 cursor-pointer"
                      >
                        Open waitlist
                      </button>
                    </div>
                  )}
                </div>
              )}

              {event.is_online && !event.externally_managed && <OnlineInviteCard eventId={event.id} isPast={isPastEvent} />}

              {eventLatePayments.length > 0 && (
                <NeedsYouSection
                  latePayments={eventLatePayments}
                  dismissible={false}
                  showRoomPrefix={false}
                  onResolved={() => { refresh(); refreshSummary(); }}
                />
              )}

              {/* Latest guests */}
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="sg text-[22px] font-bold">Latest guests</h2>
                  <button
                    type="button"
                    onClick={() => setTab('guests')}
                    className="text-[15px] font-semibold text-[#1A1A1A] hover:underline cursor-pointer"
                  >
                    See all {bookedSeats}
                  </button>
                </div>

                {activeRegs.length === 0 ? (
                  <div className="fr-card p-6 text-center text-[#5E574C]">No bookings yet.</div>
                ) : (
                  <table className="fr-tbl text-[15px]">
                    <thead>
                      <tr>
                        <th className="w-[34%]">Guest</th>
                        <th className="w-[12%]">Seats</th>
                        <th className="w-[30%]">Paid</th>
                        <th className="w-[24%]">Booked</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeRegs.slice(0, 6).map((r) => (
                        <tr key={r.id} className="hover:bg-[#FBF7F1]">
                          <td className="font-semibold">
                            <Link to={`/bookings/${r.id}`} className="hover:underline">
                              {r.name}
                            </Link>
                          </td>
                          <td className="sg font-semibold">{r.seats}</td>
                          <td>
                            {r.payment_status === 'pending' ? (
                              <StatusChip tone="pending">Paying now</StatusChip>
                            ) : r.is_community_host ? (
                              <StatusChip tone="teal">Host seat</StatusChip>
                            ) : (
                              <span>{paidSummary(r)}</span>
                            )}
                          </td>
                          <td className="text-[#5E574C]">
                            <RelativeDate iso={r.created_at} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>

            {/* Right column */}
            <div className="space-y-4">
              <section className="fr-card p-5 space-y-3">
                <span className="fr-lbl">Paid so far</span>
                <div className="sg text-[32px] font-bold leading-none">{formatINR(paidSoFar)}</div>
                <div className="space-y-1.5 pt-2 border-t border-[#F0E8DC] text-[14px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[#5E574C]">{paidSeats} paid {paidSeats === 1 ? 'seat' : 'seats'}</span>
                    <span className="sg font-semibold">{formatINR(paidSoFar)}</span>
                  </div>
                  {freeSeats > 0 && (
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-[#5E574C]">
                        {freeSeats} free: {[
                          guildFreeSeats > 0 ? `${guildFreeSeats} Guild` : '',
                          hostSeats > 0 ? `${hostSeats} host` : '',
                          replaySeats > 0 ? `${replaySeats} REPLAY` : '',
                        ].filter(Boolean).join(', ') || 'complimentary'}
                      </span>
                      <span className="sg font-semibold">₹0</span>
                    </div>
                  )}
                  {heldPaise > 0 && (
                    <div className="text-[#9A3F05] font-semibold">
                      {formatPaise(heldPaise)} held, not counted
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-2 border-t border-[#F0E8DC]">
                    <span className="text-[#5E574C]">
                      {eventExpenses > 0 ? `Expenses: ${formatINR(eventExpenses)}` : 'Venue bill'}
                    </span>
                    <Link
                      to={`/money/ledger/new?event_id=${event.id}&type=expense`}
                      className="font-semibold text-[#1A1A1A] hover:underline"
                    >
                      {eventExpenses > 0 ? 'Add expense' : 'Add it'}
                    </Link>
                  </div>
                </div>
              </section>

              <section className="fr-card p-5 space-y-4">
                <div className="space-y-2">
                  <span className="fr-lbl">Tournament</span>
                  <p className="text-[15px] text-[#3B362F]">
                    {primaryTournament
                      ? `${primaryTournament.name} · ${primaryTournament.game_count} games · ${primaryTournament.active_player_count} players`
                      : 'No tournament set up for this event yet.'}
                  </p>
                  <Button asChild variant="outline" size="sm">
                    <Link to={primaryTournament ? `/tournaments/${primaryTournament.id}` : `/tournaments/new?event=${event.id}`}>
                      <Trophy className="h-4 w-4" />
                      {primaryTournament ? 'Open tournament' : 'Create tournament'}
                    </Link>
                  </Button>
                </div>

                <div className="h-px bg-[#F0E8DC]" />

                <div className="space-y-2">
                  <span className="fr-lbl">Quiz</span>
                  <p className="text-[15px] text-[#3B362F]">{quizLine}</p>
                  <Button asChild variant="outline" size="sm">
                    <Link to={quizLink}>
                      <MessageCircleQuestion className="h-4 w-4" />
                      {quiz?.live_code ? 'Open host controls' : quiz ? 'Open quiz' : 'Create quiz'}
                    </Link>
                  </Button>
                </div>

                <div className="h-px bg-[#F0E8DC]" />

                <div className="space-y-2">
                  <span className="fr-lbl">Partner access</span>
                  <p className="text-[15px] text-[#3B362F]">
                    {event.is_collaboration && partners.length > 0
                      ? `${partners.join(', ')} can view guests until ${partnerExpiryLabel(event.ends_at)}.`
                      : 'No collaboration partners attached.'}
                  </p>
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/events/${event.id}/edit`}>Manage</Link>
                  </Button>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* TAB: GUESTS */}
        {tab === 'guests' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-3 flex-wrap">
                <label className="w-[260px] min-h-[40px] flex items-center gap-2 px-3 rounded-[10px] border border-[#E3D8C6] bg-white text-[#5E574C]">
                  <Search className="h-4 w-4 shrink-0" />
                  <input
                    type="search"
                    value={guestSearch}
                    onChange={(e) => setGuestSearch(e.target.value)}
                    placeholder="Find a guest by name or phone"
                    className="flex-1 min-w-0 bg-transparent text-[15px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
                  />
                </label>
                <FilterPills
                  value={guestFilter}
                  onChange={setGuestFilter}
                  options={[
                    { value: 'active', label: 'Active', count: activeRegs.length },
                    { value: 'confirmed', label: 'Confirmed', count: confirmedRegs.length },
                    { value: 'pending', label: 'Paying', count: pendingRegs.length },
                    { value: 'cancelled', label: 'Cancelled', count: cancelledRegs.length },
                  ]}
                />
              </div>
              <div className="flex items-center gap-2">
                {pendingRegs.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      copyWhatsAppBroadcast(
                        pendingRegs.map((r) => r.phone),
                        `Hi! Just a quick reminder to complete payment for ${event.name} (${formatEventDate(event)}) so your spot stays confirmed.`,
                      )
                    }
                  >
                    Nudge paying ({pendingRegs.length})
                  </Button>
                )}
                <Button asChild>
                  <Link to={`/bookings/new?event_id=${event.id}`}>
                    <Plus className="h-4 w-4" />
                    Book someone in
                  </Link>
                </Button>
              </div>
            </div>

            <table className="fr-tbl text-[15px]">
              <thead>
                <tr>
                  <th className="w-[28%]">Guest</th>
                  <th className="w-[10%]">Seats</th>
                  <th className="w-[24%]">Paid</th>
                  <th className="w-[14%]">Status</th>
                  <th className="w-[14%]">Booked</th>
                  <th className="w-[10%]" />
                </tr>
              </thead>
              <tbody>
                {filteredGuests.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center text-[#5E574C] py-8">
                      No guests match that filter.
                    </td>
                  </tr>
                ) : (
                  filteredGuests.map((r) => (
                    <tr key={r.id} className={r.payment_status === 'pending' ? 'bg-[#FFF4EA]/60' : 'hover:bg-[#FBF7F1]'}>
                      <td>
                        <Link to={`/bookings/${r.id}`} className="font-semibold hover:underline block">
                          {r.name}
                        </Link>
                        <div className="text-[13px] text-[#5E574C]">{formatPhoneDisplay(r.phone)}</div>
                      </td>
                      <td className="sg font-semibold">{r.seats}</td>
                      <td>{paidSummary(r)}</td>
                      <td>
                        <StatusChip
                          tone={
                            r.payment_status === 'confirmed'
                              ? 'confirmed'
                              : r.payment_status === 'cancelled'
                                ? 'cancelled'
                                : 'pending'
                          }
                        >
                          {r.payment_status === 'confirmed' ? 'Confirmed' : r.payment_status === 'cancelled' ? 'Cancelled' : 'Paying'}
                        </StatusChip>
                      </td>
                      <td className="text-[#5E574C]"><RelativeDate iso={r.created_at} /></td>
                      <td className="text-right">
                        <a
                          href={whatsappDirectUrl(r.phone)}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`WhatsApp ${r.name}`}
                          className="inline-flex items-center justify-center w-9 h-9 rounded-[8px] border border-[#CDBFA9] bg-white hover:bg-[#FBF7F1]"
                        >
                          <MessageCircle className="h-4 w-4" />
                        </a>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB: WAITLIST */}
        {tab === 'waitlist' && (
          <div className="space-y-4">
            {openSpots > 0 && waitlist.length > 0 && (
              <div className="fr-card-needs p-4 flex items-center justify-between gap-3">
                <div className="text-[15px] text-[#1A1A1A]">
                  <strong>{openSpots} {openSpots === 1 ? 'spot' : 'spots'} open.</strong>{' '}
                  First in line: <strong>{waitlist[0].name || formatPhoneDisplay(waitlist[0].phone)}</strong>{' '}
                  (wants {waitlist[0].seats || 1} {(waitlist[0].seats || 1) === 1 ? 'seat' : 'seats'}).
                </div>
                <Button asChild variant="decision" size="sm">
                  <Link
                    to={`/bookings/new?${new URLSearchParams({
                      event_id: event.id,
                      phone: waitlist[0].phone,
                      ...(waitlist[0].name ? { name: waitlist[0].name } : {}),
                      ...(waitlist[0].email ? { email: waitlist[0].email } : {}),
                      ...(waitlist[0].seats && waitlist[0].seats > 1 ? { seats: String(waitlist[0].seats) } : {}),
                    }).toString()}`}
                  >
                    Book #1 in
                  </Link>
                </Button>
              </div>
            )}

            {waitlist.length === 0 ? (
              <div className="fr-card p-6 text-center text-[#5E574C]">
                No one is on the waitlist for this event.
              </div>
            ) : (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="sg text-[20px] font-bold">Waitlist · {waitlist.length}</h2>
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/people/waitlist?event_id=${event.id}`}>Manage in Waitlist</Link>
                  </Button>
                </div>
                <div className="fr-card overflow-hidden">
                  {waitlist.map((l, idx) => {
                    const seats = Math.max(1, l.seats || 1);
                    const firstName = l.name?.trim().split(/\s+/)[0];
                    const wa = whatsappDirectUrl(
                      l.phone,
                      openSpots > 0
                        ? `Hi${firstName ? ` ${firstName}` : ''}! Good news — a spot opened up for ${event.name} at Board Game Company. Would you still like ${seats === 1 ? 'a seat' : `${seats} seats`}?`
                        : `Hi${firstName ? ` ${firstName}` : ''}! Checking in on your waitlist request for ${event.name} at Board Game Company.`,
                    );
                    const bookQs = new URLSearchParams({
                      event_id: event.id,
                      phone: l.phone,
                    });
                    if (l.name) bookQs.set('name', l.name);
                    if (l.email) bookQs.set('email', l.email);
                    if (seats > 1) bookQs.set('seats', String(seats));
                    const openDetail = () => setLeadDetail({ lead: l, kind: 'waitlist', queuePosition: idx + 1 });
                    return (
                      <div
                        key={l.id}
                        onClick={openDetail}
                        className="fr-row gap-3 cursor-pointer hover:bg-[#FBF7F1]"
                      >
                        <span className="sg w-7 h-7 rounded-full bg-[#F5EFE5] text-[#5E574C] text-xs font-bold inline-flex items-center justify-center shrink-0">
                          #{idx + 1}
                        </span>
                        <div className="flex-1 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); openDetail(); }}
                            className="font-semibold text-left hover:underline cursor-pointer block truncate max-w-full"
                          >
                            {l.name || formatPhoneDisplay(l.phone)}
                          </button>
                          <div className="text-[14px] text-[#5E574C]">
                            Wants {seats} {seats === 1 ? 'seat' : 'seats'}
                            {l.name ? ` · ${formatPhoneDisplay(l.phone)}` : ''}
                            {' · '}
                            <RelativeDate iso={l.waitlist_at || l.created_at} />
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          {wa && (
                            <Button asChild variant="outline" size="icon" aria-label="WhatsApp">
                              <a href={wa} target="_blank" rel="noreferrer">
                                <MessageCircle className="h-4 w-4" />
                              </a>
                            </Button>
                          )}
                          <Button asChild variant="outline" size="icon" aria-label="Call">
                            <a href={telHref(l.phone)}>
                              <Phone className="h-4 w-4" />
                            </a>
                          </Button>
                          <Button asChild variant="outline" size="sm">
                            <Link to={`/bookings/new?${bookQs.toString()}`}>
                              Book in
                            </Link>
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}

        {/* TAB: DROP-OFFS */}
        {tab === 'drop-offs' && (
          <div className="space-y-5">
            {dropOffs.length > 0 ? (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="sg text-[20px] font-bold">Drop-offs · {dropOffs.length}</h2>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      copyWhatsAppBroadcast(
                        dropOffs.map((l) => l.phone),
                        `Hi! Saw you tried booking ${event.name} — let us know if you need help grabbing a spot!`,
                      )
                    }
                  >
                    Message all {dropOffs.length} on WhatsApp
                  </Button>
                </div>
                <div className="fr-card overflow-hidden">
                  {dropOffs.map((l) => {
                    const meta = leadStepMeta(l.last_step);
                    const detailParts = leadDetailParts(l);
                    const wa = whatsappDirectUrl(l.phone, dropOffWhatsappMessage(l, event.name));
                    const openDetail = () => setLeadDetail({ lead: l, kind: 'drop-off' });
                    return (
                      <div
                        key={l.id}
                        onClick={openDetail}
                        className="fr-row gap-3 cursor-pointer hover:bg-[#FBF7F1]"
                      >
                        <div className="flex-1 min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); openDetail(); }}
                              className="font-semibold text-left hover:underline cursor-pointer truncate max-w-full"
                            >
                              {l.name || formatPhoneDisplay(l.phone)}
                            </button>
                            <StatusChip tone={meta.tone}>{meta.label}</StatusChip>
                          </div>
                          <div className="text-[14px] text-[#5E574C]">
                            {detailParts.length > 0 ? `${detailParts.join(' · ')} · ` : ''}
                            <RelativeDate iso={l.created_at} />
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <Button asChild variant="outline" size="icon" aria-label="WhatsApp">
                            <a href={wa} target="_blank" rel="noreferrer">
                              <MessageCircle className="h-4 w-4" />
                            </a>
                          </Button>
                          <Button asChild variant="outline" size="icon" aria-label="Call">
                            <a href={telHref(l.phone)}>
                              <Phone className="h-4 w-4" />
                            </a>
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : (
              <div className="fr-card p-6 text-center text-[#5E574C]">
                No open drop-offs for this event.
              </div>
            )}
          </div>
        )}

        {/* TAB: MONEY */}
        {tab === 'money' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-[15px] text-[#5E574C]">
                Ticket income <strong className="sg text-[#1A1A1A]">{formatINR(paidSoFar)}</strong> · Expenses{' '}
                <strong className="sg text-[#1A1A1A]">{formatINR(eventExpenses)}</strong> · Left{' '}
                <strong className="sg text-[#1A1A1A]">{formatINR(paidSoFar - eventExpenses)}</strong>
              </div>
              <Button asChild variant="outline">
                <Link to={`/money/ledger/new?event_id=${event.id}&type=expense`}>Record money for this event</Link>
              </Button>
            </div>
            {txns.length === 0 ? (
              <div className="fr-card p-6 text-center text-[#5E574C]">
                No ledger entries linked to this event yet.
              </div>
            ) : (
              <table className="fr-tbl text-[15px]">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>What</th>
                    <th>Category</th>
                    <th>Account</th>
                    <th className="text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {txns.map((t) => (
                    <tr key={t.id}>
                      <td className="text-[#5E574C]">{t.occurred_on}</td>
                      <td className="font-semibold">
                        <Link to={`/money/ledger/${t.id}`} className="hover:underline">
                          {t.title}
                        </Link>
                      </td>
                      <td>{t.category?.name || (t.transaction_type === 'transfer' ? 'Transfer' : '—')}</td>
                      <td className="text-[#5E574C]">{t.to_account?.name || t.from_account?.name || '—'}</td>
                      <td className="sg font-bold text-right">
                        {t.transaction_type === 'income' ? '+' : t.transaction_type === 'expense' ? '−' : ''}
                        {formatINR(t.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB: TOURNAMENT */}
        {tab === 'tournament' && (
          <div className="space-y-4">
            {tournaments.length === 0 ? (
              <div className="fr-card p-6 flex items-center justify-between gap-4">
                <div>
                  <div className="font-semibold text-[16px]">No tournament attached yet</div>
                  <p className="text-[14px] text-[#5E574C]">Run rounds, enter table scores, and publish a live leaderboard.</p>
                </div>
                <Button asChild>
                  <Link to={`/tournaments/new?event=${event.id}`}>Create tournament</Link>
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                {tournaments.map((t) => (
                  <Link key={t.id} to={`/tournaments/${t.id}`} className="fr-card p-4 flex items-center justify-between gap-4 hover:bg-[#FBF7F1]">
                    <div>
                      <div className="sg text-[20px] font-bold">{t.name}</div>
                      <div className="text-[14px] text-[#5E574C]">
                        {t.game_count} games · {t.active_player_count} players · {t.tables_scored} of {t.tables_total} tables scored
                      </div>
                    </div>
                    <StatusChip tone={t.status === 'in_progress' ? 'pending' : t.status === 'completed' ? 'teal' : 'neutral'}>
                      {t.status.replace(/_/g, ' ')}
                    </StatusChip>
                  </Link>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: PARTNER ACCESS */}
        {tab === 'partners' && (
          <div className="fr-card p-5 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="sg text-[20px] font-bold">Collaboration partner access</h2>
                <p className="text-[14px] text-[#5E574C] mt-0.5">
                  Partners see only this event’s guest list, waitlist, and drop-offs until {partnerExpiryLabel(event.ends_at)}.
                </p>
              </div>
              <Button asChild variant="outline">
                <Link to={`/events/${event.id}/edit`}>Edit partners</Link>
              </Button>
            </div>
            {partners.length === 0 ? (
              <p className="text-[15px] text-[#5E574C]">No partner emails configured on this event.</p>
            ) : (
              <ul className="divide-y divide-[#F0E8DC] border border-[#E8DECF] rounded-[10px]">
                {partners.map((email) => (
                  <li key={email} className="px-3.5 py-2.5 flex items-center justify-between text-[15px]">
                    <span className="font-medium">{email}</span>
                    <StatusChip tone="teal">Active</StatusChip>
                  </li>
                ))}
              </ul>
            )}
            {event.google_photos_url && (
              <div className="pt-3 border-t border-[#F0E8DC] flex items-center justify-between">
                <span className="text-[14px] text-[#5E574C]">Photo album linked on /photos</span>
                <a
                  href={event.google_photos_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[14px] font-semibold hover:underline"
                >
                  Open album <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      <LeadDetailSheet
        lead={leadDetail?.lead ?? null}
        kind={leadDetail?.kind ?? 'drop-off'}
        eventName={event.name}
        eventDate={event.date}
        queuePosition={leadDetail?.queuePosition}
        spotsOpen={openSpots}
        onClose={() => setLeadDetail(null)}
        onBookIn={(item) => bookLeadIn(item as LeadRow)}
        onRemove={(item) => removeLead(item as LeadRow, item.waitlist_at ? 'waitlist' : 'drop-off')}
      />
    </div>
  );
}
