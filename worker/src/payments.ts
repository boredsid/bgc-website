import type { Env } from './index';
import { getSupabase } from './supabase';
import { jsonResponse } from './validation';
import { bookingGroup, bookingGroupForRegistration, type BookingGroup } from './whatsapp-group';
import {
  cancelRazorpayPaymentLink,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  fetchRazorpayPaymentLink,
  formatInrFromPaise,
  formatRazorpayMethodLabel,
  isRazorpayEnabled,
  verifyCheckoutSignature,
  verifyPaymentLinkSignature,
} from './razorpay';
import {
  confirmPaymentAndNotify,
  releaseExpiredPaymentHolds,
  releaseUnpaidHold,
} from './payment-holds';

/**
 * GET /api/payments/config
 * Public payment mode indicator so the frontend switches cleanly between
 * Razorpay Checkout and manual UPI fallback without rebuilding Astro Pages.
 */
export function handleGetPaymentConfig(env: Env): Response {
  const mode = isRazorpayEnabled(env) ? 'razorpay' : 'manual_upi';
  return new Response(
    JSON.stringify({ mode }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=30',
      },
    },
  );
}

/**
 * POST /api/payments/verify
 * Called by the browser immediately after Razorpay Standard Checkout succeeds.
 * Verifies the HMAC-SHA256 signature, fetches the authoritative payment object
 * from Razorpay, and confirms the booking atomically.
 */
export async function handleVerifyPayment(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!isRazorpayEnabled(env)) {
    return jsonResponse({ error: 'Online payments are not enabled' }, 503);
  }

  const body = (await request.json().catch(() => null)) as {
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
  } | null;

  const orderId = body?.razorpay_order_id?.trim() || '';
  const paymentId = body?.razorpay_payment_id?.trim() || '';
  const signature = body?.razorpay_signature?.trim() || '';

  if (!orderId || !paymentId || !signature) {
    return jsonResponse({ error: 'Missing payment verification fields' }, 400);
  }

  const valid = await verifyCheckoutSignature(orderId, paymentId, signature, env.RAZORPAY_KEY_SECRET || '');
  if (!valid) {
    return jsonResponse({ error: 'Invalid payment signature' }, 400);
  }

  const supabase = getSupabase(env);
  const { data: order, error: orderErr } = await supabase
    .from('payment_orders')
    .select('id, entity_type, registration_id, guild_member_id, amount_paise, status')
    .eq('razorpay_order_id', orderId)
    .maybeSingle();

  if (orderErr || !order) {
    return jsonResponse({ error: 'Payment order not found' }, 404);
  }

  const payment = await fetchRazorpayPayment(env, paymentId);
  if (payment.order_id && payment.order_id !== orderId) {
    return jsonResponse({ error: 'Payment does not belong to this order' }, 400);
  }

  const outcome = await confirmPaymentAndNotify(supabase, env, ctx, order.id, payment);

  if (outcome.outcome === 'confirmed' || outcome.outcome === 'late_auth_confirmed' || outcome.outcome === 'already_confirmed') {
    return jsonResponse({
      success: true,
      status: 'confirmed',
      entity_type: order.entity_type,
      entity_id: order.entity_type === 'registration' ? order.registration_id : order.guild_member_id,
      ...(order.entity_type === 'registration' && order.registration_id
        ? { whatsapp_group: await bookingGroupForRegistration(supabase, env, order.registration_id) }
        : {}),
      receipt: {
        payment_id: payment.id,
        order_id: orderId,
        method: formatRazorpayMethodLabel(payment.method),
        amount_paid_paise: payment.amount,
        amount_paid_display: formatInrFromPaise(payment.amount),
        convenience_fee_paise: Math.max(0, payment.amount - order.amount_paise),
      },
    });
  }

  if (outcome.outcome === 'late_auth_sold_out' || outcome.outcome === 'needs_admin_review') {
    return jsonResponse({
      success: false,
      status: 'under_review',
      code: outcome.outcome,
      payment_id: payment.id,
      message:
        'We received your payment, but your reservation hold had expired while the payment completed. Our team has been alerted and will confirm your spot or refund you shortly — feel free to WhatsApp us at +91 96065 98024.',
    }, 202);
  }

  return jsonResponse({
    success: false,
    status: 'pending',
    error: 'Payment is still processing. Please check back in a moment.',
  }, 409);
}

/**
 * POST /api/payments/callback (Standard Checkout redirect mode for IG/WA WebViews)
 * GET  /api/payments/callback (Payment Link redirect callback)
 * Verifies the signature, confirms the booking, and 303-redirects to /pay.
 */
