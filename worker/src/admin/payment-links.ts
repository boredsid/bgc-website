import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import {
  buildReceipt,
  cancelRazorpayPaymentLink,
  createRazorpayPaymentLink,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  fetchRazorpayPaymentLink,
  isRazorpayEnabled,
  RazorpayApiError,
} from '../razorpay';
import {
  confirmPaymentAndNotify,
  releaseExpiredPaymentHolds,
  releaseUnpaidHold,
} from '../payment-holds';

const MAX_AMOUNT_PAISE = 1_000_000_00; // ₹10,00,000 safety ceiling
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function trimmedOrNull(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function normalizePhone(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const digits = v.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return null;
}

function parseAmountPaise(raw: unknown): number | null {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/,/g, '');
    if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100);
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.round(raw * 100);
    if (Math.abs(raw * 100 - rounded) > 1e-6) return null;
    return rounded;
  }
  return null;
}

const LINK_SELECT = [
  '*',
  'category:finance_categories(id, name, transaction_type)',
  'event:events(id, name)',
  'corporate_event:corporate_events(id, company_name, title)',
].join(', ');

/**
 * GET /api/admin/finance/payment-links
 * Lists standalone Razorpay payment links created by admins, enriched with
 * linked Razorpay payment details (method, RRN, refundable paise) and order ID.
 */
export async function handleListManualPaymentLinks(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);

  const statusFilter = url.searchParams.get('status')?.trim() || '';
  let query = supabase
    .from('manual_payment_links')
    .select(LINK_SELECT)
    .order('created_at', { ascending: false })
    .limit(100);

  if (statusFilter && ['pending', 'paid', 'expired', 'cancelled'].includes(statusFilter)) {
    query = query.eq('status', statusFilter);
  }

  const { data: links, error } = await query;
  if (error) {
    console.error('[admin/payment-links] list failed:', error);
    return jsonResponse({ error: 'Failed to load payment links' }, 500);
  }

  const rows = (links || []) as unknown as Array<Record<string, unknown> & { id: string; razorpay_payment_id?: string | null }>;
  const linkIds = rows.map((r) => r.id);

  let paymentsByLink = new Map<string, Record<string, unknown>>();
  if (linkIds.length > 0) {
    const { data: payments } = await supabase
      .from('razorpay_payments')
      .select('id, manual_link_id, razorpay_payment_id, amount_paise, convenience_fee_paise, amount_refunded_paise, status, refund_status, method, vpa, bank, card_network, card_last4, acquirer_rrn, captured_at')
      .in('manual_link_id', linkIds)
      .order('created_at', { ascending: false });

    for (const p of (payments || []) as Array<Record<string, unknown> & { manual_link_id?: string | null }>) {
      if (p.manual_link_id && !paymentsByLink.has(p.manual_link_id)) {
        paymentsByLink.set(p.manual_link_id, p);
      }
    }
  }

  const enriched = rows.map((row) => ({
    ...row,
    payment: paymentsByLink.get(row.id) ?? null,
  }));

  return jsonResponse({ payment_links: enriched });
}

/**
 * POST /api/admin/finance/payment-links
 * Creates a standalone Razorpay Payment Link that anyone can pay, automatically
 * posting income into Finance under the chosen category when paid.
 */
