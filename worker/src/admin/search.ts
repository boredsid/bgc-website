import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { adminPlanLabel, PLAN_COLUMNS } from '../guild-plans';
import { isAbandonedCheckoutGuildMember, isAbandonedCheckoutRegistration } from '../lead-steps';

export type Query = { kind: 'phone' | 'text'; value: string };

export function classifyQuery(raw: string): Query | null {
  const trimmed = (raw || '').trim();
  if (trimmed.length < 2) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 4) return { kind: 'phone', value: digits };
  return { kind: 'text', value: trimmed };
}

export interface SearchResults {
  registrations: Array<{
    id: string; name: string; phone: string; email: string | null;
    event_id: string; event_name: string | null; event_date: string | null;
    seats: number; total_amount: number; discount_applied: string | null;
    payment_status: 'pending' | 'confirmed' | 'cancelled';
    email_status: 'sending' | 'sent' | 'failed' | null;
    email_sent_at: string | null;
    email_error: string | null;
    created_at: string;
  }>;
  guild_members: Array<{
    id: string; user_id: string;
    name: string | null; phone: string;
    tier: string; label: string; status: string; expires_at: string; never_expires: boolean;
  }>;
  users: Array<{
    id: string; name: string | null; phone: string; email: string | null;
    last_registered_at: string;
  }>;
  events: Array<{
    id: string; name: string; date: string; venue_name: string | null;
    is_published: boolean; capacity: number;
  }>;
  payments: Array<{
    id: string; razorpay_payment_id: string; amount_paise: number;
    method: string | null; acquirer_rrn: string | null;
    status: string; needs_attention: boolean; created_at: string;
    payer_name: string | null; for_label: string | null;
  }>;
}

const EMPTY: SearchResults = { registrations: [], guild_members: [], users: [], events: [], payments: [] };

