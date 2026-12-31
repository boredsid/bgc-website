import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { PLAN_COLUMNS } from '../guild-plans';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';

// Home → Needs you: what the newer callouts are made of, and dismissing any of
// them. summary.ts builds the response.

// ---------- Dismissing ----------

/** What a callout is about, and how to tell later that something new has happened to it. */
export interface NeedKey {
  key: string;
  /** The newest thing in it. Null when it has no time of its own and only `state` matters. */
  seen_at: string | null;
  /** Anything else that should bring it back when it changes. Empty when nothing should. */
  state: string;
}

export interface Need extends NeedKey {
  dismissed: { by: string; at: string } | null;
}

export interface Dismissal {
  item_key: string;
  seen_at: string;
  seen_state: string;
  dismissed_by: string;
  dismissed_at: string;
}

/** A dismissed callout stays hidden until something in it is newer, or its state changes. */
export function applyDismissal(item: NeedKey, row: Dismissal | undefined): Need {
  const nothingNew = row
    && (!item.seen_at || Date.parse(item.seen_at) <= Date.parse(row.seen_at))
    && (!item.state || item.state === row.seen_state);
  return { ...item, dismissed: row && nothingNew ? { by: row.dismissed_by, at: row.dismissed_at } : null };
}

export function isNewSince(iso: string, row: Dismissal | undefined): boolean {
  return !row || Date.parse(iso) > Date.parse(row.seen_at);
}

/** The latest of some timestamps, unchanged so it keeps the database's precision. */
export function newest(times: string[]): string | null {
  return times.reduce<string | null>((a, b) => (a && Date.parse(a) >= Date.parse(b) ? a : b), null);
}

/** Short and stable, for states built from text that could hold someone's address. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

const DISPUTE_DUE_SOON_MS = 2 * 86_400_000;

/** Comes back when the stage or deadline changes, and again two days before the deadline. */
export function disputeState(d: { phase: string | null; respond_by: string | null }, now: number): string {
  const due = d.respond_by ? Date.parse(d.respond_by) : NaN;
  return [d.phase ?? '', Number.isNaN(due) ? '' : due, due - now <= DISPUTE_DUE_SOON_MS ? 'due' : ''].join('|');
}

/** Reads only the rows asked for, so the 1,000-row limit never matters. If it can't, nothing is hidden. */
export async function loadDismissals(supabase: SupabaseClient, keys: string[]): Promise<Map<string, Dismissal>> {
  const found = new Map<string, Dismissal>();
  try {
    for (let i = 0; i < keys.length; i += 100) {
      const { data, error } = await supabase
        .from('needs_you_dismissals')
        .select('item_key, seen_at, seen_state, dismissed_by, dismissed_at')
        .in('item_key', keys.slice(i, i + 100));
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as Dismissal[]) found.set(row.item_key, row);
    }
    return found;
  } catch (err) {
    console.error('[needs-you] could not read dismissals', err);
    return new Map();
  }
}

const KEY_RE = /^(?:(?:late_payment|refund|dispute|online_link|online_invites|enquiry|waitlist|member|drop_offs):[A-Za-z0-9_-]{1,80}|online_calendar|instagram|corporate_followups)$/;
const MAX_ITEMS = 100;
/** The database's clock can be slightly ahead of the Worker's. */
const CLOCK_SLACK_MS = 5 * 60_000;

async function readList(request: Request, field: string): Promise<unknown[] | null> {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const list = body?.[field];
  return Array.isArray(list) && list.length > 0 && list.length <= MAX_ITEMS ? list : null;
}

/** POST /api/admin/needs-you/dismiss { items: [{ key, seen_at, state }] } */
export async function handleDismissNeeds(request: Request, env: Env, email: string): Promise<Response> {
  const items = await readList(request, 'items');
  if (!items) return jsonResponse({ error: 'Nothing to dismiss' }, 400);

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const rows = new Map<string, Dismissal>();
  for (const raw of items as Array<Partial<NeedKey> | null>) {
    const { key, seen_at = null, state = '' } = raw ?? {};
    const seen = seen_at === null ? now : typeof seen_at === 'string' ? Date.parse(seen_at) : NaN;
    if (typeof key !== 'string' || !KEY_RE.test(key) || typeof state !== 'string' || state.length > 120
      || Number.isNaN(seen) || seen > now + CLOCK_SLACK_MS) {
      return jsonResponse({ error: 'That can’t be dismissed. Refresh the page and try again.' }, 400);
    }
    rows.set(key, { item_key: key, seen_at: seen_at ?? nowIso, seen_state: state, dismissed_by: email, dismissed_at: nowIso });
  }

  const supabase = getSupabase(env);
  // A page left open since yesterday must not undo a newer dismissal.
  const existing = await loadDismissals(supabase, [...rows.keys()]);
  const toSave = [...rows.values()].filter((r) => {
    const had = existing.get(r.item_key);
    return !had || Date.parse(had.seen_at) <= Date.parse(r.seen_at);
  });
  if (toSave.length > 0) {
    const { error } = await supabase.from('needs_you_dismissals').upsert(toSave, { onConflict: 'item_key' });
    if (error) {
      console.error('[needs-you] dismiss failed', error);
      return jsonResponse({ error: 'Couldn’t dismiss that. Try again.' }, 500);
    }
  }
  return jsonResponse({ ok: true });
}

