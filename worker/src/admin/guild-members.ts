import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse, sanitizeEmail, sanitizeName, sanitizePhone } from '../validation';
import { cancelGuildMembershipCore } from '../cancel';
import { addMonthsClamped, adminPlanLabel, PLAN_COLUMNS, tagAlongsRemaining, type GuildPlan } from '../guild-plans';
import { fetchActiveGuildPromo, pricePlanWithPromo } from '../guild-promos';
import { COMMUNITY_HOST_SOURCE } from '../guild';
import { applyCreditsToTotal, recordCreditEvent } from '../credits';
import { isRazorpayEnabled } from '../razorpay';
import { createPaymentLinkForEntity } from './payments';
import { sendGuildPurchaseEmailTracked } from '../email';
import { currentBangaloreDate } from '../finance-date';
import { isAbandonedCheckoutGuildMember } from '../lead-steps';
import { releaseExpiredPaymentHolds } from '../payment-holds';

const MEMBER_SELECT = `*, users:user_id(name, phone, email), plan:guild_plans(${PLAN_COLUMNS}), promo:guild_promos(id, name)`;

/** The plan as the admin tool shows it, with its label and term. */
function adminPlan(plan: GuildPlan | null | undefined) {
  if (!plan) return null;
  return { ...plan, label: adminPlanLabel(plan) };
}

// `tier` is not here: a membership's tier follows its plan, so changing plan
// goes through `plan_id` (handled separately below).
const GM_FIELDS = [
  'amount', 'status', 'starts_at', 'expires_at', 'plus_ones_used', 'source',
  'payment_account_id', 'paid_at', 'payment_method',
] as const;
type GMField = (typeof GM_FIELDS)[number];

function pickGM(body: Record<string, unknown>): Partial<Record<GMField, unknown>> {
  const out: Partial<Record<GMField, unknown>> = {};
  for (const f of GM_FIELDS) if (f in body) out[f] = body[f];
  return out;
}

function validateGM(p: Partial<Record<GMField, unknown>>): string | null {
  if ('status' in p && !['pending', 'paid', 'cancelled'].includes(p.status as string)) return 'Status must be pending, paid, or cancelled';
  if ('amount' in p && (typeof p.amount !== 'number' || p.amount < 0)) return 'Amount must be non-negative';
  if ('plus_ones_used' in p && (typeof p.plus_ones_used !== 'number' || p.plus_ones_used < 0)) return 'Plus-ones used must be non-negative';
  if ('payment_account_id' in p && p.payment_account_id !== null && typeof p.payment_account_id !== 'string') {
    return 'Choose a valid payment account';
  }
  if ('paid_at' in p && p.paid_at !== null && (typeof p.paid_at !== 'string' || Number.isNaN(Date.parse(p.paid_at)))) {
    return 'Payment date must be valid';
  }
  if (
    'payment_method' in p
    && p.payment_method !== null
    && !['upi', 'cash', 'bank_transfer', 'card', 'other'].includes(p.payment_method as string)
  ) {
    return 'Choose a valid payment method';
  }
  return null;
}

