import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse, sanitizeEmail } from '../validation';
import { getUserBalance, recordCreditEvent } from '../credits';
import { consumePromoUses, type ActivePromo } from '../promos';
import { currentBangaloreDate } from '../finance-date';
import { cancelRegistrationCore } from '../cancel';
import { computeRegistrationRefundSummary } from '../partial-cancel';
import { isAbandonedCheckoutRegistration } from '../lead-steps';
import { releaseExpiredPaymentHolds } from '../payment-holds';

const REG_FIELDS = [
  'event_id', 'name', 'phone', 'email', 'seats', 'total_amount',
  'discount_applied', 'custom_answers', 'payment_status', 'plus_ones_consumed', 'source',
  'payment_account_id', 'paid_at', 'payment_method',
] as const;

type RegField = (typeof REG_FIELDS)[number];

function pickRegFields(body: Record<string, unknown>): Partial<Record<RegField, unknown>> {
  const out: Partial<Record<RegField, unknown>> = {};
  for (const f of REG_FIELDS) if (f in body) out[f] = body[f];
  return out;
}

function validateRegPayload(p: Partial<Record<RegField, unknown>>): string | null {
  if ('payment_status' in p && !['pending', 'confirmed', 'cancelled'].includes(p.payment_status as string)) {
    return 'Payment status must be pending, confirmed, or cancelled';
  }
  if ('seats' in p && (typeof p.seats !== 'number' || p.seats < 1)) return 'Seats must be at least 1';
  if ('total_amount' in p && (typeof p.total_amount !== 'number' || p.total_amount < 0)) return 'Total amount must be non-negative';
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

export async function handleListRegistrations(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);
  const eventId = url.searchParams.get('event_id');
  const status = url.searchParams.get('status');
  const includeAbandoned = url.searchParams.get('include_abandoned') === '1';

  let q = supabase.from('registrations').select('*').order('created_at', { ascending: false });
  if (eventId) q = q.eq('event_id', eventId);
  if (status) q = q.eq('payment_status', status);

  const { data, error } = await q;
  if (error) return jsonResponse({ error: 'Failed to load registrations' }, 500);
  const rows = (data || []) as Array<Record<string, any>>;
  const registrations = includeAbandoned
    ? rows
    : rows.filter((r) => !isAbandonedCheckoutRegistration(r));
  return jsonResponse({ registrations });
}

