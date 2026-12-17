import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import {
  extractPaymentFields,
  fetchRazorpayPayment,
  formatInrFromPaise,
  verifyWebhookSignature,
  type RazorpayDisputeEntity,
  type RazorpayOrderResponse,
  type RazorpayPaymentEntity,
  type RazorpayPaymentLinkResponse,
  type RazorpayRefundEntity,
  type RazorpaySettlementEntity,
} from '../razorpay';
import {
  confirmPaymentAndNotify,
  releaseUnpaidHold,
  upsertAndReconcileSettlement,
} from '../payment-holds';
import { sendAdminPaymentAlertEmail } from '../email';
import { advanceCheckoutLead } from '../lead-steps';

interface RazorpayWebhookEnvelope {
  entity: 'event';
  account_id?: string;
  event: string;
  contains?: string[];
  created_at?: number;
  payload?: {
    payment?: { entity?: RazorpayPaymentEntity };
    order?: { entity?: RazorpayOrderResponse };
    payment_link?: { entity?: RazorpayPaymentLinkResponse };
    refund?: { entity?: RazorpayRefundEntity };
    settlement?: { entity?: RazorpaySettlementEntity };
    dispute?: { entity?: RazorpayDisputeEntity };
  };
}

interface ResolvedPaymentOrder {
  id: string;
  entity_type?: 'registration' | 'guild' | 'manual' | null;
  registration_id?: string | null;
  guild_member_id?: string | null;
  manual_link_id?: string | null;
}

async function resolvePaymentOrder(
  supabase: SupabaseClient,
  opts: { razorpayOrderId?: string | null; paymentLinkId?: string | null; notes?: Record<string, string> | unknown[] },
): Promise<ResolvedPaymentOrder | null> {
  if (opts.razorpayOrderId) {
    const { data } = await supabase
      .from('payment_orders')
      .select('id, entity_type, registration_id, guild_member_id, manual_link_id')
      .eq('razorpay_order_id', opts.razorpayOrderId)
      .maybeSingle();
    if (data?.id) return data as ResolvedPaymentOrder;
  }
  if (opts.paymentLinkId) {
    const { data } = await supabase
      .from('payment_orders')
      .select('id, entity_type, registration_id, guild_member_id, manual_link_id')
      .eq('razorpay_payment_link_id', opts.paymentLinkId)
      .maybeSingle();
    if (data?.id) return data as ResolvedPaymentOrder;
  }
  if (opts.notes && !Array.isArray(opts.notes)) {
    const notes = opts.notes as Record<string, string>;
    if (notes.payment_order_id) {
      const { data } = await supabase
        .from('payment_orders')
        .select('id, entity_type, registration_id, guild_member_id, manual_link_id')
        .eq('id', notes.payment_order_id)
        .maybeSingle();
      if (data?.id) return data as ResolvedPaymentOrder;
      return { id: notes.payment_order_id };
    }
    if (notes.entity_type === 'registration' && notes.entity_id) {
      const { data } = await supabase
        .from('payment_orders')
        .select('id, entity_type, registration_id, guild_member_id, manual_link_id')
        .eq('registration_id', notes.entity_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data?.id) return data as ResolvedPaymentOrder;
    }
    if (notes.entity_type === 'guild' && notes.entity_id) {
      const { data } = await supabase
        .from('payment_orders')
        .select('id, entity_type, registration_id, guild_member_id, manual_link_id')
        .eq('guild_member_id', notes.entity_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data?.id) return data as ResolvedPaymentOrder;
    }
    if (notes.entity_type === 'manual' && notes.entity_id) {
      const { data } = await supabase
        .from('payment_orders')
        .select('id, entity_type, registration_id, guild_member_id, manual_link_id')
        .eq('manual_link_id', notes.entity_id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data?.id) return data as ResolvedPaymentOrder;
    }
  }
  return null;
}

/**
 * POST /api/webhooks/razorpay
 *
 * Strictly verifies X-Razorpay-Signature against the exact raw request body,
 * deduplicates via X-Razorpay-Event-Id in `razorpay_webhook_events`, and always
 * responds within Razorpay's 5-second SLA (pushing emails & recon API fetches
 * into `ctx.waitUntil`).
 */
