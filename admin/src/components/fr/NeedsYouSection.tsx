import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { StatusChip } from './StatusChip';
import { SeatLatePayerSheet } from './SeatLatePayerSheet';
import { RefundPaymentSheet, type RefundSheetTarget } from './RefundPaymentSheet';
import { formatInr, formatPaise } from '@/lib/currency';
import { waitingFor } from '@/lib/instagram';
import { formatPhoneDisplay } from '@/lib/whatsapp';
import type {
  AdminSummaryResponse,
  NeedsYouDropOffGroup,
  NeedsYouInstagramChats,
  NeedsYouLatePayment,
  NeedsYouOnlineEvents,
  NeedsYouWaitlistGroup,
  RazorpayDisputeSummary,
} from '@/lib/types';

function formatTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(d).toLowerCase();
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

const DROP_OFFS_OPEN_KEY = 'admin.needsYou.dropOffsOpen';

/** Remembered for this browser tab, so the list is still open on the way back from an event's drop-offs. */
function readDropOffsOpen(): boolean {
  try {
    return sessionStorage.getItem(DROP_OFFS_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function dropOffsHref(eventId: string): string {
  return `/people/drop-offs?event_id=${encodeURIComponent(eventId)}`;
}

function dropOffDetails(g: NeedsYouDropOffGroup): string {
  return [
    formatShortDate(g.event_date),
    g.is_full ? 'Full now' : '',
    g.checkout_count ? `${g.checkout_count} reached checkout` : '',
  ].filter(Boolean).join(' · ');
}

/** Every event's drop-offs in one row that opens into a list. A single event has nothing to open, so it links straight there. */
function DropOffsRow({ groups, showRoomPrefix }: { groups: NeedsYouDropOffGroup[]; showRoomPrefix: boolean }) {
  const [open, setOpen] = useState(readDropOffsOpen);
  const listId = useId();
  if (groups.length === 0) return null;

  const label = `${showRoomPrefix ? 'People · ' : ''}Drop-offs`;

  if (groups.length === 1) {
    const g = groups[0];
    return (
      <Link to={dropOffsHref(g.event_id)} className="p-4 flex items-center gap-3 hover:bg-[#FBF7F1] transition-colors">
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="fr-lbl block">{label}</span>
          <span className="block text-[17px] font-semibold text-[#1A1A1A] leading-snug">
            {g.count} {g.count === 1 ? 'person' : 'people'} stopped booking {g.event_name}
          </span>
          <span className="block text-[15px] text-[#5E574C]">{dropOffDetails(g)}</span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-[#5E574C]" aria-hidden="true" />
      </Link>
    );
  }

  const count = groups.reduce((sum, g) => sum + g.count, 0);
  const checkoutCount = groups.reduce((sum, g) => sum + (g.checkout_count ?? 0), 0);

  function toggle() {
    const next = !open;
    setOpen(next);
    try {
      sessionStorage.setItem(DROP_OFFS_OPEN_KEY, next ? '1' : '0');
    } catch {
      // Storage can be blocked; the row still opens and closes.
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={listId}
        className="w-full p-4 flex items-center gap-3 text-left cursor-pointer hover:bg-[#FBF7F1] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#F47B20]"
      >
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="fr-lbl block">{label}</span>
          <span className="block text-[17px] font-semibold text-[#1A1A1A] leading-snug">{count} drop-offs</span>
          <span className="block text-[15px] text-[#5E574C]">
            Across {groups.length} events{checkoutCount > 0 ? ` · ${checkoutCount} reached checkout` : ''}
          </span>
        </span>
        <ChevronDown
          className={`h-5 w-5 shrink-0 text-[#5E574C] transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      <ul id={listId} hidden={!open} className="border-t border-[#F0E8DC] divide-y divide-[#F0E8DC] bg-[#FBF7F1]">
        {groups.map((g) => (
          <li key={g.event_id}>
            <Link
              to={dropOffsHref(g.event_id)}
              className="min-h-[60px] py-2.5 pl-7 pr-4 flex items-center gap-3 hover:bg-[#F5EFE5] transition-colors"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[16px] font-semibold text-[#1A1A1A] leading-snug">{g.event_name}</span>
                <span className="block text-[14px] text-[#5E574C]">{dropOffDetails(g)}</span>
              </span>
              <span className="sg text-[18px] font-bold text-[#1A1A1A]">
                {g.count}
                <span className="sr-only"> {g.count === 1 ? 'drop-off' : 'drop-offs'}</span>
              </span>
              <ChevronRight className="h-5 w-5 shrink-0 text-[#5E574C]" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface NeedsYouSectionProps {
  /** Optional shorthand: pass summary + scope instead of explicit arrays. */
  summary?: AdminSummaryResponse | null;
  scope?: 'all' | 'people' | 'money';
  latePayments?: NeedsYouLatePayment[];
  disputes?: RazorpayDisputeSummary[];
  waitlistGroups?: NeedsYouWaitlistGroup[];
  dropOffGroups?: NeedsYouDropOffGroup[];
  instagramChats?: NeedsYouInstagramChats | null;
  onlineEvents?: NeedsYouOnlineEvents | null;
  /** Emphasize the first waitlist action as orange (used on People room when people items are primary). */
  orangeFirstWaitlist?: boolean;
  /** Prefix category in small label (e.g. "Money · late payment" on Home vs "Late payment" inside Money). */
  showRoomPrefix?: boolean;
  heading?: string;
  id?: string;
  onResolved?: () => void;
  /** Alias for onResolved. */
  onActionDone?: () => void;
}

export function NeedsYouSection({
  summary,
  scope = 'all',
  latePayments: lateProp,
  disputes: disputesProp,
  waitlistGroups: waitlistProp,
  dropOffGroups: dropOffsProp,
  instagramChats: instagramProp,
  onlineEvents: onlineProp,
  orangeFirstWaitlist: orangeFirstWaitlistProp,
  showRoomPrefix: showPrefixProp,
  heading = 'Needs you',
  id,
  onResolved,
  onActionDone,
}: NeedsYouSectionProps) {
  const [seatTarget, setSeatTarget] = useState<NeedsYouLatePayment | null>(null);
  const [refundTarget, setRefundTarget] = useState<RefundSheetTarget | null>(null);

  const latePayments = lateProp ?? (scope === 'people' ? [] : summary?.needs_you?.late_payments ?? []);
  const disputes = disputesProp ?? (scope === 'people' ? [] : summary?.needs_you?.disputes ?? []);
  const waitlistGroups = waitlistProp ?? (scope === 'money' ? [] : summary?.needs_you?.waitlist_groups ?? []);
  const dropOffGroups = dropOffsProp ?? (scope === 'money' ? [] : summary?.needs_you?.drop_off_groups ?? []);
  const instagramChats = instagramProp ?? (scope === 'money' ? null : summary?.needs_you?.instagram_chats ?? null);
  const onlineEvents = onlineProp ?? (scope === 'all' ? summary?.needs_you?.online_events ?? null : null);
  const orangeFirstWaitlist = orangeFirstWaitlistProp ?? scope === 'people';
  const showRoomPrefix = showPrefixProp ?? scope === 'all';
  const handleResolved = onResolved ?? onActionDone ?? (() => {});

  const total = latePayments.length + disputes.length + waitlistGroups.length + (dropOffGroups.length > 0 ? 1 : 0) + (instagramChats ? 1 : 0)
    + (onlineEvents ? onlineEvents.events.length + (onlineEvents.calendar_disconnected ? 1 : 0) : 0);
  if (total === 0) return null;

  function openRefundForLatePayment(p: NeedsYouLatePayment) {
    setSeatTarget(null);
    const name = p.registrations?.name || p.guild_path_members?.users?.name || p.manual_payment_links?.customer_name || 'Guest';
    setRefundTarget({
      razorpayPaymentId: p.razorpay_payment_id,
      customerName: name,
      refundablePaise: p.amount_paise,
      methodLabel: p.method === 'upi' ? 'UPI' : p.method?.toUpperCase() || 'Razorpay',
      rrnLast4: p.acquirer_rrn ? p.acquirer_rrn.slice(-4) : null,
      contextLine: 'Razorpay sends the money back and clears this held payment. The ledger records the refund by itself.',
    });
  }

  return (
    <>
      <section id={id} className="space-y-2.5">
        <div className="flex items-center gap-2">
          <h2 className="sg text-[22px] font-bold text-[#1A1A1A]">{heading}</h2>
          <StatusChip tone="needs">{total}</StatusChip>
        </div>

        <div className="fr-card overflow-hidden divide-y divide-[#F0E8DC]">
          {latePayments.map((p) => {
            const reg = p.registrations;
            const fullName = reg?.name || p.guild_path_members?.users?.name || p.manual_payment_links?.customer_name || 'Someone';
            const firstName = fullName.split(/\s+/)[0] || fullName;
            const eventName = reg?.events?.name || p.manual_payment_links?.title || 'an event';
            const ticketPaise = Math.max(0, (p.amount_paise || 0) - (p.convenience_fee_paise || 0));
            const ticketLabel = ticketPaise > 0 ? formatInr(ticketPaise / 100) : formatPaise(p.amount_paise);
            const cap = p.event_capacity ?? reg?.events?.capacity ?? null;
            const nextTaken = p.event_taken !== null ? p.event_taken + (reg?.seats ?? 1) : null;
            const seatDeskLabel =
              cap !== null && nextTaken !== null && nextTaken > cap
                ? `Seat ${firstName} (${nextTaken} of ${cap})`
                : `Seat ${firstName}`;

            return (
              <div
                key={p.id}
                className="bg-[#FFF4EA] p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
              >
                <Link to={`/money/payments/${p.id}`} className="min-w-0 flex-1 space-y-0.5 hover:opacity-90">
                  <div className="fr-lbl">
                    {showRoomPrefix ? 'Money · ' : ''}Late payment · {formatTimeShort(p.created_at)}
                  </div>
                  <div className="text-[17px] lg:text-[17px] font-semibold text-[#1A1A1A] leading-snug">
                    {firstName} paid <span className="sg">{ticketLabel}</span> after {eventName} filled
                  </div>
                  <div className="text-[15px] text-[#5E574C]">
                    Razorpay is holding it until you choose.
                  </div>
                </Link>

                <div className="grid grid-cols-2 lg:flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="decision"
                    onClick={() => setSeatTarget(p)}
                  >
                    <span className="lg:hidden">Seat {firstName}</span>
                    <span className="hidden lg:inline">{seatDeskLabel}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => openRefundForLatePayment(p)}
                  >
                    Refund {ticketLabel}
                  </Button>
                </div>
              </div>
            );
          })}

          {disputes.map((d) => {
            const eventName = d.registrations?.events?.name
              || (d.guild_path_members?.tier ? `Guild ${d.guild_path_members.tier}` : 'a booking');
            const amtLabel = formatPaise(d.amount_paise);
            const dueDate = formatShortDate(d.respond_by);
            return (
              <div
                key={d.id}
                className="bg-white p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
              >
                <Link to={`/money/payments/${d.razorpay_payment_id}`} className="min-w-0 flex-1 space-y-0.5 hover:opacity-90">
                  <div className="fr-lbl">
                    {showRoomPrefix ? 'Money · ' : ''}Chargeback
                  </div>
                  <div className="text-[17px] font-semibold text-[#1A1A1A] leading-snug">
                    Bank disputes a <span className="sg">{amtLabel}</span> {eventName} ticket
                  </div>
                  <div className="text-[15px] text-[#5E574C]">
                    {dueDate ? (
                      <>
                        Reply with proof they came by <strong className="text-[#7F1D1D]">{dueDate}</strong>.
                      </>
                    ) : (
                      'Open in Razorpay to submit attendance proof.'
                    )}
                  </div>
                </Link>

                <div className="shrink-0">
                  <Button asChild variant="outline" className="w-full lg:w-auto">
                    <a
                      href={`https://dashboard.razorpay.com/app/disputes/${encodeURIComponent(d.razorpay_dispute_id)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Respond with proof
                    </a>
                  </Button>
                </div>
              </div>
            );
          })}

          {[
            ...(onlineEvents?.calendar_disconnected ? [{
              key: 'calendar',
              label: 'Calendar invites',
              title: 'Google Calendar isn’t connected',
              text: 'People booking online events aren’t getting their invite.',
              to: '/events/calendar',
              action: 'Connect Google Calendar',
            }] : []),
            ...(onlineEvents?.events ?? []).map((e) => (e.problem === 'no_link' ? {
              key: `link-${e.event_id}`,
              label: `Online event · ${formatShortDate(e.event_date)}`,
              title: `${e.event_name} has no joining link`,
              text: `${e.seats} ${e.seats === 1 ? 'seat is' : 'seats are'} booked and nobody can get in yet.`,
              to: `/events/${e.event_id}/edit`,
              action: 'Add joining link',
            } : {
              key: `invites-${e.event_id}`,
              label: `Online event · ${formatShortDate(e.event_date)}`,
              title: `Some invites for ${e.event_name} aren’t going out`,
              text: e.detail ?? 'Open the event to see who is affected.',
              to: `/events/${e.event_id}`,
              action: 'See who',
            })),
          ].map((row) => (
            <div key={row.key} className="bg-[#FFF4EA] p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <Link to={row.to} className="min-w-0 flex-1 space-y-0.5 hover:opacity-90">
                <div className="fr-lbl">{showRoomPrefix ? 'Events · ' : ''}{row.label}</div>
                <div className="text-[17px] font-semibold text-[#1A1A1A] leading-snug">{row.title}</div>
                <div className="text-[15px] text-[#5E574C]">{row.text}</div>
              </Link>
              <div className="shrink-0">
                <Button asChild variant="decision" className="w-full lg:w-auto"><Link to={row.to}>{row.action}</Link></Button>
              </div>
            </div>
          ))}

          {instagramChats && (
            <div className="bg-[#FFF4EA] p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <Link to="/people/instagram" className="min-w-0 flex-1 space-y-0.5 hover:opacity-90">
                <div className="fr-lbl">{showRoomPrefix ? 'People · ' : ''}Instagram</div>
                <div className="text-[17px] font-semibold text-[#1A1A1A] leading-snug">
                  {instagramChats.count} Instagram {instagramChats.count === 1 ? 'chat needs' : 'chats need'} a reply
                </div>
                <div className="text-[15px] text-[#5E574C] [overflow-wrap:anywhere]">
                  {instagramChats.names.length > 0 && (
                    <>
                      {instagramChats.names.map((n) => `@${n}`).join(', ')}
                      {instagramChats.count > instagramChats.names.length ? ` +${instagramChats.count - instagramChats.names.length}` : ''}
                      {' · '}
                    </>
                  )}
                  {waitingFor(instagramChats.oldest_since)}
                </div>
              </Link>
              <div className="shrink-0">
                <Button asChild variant="decision" className="w-full lg:w-auto">
                  <Link to="/people/instagram">Open Instagram chats</Link>
                </Button>
              </div>
            </div>
          )}

          {waitlistGroups.map((g, idx) => {
            const first = g.entries[0];
            const firstName = first?.name?.trim() || (first ? formatPhoneDisplay(first.phone) : null);
            const hasOpenSpots = g.spots_open > 0;
            const emphasize = hasOpenSpots || (orangeFirstWaitlist && idx === 0);
            const waitlistHref = `/people/waitlist?event_id=${encodeURIComponent(g.event_id)}`;

            return (
              <div
                key={`wl-${g.event_id}`}
                className={`${emphasize ? 'bg-[#FFF4EA]' : 'bg-white'} p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3`}
              >
                <Link to={waitlistHref} className="min-w-0 flex-1 space-y-0.5 hover:opacity-90">
                  <div className="fr-lbl">
                    {showRoomPrefix ? 'People · ' : ''}Waitlist
                    {hasOpenSpots ? ` · ${g.spots_open} ${g.spots_open === 1 ? 'spot' : 'spots'} open` : ''}
                  </div>
                  <div className="text-[17px] font-semibold text-[#1A1A1A] leading-snug">
                    {g.count} {g.count === 1 ? 'person' : 'people'} on the waitlist for {g.event_name}
                  </div>
                  <div className="text-[15px] text-[#5E574C]">
                    {hasOpenSpots
                      ? `${g.spots_open} ${g.spots_open === 1 ? 'spot' : 'spots'} opened up.${firstName ? ` First in line: ${firstName} (${first.seats} ${first.seats === 1 ? 'seat' : 'seats'}).` : ''}`
                      : g.suggested_event
                        ? `Asking for ${g.total_seats} ${g.total_seats === 1 ? 'seat' : 'seats'} · Still full — offer ${g.suggested_event.name} on ${formatShortDate(g.suggested_event.date)}.`
                        : `Asking for ${g.total_seats} ${g.total_seats === 1 ? 'seat' : 'seats'}${firstName ? ` · First in line: ${firstName}.` : '.'}`}
                  </div>
                </Link>

                <div className="shrink-0">
                  <Button
                    asChild
                    variant={emphasize ? 'decision' : 'outline'}
                    className="w-full lg:w-auto"
                  >
                    <Link to={waitlistHref}>
                      {hasOpenSpots ? 'Seat from waitlist' : 'Open waitlist'}
                    </Link>
                  </Button>
                </div>
              </div>
            );
          })}

          <DropOffsRow groups={dropOffGroups} showRoomPrefix={showRoomPrefix} />
        </div>
      </section>

      <SeatLatePayerSheet
        payment={seatTarget}
        onClose={() => setSeatTarget(null)}
        onSwitchToRefund={openRefundForLatePayment}
        onResolved={handleResolved}
      />

      <RefundPaymentSheet
        target={refundTarget}
        onClose={() => setRefundTarget(null)}
        onRefunded={handleResolved}
      />
    </>
  );
}