/** POST /api/admin/needs-you/restore { keys: [...] } */
export async function handleRestoreNeeds(request: Request, env: Env): Promise<Response> {
  const keys = await readList(request, 'keys');
  if (!keys || !keys.every((k) => typeof k === 'string' && KEY_RE.test(k))) {
    return jsonResponse({ error: 'Nothing to put back' }, 400);
  }
  const { error } = await getSupabase(env).from('needs_you_dismissals').delete().in('item_key', keys);
  if (error) {
    console.error('[needs-you] restore failed', error);
    return jsonResponse({ error: 'Couldn’t put that back. Try again.' }, 500);
  }
  return jsonResponse({ ok: true });
}

// ---------- Failed refunds ----------

interface RefundAttempt {
  razorpay_refund_id: string;
  razorpay_payment_id: string;
  amount_paise: number;
  status: string;
  created_at: string;
}

/**
 * The failed refunds nobody has made good. A later refund on the same payment
 * settles the one with the same amount, or as many as it covers. A later
 * failure of the same amount is another go at it, so only the last one is kept.
 */
export function refundsStillOwed<T extends RefundAttempt>(attempts: T[]): T[] {
  const owed = new Map<string, T[]>();
  const inOrder = [...attempts].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const r of inOrder) {
    const list = owed.get(r.razorpay_payment_id) ?? [];
    owed.set(r.razorpay_payment_id, list);
    const same = list.findIndex((o) => o.amount_paise === r.amount_paise);
    if (same >= 0) list.splice(same, 1);
    if (r.status === 'failed') {
      list.push(r);
    } else if (same < 0) {
      let left = r.amount_paise;
      while (list.length > 0 && list[0].amount_paise <= left) left -= list.shift()!.amount_paise;
    }
  }
  return [...owed.values()].flat().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export interface FailedRefund {
  razorpay_refund_id: string;
  razorpay_payment_id: string;
  amount_paise: number;
  /** What can still go back: the failed amount, or less if part of the payment has been refunded since. */
  owed_paise: number;
  refundable_paise: number;
  created_at: string;
  name: string | null;
  phone: string | null;
  /** The event, Guild plan or payment link it was for. */
  item: string | null;
  method: string | null;
  acquirer_rrn: string | null;
}

export async function loadFailedRefunds(supabase: SupabaseClient): Promise<FailedRefund[]> {
  const failed = await supabase
    .from('razorpay_refunds')
    .select('razorpay_refund_id, razorpay_payment_id, amount_paise, status, created_at, razorpay_payments(amount_paise, amount_refunded_paise, method, acquirer_rrn), registrations(name, phone, events(name)), guild_path_members(tier, users:user_id(name, phone), plan:guild_plans(name)), manual_payment_links(title, customer_name, customer_phone)')
    .eq('status', 'failed')
    .order('created_at', { ascending: false })
    .limit(100);
  if (failed.error) throw new Error(failed.error.message);
  const rows = (failed.data ?? []) as any[];
  if (rows.length === 0) return [];

  const later = await supabase
    .from('razorpay_refunds')
    .select('razorpay_refund_id, razorpay_payment_id, amount_paise, status, created_at')
    .in('razorpay_payment_id', [...new Set(rows.map((r) => r.razorpay_payment_id as string))])
    .in('status', ['pending', 'processed']);
  if (later.error) throw new Error(later.error.message);

  return refundsStillOwed([...rows, ...(later.data ?? [])]).flatMap((r) => {
    const pay = r.razorpay_payments;
    const refundable = pay ? Math.max(0, pay.amount_paise - (pay.amount_refunded_paise || 0)) : r.amount_paise;
    if (refundable <= 0) return [];
    const reg = r.registrations;
    const member = r.guild_path_members;
    const link = r.manual_payment_links;
    return [{
      razorpay_refund_id: r.razorpay_refund_id,
      razorpay_payment_id: r.razorpay_payment_id,
      amount_paise: r.amount_paise,
      owed_paise: Math.min(r.amount_paise, refundable),
      refundable_paise: refundable,
      created_at: r.created_at,
      name: reg?.name ?? member?.users?.name ?? link?.customer_name ?? null,
      phone: reg?.phone ?? member?.users?.phone ?? link?.customer_phone ?? null,
      item: reg?.events?.name ?? (member ? `${member.plan?.name ?? 'Guild'} membership` : link?.title ?? null),
      method: pay?.method ?? null,
      acquirer_rrn: pay?.acquirer_rrn ?? null,
    }];
  });
}

