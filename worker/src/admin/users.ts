import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { sanitizePhone, sanitizeEmail, sanitizeName, jsonResponse } from '../validation';
import { getUserBalance, recordCreditEvent } from '../credits';
import { adminPlanLabel, compareMemberships, PLAN_COLUMNS, type GuildPlan } from '../guild-plans';
import { today as guildToday } from '../guild';
import { isAbandonedCheckoutGuildMember, isAbandonedCheckoutRegistration } from '../lead-steps';

function sanitizeNotes(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: 'Notes must be text' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 2000) return { ok: false, error: 'Notes must be 2000 characters or fewer' };
  return { ok: true, value: trimmed };
}

export async function handleListUsers(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const q = (url.searchParams.get('q') || '').trim();
  const filter = (url.searchParams.get('filter') || 'all').trim();
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10)));
  const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10));

  const todayStr = guildToday();
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const monthStartIso = monthStart.toISOString();

  // Fetch auxiliary sets for filtering and tab counts in parallel.
  const [guildRes, creditRowsRes, totalCountRes, hostsCountRes, newMonthCountRes] = await Promise.all([
    supabase
      .from('guild_path_members')
      .select(`id, user_id, tier, status, starts_at, expires_at, never_expires, source, plus_ones_used, plan:guild_plans(${PLAN_COLUMNS})`)
      .eq('status', 'paid')
      .gte('expires_at', todayStr),
    supabase.from('user_credits').select('user_id, amount'),
    supabase.from('users').select('id', { count: 'exact', head: true }),
    supabase.from('users').select('id', { count: 'exact', head: true }).eq('is_community_host', true),
    supabase.from('users').select('id', { count: 'exact', head: true }).gte('first_registered_at', monthStartIso),
  ]);

  const activeGuildRows = (guildRes.data || []) as Array<any>;
  const bestGuildByUser = new Map<string, any>();
  const paidGuildUserIds = new Set<string>();
  for (const m of activeGuildRows) {
    if (!m.never_expires && m.source !== 'community_host') paidGuildUserIds.add(m.user_id);
    const existing = bestGuildByUser.get(m.user_id);
    if (!existing) {
      bestGuildByUser.set(m.user_id, m);
    } else if (m.plan && existing.plan) {
      if (compareMemberships(m, existing) > 0) bestGuildByUser.set(m.user_id, m);
    } else if (!existing.plan && m.plan) {
      bestGuildByUser.set(m.user_id, m);
    }
  }

  const allBalances = new Map<string, number>();
  for (const r of (creditRowsRes.data || []) as Array<{ user_id: string; amount: number }>) {
    allBalances.set(r.user_id, (allBalances.get(r.user_id) || 0) + r.amount);
  }
  const hasCreditUserIds = new Set<string>();
  for (const [uid, bal] of allBalances.entries()) {
    if (bal > 0) hasCreditUserIds.add(uid);
  }

  const counts = {
    everyone: totalCountRes.count ?? 0,
    guild: paidGuildUserIds.size,
    hosts: hostsCountRes.count ?? 0,
    has_credit: hasCreditUserIds.size,
    new_this_month: newMonthCountRes.count ?? 0,
  };

  // Early exit if a set-based filter has zero matching users.
  if (filter === 'guild' && paidGuildUserIds.size === 0) {
    return jsonResponse({ users: [], hasMore: false, counts });
  }
  if (filter === 'has_credit' && hasCreditUserIds.size === 0) {
    return jsonResponse({ users: [], hasMore: false, counts });
  }

  // Fetch one extra row to detect whether more pages exist.
  let query = supabase
    .from('users')
    .select('*')
    .order('last_registered_at', { ascending: false })
    .range(offset, offset + limit);

  if (q) {
    const escaped = q.replace(/[%_\\]/g, (m) => '\\' + m);
    const like = `%${escaped}%`;
    query = query.or(`phone.ilike.${like},name.ilike.${like},email.ilike.${like}`);
  }
  if (filter === 'guild') {
    query = query.in('id', [...paidGuildUserIds]);
  } else if (filter === 'hosts') {
    query = query.eq('is_community_host', true);
  } else if (filter === 'has_credit') {
    query = query.in('id', [...hasCreditUserIds]);
  } else if (filter === 'new_this_month') {
    query = query.gte('first_registered_at', monthStartIso);
  }

  const { data: fetched, error } = await query;
  if (error) return jsonResponse({ error: 'Failed to load users' }, 500);

  const hasMore = (fetched || []).length > limit;
  const users = (fetched || []).slice(0, limit);
  const ids = users.map((u: { id: string }) => u.id);

  // Per-page booking counts and next/latest booking details.
  const bookingCountMap = new Map<string, number>();
  const latestBookingMap = new Map<string, { event_name: string | null; event_date: string | null; seats: number; created_at: string }>();
  const nextBookingMap = new Map<string, { event_id: string; event_name: string | null; event_date: string | null; seats: number }>();

  if (ids.length > 0) {
    const nowMs = Date.now();
    const { data: regRows } = await supabase
      .from('registrations')
      .select('user_id, event_id, seats, payment_status, created_at, events(name, date, ends_at)')
      .in('user_id', ids)
      .neq('payment_status', 'cancelled')
      .order('created_at', { ascending: false });

    for (const r of (regRows || []) as Array<any>) {
      if (!r.user_id) continue;
      bookingCountMap.set(r.user_id, (bookingCountMap.get(r.user_id) || 0) + 1);
      if (!latestBookingMap.has(r.user_id)) {
        latestBookingMap.set(r.user_id, {
          event_name: r.events?.name ?? null,
          event_date: r.events?.date ?? null,
          seats: r.seats,
          created_at: r.created_at,
        });
      }
      if (r.events?.ends_at && Date.parse(r.events.ends_at) >= nowMs) {
        const existingNext = nextBookingMap.get(r.user_id);
        if (!existingNext || (r.events.date && (!existingNext.event_date || r.events.date < existingNext.event_date))) {
          nextBookingMap.set(r.user_id, {
            event_id: r.event_id,
            event_name: r.events?.name ?? null,
            event_date: r.events?.date ?? null,
            seats: r.seats,
          });
        }
      }
    }
  }

  const out = users.map((u: any) => {
    const bestGuild = bestGuildByUser.get(u.id);
    const plan = bestGuild?.plan as GuildPlan | null | undefined;
    return {
      ...u,
      credit_balance: allBalances.get(u.id) || 0,
      booking_count: bookingCountMap.get(u.id) || 0,
      latest_booking: latestBookingMap.get(u.id) ?? null,
      next_booking: nextBookingMap.get(u.id) ?? null,
      active_guild: bestGuild
        ? {
            id: bestGuild.id,
            tier: bestGuild.tier,
            label: plan ? adminPlanLabel(plan) : bestGuild.tier,
            color: plan?.color ?? null,
            never_expires: !!bestGuild.never_expires,
            is_host_perk: bestGuild.source === 'community_host' || !!bestGuild.never_expires,
            expires_at: bestGuild.expires_at,
          }
        : null,
    };
  });

  return jsonResponse({ users: out, hasMore, counts });
}