export async function handlePaymentCallback(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const siteUrl = (env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '');
  const redirect = (path: string) =>
    new Response(null, { status: 303, headers: { Location: `${siteUrl}${path}` } });

  if (!isRazorpayEnabled(env)) {
    return redirect('/pay?status=error');
  }

  const supabase = getSupabase(env);

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const linkId = url.searchParams.get('razorpay_payment_link_id') || '';
    const refId = url.searchParams.get('razorpay_payment_link_reference_id') || '';
    const linkStatus = url.searchParams.get('razorpay_payment_link_status') || '';
    const paymentId = url.searchParams.get('razorpay_payment_id') || '';
    const signature = url.searchParams.get('razorpay_signature') || '';

    const valid = await verifyPaymentLinkSignature(
      linkId,
      refId,
      linkStatus,
      paymentId,
      signature,
      env.RAZORPAY_KEY_SECRET || '',
    );
    if (!valid) return redirect('/pay?status=failed&reason=invalid_signature');

    const { data: order } = await supabase
      .from('payment_orders')
      .select('id')
      .eq('razorpay_payment_link_id', linkId)
      .maybeSingle();

    if (!order) return redirect('/pay?status=failed&reason=not_found');

    const payment = await fetchRazorpayPayment(env, paymentId);
    const outcome = await confirmPaymentAndNotify(supabase, env, ctx, order.id, payment);
    const finalStatus = outcome.outcome === 'confirmed'
      || outcome.outcome === 'late_auth_confirmed'
      || outcome.outcome === 'already_confirmed'
      ? 'confirmed'
      : outcome.outcome === 'late_auth_sold_out' || outcome.outcome === 'needs_admin_review'
        ? 'under_review'
        : 'failed';
    return redirect(`/pay?order=${encodeURIComponent(order.id)}&status=${finalStatus}`);
  }

  // POST application/x-www-form-urlencoded from Standard Checkout redirect: true
  const raw = await request.text();
  const params = new URLSearchParams(raw);
  const errorCode = params.get('error[code]');
  const errorDesc = params.get('error[description]');
  const errOrderId = params.get('error[metadata][order_id]');

  if (errorCode) {
    let internalId = '';
    if (errOrderId) {
      const { data: order } = await supabase
        .from('payment_orders')
        .select('id')
        .eq('razorpay_order_id', errOrderId)
        .maybeSingle();
      internalId = order?.id || '';
    }
    const qs = new URLSearchParams({
      ...(internalId ? { order: internalId } : {}),
      status: 'failed',
      ...(errorDesc ? { reason: errorDesc.slice(0, 140) } : {}),
    });
    return redirect(`/pay?${qs.toString()}`);
  }

  const orderId = params.get('razorpay_order_id') || '';
  const paymentId = params.get('razorpay_payment_id') || '';
  const signature = params.get('razorpay_signature') || '';

  const valid = await verifyCheckoutSignature(orderId, paymentId, signature, env.RAZORPAY_KEY_SECRET || '');
  if (!valid) return redirect('/pay?status=failed&reason=invalid_signature');

  const { data: order } = await supabase
    .from('payment_orders')
    .select('id')
    .eq('razorpay_order_id', orderId)
    .maybeSingle();
  if (!order) return redirect('/pay?status=failed&reason=not_found');

  const payment = await fetchRazorpayPayment(env, paymentId);
  const outcome = await confirmPaymentAndNotify(supabase, env, ctx, order.id, payment);
  const finalStatus = outcome.outcome === 'confirmed'
    || outcome.outcome === 'late_auth_confirmed'
    || outcome.outcome === 'already_confirmed'
    ? 'confirmed'
    : outcome.outcome === 'late_auth_sold_out' || outcome.outcome === 'needs_admin_review'
      ? 'under_review'
      : 'failed';
  return redirect(`/pay?order=${encodeURIComponent(order.id)}&status=${finalStatus}`);
}

/**
 * POST /api/payments/cancel-hold
 * Lets a user explicitly cancel an unpaid checkout hold (e.g. to change seats
 * or answers) so seats, credits, promos, plus-ones, and REPLAY claims release
 * immediately instead of waiting for the 15-minute expiry timer.
 */