export async function handleRazorpayWebhook(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const webhookSecret = (env.RAZORPAY_WEBHOOK_SECRET ?? '').trim();
  if (!webhookSecret) {
    console.error('[webhook:razorpay] RAZORPAY_WEBHOOK_SECRET not configured');
    return jsonResponse({ error: 'Webhook not configured' }, 503);
  }

  // MUST read raw body text before any JSON parsing for HMAC verification.
  const rawBody = await request.text();
  const signature = request.headers.get('X-Razorpay-Signature') || request.headers.get('x-razorpay-signature');

  const valid = await verifyWebhookSignature(rawBody, signature, webhookSecret);
  if (!valid) {
    console.warn('[webhook:razorpay] invalid signature');
    return jsonResponse({ error: 'Invalid signature' }, 400);
  }

  let envelope: RazorpayWebhookEnvelope;
  try {
    envelope = JSON.parse(rawBody) as RazorpayWebhookEnvelope;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const eventType = envelope.event || 'unknown';
  const entityId =
    envelope.payload?.payment?.entity?.id
    || envelope.payload?.order?.entity?.id
    || envelope.payload?.payment_link?.entity?.id
    || envelope.payload?.refund?.entity?.id
    || envelope.payload?.settlement?.entity?.id
    || envelope.payload?.dispute?.entity?.id
    || null;

  const eventId =
    request.headers.get('X-Razorpay-Event-Id')
    || request.headers.get('x-razorpay-event-id')
    || `${eventType}:${entityId ?? 'none'}:${envelope.created_at ?? Date.now()}`;

  const supabase = getSupabase(env);

  // Atomic deduplication: unique constraint on event_id rejects retries cleanly.
  const { error: dedupeErr } = await supabase
    .from('razorpay_webhook_events')
    .insert({
      event_id: eventId,
      event_type: eventType,
      entity_id: entityId,
      status: 'processing',
    });

  if (dedupeErr) {
    if ((dedupeErr as { code?: string }).code === '23505') {
      return jsonResponse({ ok: true, duplicate: true });
    }
    console.error('[webhook:razorpay] failed to record webhook event:', dedupeErr);
    return jsonResponse({ error: 'Failed to record webhook' }, 500);
  }

  const markEvent = async (status: 'processed' | 'ignored' | 'failed', errMsg?: string) => {
    await supabase
      .from('razorpay_webhook_events')
      .update({
        status,
        error: errMsg ? errMsg.slice(0, 500) : null,
        processed_at: new Date().toISOString(),
      })
      .eq('event_id', eventId);
  };

  try {
    switch (eventType) {
      case 'order.paid':
      case 'payment.captured': {
        const payment = envelope.payload?.payment?.entity;
        const order = envelope.payload?.order?.entity;
        if (!payment) {
          await markEvent('ignored', 'Missing payment entity');
          return jsonResponse({ ok: true, ignored: true });
        }

        const resolvedOrder = await resolvePaymentOrder(supabase, {
          razorpayOrderId: payment.order_id || order?.id,
          notes: payment.notes ?? order?.notes,
        });

        if (!resolvedOrder) {
          await markEvent('ignored', 'Payment order not found in BGC');
          return jsonResponse({ ok: true, ignored: true });
        }

        await confirmPaymentAndNotify(supabase, env, ctx, resolvedOrder.id, payment);
        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      case 'payment.authorized': {
        const payment = envelope.payload?.payment?.entity;
        if (!payment) {
          await markEvent('ignored');
          return jsonResponse({ ok: true });
        }
        const resolvedOrder = await resolvePaymentOrder(supabase, {
          razorpayOrderId: payment.order_id,
          notes: payment.notes,
        });
        if (resolvedOrder) {
          const fields = extractPaymentFields(payment);
          const { data: existingPay } = await supabase
            .from('razorpay_payments')
            .select('status')
            .eq('razorpay_payment_id', fields.razorpayPaymentId)
            .maybeSingle();

          // Never downgrade an already captured or refunded payment on out-of-order delivery.
          if (existingPay?.status !== 'captured' && existingPay?.status !== 'refunded') {
            await supabase
              .from('razorpay_payments')
              .upsert(
                {
                  payment_order_id: resolvedOrder.id,
                  entity_type: resolvedOrder.entity_type ?? null,
                  registration_id: resolvedOrder.registration_id ?? null,
                  guild_member_id: resolvedOrder.guild_member_id ?? null,
                  manual_link_id: resolvedOrder.manual_link_id ?? null,
                  razorpay_payment_id: fields.razorpayPaymentId,
                  razorpay_order_id: fields.razorpayOrderId,
                  amount_paise: fields.amountPaise,
                  status: 'authorized',
                  method: fields.rawMethod,
                  vpa: fields.vpa,
                  bank: fields.bank,
                  wallet: fields.wallet,
                  acquirer_rrn: fields.acquirerRrn,
                  raw_payload: payment,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: 'razorpay_payment_id' },
              );
          }
          await supabase
            .from('payment_orders')
            .update({ status: 'attempted', updated_at: new Date().toISOString() })
            .eq('id', resolvedOrder.id)
            .eq('status', 'created');
        }
        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      case 'payment.failed': {
        // Record diagnostic details without releasing the hold immediately so
        // the customer can still retry inside their 15-minute checkout window.
        const payment = envelope.payload?.payment?.entity;
        if (payment) {
          const resolvedOrder = await resolvePaymentOrder(supabase, {
            razorpayOrderId: payment.order_id,
            notes: payment.notes,
          });
          const fields = extractPaymentFields(payment);
          const { data: existingPay } = await supabase
            .from('razorpay_payments')
            .select('status')
            .eq('razorpay_payment_id', fields.razorpayPaymentId)
            .maybeSingle();

          if (existingPay?.status !== 'captured' && existingPay?.status !== 'refunded') {
            await supabase
              .from('razorpay_payments')
              .upsert(
                {
                  payment_order_id: resolvedOrder?.id ?? null,
                  entity_type: resolvedOrder?.entity_type ?? null,
                  registration_id: resolvedOrder?.registration_id ?? null,
                  guild_member_id: resolvedOrder?.guild_member_id ?? null,
                  manual_link_id: resolvedOrder?.manual_link_id ?? null,
                  razorpay_payment_id: fields.razorpayPaymentId,
                  razorpay_order_id: fields.razorpayOrderId,
                  amount_paise: fields.amountPaise,
                  status: 'failed',
                  method: fields.rawMethod,
                  vpa: fields.vpa,
                  bank: fields.bank,
                  wallet: fields.wallet,
                  error_code: payment.error_code ?? null,
                  error_description: payment.error_description ?? null,
                  error_source: payment.error_source ?? null,
                  error_reason: payment.error_reason ?? null,
                  raw_payload: payment,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: 'razorpay_payment_id' },
              );
          }
          if (resolvedOrder) {
            await supabase
              .from('payment_orders')
              .update({ status: 'attempted', updated_at: new Date().toISOString() })
              .eq('id', resolvedOrder.id)
              .eq('status', 'created');

            // Mark the visitor's open lead as `payment_failed` with the short
            // Razorpay error so if they don't recover within their 15-min hold,
            // admins see a clear "Payment failed" badge in Drop-offs.
            if (resolvedOrder.entity_type === 'registration' && resolvedOrder.registration_id) {
              try {
                const { data: reg } = await supabase
                  .from('registrations')
                  .select('phone, event_id, name, email, seats, total_amount, source')
                  .eq('id', resolvedOrder.registration_id)
                  .maybeSingle();
                if (reg && reg.source !== 'admin' && reg.phone && reg.event_id) {
                  await advanceCheckoutLead(supabase, {
                    phone: reg.phone,
                    eventId: reg.event_id,
                    step: 'payment_failed',
                    name: reg.name,
                    email: reg.email,
                    seats: reg.seats,
                    checkoutAmountInr: reg.total_amount,
                    paymentError: payment.error_description || payment.error_reason || null,
                  });
                }
              } catch {
                // Best-effort diagnostics — must never break webhook ack.
              }
            }
          }
        }
        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      case 'payment_link.paid': {
        const plink = envelope.payload?.payment_link?.entity;
        let payment = envelope.payload?.payment?.entity;
        if (!plink) {
          await markEvent('ignored');
          return jsonResponse({ ok: true });
        }
        const resolvedOrder = await resolvePaymentOrder(supabase, {
          paymentLinkId: plink.id,
          razorpayOrderId: plink.order_id || payment?.order_id,
          notes: plink.notes ?? payment?.notes,
        });
        if (!resolvedOrder) {
          await markEvent('ignored', 'Payment link not found in BGC');
          return jsonResponse({ ok: true });
        }
        if (!payment && plink.payments?.[0]?.payment_id) {
          payment = await fetchRazorpayPayment(env, plink.payments[0].payment_id);
        }
        if (payment) {
          await confirmPaymentAndNotify(supabase, env, ctx, resolvedOrder.id, payment);
        }
        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      case 'payment_link.expired':
      case 'payment_link.cancelled': {
        const plink = envelope.payload?.payment_link?.entity;
        if (plink?.id) {
          const { data: order } = await supabase
            .from('payment_orders')
            .select('id, entity_type, registration_id, guild_member_id, manual_link_id, status')
            .eq('razorpay_payment_link_id', plink.id)
            .maybeSingle();
          if (order && order.status !== 'paid') {
            const entityId = order.entity_type === 'registration'
              ? order.registration_id
              : order.entity_type === 'guild'
                ? order.guild_member_id
                : order.manual_link_id;
            if (entityId) {
              const reason = eventType === 'payment_link.expired' ? 'payment_expired' : 'admin';
              await releaseUnpaidHold(supabase, order.entity_type, entityId, reason);
            }
          }
        }
        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      case 'refund.created':
      case 'refund.processed':
      case 'refund.failed':
      case 'refund.speed_changed': {
        const refund = envelope.payload?.refund?.entity;
        if (!refund) {
          await markEvent('ignored');
          return jsonResponse({ ok: true });
        }

        const { data: payRow } = await supabase
          .from('razorpay_payments')
          .select('razorpay_payment_id, registration_id, guild_member_id, manual_link_id')
          .eq('razorpay_payment_id', refund.payment_id)
          .maybeSingle();

        if (!payRow) {
          await markEvent('ignored', 'Parent Razorpay payment not found in BGC');
          return jsonResponse({ ok: true });
        }

        const { data: existingRefund } = await supabase
          .from('razorpay_refunds')
          .select('initiated_by, reason')
          .eq('razorpay_refund_id', refund.id)
          .maybeSingle();

        const notesObj = refund.notes && !Array.isArray(refund.notes)
          ? (refund.notes as Record<string, string>)
          : {};

        await supabase
          .from('razorpay_refunds')
          .upsert(
            {
              razorpay_refund_id: refund.id,
              razorpay_payment_id: refund.payment_id,
              registration_id: payRow.registration_id,
              guild_member_id: payRow.guild_member_id,
              manual_link_id: payRow.manual_link_id ?? null,
              amount_paise: refund.amount,
              speed_requested: refund.speed_requested || 'normal',
              speed_processed: refund.speed_processed ?? null,
              status: refund.status,
              reason: existingRefund?.reason ?? notesObj.reason ?? null,
              initiated_by: existingRefund?.initiated_by ?? notesObj.initiated_by ?? 'razorpay:dashboard',
              processed_at: refund.status === 'processed' ? new Date().toISOString() : null,
              raw_payload: refund,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'razorpay_refund_id' },
          );

        await supabase.rpc('record_razorpay_refund_finance', {
          p_razorpay_refund_id: refund.id,
        });

        if (eventType === 'refund.failed') {
          ctx.waitUntil(
            sendAdminPaymentAlertEmail(
              {
                subject: `Razorpay refund failed (${refund.id})`,
                summary: 'A Razorpay refund failed to process. Review in the Razorpay Dashboard and follow up with the customer.',
                details: {
                  RefundID: refund.id,
                  PaymentID: refund.payment_id,
                  Amount: formatInrFromPaise(refund.amount),
                  RegistrationID: payRow.registration_id,
                  GuildMemberID: payRow.guild_member_id,
                },
              },
              env,
            ).catch((err) => console.error('[webhook:razorpay] refund fail alert error:', err)),
          );
        }

        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      case 'settlement.processed': {
        const settlement = envelope.payload?.settlement?.entity;
        if (!settlement) {
          await markEvent('ignored');
          return jsonResponse({ ok: true });
        }
        // Offload recon API enrichment + Finance ledger posting to waitUntil so
        // webhook returns well under Razorpay's 5s timeout.
        ctx.waitUntil(
          upsertAndReconcileSettlement(supabase, env, settlement)
            .then(() => markEvent('processed'))
            .catch(async (err) => {
              console.error('[webhook:razorpay] settlement reconcile failed:', err);
              await markEvent('failed', err instanceof Error ? err.message : String(err));
            }),
        );
        return jsonResponse({ ok: true, queued: true });
      }

      case 'payment.dispute.created':
      case 'payment.dispute.won':
      case 'payment.dispute.lost':
      case 'payment.dispute.closed':
      case 'payment.dispute.under_review':
      case 'payment.dispute.action_required': {
        const dispute = envelope.payload?.dispute?.entity;
        if (!dispute) {
          await markEvent('ignored');
          return jsonResponse({ ok: true });
        }

        const { data: payRow } = await supabase
          .from('razorpay_payments')
          .select('registration_id, guild_member_id, manual_link_id')
          .eq('razorpay_payment_id', dispute.payment_id)
          .maybeSingle();

        await supabase
          .from('razorpay_disputes')
          .upsert(
            {
              razorpay_dispute_id: dispute.id,
              razorpay_payment_id: dispute.payment_id,
              registration_id: payRow?.registration_id ?? null,
              guild_member_id: payRow?.guild_member_id ?? null,
              manual_link_id: payRow?.manual_link_id ?? null,
              amount_paise: dispute.amount || 0,
              currency: dispute.currency || 'INR',
              status: dispute.status,
              reason_code: dispute.reason_code ?? null,
              phase: dispute.phase ?? null,
              respond_by: dispute.respond_by ? new Date(dispute.respond_by * 1000).toISOString() : null,
              raw_payload: dispute,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'razorpay_dispute_id' },
          );

        if (eventType === 'payment.dispute.created' || eventType === 'payment.dispute.action_required' || eventType === 'payment.dispute.lost') {
          ctx.waitUntil(
            sendAdminPaymentAlertEmail(
              {
                subject: `Dispute ${dispute.status}: ${formatInrFromPaise(dispute.amount || 0)} (${dispute.id})`,
                summary:
                  eventType === 'payment.dispute.lost'
                    ? 'A payment dispute/chargeback was lost on Razorpay.'
                    : 'A customer/bank raised a payment dispute on Razorpay. Respond in the Razorpay Dashboard before the evidence deadline.',
                details: {
                  DisputeID: dispute.id,
                  PaymentID: dispute.payment_id,
                  Amount: formatInrFromPaise(dispute.amount || 0),
                  Status: dispute.status,
                  ReasonCode: dispute.reason_code,
                  RespondBy: dispute.respond_by ? new Date(dispute.respond_by * 1000).toISOString() : null,
                  RegistrationID: payRow?.registration_id,
                  GuildMemberID: payRow?.guild_member_id,
                },
              },
              env,
            ).catch((err) => console.error('[webhook:razorpay] dispute alert error:', err)),
          );
        }

        await markEvent('processed');
        return jsonResponse({ ok: true });
      }

      default: {
        await markEvent('ignored', `Unhandled event type: ${eventType}`);
        return jsonResponse({ ok: true, ignored: true });
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[webhook:razorpay] processing failed:', eventType, msg);
    await markEvent('failed', msg);
    return jsonResponse({ error: 'Webhook processing failed' }, 500);
  }
}