export async function handleListGuildMembers(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);
  const status = url.searchParams.get('status');
  const tier = url.searchParams.get('tier');
  const includeAbandoned = url.searchParams.get('include_abandoned') === '1';

  let q = supabase
    .from('guild_path_members')
    .select(MEMBER_SELECT)
    .order('expires_at', { ascending: false });
  if (status) q = q.eq('status', status);
  if (tier) q = q.eq('tier', tier);

  const { data, error } = await q;
  if (error) return jsonResponse({ error: 'Failed to load guild members' }, 500);

  const visible = includeAbandoned
    ? (data || [])
    : (data || []).filter((m: any) => !isAbandonedCheckoutGuildMember(m));

  const members = visible.map((m: any) => ({
    id: m.id,
    user_id: m.user_id,
    tier: m.tier,
    amount: m.amount,
    credits_applied: m.credits_applied ?? 0,
    status: m.status,
    starts_at: m.starts_at,
    expires_at: m.expires_at,
    never_expires: !!m.never_expires,
    plus_ones_used: m.plus_ones_used,
    tag_alongs_remaining: m.plan ? tagAlongsRemaining(m.plan, m.plus_ones_used) : null,
    source: m.source,
    payment_provider: m.payment_provider ?? 'manual',
    payment_expires_at: m.payment_expires_at ?? null,
    razorpay_payment_id: m.razorpay_payment_id ?? null,
    convenience_fee_paise: m.convenience_fee_paise ?? 0,
    refund_status: m.refund_status ?? null,
    refunded_amount_paise: m.refunded_amount_paise ?? 0,
    email_status: m.email_status ?? null,
    email_sent_at: m.email_sent_at ?? null,
    email_error: m.email_error ?? null,
    plan_id: m.plan_id ?? null,
    plan: adminPlan(m.plan),
    promo_id: m.promo_id ?? null,
    promo_name: m.promo?.name ?? null,
    promo_discount_inr: m.promo_discount_inr ?? 0,
    payment_account_id: m.payment_account_id ?? null,
    paid_at: m.paid_at ?? null,
    payment_method: m.payment_method ?? null,
    payment_recorded_by: m.payment_recorded_by ?? null,
    user_name: m.users?.name ?? null,
    user_phone: m.users?.phone ?? '',
    user_email: m.users?.email ?? null,
  }));
  return jsonResponse({ members });
}

