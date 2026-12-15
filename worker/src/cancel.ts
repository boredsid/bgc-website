import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from './supabase';
import { jsonResponse } from './validation';
import { recordCreditEvent } from './credits';
import { restorePromoUses } from './promos';
import { releaseClaimsForRegistration } from './replay-pass-claims';
import { cancelRazorpayPaymentLink, isRazorpayEnabled } from './razorpay';
import { releaseUnpaidHold } from './payment-holds';
import { issueRazorpayRefund } from './admin/payments';
import type { Env } from './index';

export type CancelRefundMode = 'credit' | 'razorpay_refund' | 'none';

export interface CancelOptions {
  refundMode?: CancelRefundMode;
  refundAmountPaise?: number;
  refundSpeed?: 'normal' | 'optimum';
  reason?: string | null;
  adminEmail?: string;
  allowRazorpayRefund?: boolean;
}

export interface CancelResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

async function cancelOpenPaymentLinks(
  supabase: SupabaseClient,
  env: Env,
  column: 'registration_id' | 'guild_member_id',
  entityId: string,
): Promise<void> {
  if (!isRazorpayEnabled(env)) return;
  try {
    const { data: openOrders } = await supabase
      .from('payment_orders')
      .select('id, razorpay_payment_link_id')
      .eq(column, entityId)
      .in('status', ['created', 'attempted']);
    for (const order of openOrders || []) {
      if (order.razorpay_payment_link_id) {
        await cancelRazorpayPaymentLink(env, order.razorpay_payment_link_id);
      }
      await supabase
        .from('payment_orders')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', order.id);
    }
  } catch (err) {
    console.warn('[cancel] failed to cancel open payment links:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Shared cancellation engine for registrations — used by both
 * `POST /api/admin/cancel-registration` and `PATCH /api/admin/registrations/:id`
 * so REPLAY claims, promos, credits, plus-ones, and Razorpay refunds stay 100% consistent.
 */
export async function cancelRegistrationCore(
  supabase: SupabaseClient,
  env: Env,
  ctx: ExecutionContext | undefined,
  registrationId: string,
  opts: CancelOptions = {},
): Promise<CancelResult> {
  const { data: reg, error: fetchError } = await supabase
    .from('registrations')
    .select(
      'id, user_id, payment_status, payment_provider, razorpay_payment_id, plus_ones_consumed, discount_applied, guild_member_id, total_amount, convenience_fee_paise, credits_applied, promo_id, promo_uses_consumed',
    )
    .eq('id', registrationId)
    .maybeSingle();

  if (fetchError || !reg) {
    return { ok: false, status: 404, body: { error: 'Registration not found' } };
  }

  if (reg.payment_status === 'cancelled') {
    return { ok: true, status: 200, body: { success: true, already_cancelled: true } };
  }

  const wasConfirmed = reg.payment_status === 'confirmed';
  const refundMode: CancelRefundMode = opts.refundMode ?? 'credit';

  if (refundMode === 'razorpay_refund') {
    if (!opts.allowRazorpayRefund) {
      return {
        ok: false,
        status: 403,
        body: { error: 'Only full BGC admins can issue Razorpay refunds.' },
      };
    }
    if (!wasConfirmed || !reg.razorpay_payment_id) {
      return {
        ok: false,
        status: 400,
        body: { error: 'Razorpay refund is only available for confirmed Razorpay payments.' },
      };
    }
  }

  // Pending cancellation: release any open Razorpay link + atomically restore all
  // provisionally held perks/credits/REPLAY claims/plus-ones.
  if (!wasConfirmed) {
    await cancelOpenPaymentLinks(supabase, env, 'registration_id', reg.id);

    if (typeof (supabase as { rpc?: unknown }).rpc === 'function' && reg.payment_provider === 'razorpay') {
      const released = await releaseUnpaidHold(supabase, 'registration', reg.id, 'admin');
      if (released.released) {
        return {
          ok: true,
          status: 200,
          body: {
            success: true,
            plus_ones_refunded: Number(released.plus_ones_restored || 0),
            credits_restored: Number(released.credits_restored || 0),
          },
        };
      }
    }

    const { error: updateError } = await supabase
      .from('registrations')
      .update({ payment_status: 'cancelled' })
      .eq('id', reg.id);
    if (updateError) return { ok: false, status: 500, body: { error: 'Cancel failed' } };

    // Restore credits and promos held by a pending booking too (fixes legacy leak).
    if (reg.user_id && (reg.credits_applied || 0) > 0) {
      await recordCreditEvent(supabase, {
        user_id: reg.user_id,
        amount: reg.credits_applied,
        reason: 'payment_expired_release',
        registration_id: reg.id,
        note: 'Released credits from cancelled pending registration',
        created_by: opts.adminEmail ?? null,
      }, { ignoreDuplicate: true });
    }
    await releaseClaimsForRegistration(supabase, reg.id);
    if (reg.promo_id && reg.promo_uses_consumed > 0) {
      await restorePromoUses(supabase, reg.promo_id, reg.promo_uses_consumed);
    }
    const plusOnesRefunded = await refundPlusOnes(supabase, reg);
    return { ok: true, status: 200, body: { success: true, plus_ones_refunded: plusOnesRefunded } };
  }

  // Confirmed cancellation: if issuing a Razorpay refund, execute the Razorpay API
  // call BEFORE marking cancelled so a Razorpay failure doesn't leave the row half-cancelled.
  let razorpayRefund: Record<string, unknown> | null = null;
  if (refundMode === 'razorpay_refund' && reg.razorpay_payment_id) {
    if (!ctx) {
      return { ok: false, status: 500, body: { error: 'Refund execution context unavailable' } };
    }
    const refundRes = await issueRazorpayRefund(env, ctx, {
      razorpayPaymentId: reg.razorpay_payment_id,
      amountPaise: opts.refundAmountPaise,
      speed: opts.refundSpeed ?? 'normal',
      reason: opts.reason ?? 'Registration cancelled by admin',
      initiatedBy: opts.adminEmail ?? 'system:admin',
    });
    if (!refundRes.ok) {
      return { ok: false, status: refundRes.status, body: { error: refundRes.error } };
    }
    razorpayRefund = refundRes.refund;
  }

  const updatePayload: Record<string, unknown> = {
    payment_status: 'cancelled',
    ...(refundMode === 'credit' && (reg.total_amount || 0) + (reg.credits_applied || 0) > 0
      ? { refund_status: 'credit' }
      : {}),
  };

  const { error: updateError } = await supabase
    .from('registrations')
    .update(updatePayload)
    .eq('id', reg.id);

  if (updateError) {
    return { ok: false, status: 500, body: { error: 'Cancel failed' } };
  }

  // Credit handling on confirmed cancellation:
  // - 'credit': credit ticket value + any credits applied (excludes non-refundable Razorpay convenience fee).
  // - 'razorpay_refund': cash was refunded via Razorpay; still return any BGC credits_applied to wallet.
  // - 'none': no credit issued.
  if (reg.user_id) {
    if (refundMode === 'credit') {
      const creditRefund = (reg.total_amount || 0) + (reg.credits_applied || 0);
      if (creditRefund > 0) {
        await recordCreditEvent(supabase, {
          user_id: reg.user_id,
          amount: creditRefund,
          reason: 'cancellation',
          registration_id: reg.id,
          created_by: opts.adminEmail ?? null,
        }, { ignoreDuplicate: true });
      }
    } else if (refundMode === 'razorpay_refund' && (reg.credits_applied || 0) > 0) {
      await recordCreditEvent(supabase, {
        user_id: reg.user_id,
        amount: reg.credits_applied,
        reason: 'cancellation',
        registration_id: reg.id,
        note: 'Returned BGC credits used alongside Razorpay-refunded registration',
        created_by: opts.adminEmail ?? null,
      }, { ignoreDuplicate: true });
    }
  }

  await releaseClaimsForRegistration(supabase, reg.id);

  if (reg.promo_id && reg.promo_uses_consumed > 0) {
    await restorePromoUses(supabase, reg.promo_id, reg.promo_uses_consumed);
  }

  const plusOnesRefunded = await refundPlusOnes(supabase, reg);

  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      refund_mode: refundMode,
      plus_ones_refunded: plusOnesRefunded,
      ...(razorpayRefund ? { razorpay_refund: razorpayRefund } : {}),
    },
  };
}

async function refundPlusOnes(
  supabase: SupabaseClient,
  reg: { plus_ones_consumed?: number; user_id?: string | null; discount_applied?: string | null; guild_member_id?: string | null },
): Promise<number> {
  if (!reg.plus_ones_consumed || reg.plus_ones_consumed <= 0 || !reg.user_id) {
    return 0;
  }

  // Bookings since Guild Path v2 record the exact membership that gave the
  // tag-alongs, which matters now that someone can hold an original and a
  // new version of the same plan at once. Older bookings fall back to the
  // most recent paid membership of the tier that granted the discount —
  // matching on tier so a community host's free perk row never swallows a
  // paid plan's tag-alongs.
  const { data: member } = reg.guild_member_id
    ? await supabase
      .from('guild_path_members')
      .select('id, plus_ones_used')
      .eq('id', reg.guild_member_id)
      .maybeSingle()
    : ['adventurer', 'pathfinder', 'guildmaster'].includes(reg.discount_applied || '')
      ? await supabase
        .from('guild_path_members')
        .select('id, plus_ones_used')
        .eq('user_id', reg.user_id)
        .eq('status', 'paid')
        .eq('tier', reg.discount_applied)
        .order('starts_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      : { data: null };

  if (!member) return 0;
  const newUsed = Math.max(0, member.plus_ones_used - reg.plus_ones_consumed);
  await supabase
    .from('guild_path_members')
    .update({ plus_ones_used: newUsed })
    .eq('id', member.id);
  return member.plus_ones_used - newUsed;
}

export async function cancelGuildMembershipCore(
  supabase: SupabaseClient,
  env: Env,
  ctx: ExecutionContext | undefined,
  membershipId: string,
  opts: CancelOptions = {},
): Promise<CancelResult> {
  const { data: member, error: fetchError } = await supabase
    .from('guild_path_members')
    .select('id, user_id, status, amount, credits_applied, payment_provider, razorpay_payment_id')
    .eq('id', membershipId)
    .maybeSingle();

  if (fetchError || !member) {
    return { ok: false, status: 404, body: { error: 'Membership not found' } };
  }

  if (member.status === 'cancelled') {
    return { ok: true, status: 200, body: { success: true, already_cancelled: true } };
  }

  const wasPaid = member.status === 'paid';
  const refundMode: CancelRefundMode = opts.refundMode ?? 'none';

  if (refundMode === 'razorpay_refund') {
    if (!opts.allowRazorpayRefund) {
      return { ok: false, status: 403, body: { error: 'Only full BGC admins can issue Razorpay refunds.' } };
    }
    if (!wasPaid || !member.razorpay_payment_id) {
      return { ok: false, status: 400, body: { error: 'Razorpay refund is only available for paid Razorpay memberships.' } };
    }
  }

  if (!wasPaid) {
    await cancelOpenPaymentLinks(supabase, env, 'guild_member_id', member.id);
    if (typeof (supabase as { rpc?: unknown }).rpc === 'function' && member.payment_provider === 'razorpay') {
      const released = await releaseUnpaidHold(supabase, 'guild', member.id, 'admin');
      if (released.released) return { ok: true, status: 200, body: { success: true } };
    }
  }

  let razorpayRefund: Record<string, unknown> | null = null;
  if (wasPaid && refundMode === 'razorpay_refund' && member.razorpay_payment_id) {
    if (!ctx) return { ok: false, status: 500, body: { error: 'Refund execution context unavailable' } };
    const refundRes = await issueRazorpayRefund(env, ctx, {
      razorpayPaymentId: member.razorpay_payment_id,
      amountPaise: opts.refundAmountPaise,
      speed: opts.refundSpeed ?? 'normal',
      reason: opts.reason ?? 'Guild membership cancelled by admin',
      initiatedBy: opts.adminEmail ?? 'system:admin',
    });
    if (!refundRes.ok) {
      return { ok: false, status: refundRes.status, body: { error: refundRes.error } };
    }
    razorpayRefund = refundRes.refund;
  }

  const { error: updateError } = await supabase
    .from('guild_path_members')
    .update({
      status: 'cancelled',
      ...(wasPaid && refundMode === 'credit' && (member.amount || 0) + (member.credits_applied || 0) > 0
        ? { refund_status: 'credit' }
        : {}),
    })
    .eq('id', member.id);

  if (updateError) {
    return { ok: false, status: 500, body: { error: 'Cancel failed' } };
  }

  if (member.user_id) {
    if (!wasPaid && (member.credits_applied || 0) > 0) {
      await recordCreditEvent(supabase, {
        user_id: member.user_id,
        amount: member.credits_applied,
        reason: 'payment_expired_release',
        guild_member_id: member.id,
        note: 'Released credits from cancelled pending Guild membership',
        created_by: opts.adminEmail ?? null,
      }, { ignoreDuplicate: true });
    } else if (wasPaid && refundMode === 'credit') {
      const totalCredit = (member.amount || 0) + (member.credits_applied || 0);
      if (totalCredit > 0) {
        await recordCreditEvent(supabase, {
          user_id: member.user_id,
          amount: totalCredit,
          reason: 'guild_cancellation',
          guild_member_id: member.id,
          created_by: opts.adminEmail ?? null,
        }, { ignoreDuplicate: true });
      }
    } else if (wasPaid && refundMode === 'razorpay_refund' && (member.credits_applied || 0) > 0) {
      await recordCreditEvent(supabase, {
        user_id: member.user_id,
        amount: member.credits_applied,
        reason: 'guild_cancellation',
        guild_member_id: member.id,
        note: 'Returned BGC credits used alongside Razorpay-refunded Guild membership',
        created_by: opts.adminEmail ?? null,
      }, { ignoreDuplicate: true });
    }
  }

  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      refund_mode: refundMode,
      ...(razorpayRefund ? { razorpay_refund: razorpayRefund } : {}),
    },
  };
}

