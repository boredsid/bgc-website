import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { DismissMoneyDialog, type MoneyDismissal } from './DismissMoneyDialog';
import { DismissedSheet, type DismissedCallout } from './DismissedSheet';
import { NeedsYouFold, NeedsYouFoldItem, NeedsYouRow, type DismissControl } from './NeedsYouRow';
import { StatusChip } from './StatusChip';
import { SeatLatePayerSheet } from './SeatLatePayerSheet';
import { RefundPaymentSheet, type RefundSheetTarget } from './RefundPaymentSheet';
import { enquirySummary, formatDay } from '@/lib/corporateLead';
import { formatInr, formatPaise } from '@/lib/currency';
import { formatShortIstDate, todayIstYmd } from '@/lib/guildPlan';
import { timeAgo, waitingFor } from '@/lib/instagram';
import { closeDismissedToast, firstNameOf, formatDayLabel, formatShortDate, latePayerName, listOf, paymentMethodLabel, uncheckedNames, useDismissNeeds } from '@/lib/needsYou';
import { useSummary } from '@/lib/summary';
import { formatPhoneDisplay, whatsappDirectUrl } from '@/lib/whatsapp';
import type {
  AdminSummaryResponse,
  Need,
  NeedsYouDropOffGroup,
  NeedsYouFailedRefund,
  NeedsYouFollowUps,
  NeedsYouInstagramChats,
  NeedsYouLatePayment,
  NeedsYouMember,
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

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const dropOffsHref = (eventId: string) => `/people/drop-offs?event_id=${encodeURIComponent(eventId)}`;
/** Only the people who dropped off since this was last dismissed. */
const dropOffCount = (g: NeedsYouDropOffGroup) => g.fresh_count ?? g.count;
const checkoutCount = (g: NeedsYouDropOffGroup) => (g.fresh_count === undefined ? g.checkout_count : g.fresh_checkout_count) ?? 0;

function dropOffDetails(g: NeedsYouDropOffGroup): string {
  return [
    formatShortDate(g.event_date),
    g.is_full ? 'Full now' : '',
    checkoutCount(g) ? `${checkoutCount(g)} reached checkout` : '',
  ].filter(Boolean).join(' · ');
}

const followUpsTitle = (f: NeedsYouFollowUps): string =>
  (f.count === 1 ? `Follow up with ${f.companies[0]}` : `${f.count} corporate follow-ups are due`);

function followUpsDetails(f: NeedsYouFollowUps): string {
  const late = f.oldest_due && f.oldest_due < todayIstYmd() ? `${f.count > 1 ? 'Oldest was due' : 'It was due'} ${formatDay(f.oldest_due)}` : '';
  if (f.count === 1) return late || 'Due today';
  const more = f.count - f.companies.length;
  return [more > 0 ? `${f.companies.join(', ')} and ${more} more` : listOf(f.companies), late].filter(Boolean).join(' · ');
}

const ticketPrice = (p: NeedsYouLatePayment): string => {
  const paise = Math.max(0, (p.amount_paise || 0) - (p.convenience_fee_paise || 0));
  return paise > 0 ? formatInr(paise / 100) : formatPaise(p.amount_paise);
};

const disputeSubject = (d: RazorpayDisputeSummary): string => d.registrations?.events?.name
  || (d.guild_path_members?.tier ? `Guild ${d.guild_path_members.tier}` : 'a booking');

const Money = ({ children }: { children: ReactNode }) => <span className="sg">{children}</span>;

/** Something didn't load, so the list below may be missing callouts. */
export function NeedsYouUnchecked({ title, text, onRetry }: { title: string; text: string; onRetry: () => unknown }) {
  const [busy, setBusy] = useState(false);
  return (
    <NeedsYouRow
      label="Couldn’t check"
      title={title}
      text={text}
      actions={[
        <Button
          key="retry"
          type="button"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onRetry();
            setBusy(false);
          }}
        >
          {busy ? 'Checking…' : 'Try again'}
        </Button>,
      ]}
    />
  );
}

