import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { StatusChip } from './StatusChip';
import { SeatLatePayerSheet } from './SeatLatePayerSheet';
import { RefundPaymentSheet, type RefundSheetTarget } from './RefundPaymentSheet';
import { formatInr, formatPaise } from '@/lib/currency';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { waitingFor } from '@/lib/instagram';
import { copyWhatsAppBroadcast, formatPhoneDisplay } from '@/lib/whatsapp';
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
  /** Emphasize the first people action as orange (used on People room when people items are primary). */
  orangeDropOff?: boolean;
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
  orangeDropOff: orangeDropOffProp,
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
  const orangeDropOff = orangeDropOffProp ?? scope === 'people';
  const showRoomPrefix = showPrefixProp ?? scope === 'all';
  const handleResolved = onResolved ?? onActionDone ?? (() => {});

  const total = latePayments.length + disputes.length + waitlistGroups.length + dropOffGroups.length + (instagramChats ? 1 : 0)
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
            const emphasize = hasOpenSpots || (orangeDropOff && idx === 0);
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

          {dropOffGroups.map((g, idx) => {
            const msg = g.suggested_event
              ? `Hi! Saw you tried booking ${g.event_name} — it filled up, so we'd love to save you a spot at ${g.suggested_event.name} on ${formatEventDate({ date: g.suggested_event.date })} instead! Book here: https://boardgamecompany.in/calendar`
              : `Hi! Saw you started booking ${g.event_name} — seats are still open if you'd like to finish your booking: https://boardgamecompany.in/calendar`;
            const emphasizeDropOff = orangeDropOff && waitlistGroups.length === 0 && idx === 0;

            return (
              <div
                key={g.event_id}
                className={`${emphasizeDropOff ? 'bg-[#FFF4EA]' : 'bg-white'} p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3`}
              >
                <Link to={`/people/drop-offs?event_id=${encodeURIComponent(g.event_id)}`} className="min-w-0 flex-1 space-y-0.5 hover:opacity-90">
                  <div className="fr-lbl">
                    {showRoomPrefix ? 'People · ' : ''}Drop-offs
                  </div>
                  <div className="text-[17px] font-semibold text-[#1A1A1A] leading-snug">
                    {g.count} {g.count === 1 ? 'person' : 'people'} stopped booking {g.event_name}
                  </div>
                  <div className="text-[15px] text-[#5E574C]">
                    {g.is_full && g.suggested_event
                      ? `It is full now. Offer them ${g.suggested_event.name} on ${formatShortDate(g.suggested_event.date)}.`
                      : g.is_full
                        ? 'It is full now. Let them know about the next session.'
                        : (g.checkout_count ?? 0) > 0
                          ? g.checkout_count === g.count
                            ? `${g.checkout_count} reached checkout and didn’t finish payment.`
                            : `${g.checkout_count} reached checkout · ${g.count - (g.checkout_count ?? 0)} stopped on the form.`
                          : 'Started booking but didn’t finish.'}
                  </div>
                </Link>

                <div className="shrink-0">
                  <Button
                    type="button"
                    variant={emphasizeDropOff ? 'decision' : 'outline'}
                    className="w-full lg:w-auto"
                    onClick={() =>
                      copyWhatsAppBroadcast(
                        g.leads.map((l) => l.phone),
                        msg,
                        `Copied ${g.count} ${g.count === 1 ? 'number' : 'numbers'} + follow-up message`,
                      )
                    }
                  >
                    Message {g.count === 1 ? 'on WhatsApp' : `all ${g.count} on WhatsApp`}
                  </Button>
                </div>
              </div>
            );
          })}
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
