import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from './index';
import { getSupabase } from './supabase';
import {
  captureRazorpayPayment,
  extractPaymentFields,
  fetchRazorpayOrderPayments,
  fetchRazorpayPayment,
  fetchRazorpayPaymentLink,
  fetchRazorpaySettlementRecon,
  fetchRazorpaySettlements,
  formatInrFromPaise,
  formatRazorpayMethodLabel,
  isRazorpayEnabled,
  type RazorpayPaymentEntity,
  type RazorpaySettlementEntity,
} from './razorpay';
import {
  sendAdminPaymentAlertEmail,
  sendEventRegistrationEmailTracked,
  sendGuildPurchaseEmailTracked,
  sendManualPaymentReceiptEmail,
} from './email';

export interface ConfirmPaymentOutcome {
  outcome:
    | 'confirmed'
    | 'late_auth_confirmed'
    | 'already_confirmed'
    | 'late_auth_sold_out'
    | 'needs_admin_review'
    | 'amount_mismatch'
    | 'order_not_found'
    | 'entity_not_found';
  entity_type?: 'registration' | 'guild' | 'manual';
  entity_id?: string;
  convenience_fee_paise?: number;
  attention_reason?: string;
  should_send_email: boolean;
}

/**
 * Lazily releases expired Razorpay checkout holds. Fails soft so public reads
 * and legacy unit tests without `.rpc` mocks never crash.
 */
export async function releaseExpiredPaymentHolds(supabase: SupabaseClient): Promise<number> {
  if (typeof (supabase as { rpc?: unknown }).rpc !== 'function') return 0;
  try {
    const { data, error } = await supabase.rpc('release_expired_payment_holds');
    if (error) {
      console.error('[payments] release_expired_payment_holds failed:', error);
      return 0;
    }
    return typeof data === 'number' ? data : 0;
  } catch (err) {
    console.error('[payments] release_expired_payment_holds threw:', err);
    return 0;
  }
}

export async function releaseUnpaidHold(
  supabase: SupabaseClient,
  entityType: 'registration' | 'guild' | 'manual',
  entityId: string,
  reason: 'admin' | 'user' | 'payment_expired' | 'payment_failed',
): Promise<{ released: boolean; [k: string]: unknown }> {
  const { data, error } = await supabase.rpc('release_unpaid_hold', {
    p_entity_type: entityType,
    p_entity_id: entityId,
    p_reason: reason,
  });
  if (error) {
    console.error('[payments] release_unpaid_hold failed:', error);
    return { released: false, error: error.message };
  }
  return (data as { released: boolean; [k: string]: unknown }) ?? { released: false };
}

function tierDisplayName(tier: string): string {
  switch (tier) {
    case 'initiate': return 'Initiate';
    case 'adventurer': return 'Adventurer';
    case 'pathfinder': return 'Pathfinder';
    case 'guildmaster': return 'Guildmaster';
    default: return tier.charAt(0).toUpperCase() + tier.slice(1);
  }
}