interface NeedsYouSectionProps {
  /** Optional shorthand: pass summary + scope instead of explicit arrays. */
  summary?: AdminSummaryResponse | null;
  scope?: 'all' | 'people' | 'money';
  latePayments?: NeedsYouLatePayment[];
  disputes?: Array<RazorpayDisputeSummary & { need?: Need }>;
  waitlistGroups?: NeedsYouWaitlistGroup[];
  dropOffGroups?: NeedsYouDropOffGroup[];
  instagramChats?: NeedsYouInstagramChats | null;
  onlineEvents?: NeedsYouOnlineEvents | null;
  /** Off on an event's own page, which shows what needs doing whether or not it was dismissed from Home. */
  dismissible?: boolean;
  /** Say so when nothing is waiting. */
  showAllClear?: boolean;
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
  dismissible = true,
  showAllClear = false,
  orangeFirstWaitlist: orangeFirstWaitlistProp,
  showRoomPrefix: showPrefixProp,
  heading = 'Needs you',
  id,
  onResolved,
  onActionDone,
}: NeedsYouSectionProps) {
  const { refresh } = useSummary();
  const { isHidden, dismiss, putBack } = useDismissNeeds();
  const [seatTarget, setSeatTarget] = useState<NeedsYouLatePayment | null>(null);
  const [refundTarget, setRefundTarget] = useState<RefundSheetTarget | null>(null);
  const [asking, setAsking] = useState<MoneyDismissal | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const needs = summary?.needs_you;
  const money = scope !== 'people';
  const people = scope !== 'money';
  const all = {
    late: lateProp ?? (money ? needs?.late_payments ?? [] : []),
    refunds: money ? needs?.failed_refunds ?? [] : [],
    disputes: disputesProp ?? (money ? needs?.disputes ?? [] : []),
    online: onlineProp ?? (scope === 'all' ? needs?.online_events ?? null : null),
    enquiries: scope === 'all' ? needs?.enquiries ?? [] : [],
    followUps: scope === 'all' ? needs?.corporate_follow_ups ?? null : null,
    instagram: instagramProp ?? (people ? needs?.instagram_chats ?? null : null),
    waitlist: waitlistProp ?? (people ? needs?.waitlist_groups ?? [] : []),
    members: people ? needs?.new_members ?? [] : [],
    dropOffs: dropOffsProp ?? (people ? needs?.drop_off_groups ?? [] : []),
  };
  const hidden = (item: { need?: Need | null }) => dismissible && isHidden(item.need);
  const showing = <T extends { need?: Need | null }>(items: T[]) => items.filter((i) => !hidden(i));

  const latePayments = showing(all.late);
  const refunds = showing(all.refunds);
  const disputes = showing(all.disputes);
  const calendar = all.online?.calendar_disconnected ? { need: all.online.calendar_need } : null;
  const calendarOff = calendar && !hidden(calendar) ? calendar : null;
  const onlineEvents = showing(all.online?.events ?? []);
  const enquiries = showing(all.enquiries);
  const followUps = all.followUps && !hidden(all.followUps) ? all.followUps : null;
  const instagram = all.instagram && !hidden(all.instagram) ? all.instagram : null;
  const waitlistGroups = showing(all.waitlist);
  const members = showing(all.members);
  const dropOffGroups = showing(all.dropOffs);

  const total = latePayments.length + refunds.length + disputes.length + (calendarOff ? 1 : 0) + onlineEvents.length + enquiries.length
    + (followUps ? 1 : 0) + (instagram ? 1 : 0) + waitlistGroups.length + (members.length > 0 ? 1 : 0) + (dropOffGroups.length > 0 ? 1 : 0);

  const orangeFirstWaitlist = orangeFirstWaitlistProp ?? scope === 'people';
  const showRoomPrefix = showPrefixProp ?? scope === 'all';
  const handleResolved = onResolved ?? onActionDone ?? (() => {});
  const label = (room: 'Money' | 'Events' | 'People', ...parts: string[]) =>
    [showRoomPrefix ? room : '', ...parts].filter(Boolean).join(' · ');

  /** No × when the Worker sent nothing to dismiss it by. */
  function control(what: string, items: Array<{ need?: Need | null }>, ask?: (need: Need) => MoneyDismissal): DismissControl | undefined {
    const list = items.flatMap((i) => (i.need ? [i.need] : []));
    if (!dismissible || list.length === 0) return undefined;
    return { what, onClick: () => (ask ? setAsking(ask(list[0])) : void dismiss(list)) };
  }

  const refundTitle = (r: NeedsYouFailedRefund) => (r.name ? `${firstNameOf(r.name)}’s ${formatPaise(r.amount_paise)} refund` : `A ${formatPaise(r.amount_paise)} refund`);
  const memberTitle = (m: NeedsYouMember) => `${firstNameOf(m.name)} ${m.renewed ? 'renewed their Guild membership' : 'joined the Guild'}`;
  const memberPlan = (m: NeedsYouMember) => `${m.plan_label} until ${formatShortIstDate(m.expires_at)}`;
  const dropOffTotal = (groups: NeedsYouDropOffGroup[]) => groups.reduce((sum, g) => sum + dropOffCount(g), 0);

  function dismissedCallouts(): DismissedCallout[] {
    const gone = <T extends { need?: Need | null }>(items: T[]) => items.filter(hidden);
    const each = <T extends { need?: Need | null }>(items: T[], title: (item: T) => string): DismissedCallout[] =>
      gone(items).map((i) => ({ title: title(i), needs: [i.need!] }));
    const together = <T extends { need?: Need | null }>(items: T[], title: (items: T[]) => string): DismissedCallout[] => {
      const list = gone(items);
      return list.length > 0 ? [{ title: title(list), needs: list.map((i) => i.need!) }] : [];
    };
    return [
      ...each(all.late, (p) => `${firstNameOf(latePayerName(p))}’s late payment of ${ticketPrice(p)}`),
      ...each(all.refunds, refundTitle),
      ...each(all.disputes, (d) => `${formatPaise(d.amount_paise)} chargeback, ${disputeSubject(d)}`),
      ...each(calendar ? [calendar] : [], () => 'Google Calendar isn’t connected'),
      ...each(all.online?.events ?? [], (e) => (e.problem === 'no_link' ? `No joining link, ${e.event_name}` : `Invites not going out, ${e.event_name}`)),
      ...each(all.enquiries, (e) => `New lead, ${e.company}`),
      ...each(all.followUps ? [all.followUps] : [], followUpsTitle),
      ...each(all.instagram ? [all.instagram] : [], (i) => count(i.count, 'Instagram chat')),
      ...each(all.waitlist, (g) => `Waitlist for ${g.event_name}`),
      ...together(all.members, (list) => (list.length === 1 ? memberTitle(list[0]) : `${list.length} Guild memberships`)),
      ...together(all.dropOffs, (list) => (list.length === 1
        ? `${count(dropOffTotal(list), 'drop-off')}, ${list[0].event_name}`
        : count(dropOffTotal(list), 'drop-off'))),
    ];
  }

  function openRefundForLatePayment(p: NeedsYouLatePayment) {
    setSeatTarget(null);
    setRefundTarget({
      razorpayPaymentId: p.razorpay_payment_id,
      customerName: latePayerName(p) ?? 'Guest',
      refundablePaise: p.amount_paise,
      methodLabel: paymentMethodLabel(p.method),
      rrnLast4: p.acquirer_rrn ? p.acquirer_rrn.slice(-4) : null,
      contextLine: 'Razorpay sends the money back and clears this held payment. The ledger records the refund by itself.',
    });
  }

  function openRefundAgain(r: NeedsYouFailedRefund) {
    setRefundTarget({
      razorpayPaymentId: r.razorpay_payment_id,
      customerName: r.name ?? 'Guest',
      refundablePaise: r.refundable_paise,
      defaultPaise: r.owed_paise,
      methodLabel: paymentMethodLabel(r.method),
      rrnLast4: r.acquirer_rrn ? r.acquirer_rrn.slice(-4) : null,
      contextLine: 'The last try didn’t go through, so Razorpay will try again. The ledger records the refund by itself.',
    });
  }

  function askLate(p: NeedsYouLatePayment, need: Need): MoneyDismissal {
    const name = firstNameOf(latePayerName(p), 'This person');
    const eventName = p.registrations?.events?.name;
    return {
      need,
      label: 'Dismiss late payment',
      title: `${name} has no ${p.registrations ? 'seat' : 'booking'} and no refund yet`,
      body: `Dismissing takes this off everyone’s list. It doesn’t ${p.registrations ? 'seat' : 'confirm'} or refund ${latePayerName(p) ? name : 'them'}, and Razorpay keeps holding the ${ticketPrice(p)}.`,
      where: `You’ll still find it ${eventName ? `on the ${eventName} page and ` : ''}in Payments & refunds.`,
    };
  }

  function askRefund(r: NeedsYouFailedRefund, need: Need): MoneyDismissal {
    const name = firstNameOf(r.name, 'Someone');
    return {
      need,
      label: 'Dismiss failed refund',
      title: `${name} is still owed ${formatPaise(r.owed_paise)}`,
      body: `Dismiss this if you’ve paid ${r.name ? name : 'them'} another way. It comes off everyone’s list.`,
      where: 'You’ll still find it in Payments & refunds.',
    };
  }

  function askDispute(d: RazorpayDisputeSummary, need: Need): MoneyDismissal {
    const due = formatShortDate(d.respond_by);
    const comesBack = due && !need.state.endsWith('|due');
    return {
      need,
      label: 'Dismiss chargeback',
      title: due ? `The bank needs an answer by ${due}` : 'The bank is still waiting for an answer',
      body: `Dismissing takes this off everyone’s list. It doesn’t answer the bank, and without proof BGC loses the ${formatPaise(d.amount_paise)}.`,
      where: `${comesBack ? 'It comes back two days before the deadline. Until then, you’ll' : 'You’ll still'} find it in Payments & refunds.`,
    };
  }

  const unchecked = uncheckedNames(needs?.unchecked, scope);
  const dismissed = dismissible ? dismissedCallouts() : [];
  const dismissedLink = dismissed.length > 0 && (
    <button
      type="button"
      onClick={() => {
        // The list has its own way back, and the toast would cover it.
        closeDismissedToast();
        setSheetOpen(true);
      }}
      className="min-h-[44px] -my-2.5 px-1 text-[15px] font-semibold text-[#1A1A1A] underline underline-offset-4 decoration-[#CDBFA9] hover:decoration-[#1A1A1A] whitespace-nowrap cursor-pointer outline-none rounded focus-visible:ring-2 focus-visible:ring-[#F47B20]"
    >
      {dismissed.length} dismissed
    </button>
  );
  const allClear = total === 0 && !unchecked;
  if (allClear && !showAllClear) return null;

  return (
    <>
      {allClear ? (
        <div id={id} className="fr-card-teal px-4 py-3.5 flex items-center justify-between gap-3 text-[15px] text-[#1F5048] font-semibold">
          <span>All clear. Nothing needs you right now.</span>
          {dismissedLink}
        </div>
      ) : (
        <section id={id} className="space-y-2.5">
          <div className="flex items-center gap-2">
            <h2 className="sg text-[22px] font-bold text-[#1A1A1A]">{heading}</h2>
            {total > 0 && <StatusChip tone="needs">{total}</StatusChip>}
            {dismissedLink && <span className="ml-auto">{dismissedLink}</span>}
          </div>

          <div className="fr-card overflow-hidden divide-y divide-[#F0E8DC]">
            {unchecked && (
              <NeedsYouUnchecked
                title={`${unchecked} didn’t load`}
                text={total > 0 ? 'There may be more waiting. The rest of this list is up to date.' : 'There may be something waiting. Everything else is clear.'}
                onRetry={refresh}
              />
            )}

            {latePayments.map((p) => {
              const reg = p.registrations;
              const firstName = firstNameOf(latePayerName(p));
              const eventName = reg?.events?.name || p.manual_payment_links?.title || 'an event';
              const ticketLabel = ticketPrice(p);
              const cap = p.event_capacity ?? reg?.events?.capacity ?? null;
              const nextTaken = p.event_taken !== null ? p.event_taken + (reg?.seats ?? 1) : null;
              return (
                <NeedsYouRow
                  key={p.id}
                  needs
                  label={label('Money', 'Late payment', formatTimeShort(p.created_at))}
                  title={<>{firstName} paid <Money>{ticketLabel}</Money> after {eventName} filled</>}
                  text={p.failed_refund ? 'A refund was tried and didn’t go through.' : 'Razorpay is holding it until you choose.'}
                  to={`/money/payments/${p.id}`}
                  dismiss={control(`${firstName}’s late payment`, [p], (need) => askLate(p, need))}
                  actions={[
                    <Button key="seat" type="button" variant="decision" onClick={() => setSeatTarget(p)}>
                      <span className="lg:hidden">Seat {firstName}</span>
                      <span className="hidden lg:inline">
                        Seat {firstName}{cap !== null && nextTaken !== null && nextTaken > cap ? ` (${nextTaken} of ${cap})` : ''}
                      </span>
                    </Button>,
                    <Button key="refund" type="button" variant="outline" onClick={() => openRefundForLatePayment(p)}>
                      Refund {ticketLabel}
                    </Button>,
                  ]}
                />
              );
            })}

            {refunds.map((r) => {
              const firstName = firstNameOf(r.name, 'the guest');
              const amount = <Money>{formatPaise(r.amount_paise)}</Money>;
              return (
                <NeedsYouRow
                  key={r.razorpay_refund_id}
                  needs
                  label={label('Money', 'Refund failed')}
                  title={r.name ? <>{firstName}’s {amount} refund didn’t go through</> : <>A {amount} refund didn’t go through</>}
                  text={`${r.item ? `For ${r.item}. ` : ''}The money is back with BGC, and ${firstName} hasn’t been emailed.`}
                  to={`/money/payments/${r.razorpay_payment_id}`}
                  dismiss={control(refundTitle(r).replace(/^A /, 'a '), [r], (need) => askRefund(r, need))}
                  actions={[
                    <Button key="again" type="button" variant="decision" onClick={() => openRefundAgain(r)}>Refund again</Button>,
                    ...(r.phone ? [
                      <Button key="message" asChild variant="outline">
                        <a
                          href={whatsappDirectUrl(r.phone, `Hi${r.name ? ` ${firstName}` : ''}, your ${formatPaise(r.amount_paise)} refund${r.item ? ` for ${r.item}` : ''} didn’t go through. Can you send us a UPI ID we can pay it to?`)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {/* A long name doesn't fit half a phone's width. */}
                          Message {r.name && firstName.length <= 9 ? firstName : 'them'}
                        </a>
                      </Button>,
                    ] : []),
                  ]}
                />
              );
            })}

            {disputes.map((d) => {
              const amount = formatPaise(d.amount_paise);
              const dueDate = formatShortDate(d.respond_by);
              return (
                <NeedsYouRow
                  key={d.id}
                  label={label('Money', 'Chargeback')}
                  title={<>Bank disputes a <Money>{amount}</Money> {disputeSubject(d)} ticket</>}
                  text={dueDate
                    ? <>Reply with proof they came by <strong className="text-[#7F1D1D]">{dueDate}</strong>.</>
                    : 'Open in Razorpay to submit attendance proof.'}
                  to={`/money/payments/${d.razorpay_payment_id}`}
                  dismiss={control(`${amount} chargeback`, [d], (need) => askDispute(d, need))}
                  actions={[
                    <Button key="respond" asChild variant="outline">
                      <a
                        href={`https://dashboard.razorpay.com/app/disputes/${encodeURIComponent(d.razorpay_dispute_id)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Respond with proof
                      </a>
                    </Button>,
                  ]}
                />
              );
            })}

            {calendarOff && (
              <NeedsYouRow
                needs
                label={label('Events', 'Calendar invites')}
                title="Google Calendar isn’t connected"
                text="People booking online events aren’t getting their invite."
                to="/events/calendar"
                dismiss={control('Google Calendar isn’t connected', [calendarOff])}
                actions={[<Button key="open" asChild variant="decision"><Link to="/events/calendar">Connect Google Calendar</Link></Button>]}
              />
            )}

            {onlineEvents.map((e) => {
              const noLink = e.problem === 'no_link';
              const to = noLink ? `/events/${e.event_id}/edit` : `/events/${e.event_id}`;
              return (
                <NeedsYouRow
                  key={`${e.problem}-${e.event_id}`}
                  needs
                  label={label('Events', 'Online event', formatShortDate(e.event_date))}
                  title={noLink ? `${e.event_name} has no joining link` : `Some invites for ${e.event_name} aren’t going out`}
                  text={noLink
                    ? `${count(e.seats, 'seat is', 'seats are')} booked and nobody can get in yet.`
                    : e.detail ?? 'Open the event to see who is affected.'}
                  to={to}
                  dismiss={control(noLink ? `missing joining link for ${e.event_name}` : `failing invites for ${e.event_name}`, [e])}
                  actions={[<Button key="open" asChild variant="decision"><Link to={to}>{noLink ? 'Add joining link' : 'See who'}</Link></Button>]}
                />
              );
            })}

            {enquiries.map((e) => {
              const to = `/events/corporate?lead=${encodeURIComponent(e.id)}`;
              return (
                <NeedsYouRow
                  key={e.id}
                  needs
                  label={label('Events', 'New lead', timeAgo(e.created_at))}
                  title={`${e.company} wants an event${e.team_size ? ` for ${count(e.team_size, 'person', 'people')}` : ''}`}
                  text={enquirySummary(e)}
                  to={to}
                  dismiss={control(`new lead from ${e.company}`, [e])}
                  actions={[<Button key="open" asChild variant="decision"><Link to={to}>Open lead</Link></Button>]}
                />
              );
            })}

            {followUps && (
              <NeedsYouRow
                needs
                label={label('Events', 'Corporate')}
                title={followUpsTitle(followUps)}
                text={followUpsDetails(followUps)}
                to="/events/corporate"
                dismiss={control('corporate follow-ups', [followUps])}
                actions={[<Button key="open" asChild variant="decision"><Link to="/events/corporate">Open follow-ups</Link></Button>]}
              />
            )}

            {instagram && (
              <NeedsYouRow
                needs
                label={label('People', 'Instagram')}
                title={`${instagram.count} Instagram ${instagram.count === 1 ? 'chat needs' : 'chats need'} a reply`}
                text={[
                  instagram.names.length > 0
                    ? instagram.names.map((n) => `@${n}`).join(', ')
                      + (instagram.count > instagram.names.length ? ` +${instagram.count - instagram.names.length}` : '')
                    : '',
                  waitingFor(instagram.oldest_since),
                ].filter(Boolean).join(' · ')}
                to="/people/instagram"
                dismiss={control('Instagram chats', [instagram])}
                actions={[<Button key="open" asChild variant="decision"><Link to="/people/instagram">Open Instagram chats</Link></Button>]}
              />
            )}

            {waitlistGroups.map((g, idx) => {
              const first = g.entries[0];
              const firstInLine = first?.name?.trim() || (first ? formatPhoneDisplay(first.phone) : null);
              const hasOpenSpots = g.spots_open > 0;
              const emphasize = hasOpenSpots || (orangeFirstWaitlist && idx === 0);
              const to = `/people/waitlist?event_id=${encodeURIComponent(g.event_id)}`;
              const asking = `Asking for ${count(g.total_seats, 'seat')}`;
              return (
                <NeedsYouRow
                  key={`wl-${g.event_id}`}
                  needs={emphasize}
                  label={label('People', 'Waitlist', hasOpenSpots ? `${count(g.spots_open, 'spot')} open` : '')}
                  title={`${count(g.count, 'person', 'people')} on the waitlist for ${g.event_name}`}
                  text={hasOpenSpots
                    ? `${count(g.spots_open, 'spot')} opened up.${firstInLine ? ` First in line: ${firstInLine} (${count(first.seats, 'seat')}).` : ''}`
                    : g.suggested_event
                      ? `${asking} · Still full — offer ${g.suggested_event.name} on ${formatShortDate(g.suggested_event.date)}.`
                      : `${asking}${firstInLine ? ` · First in line: ${firstInLine}.` : '.'}`}
                  to={to}
                  dismiss={control(`waitlist for ${g.event_name}`, [g])}
                  actions={[
                    <Button key="open" asChild variant={emphasize ? 'decision' : 'outline'}>
                      <Link to={to}>{hasOpenSpots ? 'Seat from waitlist' : 'Open waitlist'}</Link>
                    </Button>,
                  ]}
                />
              );
            })}

            {members.length === 1 && members.map((m) => (
              <NeedsYouRow
                key={m.id}
                label={label('People', 'Guild', formatDayLabel(m.paid_at))}
                title={memberTitle(m)}
                text={memberPlan(m)}
                to={`/people/guild/${m.id}`}
                dismiss={control(`${m.renewed ? 'renewal by' : 'new member'} ${firstNameOf(m.name)}`, [m])}
                actions={[
                  <Button key="hello" asChild variant="outline">
                    <a
                      href={whatsappDirectUrl(m.phone, m.renewed
                        ? `Hi ${firstNameOf(m.name, 'there')}, thanks for renewing your Guild membership! See you at the next event.`
                        : `Hi ${firstNameOf(m.name, 'there')}, welcome to the BGC Guild! See you at the next event.`)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Say hello on WhatsApp
                    </a>
                  </Button>,
                ]}
              />
            ))}
            {members.length > 1 && (
              <NeedsYouFold
                storageKey="admin.needsYou.membersOpen"
                label={label('People', 'Guild')}
                title={`${members.length} new Guild memberships`}
                text={`${listOf([
                  ...members.slice(0, 2).map((m) => firstNameOf(m.name)),
                  ...(members.length > 2 ? [`${members.length - 2} more`] : []),
                ])}, since ${formatDayLabel(members[members.length - 1].paid_at)}`}
                dismiss={control(`${members.length} new Guild memberships`, members)}
              >
                {members.map((m) => (
                  <NeedsYouFoldItem
                    key={m.id}
                    to={`/people/guild/${m.id}`}
                    title={m.name || formatPhoneDisplay(m.phone)}
                    text={(
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#CDBFA9]" style={m.plan_color ? { background: m.plan_color } : undefined} aria-hidden="true" />
                        {m.renewed ? 'Renewed, ' : ''}{memberPlan(m)}
                      </span>
                    )}
                  />
                ))}
              </NeedsYouFold>
            )}

            {/* A single event has nothing to open, so it links straight there. */}
            {dropOffGroups.length === 1 && dropOffGroups.map((g) => (
              <NeedsYouRow
                key={`do-${g.event_id}`}
                label={label('People', 'Drop-offs')}
                title={`${count(dropOffCount(g), 'person', 'people')} stopped booking ${g.event_name}`}
                text={dropOffDetails(g)}
                to={dropOffsHref(g.event_id)}
                dismiss={control(`drop-offs for ${g.event_name}`, [g])}
              />
            ))}
            {dropOffGroups.length > 1 && (
              <NeedsYouFold
                storageKey="admin.needsYou.dropOffsOpen"
                label={label('People', 'Drop-offs')}
                title={count(dropOffTotal(dropOffGroups), 'drop-off')}
                text={[
                  `Across ${dropOffGroups.length} events`,
                  dropOffGroups.some((g) => checkoutCount(g) > 0)
                    ? `${dropOffGroups.reduce((sum, g) => sum + checkoutCount(g), 0)} reached checkout`
                    : '',
                ].filter(Boolean).join(' · ')}
                dismiss={control(count(dropOffTotal(dropOffGroups), 'drop-off'), dropOffGroups)}
              >
                {dropOffGroups.map((g) => (
                  <NeedsYouFoldItem
                    key={g.event_id}
                    to={dropOffsHref(g.event_id)}
                    title={g.event_name}
                    text={dropOffDetails(g)}
                    end={(
                      <span className="sg text-[18px] font-bold text-[#1A1A1A]">
                        {dropOffCount(g)}
                        <span className="sr-only"> {dropOffCount(g) === 1 ? 'drop-off' : 'drop-offs'}</span>
                      </span>
                    )}
                  />
                ))}
              </NeedsYouFold>
            )}
          </div>
        </section>
      )}

      <DismissMoneyDialog
        asking={asking}
        onKeep={() => setAsking(null)}
        onDismiss={(need) => {
          setAsking(null);
          void dismiss([need]);
        }}
      />

      <DismissedSheet
        open={sheetOpen && dismissed.length > 0}
        items={dismissed}
        onClose={() => setSheetOpen(false)}
        onPutBack={(list) => {
          if (dismissed.length === 1) setSheetOpen(false);
          void putBack(list);
        }}
      />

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
