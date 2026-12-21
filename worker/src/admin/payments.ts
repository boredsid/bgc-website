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
    skipEmail?: boolean;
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

  // Notify customer via email in background (unless caller sends a unified email).
  if (!params.skipEmail) {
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
  }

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

export interface UnifiedPaymentItem {
  id: string;
  kind: 'payment' | 'refund' | 'dispute' | 'unpaid_link';
  razorpay_payment_id: string | null;
  razorpay_refund_id?: string | null;
  razorpay_dispute_id?: string | null;
  payment_order_id?: string | null;
  manual_link_id?: string | null;
  created_at: string;
  who: string;
  phone: string | null;
  for_label: string;
  amount_paise: number;
  convenience_fee_paise: number;
  how: string;
  status_key: 'held' | 'paid' | 'not_paid' | 'refunded' | 'chargeback' | 'failed';
  status_label: string;
  needs_attention: boolean;
  attention_reason: string | null;
  acquirer_rrn: string | null;
  payment_link_url?: string | null;
  expires_at?: string | null;
  respond_by?: string | null;
  registration_id?: string | null;
  guild_member_id?: string | null;
  event_id?: string | null;
  event_name?: string | null;
  event_date?: string | null;
  event_capacity?: number | null;
  event_taken?: number | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatMethodShort(method: string | null | undefined): string {
  if (!method) return 'Razorpay';
  if (method === 'upi') return 'UPI';
  if (method === 'card') return 'Card';
  if (method === 'netbanking') return 'Netbanking';
  if (method === 'wallet') return 'Wallet';
  return method.charAt(0).toUpperCase() + method.slice(1);
}

/**
 * GET /api/admin/payments
 * Unified feed powering Money → Payments & refunds:
 * combines Razorpay payments (including held late payments), refunds, disputes,
 * and unpaid payment links with server-computed tab counts and search.
 */
export async function handleAdminListPayments(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const filter = (url.searchParams.get('filter') || 'all').trim();
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();

  const [paymentsRes, refundsRes, disputesRes, unpaidOrdersRes, manualLinksRes] = await Promise.all([
    supabase
      .from('razorpay_payments')
      .select('*, registrations(id, name, phone, seats, total_amount, payment_status, event_id, events(id, name, date, capacity)), guild_path_members(id, tier, amount, status, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .order('created_at', { ascending: false })
      .limit(150),
    supabase
      .from('razorpay_refunds')
      .select('*, registrations(id, name, phone, event_id, events(name)), guild_path_members(id, tier, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('razorpay_disputes')
      .select('*, registrations(id, name, phone, event_id, events(name)), guild_path_members(id, tier, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('payment_orders')
      .select('id, entity_type, registration_id, guild_member_id, manual_link_id, channel, razorpay_payment_link_url, amount_paise, status, expires_at, created_at, registrations(id, name, phone, seats, event_id, events(name)), guild_path_members(id, tier, users:user_id(name, phone)), manual_payment_links(id, title, customer_name, customer_phone)')
      .in('status', ['created', 'attempted'])
      .not('razorpay_payment_link_url', 'is', null)
      .order('created_at', { ascending: false })
      .limit(80),
    supabase
      .from('manual_payment_links')
      .select('id, title, amount_paise, status, customer_name, customer_phone, razorpay_payment_link_url, expires_at, created_at')
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(80),
  ]);

  if (paymentsRes.error || refundsRes.error || disputesRes.error) {
    return jsonResponse({ error: 'Failed to load payments' }, 500);
  }

  const rawPayments = (paymentsRes.data || []) as Array<any>;
  const rawRefunds = (refundsRes.data || []) as Array<any>;
  const rawDisputes = (disputesRes.data || []) as Array<any>;
  const rawUnpaidOrders = (unpaidOrdersRes.data || []) as Array<any>;
  const rawManualLinks = (manualLinksRes.data || []) as Array<any>;

  // For attention payments linked to registrations, fetch live seat counts so "41 of 40" is exact.
  const attentionEventIds = [...new Set(
    rawPayments
      .filter((p) => p.needs_attention && p.registrations?.event_id)
      .map((p) => p.registrations.event_id as string),
  )];
  const takenByEvent = new Map<string, number>();
  if (attentionEventIds.length > 0) {
    const { data: evRegs } = await supabase
      .from('registrations')
      .select('event_id, seats')
      .in('event_id', attentionEventIds)
      .neq('payment_status', 'cancelled');
    for (const r of (evRegs || []) as Array<{ event_id: string; seats: number }>) {
      takenByEvent.set(r.event_id, (takenByEvent.get(r.event_id) || 0) + r.seats);
    }
  }

  const disputedPaymentIds = new Set(
    rawDisputes
      .filter((d) => !['won', 'lost', 'closed'].includes(d.status))
      .map((d) => d.razorpay_payment_id as string),
  );

  const items: UnifiedPaymentItem[] = [];

  for (const p of rawPayments) {
    const reg = p.registrations;
    const gm = p.guild_path_members;
    const ml = p.manual_payment_links;
    const who = reg?.name || gm?.users?.name || ml?.customer_name || gm?.users?.phone || 'Customer';
    const phone = reg?.phone || gm?.users?.phone || ml?.customer_phone || null;
    const forLabel = reg
      ? `${reg.events?.name || 'Event'} · ${reg.seats} ${reg.seats === 1 ? 'seat' : 'seats'}`
      : gm
        ? `Guild · ${gm.tier.charAt(0).toUpperCase() + gm.tier.slice(1)}`
        : ml
          ? ml.title
          : 'Razorpay payment';

    const hasOpenDispute = disputedPaymentIds.has(p.razorpay_payment_id);
    const ticketPaise = Math.max(0, (p.amount_paise || 0) - (p.convenience_fee_paise || 0));

    let statusKey: UnifiedPaymentItem['status_key'] = 'paid';
    let statusLabel = 'Paid';
    if (p.needs_attention) {
      statusKey = 'held';
      statusLabel = 'Held';
    } else if (hasOpenDispute) {
      statusKey = 'chargeback';
      statusLabel = 'Chargeback';
    } else if (p.status === 'failed') {
      statusKey = 'failed';
      statusLabel = 'Failed';
    } else if (p.status === 'refunded' || p.refund_status === 'full') {
      statusKey = 'refunded';
      statusLabel = 'Refunded';
    }

    items.push({
      id: p.id,
      kind: 'payment',
      razorpay_payment_id: p.razorpay_payment_id,
      payment_order_id: p.payment_order_id ?? null,
      created_at: p.captured_at || p.created_at,
      who,
      phone,
      for_label: forLabel,
      amount_paise: ticketPaise > 0 ? ticketPaise : p.amount_paise || 0,
      convenience_fee_paise: p.convenience_fee_paise || 0,
      how: formatMethodShort(p.method),
      status_key: statusKey,
      status_label: statusLabel,
      needs_attention: !!p.needs_attention,
      attention_reason: p.attention_reason ?? null,
      acquirer_rrn: p.acquirer_rrn ?? null,
      registration_id: p.registration_id ?? null,
      guild_member_id: p.guild_member_id ?? null,
      manual_link_id: p.manual_link_id ?? null,
      event_id: reg?.event_id ?? null,
      event_name: reg?.events?.name ?? null,
      event_date: reg?.events?.date ?? null,
      event_capacity: reg?.events?.capacity ?? null,
      event_taken: reg?.event_id ? (takenByEvent.get(reg.event_id) ?? null) : null,
    });
  }

  for (const r of rawRefunds) {
    const reg = r.registrations;
    const gm = r.guild_path_members;
    const ml = r.manual_payment_links;
    const who = reg?.name || gm?.users?.name || ml?.customer_name || 'Customer';
    const phone = reg?.phone || gm?.users?.phone || ml?.customer_phone || null;
    const forLabel = reg
      ? `${reg.events?.name || 'Event'} · refund`
      : gm
        ? `Guild · ${gm.tier} refund`
        : ml
          ? `${ml.title} · refund`
          : 'Razorpay refund';
    const speedLabel = (r.speed_processed || r.speed_requested) === 'instant' || r.speed_requested === 'optimum'
      ? 'Instant refund'
      : 'Normal refund';

    items.push({
      id: `refund:${r.id}`,
      kind: 'refund',
      razorpay_payment_id: r.razorpay_payment_id,
      razorpay_refund_id: r.razorpay_refund_id,
      created_at: r.processed_at || r.created_at,
      who,
      phone,
      for_label: forLabel,
      amount_paise: -(r.amount_paise || 0),
      convenience_fee_paise: 0,
      how: speedLabel,
      status_key: 'refunded',
      status_label: r.status === 'pending' ? 'Refunding' : r.status === 'failed' ? 'Refund failed' : 'Refunded',
      needs_attention: false,
      attention_reason: null,
      acquirer_rrn: null,
      registration_id: r.registration_id ?? null,
      guild_member_id: r.guild_member_id ?? null,
      manual_link_id: r.manual_link_id ?? null,
    });
  }

  for (const d of rawDisputes) {
    const reg = d.registrations;
    const gm = d.guild_path_members;
    const ml = d.manual_payment_links;
    const who = reg?.name || gm?.users?.name || ml?.customer_name || 'Customer';
    const phone = reg?.phone || gm?.users?.phone || ml?.customer_phone || null;
    const forLabel = reg
      ? `${reg.events?.name || 'Event'} · dispute`
      : gm
        ? `Guild · ${gm.tier} dispute`
        : ml
          ? `${ml.title} · dispute`
          : 'Dispute';

    items.push({
      id: `dispute:${d.id}`,
      kind: 'dispute',
      razorpay_payment_id: d.razorpay_payment_id,
      razorpay_dispute_id: d.razorpay_dispute_id,
      created_at: d.created_at,
      who,
      phone,
      for_label: forLabel,
      amount_paise: d.amount_paise || 0,
      convenience_fee_paise: 0,
      how: d.phase ? d.phase.replace(/_/g, ' ') : 'Chargeback',
      status_key: 'chargeback',
      status_label: d.status === 'won' ? 'Dispute won' : d.status === 'lost' ? 'Dispute lost' : 'Chargeback',
      needs_attention: !['won', 'lost', 'closed'].includes(d.status),
      attention_reason: d.reason_code ?? null,
      acquirer_rrn: null,
      respond_by: d.respond_by ?? null,
      registration_id: d.registration_id ?? null,
      guild_member_id: d.guild_member_id ?? null,
    });
  }

  const seenManualLinkIds = new Set<string>();
  for (const o of rawUnpaidOrders) {
    if (o.manual_link_id) seenManualLinkIds.add(o.manual_link_id);
    const reg = o.registrations;
    const gm = o.guild_path_members;
    const ml = o.manual_payment_links;
    const who = reg?.name || gm?.users?.name || ml?.customer_name || 'Customer';
    const phone = reg?.phone || gm?.users?.phone || ml?.customer_phone || null;
    const forLabel = reg
      ? `${reg.events?.name || 'Event'} · ${reg.seats} ${reg.seats === 1 ? 'seat' : 'seats'}`
      : gm
        ? `Guild · ${gm.tier.charAt(0).toUpperCase() + gm.tier.slice(1)}`
        : ml
          ? ml.title
          : 'Payment link';

    items.push({
      id: `order:${o.id}`,
      kind: 'unpaid_link',
      razorpay_payment_id: null,
      payment_order_id: o.id,
      manual_link_id: o.manual_link_id ?? null,
      created_at: o.created_at,
      who,
      phone,
      for_label: forLabel,
      amount_paise: o.amount_paise || 0,
      convenience_fee_paise: 0,
      how: 'Link sent',
      status_key: 'not_paid',
      status_label: 'Not paid yet',
      needs_attention: false,
      attention_reason: null,
      acquirer_rrn: null,
      payment_link_url: o.razorpay_payment_link_url ?? null,
      expires_at: o.expires_at ?? null,
      registration_id: o.registration_id ?? null,
      guild_member_id: o.guild_member_id ?? null,
    });
  }

  for (const ml of rawManualLinks) {
    if (seenManualLinkIds.has(ml.id)) continue;
    items.push({
      id: `link:${ml.id}`,
      kind: 'unpaid_link',
      razorpay_payment_id: null,
      manual_link_id: ml.id,
      created_at: ml.created_at,
      who: ml.customer_name || ml.customer_phone || 'Anyone with link',
      phone: ml.customer_phone || null,
      for_label: ml.title,
      amount_paise: ml.amount_paise || 0,
      convenience_fee_paise: 0,
      how: 'Link sent',
      status_key: 'not_paid',
      status_label: 'Not paid yet',
      needs_attention: false,
      attention_reason: null,
      acquirer_rrn: null,
      payment_link_url: ml.razorpay_payment_link_url ?? null,
      expires_at: ml.expires_at ?? null,
    });
  }

  // Sort: held items first on 'all', then newest first
  items.sort((a, b) => {
    if (a.status_key === 'held' && b.status_key !== 'held') return -1;
    if (b.status_key === 'held' && a.status_key !== 'held') return 1;
    return (b.created_at || '').localeCompare(a.created_at || '');
  });

  const counts = {
    all: items.length,
    held: items.filter((i) => i.status_key === 'held').length,
    refunds: items.filter((i) => i.kind === 'refund').length,
    chargebacks: items.filter((i) => i.kind === 'dispute').length,
    unpaid_links: items.filter((i) => i.kind === 'unpaid_link').length,
  };

  let filtered = items;
  if (filter === 'held') filtered = items.filter((i) => i.status_key === 'held');
  else if (filter === 'refunds') filtered = items.filter((i) => i.kind === 'refund');
  else if (filter === 'chargebacks') filtered = items.filter((i) => i.kind === 'dispute');
  else if (filter === 'unpaid_links') filtered = items.filter((i) => i.kind === 'unpaid_link');

  if (q) {
    filtered = filtered.filter((i) =>
      i.who.toLowerCase().includes(q)
      || (i.phone || '').toLowerCase().includes(q)
      || i.for_label.toLowerCase().includes(q)
      || (i.razorpay_payment_id || '').toLowerCase().includes(q)
      || (i.acquirer_rrn || '').toLowerCase().includes(q),
    );
  }

  return jsonResponse({ items: filtered, counts });
}

/**
 * GET /api/admin/payments/:id
 * Full detail for one Razorpay payment (accepts UUID `id` or `razorpay_payment_id` `pay_...`).
 */
export async function handleAdminGetPayment(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const col = UUID_RE.test(id) ? 'id' : 'razorpay_payment_id';

  const { data: payment, error } = await supabase
    .from('razorpay_payments')
    .select('*, registrations(id, name, phone, email, seats, total_amount, payment_status, event_id, created_at, events(id, name, date, venue_name, capacity)), guild_path_members(id, tier, amount, status, starts_at, expires_at, users:user_id(id, name, phone, email)), manual_payment_links(id, title, amount_paise, customer_name, customer_phone, customer_email, status)')
    .eq(col, id)
    .maybeSingle();

  if (error) return jsonResponse({ error: 'Failed to load payment' }, 500);
  if (!payment) return jsonResponse({ error: 'Payment not found' }, 404);

  const p: any = payment;

  const [orderRes, refundsRes, disputesRes, evRegsRes] = await Promise.all([
    p.payment_order_id
      ? supabase
          .from('payment_orders')
          .select('id, channel, razorpay_order_id, razorpay_payment_link_id, razorpay_payment_link_url, amount_paise, status, expires_at, created_at')
          .eq('id', p.payment_order_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from('razorpay_refunds')
      .select('*')
      .eq('razorpay_payment_id', p.razorpay_payment_id)
      .order('created_at', { ascending: false }),
    supabase
      .from('razorpay_disputes')
      .select('*')
      .eq('razorpay_payment_id', p.razorpay_payment_id)
      .order('created_at', { ascending: false }),
    p.registrations?.event_id
      ? supabase
          .from('registrations')
          .select('seats')
          .eq('event_id', p.registrations.event_id)
          .neq('payment_status', 'cancelled')
      : Promise.resolve({ data: null, error: null }),
  ]);

  const eventTaken = Array.isArray(evRegsRes.data)
    ? evRegsRes.data.reduce((sum: number, r: { seats: number }) => sum + r.seats, 0)
    : null;

  return jsonResponse({
    payment: p,
    order: orderRes.data ?? null,
    refunds: refundsRes.data || [],
    disputes: disputesRes.data || [],
    event_taken: eventTaken,
    event_capacity: p.registrations?.events?.capacity ?? null,
  });
}