export async function handleCreateManualPaymentLink(
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  if (!isRazorpayEnabled(env)) {
    return jsonResponse({ error: 'Razorpay is not enabled (check PAYMENT_MODE and API keys)' }, 503);
  }

  const body = (await request.json().catch(() => null)) as {
    title?: unknown;
    amount?: unknown;
    category_id?: unknown;
    customer_name?: unknown;
    customer_phone?: unknown;
    customer_email?: unknown;
    notify_sms?: unknown;
    notify_email?: unknown;
    expires_in_days?: unknown;
    event_id?: unknown;
    corporate_event_id?: unknown;
    notes?: unknown;
  } | null;

  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const title = trimmedOrNull(body.title, 200);
  if (!title || title.length < 2) {
    return jsonResponse({ error: 'Enter a clear payment description (at least 2 characters).' }, 400);
  }

  const amountPaise = parseAmountPaise(body.amount);
  if (amountPaise === null || amountPaise < 100 || amountPaise > MAX_AMOUNT_PAISE) {
    return jsonResponse({ error: 'Enter an amount between ₹1 and ₹10,00,000 (up to 2 decimal places).' }, 400);
  }

  const categoryId = trimmedOrNull(body.category_id, 64);
  if (!categoryId) {
    return jsonResponse({ error: 'Choose an income category for Finance bookkeeping.' }, 400);
  }

  const customerName = trimmedOrNull(body.customer_name, 100);
  const rawPhone = typeof body.customer_phone === 'string' ? body.customer_phone.trim() : '';
  const customerPhone = rawPhone ? normalizePhone(rawPhone) : null;
  if (rawPhone && !customerPhone) {
    return jsonResponse({ error: 'Phone number must be a valid 10-digit mobile number (or leave blank).' }, 400);
  }

  const customerEmail = trimmedOrNull(body.customer_email, 120);
  if (customerEmail && !EMAIL_RE.test(customerEmail)) {
    return jsonResponse({ error: 'Enter a valid email address (or leave blank).' }, 400);
  }

  const eventId = trimmedOrNull(body.event_id, 64);
  const corporateEventId = trimmedOrNull(body.corporate_event_id, 64);
  const notes = trimmedOrNull(body.notes, 500);
  const notifySms = Boolean(body.notify_sms && customerPhone);
  const notifyEmail = Boolean(body.notify_email && customerEmail);

  let expiresAtIso: string | null = null;
  let expireByUnix: number | null = null;
  if (body.expires_in_days !== null && body.expires_in_days !== undefined && body.expires_in_days !== '') {
    const days = Number(body.expires_in_days);
    if (!Number.isFinite(days) || days <= 0 || days > 365) {
      return jsonResponse({ error: 'Expiry must be between 1 and 365 days (or No expiry).' }, 400);
    }
    const expDate = new Date(Date.now() + days * 24 * 3600_000);
    expiresAtIso = expDate.toISOString();
    expireByUnix = Math.floor(expDate.getTime() / 1000);
  }

  const supabase = getSupabase(env);

  const { data: cat } = await supabase
    .from('finance_categories')
    .select('id, name, transaction_type, is_active')
    .eq('id', categoryId)
    .maybeSingle();

  if (!cat || cat.transaction_type !== 'income' || !cat.is_active) {
    return jsonResponse({ error: 'Selected category must be an active Income category.' }, 400);
  }

  // Insert the DB record first (pending) so we have a stable UUID for receipt & notes,
  // then create the Razorpay Payment Link; clean up if either step fails.
  const { data: createdLink, error: insertErr } = await supabase
    .from('manual_payment_links')
    .insert({
      title,
      amount_paise: amountPaise,
      currency: 'INR',
      category_id: categoryId,
      event_id: eventId,
      corporate_event_id: corporateEventId,
      customer_name: customerName,
      customer_phone: customerPhone,
      customer_email: customerEmail,
      notes,
      status: 'pending',
      expires_at: expiresAtIso,
      created_by: adminEmail,
    })
    .select('id')
    .single();

  if (insertErr || !createdLink) {
    console.error('[admin/payment-links] insert failed:', insertErr);
    return jsonResponse({ error: 'Failed to create payment link record' }, 500);
  }

  const receipt = buildReceipt('lnk', createdLink.id);
  const apiCallbackUrl = env.ENVIRONMENT === 'development'
    ? `${(env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '')}/api/payments/callback`
    : 'https://api.boardgamecompany.in/api/payments/callback';

  let plink;
  try {
    plink = await createRazorpayPaymentLink(env, {
      amountPaise,
      description: title,
      referenceId: receipt,
      expireByUnix,
      customer: {
        name: customerName,
        email: customerEmail,
        contact: customerPhone,
      },
      callbackUrl: apiCallbackUrl,
      notifySms,
      notifyEmail,
      notes: {
        entity_type: 'manual',
        entity_id: createdLink.id,
        category: cat.name,
        created_by: adminEmail,
      },
    });
  } catch (err) {
    await supabase.from('manual_payment_links').delete().eq('id', createdLink.id);
    const msg = err instanceof RazorpayApiError ? err.message : 'Failed to create Razorpay payment link';
    return jsonResponse({ error: msg }, 502);
  }

  const { error: updateErr } = await supabase
    .from('manual_payment_links')
    .update({
      razorpay_payment_link_id: plink.id,
      razorpay_payment_link_url: plink.short_url,
      updated_at: new Date().toISOString(),
    })
    .eq('id', createdLink.id);

  const { error: orderErr } = await supabase
    .from('payment_orders')
    .insert({
      entity_type: 'manual',
      manual_link_id: createdLink.id,
      channel: 'admin',
      razorpay_order_id: plink.order_id ?? null,
      razorpay_payment_link_id: plink.id,
      razorpay_payment_link_url: plink.short_url,
      receipt,
      amount_paise: amountPaise,
      currency: 'INR',
      status: 'created',
      expires_at: expiresAtIso,
      created_by: adminEmail,
    });

  if (updateErr || orderErr) {
    console.error('[admin/payment-links] finalize failed:', updateErr, orderErr);
    await cancelRazorpayPaymentLink(env, plink.id);
    await supabase.from('manual_payment_links').delete().eq('id', createdLink.id);
    return jsonResponse({ error: 'Failed to store Razorpay payment link' }, 500);
  }

  const { data: fullLink } = await supabase
    .from('manual_payment_links')
    .select(LINK_SELECT)
    .eq('id', createdLink.id)
    .single();

  const fullRecord = (fullLink ?? createdLink) as unknown as Record<string, unknown>;
  return jsonResponse({ payment_link: { ...fullRecord, payment: null } }, 201);
}