function approxMonths(startsAt: string, expiresAt: string): number {
  const s = new Date(`${startsAt}T00:00:00Z`);
  const e = new Date(`${expiresAt}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return 3;
  const months = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + (e.getUTCMonth() - s.getUTCMonth());
  return Math.max(1, months || Math.round((e.getTime() - s.getTime()) / (30 * 86400_000)));
}

/**
 * Loads the confirmed registration or Guild membership and sends its tracked
 * confirmation email with the Razorpay payment receipt badge.
 */
export async function sendConfirmationAfterPayment(
  supabase: SupabaseClient,
  entityType: 'registration' | 'guild' | 'manual',
  entityId: string,
  receipt: {
    paymentId: string;
    methodLabel: string;
    amountPaidPaise: number;
    convenienceFeePaise: number;
  },
  env: Env,
): Promise<void> {
  if (entityType === 'manual') {
    const { data: link } = await supabase
      .from('manual_payment_links')
      .select('id, title, customer_name, customer_email')
      .eq('id', entityId)
      .maybeSingle();

    if (!link || !link.customer_email) return;

    await sendManualPaymentReceiptEmail(
      {
        to: link.customer_email,
        name: link.customer_name,
        title: link.title,
        amount_paid_paise: receipt.amountPaidPaise,
        payment_id: receipt.paymentId,
        method_label: receipt.methodLabel,
      },
      env,
    );
    return;
  }

  if (entityType === 'registration') {
    const { data: reg } = await supabase
      .from('registrations')
      .select('id, event_id, name, email, seats, total_amount, discount_applied, custom_answers')
      .eq('id', entityId)
      .maybeSingle();

    if (!reg || !reg.email) return;

    const { data: event } = await supabase
      .from('events')
      .select('name, date, end_date, is_all_day, venue_name, venue_area, price_includes, custom_questions')
      .eq('id', reg.event_id)
      .maybeSingle();

    if (!event) return;

    const customQuestions = (event.custom_questions || []) as Array<{ id: string; label: string }>;
    const customAnswers = (reg.custom_answers || {}) as Record<string, string | boolean>;
    const customQuestionsForEmail = customQuestions
      .filter((q) => {
        const a = customAnswers[q.id];
        return a !== undefined && a !== null && a !== '' && a !== false;
      })
      .map((q) => ({ id: q.id, label: q.label, answer: customAnswers[q.id] }));

    await sendEventRegistrationEmailTracked(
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
        custom_questions: customQuestionsForEmail,
        upi: { id: env.UPI_ID || '', payee_name: 'Board Game Company' },
        payment_url: '',
        payment_receipt: {
          payment_id: receipt.paymentId,
          method_label: receipt.methodLabel,
          amount_paid_paise: receipt.amountPaidPaise,
          convenience_fee_paise: receipt.convenienceFeePaise,
        },
      },
      env,
    );
    return;
  }

  const { data: gm } = await supabase
    .from('guild_path_members')
    .select('id, tier, amount, starts_at, expires_at, users:user_id(name, email), plan:guild_plans(name, term_months)')
    .eq('id', entityId)
    .maybeSingle();

  const gmRow = gm as {
    id: string;
    tier: string;
    amount: number;
    starts_at: string;
    expires_at: string;
    users?: { name?: string | null; email?: string | null } | null;
    plan?: { name?: string | null; term_months?: number | null } | null;
  } | null;
  const user = gmRow?.users;
  if (!gmRow || !user?.email) return;

  const tierKey = gmRow.tier as 'initiate' | 'adventurer' | 'pathfinder' | 'guildmaster';
  await sendGuildPurchaseEmailTracked(
    supabase,
    gmRow.id,
    {
      to: user.email,
      name: user.name || 'Member',
      tier_key: tierKey,
      tier_name: gmRow.plan?.name || tierDisplayName(gmRow.tier),
      period_months: gmRow.plan?.term_months ?? approxMonths(gmRow.starts_at, gmRow.expires_at),
      starts_at: gmRow.starts_at,
      expires_at: gmRow.expires_at,
      total_amount: gmRow.amount,
      upi: { id: env.UPI_ID || '', payee_name: 'Board Game Company' },
      payment_url: '',
      payment_receipt: {
        payment_id: receipt.paymentId,
        method_label: receipt.methodLabel,
        amount_paid_paise: receipt.amountPaidPaise,
        convenience_fee_paise: receipt.convenienceFeePaise,
      },
    },
    env,
  );
}

/**
 * Ensures a Razorpay payment is captured (capturing if currently authorized),
 * invokes the atomic `confirm_razorpay_payment` Postgres RPC, and schedules
 * either the customer confirmation email or an internal admin alert via
 * `ctx.waitUntil`.
 */
export async function confirmPaymentAndNotify(
  supabase: SupabaseClient,
  env: Env,
  ctx: ExecutionContext,
  paymentOrderId: string,
  rawPayment: RazorpayPaymentEntity,
): Promise<ConfirmPaymentOutcome> {
  let payment = rawPayment;
  if (payment.status === 'authorized') {
    try {
      payment = await captureRazorpayPayment(env, payment.id, payment.amount);
    } catch (err) {
      // Another caller or Razorpay auto-capture may have captured it simultaneously — refetch once.
      console.warn('[payments] capture attempt fell back to refetch:', err instanceof Error ? err.message : String(err));
      payment = await fetchRazorpayPayment(env, payment.id);
    }
  }

  if (payment.status !== 'captured' && payment.status !== 'refunded') {
    return { outcome: 'order_not_found', should_send_email: false };
  }

  const fields = extractPaymentFields(payment);
  const { data, error } = await supabase.rpc('confirm_razorpay_payment', {
    p_payment_order_id: paymentOrderId,
    p_razorpay_payment_id: fields.razorpayPaymentId,
    p_razorpay_order_id: fields.razorpayOrderId,
    p_amount_paise: fields.amountPaise,
    p_finance_method: fields.financeMethod,
    p_raw_method: fields.rawMethod,
    p_vpa: fields.vpa,
    p_bank: fields.bank,
    p_wallet: fields.wallet,
    p_card_last4: fields.cardLast4,
    p_card_network: fields.cardNetwork,
    p_acquirer_rrn: fields.acquirerRrn,
    p_acquirer_upi_txn_id: fields.acquirerUpiTxnId,
    p_fee_paise: fields.feePaise,
    p_tax_paise: fields.taxPaise,
    p_captured_at: fields.capturedAtIso,
    p_raw_payload: payment,
  });

  if (error) {
    console.error('[payments] confirm_razorpay_payment RPC failed:', error);
    throw error;
  }

  const result = (data ?? { outcome: 'order_not_found', should_send_email: false }) as ConfirmPaymentOutcome;

  if (result.should_send_email && result.entity_type && result.entity_id) {
    ctx.waitUntil(
      sendConfirmationAfterPayment(
        supabase,
        result.entity_type,
        result.entity_id,
        {
          paymentId: fields.razorpayPaymentId,
          methodLabel: formatRazorpayMethodLabel(fields.rawMethod),
          amountPaidPaise: fields.amountPaise,
          convenienceFeePaise: result.convenience_fee_paise ?? 0,
        },
        env,
      ).catch((err) => console.error('[payments] confirmation email error:', err)),
    );
  }

  if (
    result.outcome === 'late_auth_sold_out'
    || result.outcome === 'needs_admin_review'
    || result.outcome === 'amount_mismatch'
  ) {
    const subjectMap: Record<string, string> = {
      late_auth_sold_out: 'Late UPI payment received for a sold-out event — action required',
      needs_admin_review: 'Payment captured for a cancelled booking — review needed',
      amount_mismatch: 'Razorpay payment amount lower than order total',
    };
    ctx.waitUntil(
      sendAdminPaymentAlertEmail(
        {
          subject: subjectMap[result.outcome] || 'Razorpay payment needs attention',
          summary:
            result.outcome === 'late_auth_sold_out'
              ? 'A delayed payment was captured after the checkout hold expired and the event is now at capacity. Open Admin → Finance → Razorpay to either Squeeze In & Confirm or Refund via Razorpay.'
              : 'A Razorpay payment was captured in an unexpected state and needs manual admin review.',
          details: {
            Outcome: result.outcome,
            Reason: result.attention_reason ?? result.outcome,
            PaymentID: fields.razorpayPaymentId,
            OrderID: fields.razorpayOrderId,
            Amount: formatInrFromPaise(fields.amountPaise),
            Method: formatRazorpayMethodLabel(fields.rawMethod),
            EntityType: result.entity_type,
            EntityID: result.entity_id,
          },
        },
        env,
      ).catch((err) => console.error('[payments] admin alert error:', err)),
    );
  }

  return result;
}

/**
 * Safety-net reconciliation for open payment_orders older than 2 minutes whose
 * webhook may have been delayed or missed. Runs on the 10-minute cron.
 */
export async function reconcileStaleOrders(env: Env, ctx: ExecutionContext): Promise<number> {
  if (!isRazorpayEnabled(env)) return 0;
  const supabase = getSupabase(env);
  const cutoff = new Date(Date.now() - 2 * 60_000).toISOString();

  const { data: openOrders, error } = await supabase
    .from('payment_orders')
    .select('id, entity_type, manual_link_id, razorpay_order_id, razorpay_payment_link_id, expires_at')
    .in('status', ['created', 'attempted'])
    .lt('created_at', cutoff)
    .order('created_at', { ascending: true })
    .limit(20);

  if (error || !openOrders || openOrders.length === 0) return 0;

  let confirmedCount = 0;
  for (const order of openOrders) {
    try {
      let captured: RazorpayPaymentEntity | undefined;
      if (order.razorpay_order_id) {
        const payments = await fetchRazorpayOrderPayments(env, order.razorpay_order_id);
        captured = payments.find((p) => p.status === 'captured' || p.status === 'authorized');
      } else if (order.razorpay_payment_link_id) {
        const plink = await fetchRazorpayPaymentLink(env, order.razorpay_payment_link_id);
        if (plink.order_id) {
          const payments = await fetchRazorpayOrderPayments(env, plink.order_id);
          captured = payments.find((p) => p.status === 'captured' || p.status === 'authorized');
        } else if (plink.payments && plink.payments.length > 0) {
          const paidRef = plink.payments.find((p) => p.payment_id);
          if (paidRef?.payment_id) {
            const p = await fetchRazorpayPayment(env, paidRef.payment_id);
            if (p.status === 'captured' || p.status === 'authorized') captured = p;
          }
        }
        if (!captured && order.entity_type === 'manual' && order.manual_link_id && (plink.status === 'expired' || plink.status === 'cancelled')) {
          await releaseUnpaidHold(
            supabase,
            'manual',
            order.manual_link_id,
            plink.status === 'expired' ? 'payment_expired' : 'admin',
          );
          continue;
        }
      }
      if (captured) {
        const outcome = await confirmPaymentAndNotify(supabase, env, ctx, order.id, captured);
        if (outcome.outcome === 'confirmed' || outcome.outcome === 'late_auth_confirmed') {
          confirmedCount++;
        }
      }
    } catch (err) {
      console.error('[payments] reconcileStaleOrders failed for order', order.id, err);
    }
  }
  return confirmedCount;
}

/**
 * Persists a Razorpay settlement entity, optionally pulls Combined Recon line
 * items to link individual payments + gross/refund breakdown, and triggers the
 * exact-paise Finance ledger fee expense + clearing-to-bank transfer RPC.
 */
export async function upsertAndReconcileSettlement(
  supabase: SupabaseClient,
  env: Env,
  settlement: RazorpaySettlementEntity,
): Promise<{ ok: boolean; settlementId: string; bankAccountConfigured?: boolean }> {
  const settledAt = settlement.created_at
    ? new Date(settlement.created_at * 1000).toISOString()
    : new Date().toISOString();

  // Compute gross & refund breakdown from Combined Recon for the settlement's IST date.
  let grossPaise = settlement.amount + (settlement.fees || 0) + (settlement.tax || 0);
  let refundPaise = 0;

  try {
    const istDate = new Date((settlement.created_at ? settlement.created_at * 1000 : Date.now()) + 19_800_000);
    const items = await fetchRazorpaySettlementRecon(
      env,
      istDate.getUTCFullYear(),
      istDate.getUTCMonth() + 1,
      istDate.getUTCDate(),
    );
    const matching = items.filter((item) => item.settlement_id === settlement.id);
    if (matching.length > 0) {
      grossPaise = matching
        .filter((i) => i.type === 'payment')
        .reduce((sum, i) => sum + (i.amount || 0), 0);
      refundPaise = matching
        .filter((i) => i.type === 'refund')
        .reduce((sum, i) => sum + (i.debit || i.amount || 0), 0);

      for (const item of matching) {
        if (item.type === 'payment' && item.entity_id) {
          await supabase
            .from('razorpay_payments')
            .update({
              settlement_id: settlement.id,
              fee_paise: item.fee,
              tax_paise: item.tax,
              updated_at: new Date().toISOString(),
            })
            .eq('razorpay_payment_id', item.entity_id);
        }
      }
    }
  } catch (err) {
    console.warn('[razorpay] settlement recon fetch skipped:', err instanceof Error ? err.message : String(err));
  }

  const { error: upsertErr } = await supabase
    .from('razorpay_settlements')
    .upsert(
      {
        razorpay_settlement_id: settlement.id,
        utr: settlement.utr ?? null,
        status: settlement.status,
        gross_paise: grossPaise,
        fee_paise: settlement.fees || 0,
        tax_paise: settlement.tax || 0,
        refund_paise: refundPaise,
        net_paise: settlement.amount || 0,
        settled_at: settledAt,
        raw_payload: settlement,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'razorpay_settlement_id' },
    );

  if (upsertErr) {
    console.error('[razorpay] settlement upsert failed:', upsertErr);
    return { ok: false, settlementId: settlement.id };
  }

  if (settlement.status !== 'processed') {
    return { ok: true, settlementId: settlement.id };
  }

  const { data: rpcRes, error: rpcErr } = await supabase.rpc('record_razorpay_settlement_finance', {
    p_razorpay_settlement_id: settlement.id,
  });

  if (rpcErr) {
    console.error('[razorpay] record_razorpay_settlement_finance failed:', rpcErr);
    return { ok: false, settlementId: settlement.id };
  }

  const parsed = (rpcRes ?? {}) as { ok?: boolean; bank_account_configured?: boolean };
  return {
    ok: parsed.ok !== false,
    settlementId: settlement.id,
    bankAccountConfigured: parsed.bank_account_configured,
  };
}

/** Daily backup sync of recent settlements (in case a settlement webhook was missed). */
export async function syncRecentSettlements(env: Env, count = 20): Promise<{ synced: number; reconciled: number }> {
  if (!isRazorpayEnabled(env)) return { synced: 0, reconciled: 0 };
  const supabase = getSupabase(env);
  const settlements = await fetchRazorpaySettlements(env, count);
  let reconciled = 0;
  for (const s of settlements) {
    const res = await upsertAndReconcileSettlement(supabase, env, s);
    if (res.ok && s.status === 'processed') reconciled++;
  }
  return { synced: settlements.length, reconciled };
}