export async function handleCancelPaymentHold(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { payment_order_id?: string } | null;
  const paymentOrderId = body?.payment_order_id?.trim() || '';
  if (!paymentOrderId) return jsonResponse({ error: 'payment_order_id is required' }, 400);

  const supabase = getSupabase(env);
  const { data: order } = await supabase
    .from('payment_orders')
    .select('id, entity_type, registration_id, guild_member_id, status, razorpay_payment_link_id')
    .eq('id', paymentOrderId)
    .maybeSingle();

  if (!order) return jsonResponse({ error: 'Order not found' }, 404);
  if (order.status === 'paid') {
    return jsonResponse({ error: 'This payment has already been completed' }, 409);
  }
  if (order.entity_type === 'manual') {
    return jsonResponse({ error: 'Admin payment links can only be cancelled from the admin tool' }, 403);
  }

  const entityId = order.entity_type === 'registration' ? order.registration_id : order.guild_member_id;
  if (!entityId) return jsonResponse({ error: 'Order entity missing' }, 400);

  if (order.razorpay_payment_link_id && isRazorpayEnabled(env)) {
    await cancelRazorpayPaymentLink(env, order.razorpay_payment_link_id);
  }

  const result = await releaseUnpaidHold(supabase, order.entity_type, entityId, 'user');
  return jsonResponse({ success: true, ...result });
}

/**
 * GET /api/payments/order/:id
 * Public, PII-minimized order status & checkout bootstrap for /pay?order=<id>.
 * Supports ?check=1 to actively query Razorpay if the user says they already paid.
 */
