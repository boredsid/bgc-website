import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, MessageCircle, MoreHorizontal, Phone, Trash2, X } from 'lucide-react';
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
import { FilterPills, LeadDetailSheet, PageHeader, StatusChip, type MatchedLeadUser } from '@/components/fr';
import { useWhoAmI } from '@/lib/whoami';
import { useSummary } from '@/lib/summary';
import { useRevalidate } from '@/lib/revalidate';
import { copyWhatsAppBroadcast, formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import {
  dropOffWhatsappMessage,
  isCheckoutDropOff,
  leadDetailParts,
  leadStepMeta,
  sortLeadsByStageThenRecency,
  type LeadStep,
} from '@/lib/leadSteps';
import { toast } from 'sonner';
import type { FinanceAccount, FinanceCategory } from '@/lib/types';

interface Lead {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  seats: number | null;
  event_id: string;
  last_step: LeadStep;
  checkout_amount_inr?: number | null;
  payment_error?: string | null;
  source: Record<string, unknown> | null;
  converted_at: string | null;
  junk_at: string | null;
  waitlist_at: string | null;
  created_at: string;
  updated_at?: string | null;
  events: { name: string; date: string; ends_at?: string | null } | null;
  matched_user?: MatchedLeadUser | null;
}

type DropOffTab = 'week' | 'later' | 'past';
type StageFilter = 'all' | 'checkout';

/** End of the 7th calendar day from now in Bangalore time (Asia/Kolkata). */
function endOfThisWeekIstMs(): number {
  const istNow = new Date(Date.now() + 330 * 60_000);
  const target = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate() + 7));
  const ymd = target.toISOString().slice(0, 10);
  return Date.parse(`${ymd}T23:59:59+05:30`);
}

function relativeTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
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

