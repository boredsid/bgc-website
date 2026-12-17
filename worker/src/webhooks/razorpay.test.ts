import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('../payment-holds', () => ({
  confirmPaymentAndNotify: vi.fn(),
  releaseUnpaidHold: vi.fn(),
  upsertAndReconcileSettlement: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../email', () => ({
  sendAdminPaymentAlertEmail: vi.fn().mockResolvedValue(undefined),
}));

import { getSupabase } from '../supabase';
import {
  confirmPaymentAndNotify,
  releaseUnpaidHold,
  upsertAndReconcileSettlement,
} from '../payment-holds';
import { sendAdminPaymentAlertEmail } from '../email';
import { handleRazorpayWebhook } from './razorpay';

async function signHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const env = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SERVICE_KEY: 'svc',
  RAZORPAY_KEY_ID: 'rzp_test_1',
  RAZORPAY_KEY_SECRET: 'rzp_sec_1',
  RAZORPAY_WEBHOOK_SECRET: 'whsec_test_999',
  ADMIN_EMAILS: 'admin@boardgamecompany.in',
} as any;

let waitUntilPromises: Promise<unknown>[] = [];
const ctx = {
  waitUntil: vi.fn((p: Promise<unknown>) => {
    waitUntilPromises.push(p);
  }),
} as any;

async function signedRequest(payload: unknown, eventId = 'evt_1'): Promise<Request> {
  const raw = JSON.stringify(payload);
  const sig = await signHex(env.RAZORPAY_WEBHOOK_SECRET, raw);
  return new Request('https://api.boardgamecompany.in/api/webhooks/razorpay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Razorpay-Signature': sig,
      'X-Razorpay-Event-Id': eventId,
    },
    body: raw,
  });
}

function makeSupabaseMock(opts: {
  dedupeErr?: { code: string } | null;
  orderLookup?: Record<string, unknown> | null;
  paymentLookup?: Record<string, unknown> | null;
  registrationLookup?: Record<string, unknown> | null;
  existingLead?: Record<string, unknown> | null;
} = {}) {
  const calls = {
    webhookUpdates: [] as any[],
    paymentUpserts: [] as any[],
    refundUpserts: [] as any[],
    disputeUpserts: [] as any[],
    leadUpserts: [] as any[],
    rpcs: [] as Array<{ fn: string; args: unknown }>,
  };
  const client = {
    rpc: vi.fn(async (fn: string, args: unknown) => {
      calls.rpcs.push({ fn, args });
      return { data: { ok: true }, error: null };
    }),
    from: (table: string) => {
      if (table === 'razorpay_webhook_events') {
        return {
          insert: async () => ({ error: opts.dedupeErr ?? null }),
          update: (row: any) => ({
            eq: async () => {
              calls.webhookUpdates.push(row);
              return { error: null };
            },
          }),
        };
      }
      if (table === 'payment_orders') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: opts.orderLookup ?? null, error: null }),
              order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: opts.orderLookup ?? null, error: null }) }) }),
            }),
          }),
          update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
        };
      }
      if (table === 'razorpay_payments') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: opts.paymentLookup ?? null, error: null }) }),
          }),
          upsert: async (row: any) => {
            calls.paymentUpserts.push(row);
            return { error: null };
          },
        };
      }
      if (table === 'razorpay_refunds') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
          upsert: async (row: any) => {
            calls.refundUpserts.push(row);
            return { error: null };
          },
        };
      }
      if (table === 'razorpay_disputes') {
        return {
          upsert: async (row: any) => {
            calls.disputeUpserts.push(row);
            return { error: null };
          },
        };
      }
      if (table === 'registrations') {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: opts.registrationLookup ?? null, error: null }) }),
          }),
        };
      }
      if (table === 'leads') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: opts.existingLead ?? null, error: null }) }),
            }),
          }),
          upsert: async (row: any) => {
            calls.leadUpserts.push(row);
            return { error: null };
          },
        };
      }
      return null;
    },
  };
  return { client, calls };
}

beforeEach(() => {
  vi.clearAllMocks();
  waitUntilPromises = [];
});

