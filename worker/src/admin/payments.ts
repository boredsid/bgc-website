import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import {
  buildReceipt,
  cancelRazorpayPaymentLink,
  createRazorpayPaymentLink,
  createRazorpayRefund,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  fetchRazorpayPaymentLink,
  formatRazorpayMethodLabel,
  isRazorpayEnabled,
  RazorpayApiError,
} from '../razorpay';
import {
  confirmPaymentAndNotify,
  sendConfirmationAfterPayment,
  syncRecentSettlements,
} from '../payment-holds';
import {
  sendEventRegistrationEmailTracked,
  sendGuildPurchaseEmailTracked,
  sendRefundEmail,
} from '../email';

const ADMIN_LINK_TTL_HOURS = 24;

/**
 * Shared helper to create a 24h Razorpay Payment Link for a pending registration
 * or Guild Path membership (cancelling any open prior link first).
 */
export async function createPaymentLinkForEntity(
  env: Env,
  ctx: ExecutionContext,
  entityType: 'registration' | 'guild',
  entityId: string,
  adminEmail: string,
  sendEmail = false,
): Promise<{ ok: true; payment_link_url: string; payment_order_id: string; expires_at: string } | { ok: false; status: number; error: string }> {
  if (!isRazorpayEnabled(env)) {
    return { ok: false, status: 503, error: 'Razorpay is not enabled (check PAYMENT_MODE and API keys)' };
  }

  const supabase = getSupabase(env);
  const expiresAtDate = new Date(Date.now() + ADMIN_LINK_TTL_HOURS * 3600_000);
  const expiresAtIso = expiresAtDate.toISOString();
  const expireByUnix = Math.floor(expiresAtDate.getTime() / 1000);
  const callbackUrl = `${(env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '')}/api/payments/callback`;
  // Prefer direct API domain for callbacks so GET/POST hits Worker cleanly.
  const apiCallbackUrl = 'https://api.boardgamecompany.in/api/payments/callback';
  const effectiveCallback = env.ENVIRONMENT === 'development' ? callbackUrl : apiCallbackUrl;

  // Cancel any existing open payment links for this entity.
  const fkCol = entityType === 'registration' ? 'registration_id' : 'guild_member_id';
  const { data: openLinks } = await supabase
    .from('payment_orders')
    .select('id, razorpay_payment_link_id')
    .eq(fkCol, entityId)
    .in('status', ['created', 'attempted']);

  for (const old of openLinks || []) {
    if (old.razorpay_payment_link_id) {
      await cancelRazorpayPaymentLink(env, old.razorpay_payment_link_id);
    }
    await supabase
      .from('payment_orders')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', old.id);
  }

  if (entityType === 'registration') {
    const { data: reg } = await supabase
      .from('registrations')
      .select('id, event_id, user_id, name, phone, email, seats, total_amount, discount_applied, custom_answers, payment_status')
      .eq('id', entityId)
      .maybeSingle();

    if (!reg) return { ok: false, status: 404, error: 'Registration not found' };
    if (reg.payment_status !== 'pending') {
      return { ok: false, status: 409, error: `Cannot create a payment link for a ${reg.payment_status} registration` };
    }
    if (!reg.total_amount || reg.total_amount <= 0) {
      return { ok: false, status: 400, error: 'This registration has ₹0 due' };
    }

    const { data: event } = await supabase
      .from('events')
      .select('id, name, date, end_date, is_all_day, venue_name, venue_area, price_includes, custom_questions')
      .eq('id', reg.event_id)
      .single();

    const receipt = buildReceipt('reg', reg.id);
    const amountPaise = reg.total_amount * 100;
    const plink = await createRazorpayPaymentLink(env, {
      amountPaise,
      description: `${event?.name || 'BGC Event'} (${reg.seats} ${reg.seats === 1 ? 'seat' : 'seats'})`,
      referenceId: receipt,
      expireByUnix,
      customer: { name: reg.name, email: reg.email, contact: reg.phone },
      callbackUrl: effectiveCallback,
      notes: {
        entity_type: 'registration',
        entity_id: reg.id,
        event_id: reg.event_id,
        phone: reg.phone,
      },
    });

    const { data: orderRow, error: orderErr } = await supabase
      .from('payment_orders')
      .insert({
        entity_type: 'registration',
        registration_id: reg.id,
        user_id: reg.user_id,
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
      })
      .select('id')
      .single();

    if (orderErr || !orderRow) {
      await cancelRazorpayPaymentLink(env, plink.id);
      return { ok: false, status: 500, error: 'Failed to store payment link' };
    }

    await supabase
      .from('registrations')
      .update({
        payment_provider: 'razorpay',
        payment_expires_at: expiresAtIso,
      })
      .eq('id', reg.id);

    if (sendEmail && reg.email && event) {
      const customQuestions = (event.custom_questions || []) as Array<{ id: string; label: string }>;
      const answers = (reg.custom_answers || {}) as Record<string, string | boolean>;
      const customForEmail = customQuestions
        .filter((q) => answers[q.id] !== undefined && answers[q.id] !== null && answers[q.id] !== '' && answers[q.id] !== false)
        .map((q) => ({ id: q.id, label: q.label, answer: answers[q.id] }));

      ctx.waitUntil(
        sendEventRegistrationEmailTracked(
          supabase,
          reg.id,
          {
            to: reg.email,
            name: reg.name,
            event: {
              name: event.name,
              date: event.date,
              end_date: event.end_date ?? null,
              is_all_day: !!event.is_all_day,
              venue_name: event.venue_name,
              venue_area: event.venue_area ?? null,
              price_includes: event.price_includes ?? null,
            },
            seats: reg.seats,
            total_amount: reg.total_amount,
            discount_applied: reg.discount_applied,
            custom_questions: customForEmail,
            upi: { id: env.UPI_ID || '', payee_name: 'Board Game Company' },
            payment_url: plink.short_url,
            payment_link: { url: plink.short_url, expires_at: expiresAtIso },
          },
          env,
        ),
      );
    }

    return { ok: true, payment_link_url: plink.short_url, payment_order_id: orderRow.id, expires_at: expiresAtIso };
  }

  // Guild membership payment link
  const { data: gm } = await supabase
    .from('guild_path_members')
    .select('id, user_id, tier, amount, status, starts_at, expires_at, users:user_id(name, phone, email)')
    .eq('id', entityId)
    .maybeSingle();

  if (!gm) return { ok: false, status: 404, error: 'Guild membership not found' };
  if (gm.status !== 'pending') {
    return { ok: false, status: 409, error: `Cannot create a payment link for a ${gm.status} membership` };
  }
  if (!gm.amount || gm.amount <= 0) {
    return { ok: false, status: 400, error: 'This membership has ₹0 due' };
  }

  const user = (gm as { users?: { name?: string | null; phone?: string | null; email?: string | null } | null }).users;
  const tierName = gm.tier.charAt(0).toUpperCase() + gm.tier.slice(1);
  const receipt = buildReceipt('gld', gm.id);
  const amountPaise = gm.amount * 100;

  const plink = await createRazorpayPaymentLink(env, {
    amountPaise,
    description: `Guild Path — ${tierName} Membership`,
    referenceId: receipt,
    expireByUnix,
    customer: {
      name: user?.name || undefined,
      email: user?.email || undefined,
      contact: user?.phone || undefined,
    },
    callbackUrl: effectiveCallback,
    notes: {
      entity_type: 'guild',
      entity_id: gm.id,
      tier: gm.tier,
      phone: user?.phone || '',
    },
  });

  const { data: orderRow, error: orderErr } = await supabase
    .from('payment_orders')
    .insert({
      entity_type: 'guild',
      guild_member_id: gm.id,
      user_id: gm.user_id,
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
    })
    .select('id')
    .single();

  if (orderErr || !orderRow) {
    await cancelRazorpayPaymentLink(env, plink.id);
    return { ok: false, status: 500, error: 'Failed to store payment link' };
  }

  await supabase
    .from('guild_path_members')
    .update({
      payment_provider: 'razorpay',
      payment_expires_at: expiresAtIso,
    })
    .eq('id', gm.id);

  if (sendEmail && user?.email) {
    const start = new Date(`${gm.starts_at}T00:00:00Z`);
    const end = new Date(`${gm.expires_at}T00:00:00Z`);
    const periodMonths = Math.max(1, (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + (end.getUTCMonth() - start.getUTCMonth()));
    ctx.waitUntil(
      sendGuildPurchaseEmailTracked(
        supabase,
        gm.id,
        {
          to: user.email,
          name: user.name || 'Member',
          tier_key: gm.tier as 'initiate' | 'adventurer' | 'pathfinder' | 'guildmaster',
          tier_name: tierName,
          period_months: periodMonths,
          starts_at: gm.starts_at,
          expires_at: gm.expires_at,
          total_amount: gm.amount,
          upi: { id: env.UPI_ID || '', payee_name: 'Board Game Company' },
          payment_url: plink.short_url,
          payment_link: { url: plink.short_url, expires_at: expiresAtIso },
        },
        env,
      ),
    );
  }

  return { ok: true, payment_link_url: plink.short_url, payment_order_id: orderRow.id, expires_at: expiresAtIso };
}

export async function handleAdminCreatePaymentLink(
  entityType: 'registration' | 'guild',
  entityId: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  adminEmail: string,
): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { send_email?: boolean } | null;
  try {
    const res = await createPaymentLinkForEntity(env, ctx, entityType, entityId, adminEmail, body?.send_email === true);
    if (!res.ok) return jsonResponse({ error: res.error }, res.status);
    return jsonResponse({ success: true, ...res }, 201);
  } catch (err) {
    const msg = err instanceof RazorpayApiError ? err.message : 'Failed to create Razorpay payment link';
    return jsonResponse({ error: msg }, 502);
  }
}

