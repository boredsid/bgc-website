import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { PLAN_COLUMNS } from '../guild-plans';
import { isAbandonedCheckoutRegistration, isCheckoutLeadStep } from '../lead-steps';
import { releaseExpiredPaymentHolds } from '../payment-holds';
import { eventDateIst, today as todayIst } from '../guild';
import { listWaitingChats, summariseWaitingChats, type WaitingChat } from './instagram-inbox';
import {
  applyDismissal, disputeState, isNewSince, loadDismissals, loadDueFollowUps, loadFailedRefunds, loadNewEnquiries, loadNewMembers,
  newest, shortHash, type NeedKey,
} from './needs-you';
import { loadOnlineEventNeeds } from './online-needs';

/** The parts of Needs you that can fail on their own. Admin names these in "Couldn't check". */
export type NeedCheck =
  | 'late_payments' | 'refunds' | 'disputes' | 'online_events' | 'enquiries' | 'corporate_followups'
  | 'instagram' | 'waitlist' | 'memberships' | 'drop_offs';

function shortPlanName(plan: { name?: string | null } | null | undefined, tier: string | null | undefined): string {
  if (plan?.name) return plan.name;
  if (!tier) return 'Guild';
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export interface EventRow {
  id: string; name: string; date: string; end_date: string | null; is_all_day: boolean;
  ends_at: string; venue_name: string | null; venue_area: string | null;
  capacity: number; price: number; description: string | null; price_includes: string | null;
  is_published: boolean; created_at: string; is_online?: boolean;
  externally_managed: boolean; external_registration_url: string | null;
  custom_questions: Array<{ id: string; label: string; type: string; required: boolean; options?: Array<{ value: string }> }> | null;
}

export interface RegRow {
  id: string;
  user_id: string | null;
  seats: number;
  payment_status: 'pending' | 'confirmed' | 'cancelled';
  custom_answers: Record<string, string | boolean> | null;
  is_community_host?: boolean;
  total_amount?: number;
}

export type QuestionSummary =
  | { type: 'select' | 'radio'; counts: Record<string, number> }
  | { type: 'checkbox'; yes: number; no: number }
  | { type: 'text'; count: number; answers: string[] };

export interface SummaryCard {
  event: EventRow;
  totals: { pending: number; confirmed: number; cancelled: number };
  guild_member_count: number;
  host_count: number;
  capacity_used: number;
  paid_so_far: number;
  custom_question_summary: Record<string, QuestionSummary>;
}

export function aggregateRegistrations(event: EventRow, regs: RegRow[], guildUserIds: Set<string>): SummaryCard {
  const totals = { pending: 0, confirmed: 0, cancelled: 0 };
  let capacity_used = 0;
  let guild_member_count = 0;
  let host_count = 0;
  let paid_so_far = 0;
  const cqs: Record<string, QuestionSummary> = {};

  for (const q of event.custom_questions || []) {
    if (q.type === 'select' || q.type === 'radio') {
      cqs[q.id] = { type: q.type as 'select' | 'radio', counts: {} };
    } else if (q.type === 'checkbox') {
      cqs[q.id] = { type: 'checkbox', yes: 0, no: 0 };
    } else if (q.type === 'text') {
      cqs[q.id] = { type: 'text', count: 0, answers: [] };
    }
  }

  for (const r of regs) {
    // totals = seats per status (not row count). capacity_used and
    // custom-question aggregation count every non-cancelled seat — pending
    // seats are real holds. guild_member_count and host_count stay
    // confirmed-only.
    totals[r.payment_status] += r.seats;
    if (r.payment_status === 'cancelled') continue;
    capacity_used += r.seats;

    if (r.payment_status === 'confirmed') {
      paid_so_far += Number(r.total_amount ?? 0);
    }

    if (r.payment_status === 'confirmed' && r.user_id && guildUserIds.has(r.user_id)) {
      guild_member_count += r.seats;
    }
    if (r.payment_status === 'confirmed' && r.is_community_host) {
      host_count += r.seats;
    }

    for (const q of event.custom_questions || []) {
      const a = r.custom_answers?.[q.id];
      const summary = cqs[q.id];
      if (!summary) continue;
      if (summary.type === 'select' || summary.type === 'radio') {
        if (typeof a === 'string' && a) summary.counts[a] = (summary.counts[a] || 0) + r.seats;
      } else if (summary.type === 'checkbox') {
        if (a === true) summary.yes += r.seats;
        else summary.no += r.seats;
      } else if (summary.type === 'text') {
        if (typeof a === 'string' && a.trim()) {
          summary.count++;
          summary.answers.push(a);
        }
      }
    }
  }

  return { event, totals, guild_member_count, host_count, capacity_used, paid_so_far, custom_question_summary: cqs };
}

export async function handleSummary(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);
  const now = new Date();
  const nowIso = now.toISOString();

  // Split on ends_at, not date, so an event that is part-way through its run
  // stays under "upcoming" instead of jumping to past at its start time.
  const { data: upcomingEvents, error: ueErr } = await supabase
    .from('events').select('*').gte('ends_at', nowIso).order('date', { ascending: true });
  if (ueErr) return jsonResponse({ error: 'Failed to load events' }, 500);

  const { data: pastEvents, error: peErr } = await supabase
    .from('events').select('*').lt('ends_at', nowIso).order('date', { ascending: false }).limit(5);
  if (peErr) return jsonResponse({ error: 'Failed to load events' }, 500);

  const allEvents = [...(upcomingEvents || []), ...(pastEvents || [])];
  const eventIds = allEvents.map((e: any) => e.id);

  let regs: any[] = [];
  if (eventIds.length > 0) {
    const { data: rData, error: rErr } = await supabase
      .from('registrations')
      .select('id, event_id, user_id, phone, seats, total_amount, payment_status, cancellation_reason, razorpay_payment_id, source, custom_answers, is_community_host')
      .in('event_id', eventIds);
    if (rErr) return jsonResponse({ error: 'Failed to load registrations' }, 500);
    regs = (rData || []).filter((r: any) => !isAbandonedCheckoutRegistration(r));
  }

  const today = nowIso.split('T')[0];
  const sevenDaysAhead = new Date(now.getTime() + 7 * 86400_000).toISOString().split('T')[0];
  const fourteenDaysAgoIso = new Date(now.getTime() - 14 * 86400_000).toISOString();

  // Home must load whatever state these are in, but it has to say what is missing:
  // an empty list that failed to load would read as "All clear".
  const unchecked = new Set<NeedCheck>();
  async function check<T>(name: NeedCheck, work: Promise<T>, fallback: T): Promise<T> {
    try {
      return await work;
    } catch (err) {
      console.error(`[summary] could not check ${name}`, err);
      unchecked.add(name);
      return fallback;
    }
  }
  function rowsOf(name: NeedCheck, res: { data: unknown; error: { message: string } | null }): Array<any> {
    if (res.error) {
      console.error(`[summary] could not check ${name}`, res.error);
      unchecked.add(name);
    }
    return (res.data ?? []) as Array<any>;
  }

  const [
    membersRes,
    pendingGuildRes,
    pendingRegRes,
    attentionRes,
    disputesRes,
    recentRegsRes,
    recentGuildRes,
    openLeadsRes,
    openWaitlistRes,
    usersCountRes,
    hostsCountRes,
    unusedPromosRes,
    gamesRes,
    waitingChats,
    failedRefunds,
    newEnquiries,
    dueFollowUps,
    newMembers,
  ] = await Promise.all([
    supabase
      .from('guild_path_members')
      .select(`id, user_id, tier, expires_at, never_expires, source, users:user_id(name, phone), plan:guild_plans(${PLAN_COLUMNS})`)
      .eq('status', 'paid')
      .gte('expires_at', today),
    supabase.from('guild_path_members').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    supabase.from('registrations').select('id', { count: 'exact', head: true }).eq('payment_status', 'pending'),
    supabase
      .from('razorpay_payments')
      .select('id, razorpay_payment_id, amount_paise, convenience_fee_paise, method, acquirer_rrn, attention_reason, created_at, registration_id, guild_member_id, manual_link_id, registrations(id, name, phone, seats, total_amount, payment_status, event_id, events(id, name, date, venue_name, capacity)), guild_path_members(id, tier, amount, status, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .eq('needs_attention', true)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('razorpay_disputes')
      .select('id, razorpay_dispute_id, razorpay_payment_id, amount_paise, phase, reason_code, status, respond_by, created_at, registration_id, guild_member_id, registrations(id, name, phone, event_id, events(name)), guild_path_members(id, tier, users:user_id(name, phone))')
      .not('status', 'in', '("won","lost","closed")')
      .order('respond_by', { ascending: true })
      .limit(100),
    supabase
      .from('registrations')
      .select('id, name, phone, seats, total_amount, discount_applied, is_community_host, payment_provider, payment_status, created_at, event_id, events(name)')
      .eq('payment_status', 'confirmed')
      .order('created_at', { ascending: false })
      .limit(6),
    supabase
      .from('guild_path_members')
      .select(`id, user_id, tier, amount, source, never_expires, payment_provider, created_at, users:user_id(name, phone), plan:guild_plans(${PLAN_COLUMNS})`)
      .eq('status', 'paid')
      .eq('never_expires', false)
      .order('created_at', { ascending: false })
      .limit(10),
    supabase
      .from('leads')
      .select('id, phone, name, seats, event_id, last_step, checkout_amount_inr, payment_error, waitlist_at, created_at, events(id, name, date, ends_at, capacity, is_published)')
      .is('converted_at', null)
      .is('junk_at', null)
      .is('waitlist_at', null)
      .gte('created_at', fourteenDaysAgoIso)
      .order('created_at', { ascending: false })
      .limit(200),
    supabase
      .from('leads')
      .select('id, phone, name, email, seats, event_id, waitlist_at, created_at, events(id, name, date, ends_at, capacity, is_published)')
      .is('converted_at', null)
      .is('junk_at', null)
      .not('waitlist_at', 'is', null)
      .order('waitlist_at', { ascending: true })
      .limit(200),
    supabase.from('users').select('id', { count: 'exact', head: true }),
    supabase.from('users').select('id', { count: 'exact', head: true }).eq('is_community_host', true),
    supabase.from('user_promos').select('id', { count: 'exact', head: true }).gt('remaining_uses', 0),
    supabase.from('games').select('id, owned_by, currently_with'),
    check<WaitingChat[]>('instagram', listWaitingChats(supabase), []),
    check('refunds', loadFailedRefunds(supabase), []),
    check('enquiries', loadNewEnquiries(supabase), []),
    check('corporate_followups', loadDueFollowUps(supabase, todayIst()), []),
    check('memberships', loadNewMembers(supabase, fourteenDaysAgoIso), []),
  ]);

  const activeMembers = (membersRes.data || []) as Array<any>;
  const guildIds = new Set<string>(activeMembers.map((m) => m.user_id));

  function buildCards(events: any[]): SummaryCard[] {
    return events.map((e) => {
      const eventRegs = regs.filter((r: any) => r.event_id === e.id) as RegRow[];
      return aggregateRegistrations(e as EventRow, eventRegs, guildIds);
    });
  }

  const upcomingCards = buildCards(upcomingEvents || []);
  const pastCards = buildCards(pastEvents || []);

  const upcomingById = new Map(upcomingCards.map((c) => [c.event.id, c]));

  // Enrich late payments with exact taken/capacity counts for "Seat Ananya (41 of 40)"
  const latePayments = rowsOf('late_payments', attentionRes).map((p) => {
    const evId = p.registrations?.event_id;
    const card = evId ? upcomingById.get(evId) : null;
    return {
      ...p,
      event_capacity: card?.event.capacity ?? p.registrations?.events?.capacity ?? null,
      event_taken: card?.capacity_used ?? null,
      // Shown on this row and not as a second one.
      failed_refund: failedRefunds.find((r) => r.razorpay_payment_id === p.razorpay_payment_id) ?? null,
    };
  });

  const heldPayments = new Set(latePayments.map((p) => p.razorpay_payment_id));
  const refundsToRetry = failedRefunds.filter((r) => !heldPayments.has(r.razorpay_payment_id));

  const openDisputes = rowsOf('disputes', disputesRes);

  // Group unconverted drop-offs AND active waitlists separately by upcoming event
  // for "Needs you". Exclude drop-offs whose (phone, event_id) currently holds an
  // active pending/confirmed registration (mid-checkout), and only include
  // waitlists for events that haven't ended yet.
  const activeRegKeys = new Set<string>(
    regs
      .filter((r: any) => r.payment_status !== 'cancelled' && r.phone && r.event_id)
      .map((r: any) => `${r.phone}|${r.event_id}`),
  );
  const leadsList = rowsOf('drop_offs', openLeadsRes);
  const nowMs = now.getTime();
  const activeWaitlist = rowsOf('waitlist', openWaitlistRes).filter((l) => {
    if (!l.waitlist_at) return false;
    const endIso = l.events?.ends_at || l.events?.date;
    return Boolean(endIso && Date.parse(endIso) >= nowMs);
  });
  const waitlistCount = activeWaitlist.length;
  const openDropOffs = leadsList.filter(
    (l) => !l.waitlist_at && !activeRegKeys.has(`${l.phone}|${l.event_id}`),
  );

  const dropOffMap = new Map<string, { event_id: string; event_name: string; event_date: string; is_full: boolean; checkout_count: number; leads: Array<{ id: string; name: string | null; phone: string; seats: number | null; last_step: string | null; created_at: string }> }>();
  for (const lead of openDropOffs) {
    if (!lead.event_id || !lead.events) continue;
    const card = upcomingById.get(lead.event_id);
    if (!card || !card.event.is_published) continue;
    const isFull = card.event.capacity > 0 && card.capacity_used >= card.event.capacity;
    let group = dropOffMap.get(lead.event_id);
    if (!group) {
      group = {
        event_id: lead.event_id,
        event_name: card.event.name,
        event_date: card.event.date,
        is_full: isFull,
        checkout_count: 0,
        leads: [],
      };
      dropOffMap.set(lead.event_id, group);
    }
    if (isCheckoutLeadStep(lead.last_step)) group.checkout_count += 1;
    group.leads.push({
      id: lead.id,
      name: lead.name ?? null,
      phone: lead.phone,
      seats: lead.seats ?? null,
      last_step: lead.last_step ?? null,
      created_at: lead.created_at,
    });
  }

  const waitlistMap = new Map<string, {
    event_id: string;
    event_name: string;
    event_date: string;
    is_full: boolean;
    spots_open: number;
    total_seats: number;
    entries: Array<{
      id: string;
      name: string | null;
      phone: string;
      email: string | null;
      seats: number;
      waitlist_at: string;
      created_at: string;
    }>;
  }>();
  for (const wl of activeWaitlist) {
    if (!wl.event_id || !wl.events) continue;
    const card = upcomingById.get(wl.event_id);
    if (!card || !card.event.is_published) continue;
    const isFull = card.event.capacity > 0 && card.capacity_used >= card.event.capacity;
    const spotsOpen = card.event.capacity > 0 ? Math.max(0, card.event.capacity - card.capacity_used) : 0;
    const seats = Number(wl.seats) > 0 ? Number(wl.seats) : 1;
    let group = waitlistMap.get(wl.event_id);
    if (!group) {
      group = {
        event_id: wl.event_id,
        event_name: card.event.name,
        event_date: card.event.date,
        is_full: isFull,
        spots_open: spotsOpen,
        total_seats: 0,
        entries: [],
      };
      waitlistMap.set(wl.event_id, group);
    }
    group.total_seats += seats;
    group.entries.push({
      id: wl.id,
      name: wl.name ?? null,
      phone: wl.phone,
      email: wl.email ?? null,
      seats,
      waitlist_at: wl.waitlist_at,
      created_at: wl.created_at,
    });
  }

  // Find next published upcoming event with free seats as a follow-up suggestion when an event is full.
  const nextAvailableEvent = upcomingCards.find(
    (c) => c.event.is_published && !c.event.externally_managed && c.event.capacity > 0 && c.capacity_used < c.event.capacity,
  );

  const waitlistGroups = [...waitlistMap.values()]
    .sort((a, b) => {
      if ((a.spots_open > 0) !== (b.spots_open > 0)) return a.spots_open > 0 ? -1 : 1;
      return a.event_date.localeCompare(b.event_date);
    })
    .map((g) => ({
      ...g,
      count: g.entries.length,
      suggested_event: g.is_full && nextAvailableEvent && nextAvailableEvent.event.id !== g.event_id
        ? { id: nextAvailableEvent.event.id, name: nextAvailableEvent.event.name, date: nextAvailableEvent.event.date }
        : null,
    }));

  const dropOffGroups = [...dropOffMap.values()]
    .sort((a, b) => a.event_date.localeCompare(b.event_date))
    .map((g) => ({
      ...g,
      count: g.leads.length,
      suggested_event: g.is_full && nextAvailableEvent && nextAvailableEvent.event.id !== g.event_id
        ? { id: nextAvailableEvent.event.id, name: nextAvailableEvent.event.name, date: nextAvailableEvent.event.date }
        : null,
    }));

  // Ending Guild memberships (paid, not host perk, expiring within 7 days)
  const endingGuildMembers = activeMembers
    .filter((m) => !m.never_expires && m.source !== 'community_host' && m.expires_at >= today && m.expires_at <= sevenDaysAhead)
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at))
    .map((m) => ({
      id: m.id,
      user_id: m.user_id,
      user_name: m.users?.name ?? null,
      user_phone: m.users?.phone ?? '',
      tier: m.tier,
      plan_label: shortPlanName(m.plan, m.tier),
      plan_color: m.plan?.color ?? null,
      expires_at: m.expires_at,
    }));

  // Latest bookings feed (confirmed registrations + paid guild purchases)
  const latestBookings = [
    ...((recentRegsRes.data || []) as Array<any>).map((r) => ({
      kind: 'registration' as const,
      id: r.id,
      name: r.name,
      seats: r.seats,
      amount: r.total_amount,
      event_name: r.events?.name ?? 'Event',
      discount_applied: r.discount_applied ?? null,
      is_community_host: !!r.is_community_host,
      payment_provider: r.payment_provider ?? null,
      created_at: r.created_at,
    })),
    ...((recentGuildRes.data || []) as Array<any>)
      .filter((g) => !g.never_expires && g.source !== 'community_host' && g.source !== 'legacy')
      .slice(0, 6)
      .map((g) => ({
        kind: 'guild' as const,
        id: g.id,
        name: g.users?.name || g.users?.phone || 'Member',
        seats: null,
        amount: g.amount,
        event_name: shortPlanName(g.plan, g.tier),
        discount_applied: null,
        is_community_host: false,
        payment_provider: g.payment_provider ?? null,
        created_at: g.created_at,
      })),
  ]
    .filter((item) => Boolean(item.created_at))
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
    .slice(0, 6);

  // Count games out vs total
  const allGames = (gamesRes.data || []) as Array<{ id: string; owned_by: string | null; currently_with: string | null }>;
  const gamesOut = allGames.filter((g) => {
    const h = (g.currently_with ?? '').trim();
    if (!h || h.toLowerCase() === 'bgc') return false;
    const o = (g.owned_by ?? '').trim();
    if (o && h.toLowerCase() === o.toLowerCase()) return false;
    return true;
  }).length;

  const activePaidGuildCount = activeMembers.filter((m) => !m.never_expires && m.source !== 'community_host').length;

  const onlineNeeds = await check('online_events', loadOnlineEventNeeds(supabase, upcomingCards, nowMs), null);

  // ---------- Needs you ----------
  // Dismissed items are marked, never removed: the event page, guest list,
  // events list and Drop-offs page read these same lists and must show everything.
  const keyed = <T,>(items: T[], keyOf: (item: T) => NeedKey) => items.map((item) => ({ item, need: keyOf(item) }));

  const lateKeys = keyed(latePayments, (p) => ({
    key: `late_payment:${p.id}`, seen_at: p.created_at, state: p.failed_refund?.razorpay_refund_id ?? '',
  }));
  const refundKeys = keyed(refundsToRetry, (r) => ({ key: `refund:${r.razorpay_refund_id}`, seen_at: r.created_at, state: '' }));
  const disputeKeys = keyed(openDisputes, (d) => ({ key: `dispute:${d.id}`, seen_at: d.created_at, state: disputeState(d, nowMs) }));
  const calendarKey: NeedKey | null = onlineNeeds?.calendar_disconnected
    ? { key: 'online_calendar', seen_at: null, state: onlineNeeds.calendar_connected_at ?? 'never' }
    : null;
  const onlineKeys = keyed(onlineNeeds?.events ?? [], (e) => (e.problem === 'no_link'
    ? { key: `online_link:${e.event_id}`, seen_at: null, state: eventDateIst(e.event_date) <= todayIst() ? 'today' : '' }
    : { key: `online_invites:${e.event_id}`, seen_at: null, state: shortHash(e.detail ?? '') }));
  const enquiryKeys = keyed(newEnquiries, (e) => ({ key: `enquiry:${e.id}`, seen_at: e.created_at, state: '' }));
  const followUpsKey: NeedKey | null = dueFollowUps.length > 0
    ? { key: 'corporate_followups', seen_at: newest(dueFollowUps.map((f) => f.due_at)), state: '' }
    : null;
  const instagramKey: NeedKey | null = waitingChats.length > 0
    ? { key: 'instagram', seen_at: newest(waitingChats.map((c) => c.needs_human_since)), state: '' }
    : null;
  const waitlistKeys = keyed(waitlistGroups, (g) => ({
    key: `waitlist:${g.event_id}`, seen_at: newest(g.entries.map((w) => w.waitlist_at)), state: g.spots_open > 0 ? 'open' : '',
  }));
  const memberKeys = keyed(newMembers, (m) => ({ key: `member:${m.id}`, seen_at: m.paid_at, state: '' }));
  const dropOffKeys = keyed(dropOffGroups, (g) => ({
    key: `drop_offs:${g.event_id}`, seen_at: newest(g.leads.map((l) => l.created_at)), state: '',
  }));

  const dismissals = await loadDismissals(supabase, [
    ...[lateKeys, refundKeys, disputeKeys, onlineKeys, enquiryKeys, waitlistKeys, memberKeys, dropOffKeys]
      .flatMap((list) => (list as Array<{ need: NeedKey }>).map((k) => k.need.key)),
    ...(calendarKey ? [calendarKey.key] : []),
    ...(instagramKey ? [instagramKey.key] : []),
    ...(followUpsKey ? [followUpsKey.key] : []),
  ]);
  const needOf = (key: NeedKey) => applyDismissal(key, dismissals.get(key.key));
  const marked = <T extends object>(list: Array<{ item: T; need: NeedKey }>) =>
    list.map(({ item, need }) => ({ ...item, need: needOf(need) }));
  const showing = (list: Array<{ need: { dismissed: unknown } }>) => list.filter((i) => !i.need.dismissed).length;

  const needLatePayments = marked<any>(lateKeys);
  const needRefunds = marked(refundKeys);
  const needDisputes = marked<any>(disputeKeys);
  const needOnline = marked(onlineKeys);
  const needEnquiries = marked(enquiryKeys);
  const needWaitlist = marked(waitlistKeys);
  const needMembers = marked(memberKeys);
  // After a dismissal, Needs you counts only the people who dropped off since.
  const needDropOffs = marked(dropOffKeys).map((g) => {
    const fresh = g.need.dismissed ? g.leads : g.leads.filter((l) => isNewSince(l.created_at, dismissals.get(g.need.key)));
    return { ...g, fresh_count: fresh.length, fresh_checkout_count: fresh.filter((l) => isCheckoutLeadStep(l.last_step)).length };
  });
  const calendarNeed = calendarKey && needOf(calendarKey);
  const followUpsNeed = followUpsKey && needOf(followUpsKey);
  const freshFollowUps = followUpsNeed?.dismissed
    ? dueFollowUps
    : dueFollowUps.filter((f) => isNewSince(f.due_at, dismissals.get('corporate_followups')));
  const instagramNeed = instagramKey && needOf(instagramKey);
  const freshChats = instagramNeed?.dismissed
    ? waitingChats
    : waitingChats.filter((c) => isNewSince(c.needs_human_since, dismissals.get('instagram')));
  const instagramChats = instagramNeed && { ...summariseWaitingChats(freshChats)!, need: instagramNeed };

  const moneyNeedsCount = showing(needLatePayments) + showing(needRefunds) + showing(needDisputes);
  // Admin folds memberships into one row, and every event's drop-offs into another, so each counts once.
  const peopleNeedsCount = showing(needWaitlist)
    + (showing(needMembers) > 0 ? 1 : 0)
    + (showing(needDropOffs) > 0 ? 1 : 0)
    + (instagramNeed && !instagramNeed.dismissed ? 1 : 0);
  const eventsOnlyCount = showing(needOnline) + (calendarNeed && !calendarNeed.dismissed ? 1 : 0) + showing(needEnquiries)
    // Every follow-up is one row: a round of emails can make dozens fall due on one day.
    + (followUpsNeed && !followUpsNeed.dismissed ? 1 : 0);

  return jsonResponse({
    upcoming: upcomingCards,
    past: pastCards,
    pending_guild_count: pendingGuildRes.count ?? 0,
    pending_registration_count: pendingRegRes.count ?? 0,
    needs_you: {
      total: moneyNeedsCount + peopleNeedsCount + eventsOnlyCount,
      late_payments: needLatePayments,
      failed_refunds: needRefunds,
      disputes: needDisputes,
      online_events: onlineNeeds && {
        calendar_disconnected: onlineNeeds.calendar_disconnected, calendar_need: calendarNeed, events: needOnline,
      },
      enquiries: needEnquiries,
      corporate_follow_ups: followUpsNeed && {
        count: freshFollowUps.length,
        companies: freshFollowUps.slice(0, 3).map((f) => f.company),
        oldest_due: freshFollowUps[0]?.next_follow_up_on ?? null,
        need: followUpsNeed,
      },
      instagram_chats: instagramChats,
      waitlist_groups: needWaitlist,
      new_members: needMembers,
      drop_off_groups: needDropOffs,
      unchecked: [...unchecked],
      rooms: {
        // A late payment for a booking is also shown on its event.
        events: showing(needLatePayments.filter((p) => Boolean(p.registration_id))) + eventsOnlyCount,
        people: peopleNeedsCount,
        money: moneyNeedsCount,
      },
    },
    latest_bookings: latestBookings,
    ending_guild_members: endingGuildMembers,
    counts: {
      users_total: usersCountRes.count ?? 0,
      active_guild_paid: activePaidGuildCount,
      community_hosts: hostsCountRes.count ?? 0,
      open_drop_offs: openDropOffs.length,
      waitlist_count: waitlistCount,
      unused_giveaways: unusedPromosRes.count ?? 0,
      total_games: allGames.length,
      games_out: gamesOut,
    },
  });
}
