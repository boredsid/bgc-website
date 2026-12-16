import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, MessageCircle } from 'lucide-react';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { fetchAdmin } from '@/lib/api';
import { formatINR } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { formatPhoneDisplay, whatsappDirectUrl } from '@/lib/whatsapp';
import { FilterPills, InitialsAvatar, StatusChip, DateStub } from '@/components/fr';
import type { EmailStatus } from '@/lib/types';

interface SearchResults {
  registrations: Array<{
    id: string;
    name: string;
    phone: string;
    email?: string | null;
    event_id: string;
    event_name: string | null;
    event_date?: string | null;
    seats?: number;
    total_amount?: number;
    discount_applied?: string | null;
    payment_status: 'pending' | 'confirmed' | 'cancelled';
    email_status?: EmailStatus | null;
    email_sent_at?: string | null;
    email_error?: string | null;
    created_at?: string | null;
  }>;
  guild_members: Array<{
    id: string;
    user_id: string;
    name: string | null;
    phone: string;
    tier: string;
    label?: string;
    never_expires?: boolean;
    status: string;
    expires_at: string;
  }>;
  users: Array<{
    id: string;
    name: string | null;
    phone: string;
    email: string | null;
    last_registered_at: string;
  }>;
  events?: Array<{
    id: string;
    name: string;
    date: string;
    venue_name: string | null;
    is_published: boolean;
    capacity: number;
  }>;
  payments?: Array<{
    id: string;
    razorpay_payment_id: string;
    amount_paise: number;
    method: string | null;
    acquirer_rrn: string | null;
    status: string;
    needs_attention: boolean;
    created_at: string;
    payer_name: string | null;
    for_label: string | null;
  }>;
}

const EMPTY: SearchResults = { registrations: [], guild_members: [], users: [], events: [], payments: [] };
const RECENTS_KEY = 'admin.searchRecents';
const RECENTS_MAX = 8;

type FilterTab = 'all' | 'people' | 'bookings' | 'events' | 'payments';

function readRecents(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
  } catch {
    return [];
  }
}

function pushRecent(q: string) {
  if (!q.trim()) return;
  const prev = readRecents().filter((x) => x !== q);
  prev.unshift(q);
  localStorage.setItem(RECENTS_KEY, JSON.stringify(prev.slice(0, RECENTS_MAX)));
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const clean = query.trim();
  if (!clean || clean.length < 2) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(clean.toLowerCase());
  if (idx === -1) {
    // Try digits-only match inside formatted phone numbers (e.g. "98450" in "98450 31207")
    const digits = clean.replace(/\D/g, '');
    if (digits.length >= 4) {
      const idx2 = text.replace(/\s+/g, '').indexOf(digits);
      if (idx2 !== -1) {
        let count = 0;
        let start = -1;
        let end = text.length;
        for (let i = 0; i < text.length; i++) {
          if (!/\s/.test(text[i])) {
            if (count === idx2) start = i;
            count++;
            if (count === idx2 + digits.length) {
              end = i + 1;
              break;
            }
          }
        }
        if (start >= 0) {
          return (
            <>
              {text.slice(0, start)}
              <mark className="fr-mark">{text.slice(start, end)}</mark>
              {text.slice(end)}
            </>
          );
        }
      }
    }
    return <>{text}</>;
  }
  return (
    <>
      {text.slice(0, idx)}
      <mark className="fr-mark">{text.slice(idx, idx + clean.length)}</mark>
      {text.slice(idx + clean.length)}
    </>
  );
}