export default function Leads() {
  const who = useWhoAmI();
  const isGuest = who?.role === 'guest';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const eventIdFilter = searchParams.get('event_id') || '';
  const { summary, refresh: refreshSummary } = useSummary();

  const [tab, setTab] = useState<DropOffTab>('week');
  const [stageFilter, setStageFilter] = useState<StageFilter>('all');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [detailTarget, setDetailTarget] = useState<{
    lead: Lead;
    eventName: string;
    eventDate: string | null;
  } | null>(null);

  // Partner quick-convert dialog (full admins navigate to /bookings/new)
  const [convertLead, setConvertLead] = useState<Lead | null>(null);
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
      const since = new Date(Date.now() - 90 * 86400_000).toISOString();
      const qs = new URLSearchParams({ waitlist: 'exclude', since });
      if (eventIdFilter) qs.set('event_id', eventIdFilter);
      const data = await fetchAdmin<{ leads: Lead[] }>(`/api/admin/leads?${qs.toString()}`);
      setLeads(data.leads ?? []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load drop-offs');
    } finally {
      setLoading(false);
    }
  }, [eventIdFilter]);

  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  const { weekDropOffs, laterDropOffs, pastDropOffs } = useMemo(() => {
    const now = Date.now();
    const weekEndMs = endOfThisWeekIstMs();
    const week: Lead[] = [];
    const later: Lead[] = [];
    const past: Lead[] = [];
    for (const l of leads) {
      if (l.waitlist_at) continue;
      const startMs = l.events?.date ? Date.parse(l.events.date) : NaN;
      const endMs = l.events?.ends_at
        ? Date.parse(l.events.ends_at)
        : startMs;
      if (Number.isNaN(endMs) || endMs < now) {
        past.push(l);
      } else if (startMs <= weekEndMs) {
        week.push(l);
      } else {
        later.push(l);
      }
    }
    return { weekDropOffs: week, laterDropOffs: later, pastDropOffs: past };
  }, [leads]);

  // If filtered to a single event that lives in Later or Past, jump straight to its tab.
  useEffect(() => {
    if (!eventIdFilter || loading) return;
    if (weekDropOffs.length > 0) setTab('week');
    else if (laterDropOffs.length > 0) setTab('later');
    else if (pastDropOffs.length > 0) setTab('past');
  }, [eventIdFilter, loading, weekDropOffs.length, laterDropOffs.length, pastDropOffs.length]);

  const filteredEventName = useMemo(() => {
    if (!eventIdFilter) return null;
    return leads[0]?.events?.name
      || (summary?.upcoming ?? []).find((c) => c.event.id === eventIdFilter)?.event.name
      || (summary?.past ?? []).find((c) => c.event.id === eventIdFilter)?.event.name
      || (who?.events ?? []).find((e) => e.id === eventIdFilter)?.name
      || 'selected event';
  }, [eventIdFilter, leads, summary, who]);

  const activeTabDropOffs = useMemo(
    () => (tab === 'past' ? pastDropOffs : tab === 'later' ? laterDropOffs : weekDropOffs),
    [tab, weekDropOffs, laterDropOffs, pastDropOffs],
  );

  const checkoutCountInTab = useMemo(
    () => activeTabDropOffs.filter((l) => isCheckoutDropOff(l.last_step)).length,
    [activeTabDropOffs],
  );

  const dropOffGroupsForTab = useMemo(() => {
    const list = stageFilter === 'checkout' && checkoutCountInTab > 0
      ? activeTabDropOffs.filter((l) => isCheckoutDropOff(l.last_step))
      : activeTabDropOffs;
    const map = new Map<string, { eventId: string; eventName: string; eventDate: string | null; items: Lead[] }>();
    for (const l of list) {
      const existing = map.get(l.event_id) ?? {
        eventId: l.event_id,
        eventName: l.events?.name || 'Event',
        eventDate: l.events?.date || null,
        items: [],
      };
      existing.items.push(l);
      map.set(l.event_id, existing);
    }
    return [...map.values()]
      .map((g) => ({ ...g, items: sortLeadsByStageThenRecency(g.items) }))
      .sort((a, b) => {
        const da = a.eventDate ? Date.parse(a.eventDate) : 0;
        const db = b.eventDate ? Date.parse(b.eventDate) : 0;
        return tab === 'past' ? db - da : da - db;
      });
  }, [tab, activeTabDropOffs, stageFilter, checkoutCountInTab]);

  const needsYouGroups = useMemo(
    () => (summary?.needs_you?.drop_off_groups ?? []).filter(
      (g) => g.is_full && (!eventIdFilter || g.event_id === eventIdFilter),
    ),
    [summary, eventIdFilter],
  );

  async function dismissLead(id: string) {
    try {
      await fetchAdmin(`/api/admin/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ junk: true }) });
      setLeads((cur) => cur.filter((l) => l.id !== id));
      refreshSummary();
      toast.success('Drop-off dismissed');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Failed');
    }
  }

  function openConvert(lead: Lead) {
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
      setLeads((cur) => cur.filter((l) => l.id !== convertedId));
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

  const filterItems = [
    { value: 'week', label: 'This week', count: weekDropOffs.length },
    { value: 'later', label: 'Later', count: laterDropOffs.length },
    { value: 'past', label: 'Past events', count: pastDropOffs.length },
  ];

  return (
    <div className="space-y-5 max-w-4xl">
      <PageHeader
        section={isGuest ? undefined : 'People'}
        backTo={isGuest ? '/' : '/people'}
        backLabel={isGuest ? 'Event' : 'People'}
        title="Drop-offs"
        subtitle="Started booking, didn't finish"
        actions={
          !isGuest ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const qs = new URLSearchParams({ waitlist: 'exclude' });
                if (eventIdFilter) qs.set('event_id', eventIdFilter);
                window.location.href = `${import.meta.env.VITE_API_BASE ?? ''}/api/admin/leads/export?${qs.toString()}`;
              }}
            >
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

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <FilterPills
          items={filterItems}
          value={tab}
          onChange={(v) => {
            setTab(v as DropOffTab);
            setStageFilter('all');
          }}
        />
        {checkoutCountInTab > 0 && (
          <FilterPills<StageFilter>
            ariaLabel="Drop-off stage"
            value={stageFilter}
            onChange={setStageFilter}
            options={[
              { value: 'all', label: 'All stages', count: activeTabDropOffs.length },
              { value: 'checkout', label: 'Reached checkout', count: checkoutCountInTab },
            ]}
          />
        )}
      </div>

      {/* Orange Needs-you callout for full-event drop-offs */}
      {!isGuest && tab === 'week' && needsYouGroups.length > 0 && (
        <div className="space-y-3">
          {needsYouGroups.map((g) => (
            <div key={g.event_id} className="fr-card-needs p-4 space-y-3">
              <div className="text-sm text-[#1A1A1A]">
                <strong>{g.event_name} is full.</strong>{' '}
                {g.suggested_event
                  ? `Send these ${g.count} one message about ${g.suggested_event.name} on ${shortEventDate(g.suggested_event.date)}.`
                  : `Message these ${g.count} to offer an upcoming event instead.`}
              </div>
              <Button
                variant="decision"
                onClick={() => {
                  const alt = g.suggested_event
                    ? `We also have ${g.suggested_event.name} coming up on ${shortEventDate(g.suggested_event.date)} — would you like seats for that?`
                    : 'Let us know if you would like to join our next session!';
                  const msg = `Hi! Saw you tried booking ${g.event_name} at Board Game Company — that one filled up! ${alt}`;
                  copyWhatsAppBroadcast(g.leads.map((l) => l.phone), msg, `Copied ${g.count} numbers + message`);
                }}
              >
                Message all {g.count} on WhatsApp
              </Button>
            </div>
          ))}
        </div>
      )}

      {loading && <div className="fr-card p-6 text-sm text-[#5E574C]">Loading drop-offs…</div>}
      {error && <div className="fr-card p-4 text-sm text-[#991B1B]">{error}</div>}

      {/* Drop-offs grouped by event */}
      {!loading && (
        dropOffGroupsForTab.length === 0 ? (
          <div className="fr-card p-8 text-center space-y-1">
            <div className="font-semibold text-[#1A1A1A]">
              {tab === 'week'
                ? 'No drop-offs for events happening this week'
                : tab === 'later'
                  ? 'No drop-offs for later upcoming events'
                  : 'No drop-offs for past events'}
            </div>
            <p className="text-sm text-[#5E574C]">Everyone who started booking finished it.</p>
          </div>
        ) : (
          <div className="space-y-5">
            {dropOffGroupsForTab.map((group, idx) => {
              const isExpanded = expandedGroups[group.eventId] ?? idx === 0;
              return (
                <section key={group.eventId} className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="fr-lbl">
                      {group.eventName}
                      {group.eventDate ? ` · ${shortEventDate(group.eventDate)}` : ''} · {group.items.length}
                    </h2>
                    {group.items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const msg = `Hi! Saw you started booking ${group.eventName} at Board Game Company — anything we can help with?`;
                          copyWhatsAppBroadcast(group.items.map((l) => l.phone), msg, `Copied ${group.items.length} numbers + message`);
                        }}
                        className="text-xs font-semibold text-[#5E574C] hover:text-[#1A1A1A] hover:underline"
                      >
                        Copy all {group.items.length} for WhatsApp
                      </button>
                    )}
                  </div>

                  <div className="fr-card overflow-hidden">
                    {!isExpanded ? (
                      <button
                        type="button"
                        onClick={() => setExpandedGroups((prev) => ({ ...prev, [group.eventId]: true }))}
                        className="fr-row w-full justify-between text-left hover:bg-[#FBF7F1]"
                      >
                        <div>
                          <div className="font-semibold text-[16px] text-[#1A1A1A]">
                            Show {group.items.length} {group.items.length === 1 ? 'person' : 'people'}
                          </div>
                          <div className="text-sm text-[#5E574C]">
                            {(() => {
                              const checkoutCount = group.items.filter((i) => isCheckoutDropOff(i.last_step)).length;
                              return checkoutCount > 0
                                ? `${checkoutCount} reached checkout`
                                : `${group.items.length} stopped on the form`;
                            })()}
                          </div>
                        </div>
                        <ChevronRight className="w-4 h-4 text-[#5E574C]" />
                      </button>
                    ) : (
                      <>
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() => setExpandedGroups((prev) => ({ ...prev, [group.eventId]: false }))}
                            className="w-full px-4 py-2 text-xs font-semibold text-[#5E574C] bg-[#FBF7F1] border-b border-[#EDE4D8] flex items-center justify-between"
                          >
                            <span>Hide {group.items.length} people</span>
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {group.items.map((l) => {
                          const meta = leadStepMeta(l.last_step);
                          const detailParts = leadDetailParts(l);
                          const wa = whatsappDirectUrl(l.phone, dropOffWhatsappMessage(l, group.eventName));
                          const openDetail = () => setDetailTarget({
                            lead: l,
                            eventName: group.eventName,
                            eventDate: group.eventDate,
                          });
                          return (
                            <div
                              key={l.id}
                              onClick={openDetail}
                              className="fr-row justify-between gap-3 cursor-pointer hover:bg-[#FBF7F1]"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); openDetail(); }}
                                    className="font-semibold text-[16px] text-[#1A1A1A] truncate max-w-full text-left hover:underline cursor-pointer"
                                  >
                                    {l.name || formatPhoneDisplay(l.phone)}
                                  </button>
                                  <StatusChip tone={meta.tone}>{meta.label}</StatusChip>
                                </div>
                                <div className="text-sm text-[#5E574C]">
                                  {[...detailParts, relativeTime(l.created_at)].join(' · ')}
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
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button variant="ghost" size="icon" aria-label="More, including dismiss">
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
                                    <DropdownMenuItem onClick={() => openConvert(l)}>
                                      Book them in
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      className="text-[#991B1B]"
                                      onClick={() => dismissLead(l.id)}
                                    >
                                      <Trash2 className="w-3.5 h-3.5 mr-2" />
                                      Dismiss
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )
      )}

      <p className="text-sm text-[#5E574C]">
        Tap a row for full details. Once someone books, they leave this list by themselves.
      </p>

      <LeadDetailSheet
        lead={detailTarget?.lead ?? null}
        kind="drop-off"
        eventName={detailTarget?.eventName}
        eventDate={detailTarget?.eventDate}
        isGuest={isGuest}
        onClose={() => setDetailTarget(null)}
        onBookIn={(item) => openConvert(item as Lead)}
        onRemove={(item) => dismissLead(item.id)}
      />

      {/* Partner quick-convert modal */}
      <Dialog open={!!convertLead} onOpenChange={(o) => { if (!o) setConvertLead(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Book them in</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="text-sm text-[#5E574C]">
              {convertLead?.phone} · {convertLead?.events?.name ?? 'event'}
            </div>
            <div className="space-y-1">
              <Label htmlFor="conv-name">Name</Label>
              <Input id="conv-name" value={convName} onChange={(e) => setConvName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="conv-email">Email</Label>
              <Input id="conv-email" value={convEmail} onChange={(e) => setConvEmail(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="conv-seats">Seats</Label>
              <Input id="conv-seats" inputMode="numeric" value={convSeats} onChange={(e) => { setConvSeats(e.target.value); setConvCapacityWarning(null); }} />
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
