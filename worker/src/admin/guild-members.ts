import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { cancelGuildMembershipCore } from '../cancel';
import { adminPlanLabel, PLAN_COLUMNS, tagAlongsRemaining, type GuildPlan } from '../guild-plans';
import { COMMUNITY_HOST_SOURCE } from '../guild';

const MEMBER_SELECT = `*, users:user_id(name, phone, email), plan:guild_plans(${PLAN_COLUMNS})`;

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
  const status = url.searchParams.get('status');
  const tier = url.searchParams.get('tier');

  let q = supabase
    .from('guild_path_members')
    .select(MEMBER_SELECT)
    .order('expires_at', { ascending: false });
  if (status) q = q.eq('status', status);
  if (tier) q = q.eq('tier', tier);

  const { data, error } = await q;
  if (error) return jsonResponse({ error: 'Failed to load guild members' }, 500);

  const members = (data || []).map((m: any) => ({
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
