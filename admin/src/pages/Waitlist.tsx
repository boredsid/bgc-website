import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { MessageCircle, MoreHorizontal, Phone, Trash2, X } from 'lucide-react';
import { fetchAdmin, ApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { PaymentDetailsFields, type PaymentDetailsValue } from '@/components/PaymentDetailsFields';
import { LeadDetailSheet, PageHeader, StatusChip, type MatchedLeadUser } from '@/components/fr';
import { useWhoAmI } from '@/lib/whoami';
import { useSummary } from '@/lib/summary';
import { useRevalidate } from '@/lib/revalidate';
import { copyWhatsAppBroadcast, formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import { toast } from 'sonner';
import type { FinanceAccount, FinanceCategory } from '@/lib/types';

interface WaitlistEntry {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  seats: number | null;
  event_id: string;
  source?: Record<string, unknown> | null;
  waitlist_at: string | null;
  created_at: string;
  updated_at?: string | null;
  events: { name: string; date: string; ends_at?: string | null } | null;
  matched_user?: MatchedLeadUser | null;
}

function relativeTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr`;
  const d = Math.floor(hr / 24);
  if (d === 1) return 'yesterday';
  return `${d} days ago`;
}

function shortEventDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function Waitlist() {
  const who = useWhoAmI();
  const isGuest = who?.role === 'guest';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventIdFilter = searchParams.get('event_id') || '';
  const { summary, refresh: refreshSummary } = useSummary();

  const [entries, setEntries] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailTarget, setDetailTarget] = useState<{
    entry: WaitlistEntry;
    queuePosition: number;
    spotsOpen: number;
    eventName: string;
    eventDate: string | null;
  } | null>(null);

  // Partner inline convert dialog (full admins navigate to /bookings/new)
  const [convertLead, setConvertLead] = useState<WaitlistEntry | null>(null);
  const [convName, setConvName] = useState('');
  const [convEmail, setConvEmail] = useState('');
  const [convSeats, setConvSeats] = useState('1');
  const [convPayment, setConvPayment] = useState<'pending' | 'confirmed'>('pending');
  const [convCreateLink, setConvCreateLink] = useState(true);
  const [convCreatedLink, setConvCreatedLink] = useState<{ url: string; name: string; phone: string; eventName: string; amount: number } | null>(null);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [convPaymentDetails, setConvPaymentDetails] = useState<PaymentDetailsValue>({
    payment_account_id: '',
    paid_at: new Date().toISOString().slice(0, 10),
    payment_method: 'upi',
  });
  const [convSubmitting, setConvSubmitting] = useState(false);
  const [convError, setConvError] = useState<string | null>(null);
  const [convCapacityWarning, setConvCapacityWarning] = useState<string | null>(null);

  useEffect(() => {
    if (isGuest) return;
    fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap')
      .then((data) => {
        setFinanceAccounts(data.accounts);
        const remembered = localStorage.getItem('admin.finance.lastAccountId');
        const account = data.accounts.find((item) => item.is_active && item.id === remembered)
          || data.accounts.find((item) => item.is_active && item.is_default);
        if (account) {
          setConvPaymentDetails((curr) => ({ ...curr, payment_account_id: account.id }));
        }
      })
      .catch(() => {});
  }, [isGuest]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ waitlist: 'only' });
      if (eventIdFilter) qs.set('event_id', eventIdFilter);
      const data = await fetchAdmin<{ leads: WaitlistEntry[] }>(`/api/admin/leads?${qs.toString()}`);
      setEntries(data.leads ?? []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load waitlist');
    } finally {
      setLoading(false);
    }
  }, [eventIdFilter]);

  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  const upcomingById = useMemo(
    () => new Map((summary?.upcoming ?? []).map((c) => [c.event.id, c])),
    [summary],
  );

  const nextAvailableEvent = useMemo(
    () => (summary?.upcoming ?? []).find(
      (c) => c.event.is_published && !c.event.externally_managed && c.event.capacity > 0 && c.capacity_used < c.event.capacity,
    ) ?? null,
    [summary],
  );

  const eventGroups = useMemo(() => {
    const now = Date.now();
    const map = new Map<string, {
      eventId: string;
      eventName: string;
      eventDate: string | null;
      spotsOpen: number;
      isFull: boolean;
      hasCapacityInfo: boolean;
      totalSeats: number;
      items: WaitlistEntry[];
    }>();

    for (const l of entries) {
      const endMs = l.events?.ends_at
        ? Date.parse(l.events.ends_at)
        : l.events?.date
          ? Date.parse(l.events.date)
          : NaN;
      if (!Number.isNaN(endMs) && endMs < now) continue;

      const card = upcomingById.get(l.event_id);
      const hasCapacityInfo = Boolean(card && card.event.capacity > 0);
      const spotsOpen = card && card.event.capacity > 0
        ? Math.max(0, card.event.capacity - card.capacity_used)
        : 0;
      const isFull = card ? (card.event.capacity > 0 && card.capacity_used >= card.event.capacity) : false;

      let group = map.get(l.event_id);
      if (!group) {
        group = {
          eventId: l.event_id,
          eventName: l.events?.name || card?.event.name || 'Event',
          eventDate: l.events?.date || card?.event.date || null,
          spotsOpen,
          isFull,
          hasCapacityInfo,
          totalSeats: 0,
          items: [],
        };
        map.set(l.event_id, group);
      }
      group.totalSeats += Math.max(1, l.seats || 1);
      group.items.push(l);
    }

    return [...map.values()]
      .map((g) => ({
        ...g,
        // Strictly FIFO by waitlist join timestamp.
        items: [...g.items].sort((a, b) =>
          Date.parse(a.waitlist_at || a.created_at) - Date.parse(b.waitlist_at || b.created_at),
        ),
      }))
      .sort((a, b) => {
        if ((a.spotsOpen > 0) !== (b.spotsOpen > 0)) return a.spotsOpen > 0 ? -1 : 1;
        const da = a.eventDate ? Date.parse(a.eventDate) : 0;
        const db = b.eventDate ? Date.parse(b.eventDate) : 0;
        return da - db;
      });
  }, [entries, upcomingById]);

  const openSpotGroups = useMemo(
    () => eventGroups.filter((g) => g.spotsOpen > 0),
    [eventGroups],
  );

  const filteredEventName = useMemo(() => {
    if (!eventIdFilter) return null;
    return eventGroups[0]?.eventName
      || upcomingById.get(eventIdFilter)?.event.name
      || (who?.events ?? []).find((e) => e.id === eventIdFilter)?.name
      || 'selected event';
  }, [eventIdFilter, eventGroups, upcomingById, who]);

  async function removeFromWaitlist(entry: WaitlistEntry) {
    try {
      await fetchAdmin(`/api/admin/leads/${entry.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ junk: true }),
      });
      setEntries((cur) => cur.filter((l) => l.id !== entry.id));
      refreshSummary();
      toast.success('Removed from waitlist');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Failed to remove');
    }
  }

  function openConvert(lead: WaitlistEntry) {
    if (!isGuest) {
      const qs = new URLSearchParams({
        event_id: lead.event_id,
        phone: lead.phone,
      });
      if (lead.name) qs.set('name', lead.name);
      if (lead.email) qs.set('email', lead.email);
      if (lead.seats && lead.seats > 1) qs.set('seats', String(lead.seats));
      navigate(`/bookings/new?${qs.toString()}`);
      return;
    }
    setConvertLead(lead);
    setConvName(lead.name ?? '');
    setConvEmail(lead.email ?? '');
    setConvSeats(String(lead.seats ?? 1));
    setConvPayment('pending');
    setConvCreateLink(false);
    setConvSubmitting(false);
    setConvError(null);
    setConvCapacityWarning(null);
  }

  async function submitConvert(allowOverbook = false) {
    if (!convertLead) return;
    const trimmed = convName.trim();
    if (!trimmed) { setConvError('Name is required'); return; }
    const seats = parseInt(convSeats, 10);
    if (Number.isNaN(seats) || seats < 1 || seats > 20) { setConvError('Enter a seat count between 1 and 20'); return; }
    setConvSubmitting(true);
    setConvError(null);
    try {
      const res = await fetchAdmin<{ total_amount?: number; payment_link_url?: string | null }>('/api/admin/registrations/manual', {
        method: 'POST',
        body: JSON.stringify({
          event_id: convertLead.event_id,
          name: trimmed,
          phone: convertLead.phone,
          email: convEmail.trim() || undefined,
          seats,
          payment_status: convPayment,
          custom_answers: {},
          allow_overbook: allowOverbook,
          ...(!isGuest && convPayment === 'confirmed' ? convPaymentDetails : {}),
          ...(!isGuest && convPayment === 'pending' && convCreateLink ? { create_payment_link: true } : {}),
        }),
      });
      const convertedId = convertLead.id;
      const eventName = convertLead.events?.name ?? 'the event';
      setEntries((cur) => cur.filter((l) => l.id !== convertedId));
      setConvertLead(null);
      setConvCapacityWarning(null);
      refreshSummary();
      if (res.payment_link_url) {
        toast.success('Booked with Razorpay payment link');
        setConvCreatedLink({
          url: res.payment_link_url,
          name: trimmed,
          phone: convertLead.phone,
          eventName,
          amount: res.total_amount ?? 0,
        });
      } else {
        toast.success('Booked in');
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && (e.data as { capacity_exceeded?: boolean } | null)?.capacity_exceeded) {
        setConvCapacityWarning(e.message);
      } else {
        setConvError(e instanceof ApiError ? e.message : 'Failed to book');
      }
    } finally {
      setConvSubmitting(false);
    }
  }

  function exportCsv() {
    const qs = new URLSearchParams({ waitlist: 'only' });
    if (eventIdFilter) qs.set('event_id', eventIdFilter);
    window.location.href = `${import.meta.env.VITE_API_BASE ?? ''}/api/admin/leads/export?${qs.toString()}`;
  }

  return (
    <div className="space-y-5 max-w-4xl">
      <PageHeader
        section={isGuest ? undefined : 'People'}
        backTo={isGuest ? '/' : '/people'}
        backLabel={isGuest ? 'Event' : 'People'}
        title="Waitlist"
        subtitle="First come, first served for full events"
        actions={
          !isGuest ? (
            <Button variant="outline" size="sm" onClick={exportCsv}>
              Export CSV
            </Button>
          ) : undefined
        }
      />

      {eventIdFilter && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5DACB] bg-[#FBF7F1] px-3.5 py-2.5 text-sm">
          <span className="text-[#3B362F] truncate">
            Filtered to <strong className="text-[#1A1A1A]">{filteredEventName}</strong>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.delete('event_id');
              setSearchParams(next, { replace: true });
            }}
            className="h-7 px-2 text-xs shrink-0"
          >
            <X className="w-3.5 h-3.5 mr-1" />
            Show all events
          </Button>
        </div>
      )}

      {/* Orange callout when spots have opened up on a waitlisted event */}
      {!isGuest && openSpotGroups.length > 0 && (
        <div className="space-y-3">
          {openSpotGroups.map((g) => {
            const first = g.items[0];
            if (!first) return null;
            const firstName = first.name?.trim().split(/\s+/)[0] || formatPhoneDisplay(first.phone);
            const firstSeats = Math.max(1, first.seats || 1);
            const wa = whatsappDirectUrl(
              first.phone,
              `Hi ${firstName}! Good news — a spot opened up for ${g.eventName} at Board Game Company. Would you still like ${firstSeats === 1 ? 'a seat' : `${firstSeats} seats`}?`,
            );
            return (
              <div key={g.eventId} className="fr-card-needs p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="text-sm text-[#1A1A1A] space-y-0.5">
                  <div>
                    <strong>
                      {g.spotsOpen} {g.spotsOpen === 1 ? 'spot' : 'spots'} opened up for {g.eventName}.
                    </strong>
                  </div>
                  <div className="text-[#5E574C]">
                    Next in line: <strong className="text-[#1A1A1A]">{first.name || formatPhoneDisplay(first.phone)}</strong>{' '}
                    (wants {firstSeats} {firstSeats === 1 ? 'seat' : 'seats'}).
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {wa && (
                    <Button variant="outline" size="sm" asChild>
                      <a href={wa} target="_blank" rel="noreferrer">
                        WhatsApp #{1}
                      </a>
                    </Button>
                  )}
                  <Button variant="decision" size="sm" onClick={() => openConvert(first)}>
                    Book {firstName} in
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {loading && <div className="fr-card p-6 text-sm text-[#5E574C]">Loading waitlist…</div>}
      {error && <div className="fr-card p-4 text-sm text-[#991B1B]">{error}</div>}

      {!loading && !error && eventGroups.length === 0 && (
        <div className="fr-card p-8 text-center space-y-1">
          <div className="font-semibold text-[#1A1A1A]">No one on the waitlist</div>
          <p className="text-sm text-[#5E574C]">
            {eventIdFilter
              ? 'No active waitlist requests for this event.'
              : 'When an upcoming event fills up, people who ask for a spot show up here in order.'}
          </p>
        </div>
      )}

      {!loading && !error && eventGroups.length > 0 && (
        <div className="space-y-5">
          {eventGroups.map((group) => {
            const altEvent = group.isFull && nextAvailableEvent && nextAvailableEvent.event.id !== group.eventId
              ? nextAvailableEvent.event
              : null;

            return (
              <section key={group.eventId} className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="fr-lbl">
                      {!isGuest ? (
                        <Link to={`/events/${group.eventId}?tab=waitlist`} className="hover:underline hover:text-[#1A1A1A]">
                          {group.eventName}
                        </Link>
                      ) : (
                        group.eventName
                      )}
                      {group.eventDate ? ` · ${shortEventDate(group.eventDate)}` : ''}
                      {` · ${group.items.length} waiting`}
                      {group.totalSeats !== group.items.length ? ` (${group.totalSeats} seats)` : ''}
                    </h2>
                    {group.spotsOpen > 0 ? (
                      <StatusChip tone="teal">
                        {group.spotsOpen} {group.spotsOpen === 1 ? 'spot' : 'spots'} open
                      </StatusChip>
                    ) : group.hasCapacityInfo && group.isFull ? (
                      <StatusChip tone="full">Full</StatusChip>
                    ) : null}
                  </div>
                  {group.items.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const alt = altEvent
                          ? `We also have ${altEvent.name} on ${shortEventDate(altEvent.date)} with open spots — would you like seats for that?`
                          : 'Let us know if you are still keen to join if a spot opens up!';
                        const msg = `Hi! Reaching out about your waitlist request for ${group.eventName} at Board Game Company. ${alt}`;
                        copyWhatsAppBroadcast(
                          group.items.map((l) => l.phone),
                          msg,
                          `Copied ${group.items.length} numbers + message`,
                        );
                      }}
                      className="text-xs font-semibold text-[#5E574C] hover:text-[#1A1A1A] hover:underline"
                    >
                      Copy all {group.items.length} for WhatsApp
                    </button>
                  )}
                </div>

                <div className="fr-card overflow-hidden">
                  {group.items.map((l, idx) => {
                    const position = idx + 1;
                    const seats = Math.max(1, l.seats || 1);
                    const firstName = l.name?.trim().split(/\s+/)[0];
                    const waMsg = group.spotsOpen > 0
                      ? `Hi${firstName ? ` ${firstName}` : ''}! Good news — a spot opened up for ${group.eventName} at Board Game Company. Would you still like ${seats === 1 ? 'a seat' : `${seats} seats`}?`
                      : `Hi${firstName ? ` ${firstName}` : ''}! Checking in on your waitlist request for ${group.eventName} at Board Game Company.`;
                    const wa = whatsappDirectUrl(l.phone, waMsg);
                    const isNextWithOpenSpot = position === 1 && group.spotsOpen > 0;

                    const openDetail = () => setDetailTarget({
                      entry: l,
                      queuePosition: position,
                      spotsOpen: group.spotsOpen,
                      eventName: group.eventName,
                      eventDate: group.eventDate,
                    });

                    return (
                      <div
                        key={l.id}
                        onClick={openDetail}
                        className={`fr-row justify-between gap-3 cursor-pointer ${
                          isNextWithOpenSpot ? 'bg-[#FFF4EA]/60 hover:bg-[#FFF4EA]' : 'hover:bg-[#FBF7F1]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <span
                            className={`sg w-7 h-7 rounded-full text-xs font-bold inline-flex items-center justify-center shrink-0 ${
                              isNextWithOpenSpot
                                ? 'bg-[#F47B20] text-[#1A1A1A]'
                                : 'bg-[#F5EFE5] text-[#5E574C]'
                            }`}
                            title={`Position #${position} in queue`}
                          >
                            #{position}
                          </span>
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); openDetail(); }}
                              className="font-semibold text-[16px] text-[#1A1A1A] truncate block max-w-full text-left hover:underline cursor-pointer"
                            >
                              {l.name || formatPhoneDisplay(l.phone)}
                            </button>
                            <div className="text-sm text-[#5E574C] truncate">
                              Wants {seats} {seats === 1 ? 'seat' : 'seats'}
                              {l.name ? ` · ${formatPhoneDisplay(l.phone)}` : ''}
                              {' · '}
                              {relativeTime(l.waitlist_at || l.created_at)}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          {wa && (
                            <Button variant="outline" size="icon" asChild aria-label="WhatsApp">
                              <a href={wa} target="_blank" rel="noreferrer">
                                <MessageCircle className="w-4 h-4" />
                              </a>
                            </Button>
                          )}
                          <Button variant="outline" size="icon" asChild aria-label="Call">
                            <a href={telHref(l.phone)}>
                              <Phone className="w-4 h-4" />
                            </a>
                          </Button>
                          <Button
                            variant={isNextWithOpenSpot ? 'decision' : 'outline'}
                            size="sm"
                            onClick={() => openConvert(l)}
                          >
                            Book in
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" aria-label="More options">
                                <MoreHorizontal className="w-4 h-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={openDetail}>
                                View details
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => {
                                  navigator.clipboard?.writeText(l.phone).then(() => toast.success('Phone copied'));
                                }}
                              >
                                Copy phone number
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                className="text-[#991B1B]"
                                onClick={() => removeFromWaitlist(l)}
                              >
                                <Trash2 className="w-3.5 h-3.5 mr-2" />
                                Remove from waitlist
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <p className="text-sm text-[#5E574C]">
        Ordered first come, first served. Tap a row for full details. Once someone books, they leave the waitlist by themselves.
      </p>

      <LeadDetailSheet
        lead={detailTarget?.entry ?? null}
        kind="waitlist"
        eventName={detailTarget?.eventName}
        eventDate={detailTarget?.eventDate}
        queuePosition={detailTarget?.queuePosition}
        spotsOpen={detailTarget?.spotsOpen}
        isGuest={isGuest}
        onClose={() => setDetailTarget(null)}
        onBookIn={(item) => openConvert(item as WaitlistEntry)}
        onRemove={(item) => removeFromWaitlist(item as WaitlistEntry)}
      />

      {/* Partner waitlist convert modal */}
      <Dialog open={!!convertLead} onOpenChange={(o) => { if (!o) setConvertLead(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Book from waitlist</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="text-sm text-[#5E574C]">
              {convertLead?.phone} · {convertLead?.events?.name ?? 'event'}
            </div>
            <div className="space-y-1">
              <Label htmlFor="wl-conv-name">Name</Label>
              <Input id="wl-conv-name" value={convName} onChange={(e) => setConvName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="wl-conv-email">Email</Label>
              <Input id="wl-conv-email" value={convEmail} onChange={(e) => setConvEmail(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="wl-conv-seats">Seats</Label>
              <Input
                id="wl-conv-seats"
                inputMode="numeric"
                value={convSeats}
                onChange={(e) => { setConvSeats(e.target.value); setConvCapacityWarning(null); }}
              />
            </div>
            <div className="space-y-1">
              <Label>Payment</Label>
              <Select value={convPayment} onValueChange={(v) => setConvPayment(v as 'pending' | 'confirmed')}>
                <SelectTrigger className="bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">Pending</SelectItem>
                  <SelectItem value="confirmed">Confirmed</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {!isGuest && convPayment === 'pending' && (
              <label className="flex items-start gap-2 rounded-xl border border-[#E5DACB] bg-white p-3 text-sm cursor-pointer">
                <Checkbox checked={convCreateLink} onCheckedChange={(c) => setConvCreateLink(!!c)} className="mt-0.5" />
                <div>
                  <div className="font-semibold">Send Razorpay link (24h)</div>
                  <div className="text-xs text-[#5E574C]">Share the link right away so they can pay online.</div>
                </div>
              </label>
            )}
            {!isGuest && convPayment === 'confirmed' && (
              <div className="rounded-xl border border-[#E5DACB] bg-[#F5EFE5]/60 p-3">
                <PaymentDetailsFields
                  accounts={financeAccounts}
                  value={convPaymentDetails}
                  onChange={(next) => {
                    setConvPaymentDetails(next);
                    if (next.payment_account_id) localStorage.setItem('admin.finance.lastAccountId', next.payment_account_id);
                  }}
                />
              </div>
            )}
            {convError && <div className="text-sm text-[#991B1B]">{convError}</div>}
            {convCapacityWarning && (
              <div className="text-sm rounded-xl bg-[#FEF3C7] text-[#78350F] border border-[#E7C68E] p-3">
                {convCapacityWarning} You can still book them over capacity.
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConvertLead(null)} disabled={convSubmitting}>Cancel</Button>
            <Button onClick={() => submitConvert(!!convCapacityWarning)} disabled={convSubmitting}>
              {convSubmitting ? 'Booking…' : convCapacityWarning ? 'Book anyway' : 'Book in'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!convCreatedLink} onOpenChange={(o) => { if (!o) setConvCreatedLink(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Payment link ready</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-[#5E574C]">
              Share this 24-hour link with <strong className="text-[#1A1A1A]">{convCreatedLink?.name}</strong>:
            </p>
            <div className="rounded-xl border border-[#E5DACB] bg-white p-3 font-mono text-xs break-all">
              {convCreatedLink?.url}
            </div>
            <div className="flex flex-wrap gap-2">
              {convCreatedLink && whatsappDirectUrl(convCreatedLink.phone, `Hi ${convCreatedLink.name}! A spot opened up for ${convCreatedLink.eventName}: ${convCreatedLink.url}`) && (
                <Button asChild size="sm">
                  <a
                    href={whatsappDirectUrl(convCreatedLink.phone, `Hi ${convCreatedLink.name}! A spot opened up for ${convCreatedLink.eventName}: ${convCreatedLink.url}`)!}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Send on WhatsApp
                  </a>
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!convCreatedLink?.url) return;
                  navigator.clipboard?.writeText(convCreatedLink.url).then(() => toast.success('Link copied'));
                }}
              >
                Copy link
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConvCreatedLink(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