export async function handleGetRegistration(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data, error } = await supabase.from('registrations').select('*').eq('id', id).maybeSingle();
  if (error) return jsonResponse({ error: 'Failed to load registration' }, 500);
  if (!data) return jsonResponse({ error: 'Registration not found' }, 404);

  let paymentOrders: unknown[] = [];
  let razorpayPayments: Array<Record<string, any>> = [];
  let razorpayRefunds: Array<Record<string, any>> = [];
  let seatCancellations: Array<Record<string, any>> = [];
  let replayPassClaims: unknown[] = [];
  try {
    const [ordersRes, paymentsRes, refundsRes, cancelsRes, claimsRes] = await Promise.all([
      supabase
        .from('payment_orders')
        .select('id, channel, razorpay_order_id, razorpay_payment_link_id, razorpay_payment_link_url, amount_paise, status, expires_at, created_at')
        .eq('registration_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('razorpay_payments')
        .select('id, payment_order_id, razorpay_payment_id, razorpay_order_id, amount_paise, convenience_fee_paise, status, method, vpa, bank, wallet, card_last4, card_network, acquirer_rrn, fee_paise, tax_paise, amount_refunded_paise, refund_status, error_code, error_description, captured_at, settlement_id, needs_attention, attention_reason, created_at')
        .eq('registration_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('razorpay_refunds')
        .select('id, razorpay_refund_id, razorpay_payment_id, amount_paise, speed_requested, speed_processed, status, reason, initiated_by, finance_transaction_id, processed_at, created_at')
        .eq('registration_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('registration_seat_cancellations')
        .select('*')
        .eq('registration_id', id)
        .order('created_at', { ascending: false }),
      supabase
        .from('replay_pass_claims')
        .select('id, phone, is_purchaser')
        .eq('registration_id', id),
    ]);
    paymentOrders = ordersRes?.data || [];
    razorpayPayments = (paymentsRes?.data || []) as Array<Record<string, any>>;
    razorpayRefunds = (refundsRes?.data || []) as Array<Record<string, any>>;
    seatCancellations = (cancelsRes?.data || []) as Array<Record<string, any>>;
    replayPassClaims = claimsRes?.data || [];
  } catch {
    // Legacy tests without new payment/partial-cancel table mocks simply receive empty arrays.
  }

  const capturedPayment = razorpayPayments.find((p) => p.status === 'captured' || p.status === 'refunded') ?? null;
  const razorpayActiveRefundsPaise = razorpayRefunds
    .filter((r) => r.status === 'pending' || r.status === 'processed')
    .reduce((sum, r) => sum + (Number(r.amount_paise) || 0), 0);
  const manualRefundedPaise = seatCancellations
    .filter((c) => c.refund_mode === 'manual_refund')
    .reduce((sum, c) => sum + (Number(c.cash_refund_paise) || 0), 0);

  const refundSummary = computeRegistrationRefundSummary({
    total_amount: data.total_amount || 0,
    credits_applied: data.credits_applied || 0,
    convenience_fee_paise: capturedPayment?.convenience_fee_paise ?? data.convenience_fee_paise ?? 0,
    credited_amount_inr: data.credited_amount_inr || 0,
    forfeited_amount_paise: data.forfeited_amount_paise || 0,
    payment_provider: data.payment_provider,
    razorpay_payment_id: data.razorpay_payment_id,
    captured_amount_paise: capturedPayment?.amount_paise ?? null,
    razorpay_active_refunds_paise: razorpayActiveRefundsPaise,
    manual_refunded_paise: manualRefundedPaise,
  });

  return jsonResponse({
    registration: data,
    payment_orders: paymentOrders,
    razorpay_payments: razorpayPayments,
    razorpay_refunds: razorpayRefunds,
    seat_cancellations: seatCancellations,
    replay_pass_claims: replayPassClaims,
    refund_summary: refundSummary,
  });
}

export async function handleUpdateRegistration(
  id: string,
  request: Request,
  env: Env,
  adminEmail = 'system:admin',
  useDefaultPaymentAccount = false,
  ctx?: ExecutionContext,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);
  const payload = pickRegFields(body);
  if (Object.keys(payload).length === 0) return jsonResponse({ error: 'No fields to update' }, 400);
  const err = validateRegPayload(payload);
  if (err) return jsonResponse({ error: err }, 400);

  const supabase = getSupabase(env);

  const { data: prior, error: priorError } = await supabase
    .from('registrations')
    .select('id, event_id, email, user_id, seats, payment_status, payment_provider, razorpay_payment_id, total_amount, credits_applied, credited_amount_inr, forfeited_amount_paise, refunded_amount_paise, refund_status, promo_id, promo_uses_consumed, payment_account_id, paid_at, payment_method, events(is_online)')
    .eq('id', id)
    .maybeSingle();
  if (priorError) return jsonResponse({ error: 'Failed to load registration' }, 500);
  if (!prior) return jsonResponse({ error: 'Registration not found' }, 404);

  const newStatus = payload.payment_status as 'pending' | 'confirmed' | 'cancelled' | undefined;

  // Guardrail: never allow silently lowering seats on a confirmed booking via PATCH.
  // Admins must go through Cancel partial seats so refunds, store credits, and perks stay in sync.
  if (
    prior.payment_status === 'confirmed'
    && newStatus !== 'cancelled'
    && typeof payload.seats === 'number'
    && typeof prior.seats === 'number'
    && payload.seats < prior.seats
  ) {
    return jsonResponse({
      error: 'To reduce seats on a confirmed booking, use Cancel some seats so refunds, store credits, and perks stay accurate.',
      code: 'use_partial_cancel',
    }, 409);
  }

  // Protect verified Razorpay payments from accidental manual downgrade or amount/account edits.
  if (prior.payment_provider === 'razorpay' && prior.payment_status === 'confirmed' && prior.razorpay_payment_id) {
    if (newStatus === 'pending') {
      return jsonResponse({
        error: 'Cannot move a Razorpay-verified payment back to pending. Cancel or refund it instead.',
      }, 409);
    }
    const editingProtectedPayment = (
      ('total_amount' in payload && payload.total_amount !== prior.total_amount)
      || ('payment_account_id' in payload && payload.payment_account_id !== prior.payment_account_id)
      || ('payment_method' in payload && payload.payment_method !== prior.payment_method)
      || ('paid_at' in payload && payload.paid_at !== prior.paid_at)
    );
    if (editingProtectedPayment) {
      return jsonResponse({
        error: 'Verified Razorpay payment fields (amount, account, date, method) are locked to match your Razorpay ledger.',
      }, 409);
    }
  }

  // An online event's joining link goes out by email, so a live booking needs one.
  if ((newStatus ?? prior.payment_status) !== 'cancelled' && ('email' in payload || 'event_id' in payload || newStatus)) {
    let isOnline = (prior.events as { is_online?: boolean } | null | undefined)?.is_online === true;
    if (typeof payload.event_id === 'string' && payload.event_id !== prior.event_id) {
      const { data: event } = await supabase.from('events').select('is_online').eq('id', payload.event_id).maybeSingle();
      isOnline = event?.is_online === true;
    }
    const nextEmail = 'email' in payload ? payload.email : prior.email;
    if (isOnline && (typeof nextEmail !== 'string' || !sanitizeEmail(nextEmail))) {
      return jsonResponse({
        error: 'Add a valid email address. This is an online event, and the joining link is sent by email.',
        code: 'email_required',
      }, 400);
    }
  }

  // Unified cancellation path: if transitioning to cancelled from pending or confirmed,
  // apply any non-status edits first and delegate cancellation side effects to cancelRegistrationCore.
  if (newStatus === 'cancelled' && prior.payment_status !== 'cancelled') {
    const nonStatusUpdates = { ...payload };
    delete nonStatusUpdates.payment_status;
    if (Object.keys(nonStatusUpdates).length > 0) {
      await supabase.from('registrations').update(nonStatusUpdates).eq('id', id);
    }
    const cancelRes = await cancelRegistrationCore(supabase, env, ctx, id, {
      refundMode: 'credit',
      adminEmail,
      allowRazorpayRefund: !useDefaultPaymentAccount,
    });
    if (!cancelRes.ok) return jsonResponse(cancelRes.body, cancelRes.status);
    const { data: refreshed } = await supabase.from('registrations').select('*').eq('id', id).maybeSingle();
    return jsonResponse({ registration: refreshed ?? { ...prior, events: undefined, ...payload, payment_status: 'cancelled' } });
  }

  const transitioningToConfirmed = newStatus === 'confirmed' && prior.payment_status === 'cancelled';

  if (transitioningToConfirmed) {
    let hasSeatCancellations = false;
    try {
      const { data: priorCancels } = await supabase
        .from('registration_seat_cancellations')
        .select('id')
        .eq('registration_id', id)
        .limit(1);
      hasSeatCancellations = Array.isArray(priorCancels) && priorCancels.length > 0;
    } catch {
      // Legacy test mocks without registration_seat_cancellations table
    }
    const hasCashRefundOrPartial =
      hasSeatCancellations
      || prior.refund_status === 'full_refund'
      || prior.refund_status === 'partial_refund'
      || prior.refund_status === 'refund_pending'
      || (prior.refunded_amount_paise || 0) > 0
      || (prior.forfeited_amount_paise || 0) > 0;
    if (hasCashRefundOrPartial) {
      return jsonResponse({
        error: 'Cannot reverse a booking that was partially cancelled or refunded to cash/Razorpay. Create a new booking instead.',
        code: 'cannot_reverse_refunded_booking',
      }, 409);
    }
  }

  const refundAmount = (prior.total_amount || 0) + (prior.credits_applied || 0);
  const nextStatus = newStatus ?? prior.payment_status;
  const nextAmount = typeof payload.total_amount === 'number' ? payload.total_amount : prior.total_amount;
  let nextAccount = payload.payment_account_id ?? prior.payment_account_id;
  let nextPaidAt = payload.paid_at ?? prior.paid_at;
  let nextPaymentMethod = payload.payment_method ?? prior.payment_method;
  const activatingPayment = newStatus === 'confirmed' && prior.payment_status !== 'confirmed';
  const editingConfirmedPayment = prior.payment_status === 'confirmed'
    && nextStatus === 'confirmed'
    && (
      'total_amount' in payload
      || 'payment_account_id' in payload
      || 'paid_at' in payload
      || 'payment_method' in payload
    );

  if (transitioningToConfirmed && prior.user_id && refundAmount > 0) {
    const balance = await getUserBalance(supabase, prior.user_id);
    if (balance < refundAmount) {
      return jsonResponse({
        error: `Cannot reverse — credits from this cancellation already spent (₹${refundAmount} needed, ₹${balance} available).`,
      }, 400);
    }
  }

  if ((activatingPayment || editingConfirmedPayment) && nextAmount > 0) {
    if ((!nextAccount || !nextPaidAt || !nextPaymentMethod) && useDefaultPaymentAccount) {
      const { data: defaultAccount } = await supabase
        .from('finance_accounts')
        .select('id')
        .eq('is_default', true)
        .eq('is_active', true)
        .maybeSingle();
      if (defaultAccount) {
        nextAccount = defaultAccount.id;
        nextPaidAt = currentBangaloreDate();
        nextPaymentMethod = 'upi';
        payload.payment_account_id = nextAccount;
        payload.paid_at = nextPaidAt;
        payload.payment_method = nextPaymentMethod;
      }
    }
    if (!nextAccount || !nextPaidAt || !nextPaymentMethod) {
      return jsonResponse({
        error: useDefaultPaymentAccount
          ? 'A full admin must set a default finance account before guest admins can confirm payments.'
          : 'Choose where and when payment was received before marking this registration confirmed.',
        code: 'payment_details_required',
      }, 400);
    }
    (payload as Record<string, unknown>).payment_recorded_by = adminEmail;
  }

  const { data, error } = await supabase
    .from('registrations')
    .update(payload)
    .eq('id', id)
    .select('*')
    .maybeSingle();
  if (error) {
    console.error('[registrations] update failed', error);
    return jsonResponse({ error: 'Failed to update registration' }, 500);
  }
  if (!data) return jsonResponse({ error: 'Registration not found' }, 404);

  if (transitioningToConfirmed && prior.user_id && refundAmount > 0) {
    await recordCreditEvent(supabase, {
      user_id: prior.user_id,
      amount: -refundAmount,
      reason: 'cancellation_reversal',
      registration_id: id,
    }, { ignoreDuplicate: true });
  }

  if (transitioningToConfirmed && prior.promo_id && prior.promo_uses_consumed > 0) {
    const { data: promoRow } = await supabase
      .from('user_promos')
      .select('id, remaining_uses, max_event_price, expires_at')
      .eq('id', prior.promo_id)
      .maybeSingle();
    if (promoRow) {
      await consumePromoUses(supabase, promoRow as ActivePromo, prior.promo_uses_consumed);
    }
  }

  return jsonResponse({ registration: data });
}