export async function handleGetGuildMember(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data, error } = await supabase
    .from('guild_path_members')
    .select(MEMBER_SELECT)
    .eq('id', id)
    .maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to load guild member' }, 500);
  if (!data) return jsonResponse({ error: 'Guild member not found' }, 404);
  const m: any = data;

  let paymentOrders: unknown[] = [];
  let razorpayPayments: unknown[] = [];
  let razorpayRefunds: unknown[] = [];
  try {
    const [ordersRes, paymentsRes, refundsRes] = await Promise.all([
      supabase
        .from('payment_orders')
        .select('id, channel, razorpay_order_id, razorpay_payment_link_id, razorpay_payment_link_url, amount_paise, status, expires_at, created_at')
        .eq('guild_member_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('razorpay_payments')
        .select('id, payment_order_id, razorpay_payment_id, razorpay_order_id, amount_paise, convenience_fee_paise, status, method, vpa, bank, wallet, card_last4, card_network, acquirer_rrn, fee_paise, tax_paise, amount_refunded_paise, refund_status, error_code, error_description, captured_at, settlement_id, needs_attention, attention_reason, created_at')
        .eq('guild_member_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('razorpay_refunds')
        .select('id, razorpay_refund_id, razorpay_payment_id, amount_paise, speed_requested, speed_processed, status, reason, initiated_by, finance_transaction_id, processed_at, created_at')
        .eq('guild_member_id', id)
        .order('created_at', { ascending: false }),
    ]);
    paymentOrders = ordersRes.data || [];
    razorpayPayments = paymentsRes.data || [];
    razorpayRefunds = refundsRes.data || [];
  } catch {
    // Legacy tests without new payment tables mocked.
  }

  return jsonResponse({
    member: {
      id: m.id, user_id: m.user_id, tier: m.tier, amount: m.amount,
      credits_applied: m.credits_applied ?? 0, status: m.status,
      starts_at: m.starts_at, expires_at: m.expires_at, never_expires: !!m.never_expires,
      plus_ones_used: m.plus_ones_used, source: m.source,
      payment_provider: m.payment_provider ?? 'manual',
      payment_expires_at: m.payment_expires_at ?? null,
      razorpay_payment_id: m.razorpay_payment_id ?? null,
      convenience_fee_paise: m.convenience_fee_paise ?? 0,
      refund_status: m.refund_status ?? null,
      refunded_amount_paise: m.refunded_amount_paise ?? 0,
      email_status: m.email_status ?? null,
      email_sent_at: m.email_sent_at ?? null,
      email_error: m.email_error ?? null,
      tag_alongs_remaining: m.plan ? tagAlongsRemaining(m.plan, m.plus_ones_used) : null,
      plan_id: m.plan_id ?? null, plan: adminPlan(m.plan),
      promo_id: m.promo_id ?? null, promo_name: m.promo?.name ?? null,
      promo_discount_inr: m.promo_discount_inr ?? 0,
      payment_account_id: m.payment_account_id ?? null, paid_at: m.paid_at ?? null,
      payment_method: m.payment_method ?? null, payment_recorded_by: m.payment_recorded_by ?? null,
      user_name: m.users?.name ?? null, user_phone: m.users?.phone ?? '', user_email: m.users?.email ?? null,
    },
    payment_orders: paymentOrders,
    razorpay_payments: razorpayPayments,
    razorpay_refunds: razorpayRefunds,
  });
}

export async function handleUpdateGuildMember(
  id: string,
  request: Request,
  env: Env,
  adminEmail = 'system:admin',
  ctx?: ExecutionContext,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);
  const payload: Record<string, unknown> = pickGM(body);
  const wantsPlan = typeof body.plan_id === 'string' && body.plan_id !== '';
  if (Object.keys(payload).length === 0 && !wantsPlan && !('tier' in body)) {
    return jsonResponse({ error: 'No fields to update' }, 400);
  }
  const err = validateGM(payload);
  if (err) return jsonResponse({ error: err }, 400);
  const supabase = getSupabase(env);

  const { data: prior, error: priorError } = await supabase
    .from('guild_path_members')
    .select('id,status,amount,payment_provider,razorpay_payment_id,payment_account_id,paid_at,payment_method,tier,source,plan_id')
    .eq('id', id)
    .maybeSingle();
  if (priorError) return jsonResponse({ error: 'Failed to load Guild member' }, 500);
  if (!prior) return jsonResponse({ error: 'Guild member not found' }, 404);

  const isHostPerk = prior.source === COMMUNITY_HOST_SOURCE;
  const changingPlan = wantsPlan && body.plan_id !== prior.plan_id;
  // An older admin tool still sends `tier`; the same tier is harmless, a new
  // one has to come as a plan.
  const changingTier = 'tier' in body && body.tier !== prior.tier;
  if (isHostPerk && (changingPlan || changingTier)) {
    return jsonResponse({
      error: "This is a community host's free perk. Change it from Community hosts.",
    }, 400);
  }
  if (changingTier && !wantsPlan) {
    return jsonResponse({ error: 'To change the membership, pick a plan from the Plan list.' }, 400);
  }
  if (changingPlan) {
    const { data: plan, error: planError } = await supabase
      .from('guild_plans')
      .select('id, tier, kind, on_sale')
      .eq('id', body.plan_id as string)
      .maybeSingle();
    if (planError) return jsonResponse({ error: "Couldn't load that plan" }, 500);
    if (!plan || plan.kind !== 'member' || !plan.on_sale) {
      return jsonResponse({ error: 'Pick a plan that is on sale now.' }, 400);
    }
    payload.plan_id = plan.id;
    payload.tier = plan.tier;
  }
  if (Object.keys(payload).length === 0) return jsonResponse({ error: 'No fields to update' }, 400);

  const nextStatus = (payload.status as string | undefined) ?? prior.status;

  if (prior.payment_provider === 'razorpay' && prior.status === 'paid' && prior.razorpay_payment_id) {
    if (nextStatus === 'pending') {
      return jsonResponse({
        error: 'Cannot move a Razorpay-verified membership back to pending. Cancel or refund it instead.',
      }, 409);
    }
    const editingProtected = (
      ('amount' in payload && payload.amount !== prior.amount)
      || ('payment_account_id' in payload && payload.payment_account_id !== prior.payment_account_id)
      || ('payment_method' in payload && payload.payment_method !== prior.payment_method)
      || ('paid_at' in payload && payload.paid_at !== prior.paid_at)
    );
    if (editingProtected) {
      return jsonResponse({
        error: 'Verified Razorpay payment fields (amount, account, date, method) are locked to match your Razorpay ledger.',
      }, 409);
    }
  }

  if (nextStatus === 'cancelled' && prior.status !== 'cancelled') {
    const nonStatusUpdates = { ...payload };
    delete nonStatusUpdates.status;
    if (Object.keys(nonStatusUpdates).length > 0) {
      await supabase.from('guild_path_members').update(nonStatusUpdates).eq('id', id);
    }
    const cancelRes = await cancelGuildMembershipCore(supabase, env, ctx, id, {
      refundMode: 'none',
      adminEmail,
      allowRazorpayRefund: true,
    });
    if (!cancelRes.ok) return jsonResponse(cancelRes.body, cancelRes.status);
    const { data: refreshed } = await supabase.from('guild_path_members').select('*').eq('id', id).maybeSingle();
    return jsonResponse({ member: refreshed ?? { ...prior, ...payload, status: 'cancelled' } });
  }

  const nextAmount = typeof payload.amount === 'number' ? payload.amount : prior.amount;
  const nextAccount = payload.payment_account_id ?? prior.payment_account_id;
  const nextPaidAt = payload.paid_at ?? prior.paid_at;
  const nextPaymentMethod = payload.payment_method ?? prior.payment_method;
  const activatingPayment = nextStatus === 'paid' && prior.status !== 'paid';
  const editingPaidPayment = nextStatus === 'paid'
    && prior.status === 'paid'
    && ['amount', 'payment_account_id', 'paid_at', 'payment_method'].some((field) => field in payload);
  if ((activatingPayment || editingPaidPayment) && nextAmount > 0) {
    if (!nextAccount || !nextPaidAt || !nextPaymentMethod) {
      return jsonResponse({
        error: 'Choose where and when payment was received before marking this membership paid.',
        code: 'payment_details_required',
      }, 400);
    }
    (payload as Record<string, unknown>).payment_recorded_by = adminEmail;
  }

  const { data, error } = await supabase.from('guild_path_members').update(payload).eq('id', id).select(MEMBER_SELECT).maybeSingle();
  if (error) {
    console.error('[guild-members] update failed', error);
    return jsonResponse({ error: 'Failed to update' }, 500);
  }
  if (!data) return jsonResponse({ error: 'Guild member not found' }, 404);
  return jsonResponse({ member: data });
}