/**
 * Initiates a full or partial Razorpay refund, persists `razorpay_refunds`,
 * posts Finance immediately if synchronous `status === 'processed'`, and emails
 * the customer. Shared by the standalone refund endpoint and unified cancel flow.
 */
export async function issueRazorpayRefund(
  env: Env,
  ctx: ExecutionContext,
  params: {
    razorpayPaymentId: string;
    amountPaise?: number;
    speed?: 'normal' | 'optimum';
    reason?: string | null;
    initiatedBy: string;
  },
): Promise<{ ok: true; refund: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  if (!isRazorpayEnabled(env)) {
    return { ok: false, status: 503, error: 'Razorpay is not enabled' };
  }

  const supabase = getSupabase(env);
  const { data: payRow } = await supabase
    .from('razorpay_payments')
    .select('razorpay_payment_id, registration_id, guild_member_id, manual_link_id, amount_paise, amount_refunded_paise, status')
    .eq('razorpay_payment_id', params.razorpayPaymentId)
    .maybeSingle();

  if (!payRow) {
    return { ok: false, status: 404, error: 'Razorpay payment record not found' };
  }
  if (payRow.status !== 'captured' && payRow.status !== 'refunded') {
    return { ok: false, status: 409, error: `Cannot refund a payment with status "${payRow.status}"` };
  }

  const refundablePaise = Math.max(0, payRow.amount_paise - (payRow.amount_refunded_paise || 0));
  if (refundablePaise <= 0) {
    return { ok: false, status: 409, error: 'This payment has already been fully refunded' };
  }

  const targetPaise = params.amountPaise !== undefined ? Math.round(params.amountPaise) : refundablePaise;
  if (targetPaise <= 0 || targetPaise > refundablePaise) {
    return {
      ok: false,
      status: 400,
      error: `Refund amount must be between ₹0.01 and ₹${(refundablePaise / 100).toFixed(2)}`,
    };
  }

  const speed = params.speed === 'optimum' ? 'optimum' : 'normal';

  let rzpRefund;
  try {
    rzpRefund = await createRazorpayRefund(env, payRow.razorpay_payment_id, {
      amountPaise: targetPaise,
      speed,
      receipt: buildReceipt('ref', payRow.registration_id || payRow.guild_member_id || payRow.manual_link_id || payRow.razorpay_payment_id),
      notes: {
        initiated_by: params.initiatedBy,
        ...(params.reason ? { reason: params.reason } : {}),
        ...(payRow.registration_id ? { registration_id: payRow.registration_id } : {}),
        ...(payRow.guild_member_id ? { guild_member_id: payRow.guild_member_id } : {}),
        ...(payRow.manual_link_id ? { manual_link_id: payRow.manual_link_id } : {}),
      },
    });
  } catch (err) {
    const msg = err instanceof RazorpayApiError ? err.message : 'Razorpay refund request failed';
    return { ok: false, status: 502, error: msg };
  }

  const { data: savedRefund, error: insertErr } = await supabase
    .from('razorpay_refunds')
    .upsert(
      {
        razorpay_refund_id: rzpRefund.id,
        razorpay_payment_id: payRow.razorpay_payment_id,
        registration_id: payRow.registration_id,
        guild_member_id: payRow.guild_member_id,
        manual_link_id: payRow.manual_link_id ?? null,
        amount_paise: rzpRefund.amount,
        speed_requested: rzpRefund.speed_requested || speed,
        speed_processed: rzpRefund.speed_processed ?? null,
        status: rzpRefund.status,
        reason: params.reason ?? null,
        initiated_by: params.initiatedBy,
        processed_at: rzpRefund.status === 'processed' ? new Date().toISOString() : null,
        raw_payload: rzpRefund,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'razorpay_refund_id' },
    )
    .select('*')
    .single();

  if (insertErr) {
    console.error('[admin/payments] failed to store refund:', insertErr);
  }

  await supabase.rpc('record_razorpay_refund_finance', {
    p_razorpay_refund_id: rzpRefund.id,
  });

  // Notify customer via email in background.
  ctx.waitUntil(
    (async () => {
      if (payRow.registration_id) {
        const { data: reg } = await supabase
          .from('registrations')
          .select('name, email, events(name)')
          .eq('id', payRow.registration_id)
          .maybeSingle();
        if (reg?.email) {
          const ev = (reg as { events?: { name?: string } | null }).events;
          await sendRefundEmail(
            {
              to: reg.email,
              name: reg.name,
              item_name: ev?.name || 'BGC Event',
              refund_amount_paise: rzpRefund.amount,
              refund_id: rzpRefund.id,
              speed: rzpRefund.speed_processed || speed,
              reason: params.reason,
            },
            env,
          );
        }
      } else if (payRow.guild_member_id) {
        const { data: gm } = await supabase
          .from('guild_path_members')
          .select('tier, users:user_id(name, email)')
          .eq('id', payRow.guild_member_id)
          .maybeSingle();
        const u = (gm as { users?: { name?: string | null; email?: string | null } | null } | null)?.users;
        if (gm && u?.email) {
          await sendRefundEmail(
            {
              to: u.email,
              name: u.name || 'Member',
              item_name: `Guild Path (${gm.tier.charAt(0).toUpperCase() + gm.tier.slice(1)})`,
              refund_amount_paise: rzpRefund.amount,
              refund_id: rzpRefund.id,
              speed: rzpRefund.speed_processed || speed,
              reason: params.reason,
            },
            env,
          );
        }
      } else if (payRow.manual_link_id) {
        const { data: link } = await supabase
          .from('manual_payment_links')
          .select('title, customer_name, customer_email')
          .eq('id', payRow.manual_link_id)
          .maybeSingle();
        if (link?.customer_email) {
          await sendRefundEmail(
            {
              to: link.customer_email,
              name: link.customer_name || 'Customer',
              item_name: link.title || 'Board Game Company',
              refund_amount_paise: rzpRefund.amount,
              refund_id: rzpRefund.id,
              speed: rzpRefund.speed_processed || speed,
              reason: params.reason,
            },
            env,
          );
        }
      }
    })().catch((err) => console.error('[admin/payments] refund email error:', err)),
  );

  return { ok: true, refund: savedRefund || rzpRefund };
}