export function SearchOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<FilterTab>('all');
  const [results, setResults] = useState<SearchResults>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [recents, setRecents] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setRecents(readRecents());
      setQ('');
      setTab('all');
      setResults(EMPTY);
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  useEffect(() => {
    if (!q.trim() || q.trim().length < 2) {
      setResults(EMPTY);
      return;
    }
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const data = await fetchAdmin<SearchResults>(`/api/admin/search?q=${encodeURIComponent(q)}`);
        setResults({
          registrations: data.registrations || [],
          guild_members: data.guild_members || [],
          users: data.users || [],
          events: data.events || [],
          payments: data.payments || [],
        });
      } catch {
        setResults(EMPTY);
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  function go(path: string) {
    pushRecent(q);
    setRecents(readRecents());
    onClose();
    navigate(path);
  }

  const events = results.events || [];
  const payments = results.payments || [];
  const guildByUser = new Map(results.guild_members.map((g) => [g.user_id, g]));

  const peopleCount = results.users.length;
  const bookingsCount = results.registrations.length;
  const eventsCount = events.length;
  const paymentsCount = payments.length;
  const totalCount = peopleCount + bookingsCount + eventsCount + paymentsCount;

  const pills: Array<{ value: FilterTab; label: string; count?: number }> = [
    { value: 'all', label: 'All', count: totalCount },
    ...(peopleCount > 0 ? [{ value: 'people' as const, label: 'People', count: peopleCount }] : []),
    ...(bookingsCount > 0 ? [{ value: 'bookings' as const, label: 'Bookings', count: bookingsCount }] : []),
    ...(eventsCount > 0 ? [{ value: 'events' as const, label: 'Events', count: eventsCount }] : []),
    ...(paymentsCount > 0 ? [{ value: 'payments' as const, label: 'Payments', count: paymentsCount }] : []),
  ];

  const showPeople = (tab === 'all' || tab === 'people') && peopleCount > 0;
  const showBookings = (tab === 'all' || tab === 'bookings') && bookingsCount > 0;
  const showEvents = (tab === 'all' || tab === 'events') && eventsCount > 0;
  const showPayments = (tab === 'all' || tab === 'payments') && paymentsCount > 0;

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="!h-[100dvh] lg:!h-[82vh] lg:!max-w-[680px] lg:!mx-auto lg:!bottom-auto lg:!top-[9vh] lg:rounded-[16px] lg:border lg:border-[#E8DECF] p-0 flex flex-col bg-[#FFF8F0] shadow-2xl"
      >
        <SheetTitle className="sr-only">Search</SheetTitle>

        {/* Top search bar matching FR-Search-phone */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[#E8DECF] bg-white shrink-0">
          <label className="flex-1 flex items-center gap-2.5 min-h-[44px] px-3 rounded-[10px] border border-[#CDBFA9] bg-[#FFF8F0]/60">
            <Search className="h-4 w-4 text-[#5E574C] shrink-0" />
            <input
              ref={inputRef}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search a name, phone, event or reference"
              aria-label="Search"
              className="flex-1 min-w-0 bg-transparent text-[17px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
            />
          </label>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-2.5 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F5EFE5] rounded-[10px] cursor-pointer"
          >
            Cancel
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {!q.trim() && recents.length > 0 && (
            <section className="space-y-2">
              <h2 className="fr-lbl">Recent searches</h2>
              <div className="fr-card overflow-hidden">
                {recents.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setQ(r)}
                    className="fr-row fr-row-interactive w-full text-left cursor-pointer"
                  >
                    <Search className="h-4 w-4 text-[#5E574C] shrink-0" />
                    <span className="font-medium">{r}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {loading && <p className="text-[15px] text-[#5E574C] px-1">Searching…</p>}

          {!loading && q.trim().length >= 2 && (
            <>
              {totalCount > 0 && (
                <FilterPills options={pills} value={tab} onChange={setTab} ariaLabel="Search categories" />
              )}

              {totalCount === 0 && (
                <div className="fr-card p-6 text-center space-y-1">
                  <p className="font-semibold text-[17px]">No matches for “{q.trim()}”</p>
                  <p className="text-[15px] text-[#5E574C]">
                    Try a name, any 4+ digits of a phone number, an event name, or a Razorpay reference.
                  </p>
                </div>
              )}

              {showPeople && (
                <section className="space-y-2">
                  <h2 className="sg text-[18px] font-bold">People</h2>
                  <div className="fr-card overflow-hidden">
                    {results.users.map((u) => {
                      const gm = guildByUser.get(u.id);
                      return (
                        <div key={u.id} className="fr-row fr-row-interactive">
                          <button
                            type="button"
                            onClick={() => go(`/people/${u.id}`)}
                            className="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <InitialsAvatar name={u.name || u.phone} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="text-[17px] font-semibold truncate">
                                <HighlightMatch text={u.name || 'Unnamed person'} query={q} />
                              </div>
                              <div className="text-[14px] text-[#5E574C] truncate">
                                <HighlightMatch text={formatPhoneDisplay(u.phone)} query={q} />
                                {gm ? ` · Guild, ${gm.label || gm.tier}` : ''}
                              </div>
                            </div>
                          </button>
                          <a
                            href={whatsappDirectUrl(u.phone)}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`WhatsApp ${u.name || u.phone}`}
                            className="w-11 h-11 rounded-[10px] border border-[#CDBFA9] bg-white inline-flex items-center justify-center text-[#1A1A1A] hover:bg-[#FBF7F1] shrink-0"
                          >
                            <MessageCircle className="h-4 w-4" />
                          </a>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {showBookings && (
                <section className="space-y-2">
                  <h2 className="sg text-[18px] font-bold">Bookings</h2>
                  <div className="fr-card overflow-hidden">
                    {results.registrations.map((r) => {
                      const chipTone =
                        r.payment_status === 'confirmed'
                          ? 'confirmed'
                          : r.payment_status === 'cancelled'
                            ? 'cancelled'
                            : 'pending';
                      const chipLabel =
                        r.payment_status === 'confirmed'
                          ? 'Confirmed'
                          : r.payment_status === 'cancelled'
                            ? 'Cancelled'
                            : 'Paying';
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => go(`/bookings/${r.id}`)}
                          className="fr-row fr-row-interactive w-full text-left cursor-pointer"
                        >
                          <div className="flex-1 min-w-0">
                            <div className="text-[17px] font-semibold truncate">
                              <HighlightMatch text={r.name} query={q} />
                              {r.event_name ? ` · ${r.event_name}` : ''}
                            </div>
                            <div className="text-[14px] text-[#5E574C] truncate">
                              {r.event_date ? `${formatEventDate({ date: r.event_date })} · ` : ''}
                              {r.seats ?? 1} {(r.seats ?? 1) === 1 ? 'seat' : 'seats'}
                              {r.discount_applied ? ` · ${r.discount_applied.replace(/_/g, ' ')}` : ''}
                            </div>
                          </div>
                          <StatusChip tone={chipTone}>{chipLabel}</StatusChip>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {showEvents && (
                <section className="space-y-2">
                  <h2 className="sg text-[18px] font-bold">Events</h2>
                  <div className="fr-card overflow-hidden">
                    {events.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => go(`/events/${ev.id}`)}
                        className="fr-row fr-row-interactive w-full text-left cursor-pointer"
                      >
                        <DateStub iso={ev.date} size="sm" />
                        <div className="flex-1 min-w-0">
                          <div className="text-[17px] font-semibold truncate">
                            <HighlightMatch text={ev.name} query={q} />
                          </div>
                          <div className="text-[14px] text-[#5E574C] truncate">
                            {ev.venue_name || 'Venue TBA'} · {ev.capacity} seats
                          </div>
                        </div>
                        <StatusChip tone={ev.is_published ? 'confirmed' : 'draft'}>
                          {ev.is_published ? 'On sale' : 'Draft'}
                        </StatusChip>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {showPayments && (
                <section className="space-y-2">
                  <h2 className="sg text-[18px] font-bold">Payments</h2>
                  <div className="fr-card overflow-hidden">
                    {payments.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => go(`/money/payments/${p.id}`)}
                        className="fr-row fr-row-interactive w-full text-left cursor-pointer"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="text-[17px] font-semibold truncate">
                            <span className="sg">{formatINR(p.amount_paise / 100)}</span>
                            {p.payer_name ? ` from ${p.payer_name}` : ''}
                          </div>
                          <div className="text-[14px] text-[#5E574C] truncate">
                            {p.acquirer_rrn ? `Ref ending ${p.acquirer_rrn.slice(-4)} · ` : ''}
                            {p.for_label || p.razorpay_payment_id}
                          </div>
                        </div>
                        <StatusChip tone={p.needs_attention ? 'pending' : p.status === 'failed' ? 'cancelled' : 'confirmed'}>
                          {p.needs_attention ? 'Held' : p.status === 'refunded' ? 'Refunded' : 'Paid'}
                        </StatusChip>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          <p className="text-[14px] text-[#5E574C] px-1">
            Search works on names, any part of a phone number, event names and payment references.
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}