export async function handleCreateUser(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    name?: string;
    phone?: string;
    email?: string;
    notes?: string | null;
  } | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const name = sanitizeName(body.name || '');
  if (!name) return jsonResponse({ error: 'Enter a name.' }, 400);

  const phone = sanitizePhone(body.phone || '');
  if (!phone) return jsonResponse({ error: 'Enter a valid 10-digit phone number.' }, 400);

  let email: string | null = null;
  if (body.email && body.email.trim()) {
    const clean = sanitizeEmail(body.email);
    if (!clean) return jsonResponse({ error: 'Enter a valid email address, or leave it blank.' }, 400);
    email = clean;
  }

  const notesCheck = sanitizeNotes(body.notes);
  if (!notesCheck.ok) return jsonResponse({ error: notesCheck.error }, 400);

  const supabase = getSupabase(env);
  const { data: existing } = await supabase
    .from('users')
    .select('id, name, phone')
    .eq('phone', phone)
    .maybeSingle();

  if (existing) {
    return jsonResponse(
      {
        error: `${existing.name || 'Someone'} already has this phone number (${phone}). Open their profile instead.`,
        existing_user_id: existing.id,
      },
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('users')
    .insert({
      phone,
      name,
      email,
      notes: notesCheck.value,
      source: 'admin',
      first_registered_at: nowIso,
      last_registered_at: nowIso,
    })
    .select('*')
    .single();

  if (error || !data) {
    console.error('[admin/users] create failed:', error);
    return jsonResponse({ error: 'Could not add person. Try again.' }, 500);
  }

  return jsonResponse({ user: data }, 201);
}

export async function handleGetUser(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('users').select('*').eq('id', id).maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to load user' }, 500);
  if (!data) return jsonResponse({ error: 'User not found' }, 404);

  const [ledgerRes, regsRes, guildRes, promosRes, credit_balance] = await Promise.all([
    supabase
      .from('user_credits')
      .select('*')
      .eq('user_id', id)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('registrations')
      .select('id, event_id, seats, total_amount, discount_applied, payment_status, payment_provider, cancellation_reason, razorpay_payment_id, source, is_community_host, created_at, events(id, name, date, end_date, is_all_day, ends_at, is_online, venue_name)')
      .eq('user_id', id)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('guild_path_members')
      .select(`id, tier, plan_id, amount, status, starts_at, expires_at, never_expires, plus_ones_used, source, payment_provider, cancellation_reason, razorpay_payment_id, created_at, plan:guild_plans(${PLAN_COLUMNS})`)
      .eq('user_id', id)
      .order('expires_at', { ascending: false }),
    supabase
      .from('user_promos')
      .select('*')
      .eq('user_id', id)
      .order('created_at', { ascending: false }),
    getUserBalance(supabase, id),
  ]);

  const registrations = ((regsRes.data || []) as Array<any>).filter(
    (r) => !isAbandonedCheckoutRegistration(r),
  );
  const guildMemberships = ((guildRes.data || []) as Array<any>)
    .filter((m) => !isAbandonedCheckoutGuildMember(m))
    .map((m) => ({
      ...m,
      plan: m.plan ? { ...m.plan, label: adminPlanLabel(m.plan) } : null,
    }));

  return jsonResponse({
    user: data,
    credit_balance,
    credits: ledgerRes.data || [],
    registrations,
    guild_memberships: guildMemberships,
    promos: promosRes.data || [],
  });
}

export async function handleUpdateUser(id: string, request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    name?: string;
    phone?: string;
    email?: string;
    notes?: string | null;
  } | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const update: Record<string, unknown> = {};
  if ('name' in body) {
    const n = sanitizeName(body.name || '');
    if (!n) return jsonResponse({ error: 'Invalid name' }, 400);
    update.name = n;
  }
  if ('phone' in body) {
    const p = sanitizePhone(body.phone || '');
    if (!p) return jsonResponse({ error: 'Invalid phone number' }, 400);
    update.phone = p;
  }
  if ('email' in body) {
    if (body.email) {
      const e = sanitizeEmail(body.email);
      if (!e) return jsonResponse({ error: 'Invalid email' }, 400);
      update.email = e;
    } else {
      update.email = null;
    }
  }
  if ('notes' in body) {
    const notesCheck = sanitizeNotes(body.notes);
    if (!notesCheck.ok) return jsonResponse({ error: notesCheck.error }, 400);
    update.notes = notesCheck.value;
  }
  if (Object.keys(update).length === 0) return jsonResponse({ error: 'No fields to update' }, 400);

  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('users').update(update).eq('id', id).select('*').maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to update user' }, 500);
  if (!data) return jsonResponse({ error: 'User not found' }, 404);
  return jsonResponse({ user: data });
}

export async function handleAdjustUserCredits(
  id: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { amount?: number; note?: string } | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);
  const amount = Number(body.amount);
  if (!Number.isInteger(amount) || amount === 0) {
    return jsonResponse({ error: 'Amount must be a non-zero integer' }, 400);
  }
  const note = (body.note || '').trim();
  if (!note) return jsonResponse({ error: 'Note is required' }, 400);
  if (note.length > 500) return jsonResponse({ error: 'Note must be 500 characters or fewer' }, 400);

  const supabase = getSupabase(env);
  const { data: user, error: userError } = await supabase
    .from('users')
    .select('id')
    .eq('id', id)
    .maybeSingle();
  if (userError) return jsonResponse({ error: 'Failed to load user' }, 500);
  if (!user) return jsonResponse({ error: 'User not found' }, 404);

  await recordCreditEvent(supabase, {
    user_id: id,
    amount,
    reason: 'admin_adjustment',
    note,
    created_by: adminEmail,
  });

  const balance = await getUserBalance(supabase, id);
  return jsonResponse({ credit_balance: balance });
}