export async function handleAdminRefundPayment(
  razorpayPaymentId: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  adminEmail: string,
): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as {
    amount_paise?: number;
    amount_inr?: number;
    speed?: 'normal' | 'optimum';
    reason?: string;
  } | null;

  const amountPaise = typeof body?.amount_paise === 'number'
    ? body.amount_paise
    : typeof body?.amount_inr === 'number'
      ? Math.round(body.amount_inr * 100)
      : undefined;

  const result = await issueRazorpayRefund(env, ctx, {
    razorpayPaymentId,
    amountPaise,
    speed: body?.speed,
    reason: body?.reason ?? null,
    initiatedBy: adminEmail,
  });
  if (!result.ok) return jsonResponse({ error: result.error }, result.status);
  return jsonResponse({ success: true, refund: result.refund });
}

/**
 * POST /api/admin/payments/:paymentId/force-confirm
 * One-tap "Squeeze in & Confirm" for a held late-authorization payment on a
 * sold-out event (or payment flagged needs_attention).
 */
export async function handleAdminForceConfirmPayment(
  razorpayPaymentId: string,
  env: Env,
  ctx: ExecutionContext,
  adminEmail: string,
): Promise<Response> {
  const supabase = getSupabase(env);
  const { data: payRow } = await supabase
    .from('razorpay_payments')
    .select('razorpay_payment_id, method, amount_paise, convenience_fee_paise')
    .eq('razorpay_payment_id', razorpayPaymentId)
    .maybeSingle();

  if (!payRow) return jsonResponse({ error: 'Payment not found' }, 404);

  const { data, error } = await supabase.rpc('admin_force_confirm_late_payment', {
    p_razorpay_payment_id: razorpayPaymentId,
    p_admin_email: adminEmail,
  });

  if (error) {
    console.error('[admin/payments] force-confirm failed:', error);
    return jsonResponse({ error: error.message || 'Failed to confirm payment' }, 500);
  }

  const res = (data ?? {}) as {
    ok?: boolean;
    error?: string;
    entity_type?: 'registration' | 'guild' | 'manual';
    entity_id?: string;
    should_send_email?: boolean;
  };
  if (!res.ok) return jsonResponse({ error: res.error || 'Could not confirm payment' }, 400);

  if (res.should_send_email && res.entity_type && res.entity_id) {
    ctx.waitUntil(
      sendConfirmationAfterPayment(
        supabase,
        res.entity_type,
        res.entity_id,
        {
          paymentId: payRow.razorpay_payment_id,
          methodLabel: formatRazorpayMethodLabel(payRow.method),
          amountPaidPaise: payRow.amount_paise,
          convenienceFeePaise: payRow.convenience_fee_paise || 0,
        },
        env,
      ).catch((err) => console.error('[admin/payments] force-confirm email error:', err)),
    );
  }

  return jsonResponse({ success: true, ...res });
}