export async function handleCancelRegistration(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  adminEmail = 'system:admin',
  allowRazorpayRefund = true,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    registration_id?: string;
    refund_mode?: CancelRefundMode;
    refund_amount_paise?: number;
    refund_amount_inr?: number;
    refund_speed?: 'normal' | 'optimum';
    reason?: string;
  } | null;

  if (!body?.registration_id) {
    return jsonResponse({ error: 'registration_id required' }, 400);
  }

  const refundAmountPaise = typeof body.refund_amount_paise === 'number'
    ? body.refund_amount_paise
    : typeof body.refund_amount_inr === 'number'
      ? Math.round(body.refund_amount_inr * 100)
      : undefined;

  const supabase = getSupabase(env);
  const res = await cancelRegistrationCore(supabase, env, ctx, body.registration_id, {
    refundMode: body.refund_mode ?? 'credit',
    refundAmountPaise,
    refundSpeed: body.refund_speed,
    reason: body.reason ?? null,
    adminEmail,
    allowRazorpayRefund,
  });
  return jsonResponse(res.body, res.status);
}

export async function handleCancelGuildMembership(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  adminEmail = 'system:admin',
  allowRazorpayRefund = true,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    membership_id?: string;
    refund_mode?: CancelRefundMode;
    refund_amount_paise?: number;
    refund_amount_inr?: number;
    refund_speed?: 'normal' | 'optimum';
    reason?: string;
  } | null;

  if (!body?.membership_id) {
    return jsonResponse({ error: 'membership_id required' }, 400);
  }

  const refundAmountPaise = typeof body.refund_amount_paise === 'number'
    ? body.refund_amount_paise
    : typeof body.refund_amount_inr === 'number'
      ? Math.round(body.refund_amount_inr * 100)
      : undefined;

  const supabase = getSupabase(env);
  const res = await cancelGuildMembershipCore(supabase, env, ctx, body.membership_id, {
    refundMode: body.refund_mode ?? 'none',
    refundAmountPaise,
    refundSpeed: body.refund_speed,
    reason: body.reason ?? null,
    adminEmail,
    allowRazorpayRefund,
  });
  return jsonResponse(res.body, res.status);
}