export async function handleGetPaymentOrder(
  orderId: string,
  url: URL,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!orderId) return jsonResponse({ error: 'Missing order ID' }, 400);

  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);

  const { data: order, error } = await supabase
    .from('payment_orders')
    .select('id, entity_type, registration_id, guild_member_id, manual_link_id, channel, razorpay_order_id, razorpay_payment_link_id, razorpay_payment_link_url, amount_paise, currency, status, expires_at')
    .eq('id', orderId)
    .maybeSingle();

  if (error || !order) {
    return jsonResponse({ error: 'Payment link not found' }, 404);
  }

  // Optional active check against Razorpay if user clicked "Already paid? Check status".
  if (url.searchParams.get('check') === '1' && order.status !== 'paid' && isRazorpayEnabled(env)) {
    try {
      let captured = null;
      if (order.razorpay_order_id) {
        const payments = await fetchRazorpayOrderPayments(env, order.razorpay_order_id);
        captured = payments.find((p) => p.status === 'captured' || p.status === 'authorized') ?? null;
      } else if (order.razorpay_payment_link_id) {
        const plink = await fetchRazorpayPaymentLink(env, order.razorpay_payment_link_id);
        if (plink.order_id) {
          const payments = await fetchRazorpayOrderPayments(env, plink.order_id);
          captured = payments.find((p) => p.status === 'captured' || p.status === 'authorized') ?? null;
        }
      }
      if (captured) {
        await confirmPaymentAndNotify(supabase, env, ctx, order.id, captured);
      }
    } catch (err) {
      console.warn('[payments] active order check failed:', err instanceof Error ? err.message : String(err));
    }
  }

  // Re-read status and minimal safe display details (no raw email/phone exposed).
  const { data: latestOrder } = await supabase
    .from('payment_orders')
    .select('id, entity_type, registration_id, guild_member_id, manual_link_id, razorpay_order_id, razorpay_payment_link_url, amount_paise, currency, status, expires_at')
    .eq('id', orderId)
    .single();

  const current = latestOrder || order;

  let title = 'Board Game Company';
  let subtitle = '';
  let firstName = '';
  let seats: number | null = null;
  let bookingStatus = 'pending';
  let receipt: Record<string, unknown> | null = null;
  let underReview = false;
  let whatsappGroup: BookingGroup | null = null;

  if (current.entity_type === 'registration' && current.registration_id) {
    const { data: reg } = await supabase
      .from('registrations')
      .select('id, event_id, name, seats, total_amount, payment_status, razorpay_payment_id, convenience_fee_paise, payment_method, events(name, date, venue_name)')
      .eq('id', current.registration_id)
      .maybeSingle();
    if (reg) {
      const ev = (reg as { events?: { name?: string; date?: string; venue_name?: string } | null }).events;
      title = ev?.name || 'Event Registration';
      subtitle = [ev?.venue_name, reg.seats > 1 ? `${reg.seats} seats` : '1 seat'].filter(Boolean).join(' · ');
      firstName = (reg.name || '').trim().split(/\s+/)[0] || '';
      seats = reg.seats;
      bookingStatus = reg.payment_status;
      if (reg.payment_status === 'confirmed') whatsappGroup = await bookingGroup(supabase, env, reg.event_id);
      if (reg.payment_status === 'confirmed' && reg.razorpay_payment_id) {
        const paidPaise = reg.total_amount * 100 + (reg.convenience_fee_paise || 0);
        receipt = {
          payment_id: reg.razorpay_payment_id,
          amount_paid_paise: paidPaise,
          amount_paid_display: formatInrFromPaise(paidPaise),
          convenience_fee_paise: reg.convenience_fee_paise || 0,
          method: formatRazorpayMethodLabel(reg.payment_method),
        };
      }
    }
  } else if (current.entity_type === 'guild' && current.guild_member_id) {
    const { data: gm } = await supabase
      .from('guild_path_members')
      .select('id, tier, amount, status, starts_at, expires_at, razorpay_payment_id, convenience_fee_paise, payment_method, users:user_id(name)')
      .eq('id', current.guild_member_id)
      .maybeSingle();
    if (gm) {
      const tierLabel = gm.tier.charAt(0).toUpperCase() + gm.tier.slice(1);
      title = `Guild Path — ${tierLabel}`;
      subtitle = `Valid ${gm.starts_at} to ${gm.expires_at}`;
      const u = (gm as { users?: { name?: string | null } | null }).users;
      firstName = (u?.name || '').trim().split(/\s+/)[0] || '';
      bookingStatus = gm.status === 'paid' ? 'confirmed' : gm.status;
      if (gm.status === 'paid' && gm.razorpay_payment_id) {
        const paidPaise = gm.amount * 100 + (gm.convenience_fee_paise || 0);
        receipt = {
          payment_id: gm.razorpay_payment_id,
          amount_paid_paise: paidPaise,
          amount_paid_display: formatInrFromPaise(paidPaise),
          convenience_fee_paise: gm.convenience_fee_paise || 0,
          method: formatRazorpayMethodLabel(gm.payment_method),
        };
      }
    }
  } else if (current.entity_type === 'manual' && current.manual_link_id) {
    const { data: link } = await supabase
      .from('manual_payment_links')
      .select('id, title, customer_name, amount_paise, status, razorpay_payment_id, convenience_fee_paise, payment_method, finance_categories(name)')
      .eq('id', current.manual_link_id)
      .maybeSingle();
    if (link) {
      const cat = (link as { finance_categories?: { name?: string } | null }).finance_categories;
      title = link.title || 'Payment to Board Game Company';
      subtitle = cat?.name || 'Board Game Company';
      firstName = (link.customer_name || '').trim().split(/\s+/)[0] || '';
      bookingStatus = link.status === 'paid' ? 'confirmed' : link.status;
      if (link.status === 'paid' && link.razorpay_payment_id) {
        const paidPaise = link.amount_paise + (link.convenience_fee_paise || 0);
        receipt = {
          payment_id: link.razorpay_payment_id,
          amount_paid_paise: paidPaise,
          amount_paid_display: formatInrFromPaise(paidPaise),
          convenience_fee_paise: link.convenience_fee_paise || 0,
          method: formatRazorpayMethodLabel(link.payment_method),
        };
      }
    }
  }

  if (current.status === 'paid' && bookingStatus !== 'confirmed') {
    const { data: payRow } = await supabase
      .from('razorpay_payments')
      .select('needs_attention, razorpay_payment_id')
      .eq('payment_order_id', current.id)
      .eq('needs_attention', true)
      .maybeSingle();
    if (payRow) underReview = true;
  }

  const isExpired = current.status === 'expired'
    || bookingStatus === 'expired'
    || (bookingStatus === 'pending' && Boolean(current.expires_at) && new Date(current.expires_at!).getTime() < Date.now());
  const payable = bookingStatus === 'pending' && !isExpired && isRazorpayEnabled(env);

  return jsonResponse({
    order: {
      id: current.id,
      entity_type: current.entity_type,
      title,
      subtitle,
      first_name: firstName,
      seats,
      amount_inr: Math.round(current.amount_paise / 100),
      amount_paise: current.amount_paise,
      currency: current.currency,
      status: underReview
        ? 'under_review'
        : bookingStatus === 'confirmed'
          ? 'confirmed'
          : isExpired
            ? 'expired'
            : bookingStatus === 'cancelled'
              ? 'cancelled'
              : 'pending',
      expires_at: current.expires_at,
      receipt,
      // Bookings only, and only once confirmed: an event's own group is private.
      whatsapp_group: whatsappGroup,
      payment_link_url: payable ? current.razorpay_payment_link_url : null,
      razorpay: payable && current.razorpay_order_id
        ? {
            key_id: env.RAZORPAY_KEY_ID,
            order_id: current.razorpay_order_id,
            amount_paise: current.amount_paise,
            currency: current.currency,
            name: 'Board Game Company',
            description: title,
          }
        : null,
    },
  });
}