/**
 * POST /api/admin/payments/orders/:orderId/reconcile
 * Admin "Check Razorpay Status" button for any pending order.
 */
export async function handleAdminReconcileOrder(
  orderId: string,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!isRazorpayEnabled(env)) {
    return jsonResponse({ error: 'Razorpay is not enabled' }, 503);
  }
  const supabase = getSupabase(env);
  const { data: order } = await supabase
    .from('payment_orders')
    .select('id, razorpay_order_id, razorpay_payment_link_id, status')
    .eq('id', orderId)
    .maybeSingle();

  if (!order) return jsonResponse({ error: 'Payment order not found' }, 404);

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
      } else if (plink.payments?.[0]?.payment_id) {
        const p = await fetchRazorpayPayment(env, plink.payments[0].payment_id);
        if (p.status === 'captured' || p.status === 'authorized') captured = p;
      }
    }

    if (!captured) {
      return jsonResponse({ success: true, found_payment: false, message: 'No captured payment found on Razorpay yet.' });
    }

    const outcome = await confirmPaymentAndNotify(supabase, env, ctx, order.id, captured);
    return jsonResponse({ success: true, found_payment: true, outcome });
  } catch (err) {
    const msg = err instanceof RazorpayApiError ? err.message : 'Failed to query Razorpay';
    return jsonResponse({ error: msg }, 502);
  }
}