export async function handleSearch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const rawQ = (url.searchParams.get('q') || '').trim();
  const q = classifyQuery(rawQ);
  if (!q) return jsonResponse(EMPTY);

  const supabase = getSupabase(env);

  // Sanitize values used inside PostgREST `.or(...)` filters. Characters
  // like `,` `(` `)` `*` `\` `%` are meaningful in the DSL and would produce
  // malformed filters or unintended wildcards.
  const safeRaw = rawQ.replace(/[,()*\\%]/g, '');
  let phoneFilter: string | null = null;
  let textFilter: string | null = null;
  if (q.kind === 'phone') {
    const safePhone = q.value.replace(/\D/g, '');
    if (!safePhone) return jsonResponse(EMPTY);
    phoneFilter = `phone.ilike.%${safePhone}%`;
  } else {
    const safeText = q.value.replace(/[,()*\\%]/g, '');
    if (!safeText) return jsonResponse(EMPTY);
    textFilter = `name.ilike.%${safeText}%,email.ilike.%${safeText}%`;
  }

  const filter = phoneFilter || textFilter;
  if (!filter) return jsonResponse(EMPTY);

  // Registrations, Users, Events, and Payment reference lookup are independent — fetch in parallel.
  const [regsRes, usersRes, eventsRes, payByRefRes] = await Promise.all([
    supabase
      .from('registrations')
      .select('id, name, phone, email, event_id, seats, total_amount, discount_applied, payment_status, cancellation_reason, razorpay_payment_id, source, email_status, email_sent_at, email_error, created_at, events(name, date)')
      .or(filter)
      .order('created_at', { ascending: false })
      .limit(25),
    supabase
      .from('users')
      .select('id, name, phone, email, last_registered_at')
      .or(filter)
      .order('last_registered_at', { ascending: false })
      .limit(10),
    q.kind === 'text' && safeRaw
      ? supabase
          .from('events')
          .select('id, name, date, venue_name, is_published, capacity')
          .or(`name.ilike.%${safeRaw}%,venue_name.ilike.%${safeRaw}%`)
          .order('date', { ascending: false })
          .limit(6)
      : Promise.resolve({ data: [], error: null }),
    safeRaw
      ? supabase
          .from('razorpay_payments')
          .select('id, razorpay_payment_id, amount_paise, method, acquirer_rrn, status, needs_attention, created_at, registrations(name, events(name)), guild_path_members(tier, users:user_id(name)), manual_payment_links(title, customer_name)')
          .or(`razorpay_payment_id.ilike.%${safeRaw}%,acquirer_rrn.ilike.%${safeRaw}%`)
          .order('created_at', { ascending: false })
          .limit(6)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (regsRes.error || usersRes.error) {
    return jsonResponse({ error: 'Search failed' }, 500);
  }

  const regs: SearchResults['registrations'] = (regsRes.data || [])
    .filter((r: any) => !isAbandonedCheckoutRegistration(r))
    .slice(0, 10)
    .map((r: any) => ({
      id: r.id, name: r.name, phone: r.phone, email: r.email ?? null,
      event_id: r.event_id,
      event_name: r.events?.name ?? null,
      event_date: r.events?.date ?? null,
      seats: r.seats ?? 1,
      total_amount: r.total_amount ?? 0,
      discount_applied: r.discount_applied ?? null,
      payment_status: r.payment_status,
      email_status: r.email_status ?? null,
      email_sent_at: r.email_sent_at ?? null,
      email_error: r.email_error ?? null,
      created_at: r.created_at,
    }));

  const users: SearchResults['users'] = (usersRes.data || []) as SearchResults['users'];
  const events: SearchResults['events'] = (eventsRes.data || []) as SearchResults['events'];

  // Guild members and payments linked to matched registrations.
  let guild: SearchResults['guild_members'] = [];
  const userIds = users.map((u) => u.id);
  const regIds = regs.map((r) => r.id);

  const [guildRes, payByRegRes] = await Promise.all([
    userIds.length > 0
      ? supabase
          .from('guild_path_members')
          .select(`id, user_id, tier, status, expires_at, never_expires, source, cancellation_reason, razorpay_payment_id, users(name, phone), plan:guild_plans(${PLAN_COLUMNS})`)
          .in('user_id', userIds)
          .limit(20)
      : Promise.resolve({ data: [], error: null }),
    regIds.length > 0
      ? supabase
          .from('razorpay_payments')
          .select('id, razorpay_payment_id, amount_paise, method, acquirer_rrn, status, needs_attention, created_at, registrations(name, events(name)), guild_path_members(tier, users:user_id(name)), manual_payment_links(title, customer_name)')
          .in('registration_id', regIds)
          .order('created_at', { ascending: false })
          .limit(6)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (guildRes.error) return jsonResponse({ error: 'Search failed' }, 500);

  guild = (guildRes.data || [])
    .filter((g: any) => !isAbandonedCheckoutGuildMember(g))
    .slice(0, 10)
    .map((g: any) => ({
    id: g.id,
    user_id: g.user_id,
    name: g.users?.name ?? null,
    phone: g.users?.phone ?? '',
    tier: g.tier,
    label: g.plan ? adminPlanLabel(g.plan) : g.tier,
    status: g.status,
    expires_at: g.expires_at,
    never_expires: !!g.never_expires,
  }));

  const paymentMap = new Map<string, SearchResults['payments'][number]>();
  for (const p of ([...(payByRefRes.data || []), ...(payByRegRes.data || [])] as Array<any>)) {
    if (paymentMap.has(p.id)) continue;
    const payerName = p.registrations?.name
      ?? p.guild_path_members?.users?.name
      ?? p.manual_payment_links?.customer_name
      ?? null;
    const forLabel = p.registrations?.events?.name
      ?? (p.guild_path_members?.tier ? `Guild · ${p.guild_path_members.tier}` : null)
      ?? p.manual_payment_links?.title
      ?? null;
    paymentMap.set(p.id, {
      id: p.id,
      razorpay_payment_id: p.razorpay_payment_id,
      amount_paise: p.amount_paise,
      method: p.method ?? null,
      acquirer_rrn: p.acquirer_rrn ?? null,
      status: p.status,
      needs_attention: !!p.needs_attention,
      created_at: p.created_at,
      payer_name: payerName,
      for_label: forLabel,
    });
  }

  return jsonResponse({
    registrations: regs,
    guild_members: guild,
    users,
    events,
    payments: [...paymentMap.values()].slice(0, 8),
  });
}