/**
 * POST /api/admin/finance/payment-links/:id/cancel
 * Cancels an unpaid manual Razorpay payment link so it can no longer be paid.
 */
export async function handleCancelManualPaymentLink(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data: link } = await supabase
    .from('manual_payment_links')
    .select('id, status, razorpay_payment_link_id')
    .eq('id', id)
    .maybeSingle();

  if (!link) return jsonResponse({ error: 'Payment link not found' }, 404);
  if (link.status === 'paid') {
    return jsonResponse({ error: 'This link has already been paid. Use Refund instead.' }, 409);
  }
  if (link.status !== 'pending') {
    return jsonResponse({ success: true, already_closed: true, status: link.status });
  }

  if (link.razorpay_payment_link_id && isRazorpayEnabled(env)) {
    const cancelled = await cancelRazorpayPaymentLink(env, link.razorpay_payment_link_id);
    if (!cancelled) {
      // Check live status in case it was just paid or already expired on Razorpay.
      try {
        const live = await fetchRazorpayPaymentLink(env, link.razorpay_payment_link_id);
        if (live.status === 'paid') {
          return jsonResponse({ error: 'This link was just paid on Razorpay — click Check status instead.' }, 409);
        }
      } catch {
        // Proceed with local cancellation if Razorpay link is unreachable.
      }
    }
  }

  await releaseUnpaidHold(supabase, 'manual', link.id, 'admin');
  return jsonResponse({ success: true, status: 'cancelled' });
}

/**
 * POST /api/admin/finance/payment-links/:id/reconcile
 * Actively queries Razorpay for the link's live status, confirming & posting
 * to Finance if paid or syncing expired/cancelled status.
 */
export async function handleReconcileManualPaymentLink(
  id: string,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!isRazorpayEnabled(env)) {
    return jsonResponse({ error: 'Razorpay is not enabled' }, 503);
  }

  const supabase = getSupabase(env);
  const { data: order } = await supabase
    .from('payment_orders')
    .select('id, manual_link_id, razorpay_order_id, razorpay_payment_link_id, status')
    .eq('manual_link_id', id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!order || !order.razorpay_payment_link_id) {
    return jsonResponse({ error: 'Payment link order not found' }, 404);
  }

  try {
    const plink = await fetchRazorpayPaymentLink(env, order.razorpay_payment_link_id);
    let captured = null;
    if (plink.order_id) {
      const payments = await fetchRazorpayOrderPayments(env, plink.order_id);
      captured = payments.find((p) => p.status === 'captured' || p.status === 'authorized') ?? null;
    } else if (plink.payments?.[0]?.payment_id) {
      const p = await fetchRazorpayPayment(env, plink.payments[0].payment_id);
      if (p.status === 'captured' || p.status === 'authorized') captured = p;
    }

    if (captured) {
      const outcome = await confirmPaymentAndNotify(supabase, env, ctx, order.id, captured);
      return jsonResponse({ success: true, found_payment: true, status: 'paid', outcome });
    }

    if (plink.status === 'expired' || plink.status === 'cancelled') {
      await releaseUnpaidHold(
        supabase,
        'manual',
        id,
        plink.status === 'expired' ? 'payment_expired' : 'admin',
      );
      return jsonResponse({
        success: true,
        found_payment: false,
        status: plink.status,
        message: `Link is ${plink.status} on Razorpay.`,
      });
    }

    return jsonResponse({
      success: true,
      found_payment: false,
      status: 'pending',
      message: 'Still awaiting payment on Razorpay.',
    });
  } catch (err) {
    const msg = err instanceof RazorpayApiError ? err.message : 'Failed to query Razorpay';
    return jsonResponse({ error: msg }, 502);
  }
}