// ---------- Corporate leads ----------

/** A company that asked us for an event and hasn't had an answer. */
export interface NewEnquiry {
  id: string;
  company: string;
  /** Null when an admin added the lead without it. */
  team_size: number | null;
  preferred_month: string | null;
  venue: string;
  budget_band: string;
  /** When they last asked: a second form from them counts as new. */
  created_at: string;
}

export async function loadNewEnquiries(supabase: SupabaseClient): Promise<NewEnquiry[]> {
  const { data, error } = await supabase
    .from('corporate_leads')
    .select('id, company, team_size, preferred_month, venue, budget_band, enquired_at, created_at')
    .eq('direction', 'inbound')
    .eq('status', 'new')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<NewEnquiry & { enquired_at: string | null }>)
    .map(({ enquired_at, ...lead }) => ({ ...lead, created_at: enquired_at ?? lead.created_at }));
}

export interface DueFollowUp {
  id: string;
  company: string;
  next_follow_up_on: string;
  /** When it became due: the start of that day, or when someone picked today. */
  due_at: string;
}

/** Leads to chase today or earlier, longest overdue first. `todayIst` is a Bangalore date. */
export async function loadDueFollowUps(supabase: SupabaseClient, todayIst: string): Promise<DueFollowUp[]> {
  const { data, error } = await supabase
    .from('corporate_leads')
    .select('id, company, next_follow_up_on, follow_up_set_at')
    .lte('next_follow_up_on', todayIst)
    .order('next_follow_up_on', { ascending: true })
    .limit(500);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<Omit<DueFollowUp, 'due_at'> & { follow_up_set_at: string | null }>)
    .map(({ follow_up_set_at, ...lead }) => ({
      ...lead,
      due_at: newest([`${lead.next_follow_up_on}T00:00:00+05:30`, ...(follow_up_set_at ? [follow_up_set_at] : [])])!,
    }));
}

// ---------- New Guild memberships ----------

export interface NewMember {
  id: string;
  name: string | null;
  phone: string;
  plan_label: string;
  plan_color: string | null;
  expires_at: string;
  paid_at: string;
  /** They'd paid for a membership before this one. */
  renewed: boolean;
}

/**
 * Bought by the member: on the site, in a chat, or through a payment link.
 * Filtered here and not in the query, because website purchases have an empty
 * `source` and a "not in" filter would drop them.
 */
export function isMemberPurchase(m: {
  source: string | null; payment_provider: string | null; never_expires: boolean | null;
}): boolean {
  if (m.never_expires || m.source === 'community_host' || m.source === 'legacy') return false;
  return !(m.source === 'admin' && m.payment_provider !== 'razorpay');
}

export async function loadNewMembers(supabase: SupabaseClient, sinceIso: string): Promise<NewMember[]> {
  const recent = await supabase
    .from('guild_path_members')
    .select(`id, user_id, tier, expires_at, never_expires, source, payment_provider, paid_at, users:user_id(name, phone), plan:guild_plans(${PLAN_COLUMNS})`)
    .eq('status', 'paid')
    .gte('paid_at', sinceIso)
    .order('paid_at', { ascending: false })
    .limit(100);
  if (recent.error) throw new Error(recent.error.message);
  const members = ((recent.data ?? []) as any[]).filter(isMemberPurchase);
  if (members.length === 0) return [];

  const before = await supabase
    .from('guild_path_members')
    .select('id, user_id, source, paid_at, created_at')
    .in('user_id', [...new Set(members.map((m) => m.user_id as string))])
    .eq('status', 'paid')
    .eq('never_expires', false);
  if (before.error) throw new Error(before.error.message);
  const paidFor = ((before.data ?? []) as Array<{ id: string; user_id: string; source: string | null; paid_at: string | null; created_at: string }>)
    .filter((m) => m.source !== 'community_host');

  return members.map((m) => ({
    id: m.id,
    name: m.users?.name ?? null,
    phone: m.users?.phone ?? '',
    plan_label: m.plan?.name ?? (m.tier ? m.tier.charAt(0).toUpperCase() + m.tier.slice(1) : 'Guild'),
    plan_color: m.plan?.color ?? null,
    expires_at: m.expires_at,
    paid_at: m.paid_at,
    renewed: paidFor.some((p) => p.user_id === m.user_id && p.id !== m.id
      && Date.parse(p.paid_at ?? p.created_at) < Date.parse(m.paid_at)),
  }));
}