describe('handleRazorpayWebhook', () => {
  it('returns 503 if RAZORPAY_WEBHOOK_SECRET is unset', async () => {
    const req = new Request('https://api.boardgamecompany.in/api/webhooks/razorpay', { method: 'POST', body: '{}' });
    const res = await handleRazorpayWebhook(req, { ...env, RAZORPAY_WEBHOOK_SECRET: '' }, ctx);
    expect(res.status).toBe(503);
  });

  it('rejects invalid signatures with 400', async () => {
    const req = new Request('https://api.boardgamecompany.in/api/webhooks/razorpay', {
      method: 'POST',
      headers: { 'X-Razorpay-Signature': 'bad_sig' },
      body: JSON.stringify({ entity: 'event', event: 'order.paid' }),
    });
    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(400);
    expect(getSupabase).not.toHaveBeenCalled();
  });

  it('deduplicates duplicate X-Razorpay-Event-Id deliveries with 200', async () => {
    const { client } = makeSupabaseMock({ dedupeErr: { code: '23505' } });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({ entity: 'event', event: 'order.paid', payload: {} }, 'evt_dup');
    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, duplicate: true });
    expect(confirmPaymentAndNotify).not.toHaveBeenCalled();
  });

  it('confirms bookings on order.paid', async () => {
    const { client, calls } = makeSupabaseMock({ orderLookup: { id: 'po_1' } });
    (getSupabase as any).mockReturnValue(client);
    (confirmPaymentAndNotify as any).mockResolvedValue({ outcome: 'confirmed' });

    const req = await signedRequest({
      entity: 'event',
      event: 'order.paid',
      payload: {
        payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 50000, status: 'captured', method: 'upi' } },
      },
    }, 'evt_paid');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(confirmPaymentAndNotify).toHaveBeenCalledWith(client, env, ctx, 'po_1', expect.objectContaining({ id: 'pay_1' }));
    expect(calls.webhookUpdates[0]?.status).toBe('processed');
  });

  it('records payment.authorized with entity linkage and skips downgrading captured payments', async () => {
    const { client, calls } = makeSupabaseMock({
      orderLookup: {
        id: 'po_1',
        entity_type: 'registration',
        registration_id: 'reg_42',
        guild_member_id: null,
      },
      paymentLookup: null,
    });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({
      entity: 'event',
      event: 'payment.authorized',
      payload: {
        payment: {
          entity: {
            id: 'pay_auth',
            order_id: 'order_1',
            amount: 36000,
            status: 'authorized',
            method: 'upi',
            created_at: 1700000000,
          },
        },
      },
    }, 'evt_auth_1');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(calls.paymentUpserts).toHaveLength(1);
    expect(calls.paymentUpserts[0]).toMatchObject({
      payment_order_id: 'po_1',
      entity_type: 'registration',
      registration_id: 'reg_42',
      guild_member_id: null,
      status: 'authorized',
    });

    // Out-of-order payment.authorized after capture must NOT overwrite captured status.
    const { client: capturedClient, calls: capturedCalls } = makeSupabaseMock({
      orderLookup: {
        id: 'po_1',
        entity_type: 'registration',
        registration_id: 'reg_42',
        guild_member_id: null,
      },
      paymentLookup: { status: 'captured' },
    });
    (getSupabase as any).mockReturnValue(capturedClient);

    const reqLate = await signedRequest({
      entity: 'event',
      event: 'payment.authorized',
      payload: {
        payment: {
          entity: {
            id: 'pay_auth',
            order_id: 'order_1',
            amount: 36000,
            status: 'authorized',
            method: 'upi',
            created_at: 1700000000,
          },
        },
      },
    }, 'evt_auth_late');

    const resLate = await handleRazorpayWebhook(reqLate, env, ctx);
    expect(resLate.status).toBe(200);
    expect(capturedCalls.paymentUpserts).toHaveLength(0);
  });

  it('records payment.failed diagnostics without releasing the active hold', async () => {
    const { client, calls } = makeSupabaseMock({ orderLookup: { id: 'po_1' } });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({
      entity: 'event',
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail',
            order_id: 'order_1',
            amount: 50000,
            status: 'failed',
            method: 'upi',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Insufficient funds',
            created_at: 1700000000,
          },
        },
      },
    }, 'evt_fail');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(calls.paymentUpserts).toHaveLength(1);
    expect(calls.paymentUpserts[0].status).toBe('failed');
    expect(calls.paymentUpserts[0].error_description).toBe('Insufficient funds');
    expect(releaseUnpaidHold).not.toHaveBeenCalled();
  });

  it('promotes the registration lead to payment_failed with the Razorpay error on payment.failed', async () => {
    const { client, calls } = makeSupabaseMock({
      orderLookup: { id: 'po_1', entity_type: 'registration', registration_id: 'reg_1' },
      registrationLookup: {
        phone: '6290919795',
        event_id: 'ev_1',
        name: 'Anchal Somani',
        email: 'somanyaachal@gmail.com',
        seats: 2,
        total_amount: 800,
        source: null,
      },
      existingLead: { converted_at: null, last_step: 'checkout_started' },
    });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({
      entity: 'event',
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail_2',
            order_id: 'order_1',
            amount: 80000,
            status: 'failed',
            method: 'upi',
            error_description: 'UPI declined by bank',
            created_at: 1700000000,
          },
        },
      },
    }, 'evt_fail_lead');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(calls.leadUpserts).toHaveLength(1);
    expect(calls.leadUpserts[0]).toMatchObject({
      phone: '6290919795',
      event_id: 'ev_1',
      last_step: 'payment_failed',
      seats: 2,
      checkout_amount_inr: 800,
      payment_error: 'UPI declined by bank',
    });
  });

  it('releases unpaid hold on payment_link.expired', async () => {
    const { client } = makeSupabaseMock({
      orderLookup: {
        id: 'po_link',
        entity_type: 'registration',
        registration_id: 'reg_99',
        guild_member_id: null,
        status: 'created',
      },
    });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({
      entity: 'event',
      event: 'payment_link.expired',
      payload: { payment_link: { entity: { id: 'plink_99', status: 'expired' } } },
    }, 'evt_exp');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(releaseUnpaidHold).toHaveBeenCalledWith(client, 'registration', 'reg_99', 'payment_expired');
  });

  it('records refund and triggers Finance ledger RPC on refund.processed', async () => {
    const { client, calls } = makeSupabaseMock({
      paymentLookup: { razorpay_payment_id: 'pay_1', registration_id: 'reg_1', guild_member_id: null },
    });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({
      entity: 'event',
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_1',
            payment_id: 'pay_1',
            amount: 50000,
            status: 'processed',
            speed_requested: 'normal',
            speed_processed: 'normal',
            notes: {},
          },
        },
      },
    }, 'evt_rfnd');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(calls.refundUpserts).toHaveLength(1);
    expect(calls.refundUpserts[0].razorpay_refund_id).toBe('rfnd_1');
    expect(calls.rpcs).toContainEqual({
      fn: 'record_razorpay_refund_finance',
      args: { p_razorpay_refund_id: 'rfnd_1' },
    });
  });

  it('queues settlement reconciliation in ctx.waitUntil on settlement.processed', async () => {
    const { client } = makeSupabaseMock();
    (getSupabase as any).mockReturnValue(client);

    const settlement = {
      id: 'setl_1',
      entity: 'settlement',
      amount: 97640,
      fees: 2000,
      tax: 360,
      utr: 'UTR123456',
      status: 'processed',
      created_at: 1700000000,
    };
    const req = await signedRequest({
      entity: 'event',
      event: 'settlement.processed',
      payload: { settlement: { entity: settlement } },
    }, 'evt_setl');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, queued: true });
    await Promise.all(waitUntilPromises);
    expect(upsertAndReconcileSettlement).toHaveBeenCalledWith(client, env, settlement);
  });

  it('stores dispute and sends admin alert email on payment.dispute.created', async () => {
    const { client, calls } = makeSupabaseMock({
      paymentLookup: { registration_id: 'reg_1', guild_member_id: null },
    });
    (getSupabase as any).mockReturnValue(client);

    const req = await signedRequest({
      entity: 'event',
      event: 'payment.dispute.created',
      payload: {
        dispute: {
          entity: {
            id: 'disp_1',
            payment_id: 'pay_1',
            amount: 50000,
            currency: 'INR',
            status: 'open',
            reason_code: 'goods_or_services_not_provided',
            phase: 'chargeback',
            respond_by: 1700500000,
            created_at: 1700000000,
          },
        },
      },
    }, 'evt_disp');

    const res = await handleRazorpayWebhook(req, env, ctx);
    expect(res.status).toBe(200);
    expect(calls.disputeUpserts).toHaveLength(1);
    expect(calls.disputeUpserts[0].razorpay_dispute_id).toBe('disp_1');
    await Promise.all(waitUntilPromises);
    expect(sendAdminPaymentAlertEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: expect.stringContaining('disp_1') }),
      env,
    );
  });
});