/**
 * GET /api/admin/finance/razorpay/overview
 * Powers the Razorpay tab in Admin Finance: settlements, disputes, and
 * payments flagged `needs_attention` (e.g. late UPI on sold-out events).
 */
export async function handleAdminRazorpayOverview(env: Env): Promise<Response> {
  const supabase = getSupabase(env);

  const [settlementsRes, disputesRes, attentionRes, accountsRes] = await Promise.all([
    supabase
      .from('razorpay_settlements')
      .select('*')
      .order('settled_at', { ascending: false })
      .limit(50),
    supabase
      .from('razorpay_disputes')
      .select('*, registrations(id, name, phone, event_id, events(name)), guild_path_members(id, tier, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('razorpay_payments')
      .select('*, registrations(id, name, phone, seats, total_amount, payment_status, event_id, events(name)), guild_path_members(id, tier, amount, status, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .eq('needs_attention', true)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('finance_accounts')
      .select('id, name, system_role, is_active')
      .in('system_role', ['razorpay_clearing', 'primary_bank']),
  ]);

  if (settlementsRes.error || disputesRes.error || attentionRes.error) {
    return jsonResponse({ error: 'Failed to load Razorpay finance overview' }, 500);
  }

  const accounts = accountsRes.data || [];
  return jsonResponse({
    enabled: isRazorpayEnabled(env),
    key_mode: (env.RAZORPAY_KEY_ID || '').startsWith('rzp_live_') ? 'live' : (env.RAZORPAY_KEY_ID || '').startsWith('rzp_test_') ? 'test' : 'unconfigured',
    clearing_account: accounts.find((a) => a.system_role === 'razorpay_clearing') ?? null,
    bank_account: accounts.find((a) => a.system_role === 'primary_bank') ?? null,
    settlements: settlementsRes.data || [],
    disputes: disputesRes.data || [],
    attention_payments: attentionRes.data || [],
  });
}

/**
 * POST /api/admin/finance/razorpay/sync-settlements
 * On-demand sync from Razorpay Settlements + Combined Recon API.
 */
export async function handleAdminSyncSettlements(env: Env): Promise<Response> {
  if (!isRazorpayEnabled(env)) {
    return jsonResponse({ error: 'Razorpay is not enabled' }, 503);
  }
  try {
    const result = await syncRecentSettlements(env, 25);
    return jsonResponse({ success: true, ...result });
  } catch (err) {
    const msg = err instanceof RazorpayApiError ? err.message : 'Failed to sync Razorpay settlements';
    return jsonResponse({ error: msg }, 502);
  }
}