/**
 * POST /api/admin/guild-members
 * Sells a Guild Path membership from the admin app:
 *   - Upserts user by phone
 *   - Uses an on-sale member plan (`plan_id`), computes `expires_at` from `starts_at`
 *   - Applies any available user store credits
 *   - Supports creating a 24h Razorpay Payment Link (`create_payment_link: true`) or
 *     recording a manual UPI/cash payment (`status: 'paid'` + payment details)
 */
export async function handleCreateGuildMember(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  adminEmail = 'system:admin',
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    phone?: string;
    name?: string;
    email?: string;
    plan_id?: string;
    starts_at?: string;
    apply_promo?: boolean;
    create_payment_link?: boolean;
    status?: 'pending' | 'paid';
    payment_account_id?: string | null;
    paid_at?: string | null;
    payment_method?: 'upi' | 'cash' | 'bank_transfer' | 'card' | 'other' | null;
  } | null;

  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const phone = sanitizePhone(body.phone || '');
  if (!phone) return jsonResponse({ error: 'Enter a valid 10-digit phone number.' }, 400);

  const name = sanitizeName(body.name || '');
  if (!name) return jsonResponse({ error: 'Enter the member’s name.' }, 400);

  let email: string | null = null;
  if (body.email && body.email.trim()) {
    const clean = sanitizeEmail(body.email);
    if (!clean) return jsonResponse({ error: 'Enter a valid email address, or leave it blank.' }, 400);
    email = clean;
  }

  if (!body.plan_id || typeof body.plan_id !== 'string') {
    return jsonResponse({ error: 'Choose a Guild plan.' }, 400);
  }

  const supabase = getSupabase(env);
  const now = new Date();
  const todayIst = currentBangaloreDate(now);
  const [planRes, activePromo] = await Promise.all([
    supabase
      .from('guild_plans')
      .select(PLAN_COLUMNS)
      .eq('id', body.plan_id)
      .maybeSingle(),
    body.apply_promo === false ? Promise.resolve(null) : fetchActiveGuildPromo(supabase, now),
  ]);
  const { data: planRow, error: planErr } = planRes;

  if (planErr) return jsonResponse({ error: 'Could not load that plan.' }, 500);
  const plan = planRow as unknown as GuildPlan | null;
  if (!plan || plan.kind !== 'member' || !plan.on_sale) {
    return jsonResponse({ error: 'Pick a plan that is currently on sale.' }, 400);
  }

  const pricing = pricePlanWithPromo(plan, activePromo, todayIst);
  const startsAt = body.starts_at && /^\d{4}-\d{2}-\d{2}$/.test(body.starts_at)
    ? body.starts_at
    : pricing.starts_at;

  const months = plan.term_months ?? 1;
  const expiresAt = addMonthsClamped(startsAt, months);

  // Upsert user by phone
  const { data: existingUser } = await supabase
    .from('users')
    .select('id, email')
    .eq('phone', phone)
    .maybeSingle();

  let userId: string;
  if (existingUser) {
    userId = existingUser.id;
    const userUpdate: Record<string, unknown> = { name, last_registered_at: new Date().toISOString() };
    if (email) userUpdate.email = email;
    else email = existingUser.email ?? null;
    await supabase.from('users').update(userUpdate).eq('id', userId);
  } else {
    const { data: newUser, error: userErr } = await supabase
      .from('users')
      .insert({ phone, name, email, source: 'admin' })
      .select('id')
      .single();
    if (userErr || !newUser) return jsonResponse({ error: 'Could not create person record.' }, 500);
    userId = newUser.id;
  }

  const { creditsApplied, finalAmount } = await applyCreditsToTotal(supabase, userId, pricing.price_inr);
  const amount = finalAmount;

  const wantsLink = body.create_payment_link === true && amount > 0;
  const targetStatus: 'pending' | 'paid' = amount === 0
    ? 'paid'
    : wantsLink
      ? 'pending'
      : body.status === 'paid'
        ? 'paid'
        : 'pending';

  if (targetStatus === 'paid' && amount > 0) {
    if (!body.payment_account_id || !body.paid_at || !body.payment_method) {
      return jsonResponse({
        error: 'Choose the account, date, and method before marking this membership paid.',
        code: 'payment_details_required',
      }, 400);
    }
    if (Number.isNaN(Date.parse(body.paid_at))) {
      return jsonResponse({ error: 'Payment date must be valid.' }, 400);
    }
    if (!['upi', 'cash', 'bank_transfer', 'card', 'other'].includes(body.payment_method)) {
      return jsonResponse({ error: 'Choose a valid payment method.' }, 400);
    }
  }

  if (wantsLink && !isRazorpayEnabled(env)) {
    return jsonResponse({ error: 'Razorpay is not enabled right now. Record a manual payment instead.' }, 503);
  }

  const insertPayload: Record<string, unknown> = {
    user_id: userId,
    tier: plan.tier,
    plan_id: plan.id,
    amount,
    credits_applied: creditsApplied,
    ...(pricing.promo_applied && activePromo
      ? { promo_id: activePromo.id, promo_discount_inr: pricing.discount_inr }
      : {}),
    status: targetStatus,
    starts_at: startsAt,
    expires_at: expiresAt,
    source: 'admin',
    email_status: email && !wantsLink ? 'sending' : null,
    payment_provider: amount === 0 ? 'free' : wantsLink ? 'razorpay' : 'manual_upi',
    ...(targetStatus === 'paid' && amount > 0
      ? {
          payment_account_id: body.payment_account_id,
          paid_at: body.paid_at,
          payment_method: body.payment_method,
          payment_recorded_by: adminEmail,
        }
      : {}),
  };

  const { data: created, error: createErr } = await supabase
    .from('guild_path_members')
    .insert(insertPayload)
    .select(MEMBER_SELECT)
    .single();

  if (createErr || !created) {
    console.error('[guild-members] create failed:', createErr);
    return jsonResponse({ error: 'Could not create membership. Try again.' }, 500);
  }

  if (creditsApplied > 0) {
    await recordCreditEvent(supabase, {
      user_id: userId,
      amount: -creditsApplied,
      reason: 'guild_use',
      guild_member_id: (created as { id: string }).id,
      created_by: adminEmail,
    });
  }

  let paymentLinkUrl: string | null = null;
  let paymentOrderId: string | null = null;
  let paymentLinkExpiresAt: string | null = null;

  if (wantsLink) {
    try {
      const linkRes = await createPaymentLinkForEntity(
        env,
        ctx,
        'guild',
        (created as { id: string }).id,
        adminEmail,
        Boolean(email),
      );
      if (linkRes.ok) {
        paymentLinkUrl = linkRes.payment_link_url;
        paymentOrderId = linkRes.payment_order_id;
        paymentLinkExpiresAt = linkRes.expires_at;
      } else {
        return jsonResponse({ error: linkRes.error }, linkRes.status);
      }
    } catch (err) {
      console.error('[guild-members] payment link creation failed:', err);
      return jsonResponse({ error: 'Membership saved, but Razorpay payment link could not be created.' }, 502);
    }
  } else if (email) {
    const tierLabel = plan.name || (plan.tier.charAt(0).toUpperCase() + plan.tier.slice(1));
    ctx.waitUntil(
      sendGuildPurchaseEmailTracked(
        supabase,
        (created as { id: string }).id,
        {
          to: email,
          name,
          tier_key: plan.tier as 'initiate' | 'adventurer' | 'pathfinder' | 'guildmaster',
          tier_name: tierLabel,
          period_months: months,
          starts_at: startsAt,
          expires_at: expiresAt,
          total_amount: amount,
          upi: { id: env.UPI_ID || '', payee_name: 'Board Game Company' },
          payment_url: env.BGC_SITE_URL
            ? `${env.BGC_SITE_URL}/pay?amount=${amount}&for=${encodeURIComponent(`Guild Path ${tierLabel}`)}`
            : '',
        },
        env,
      ).catch((err) => console.error('[guild-members] create email error:', err)),
    );
  }

  const m: any = created;
  return jsonResponse(
    {
      success: true,
      member: {
        id: m.id,
        user_id: m.user_id,
        tier: m.tier,
        amount: m.amount,
        credits_applied: m.credits_applied ?? 0,
        status: m.status,
        starts_at: m.starts_at,
        expires_at: m.expires_at,
        never_expires: !!m.never_expires,
        plus_ones_used: m.plus_ones_used ?? 0,
        tag_alongs_remaining: m.plan ? tagAlongsRemaining(m.plan, m.plus_ones_used ?? 0) : null,
        plan_id: m.plan_id ?? null,
        plan: adminPlan(m.plan),
        promo_id: m.promo_id ?? null,
        promo_name: m.promo?.name ?? null,
        promo_discount_inr: m.promo_discount_inr ?? 0,
        user_name: m.users?.name ?? name,
        user_phone: m.users?.phone ?? phone,
        user_email: m.users?.email ?? email,
      },
      ...(paymentLinkUrl
        ? {
            payment_link_url: paymentLinkUrl,
            payment_order_id: paymentOrderId,
            payment_expires_at: paymentLinkExpiresAt,
          }
        : {}),
    },
    201,
  );
}
