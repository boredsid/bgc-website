import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./payment-holds', () => ({
  confirmPaymentAndNotify: vi.fn(),
  releaseExpiredPaymentHolds: vi.fn(),
  releaseUnpaidHold: vi.fn(),
}));
vi.mock('./razorpay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./razorpay')>();
  return {
    ...actual,
    fetchRazorpayPayment: vi.fn(),
    fetchRazorpayOrderPayments: vi.fn(),
    fetchRazorpayPaymentLink: vi.fn(),
    cancelRazorpayPaymentLink: vi.fn(),
  };
});

import { getSupabase } from './supabase';
import { confirmPaymentAndNotify, releaseExpiredPaymentHolds, releaseUnpaidHold } from './payment-holds';
import { cancelRazorpayPaymentLink, fetchRazorpayPayment } from './razorpay';
import {
  handleCancelPaymentHold,
  handleGetPaymentConfig,
  handleGetPaymentOrder,
  handlePaymentCallback,
  handleVerifyPayment,
} from './payments';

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

const baseEnv = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SERVICE_KEY: 'svc',
  UPI_ID: 'bgc@upi',
  BGC_SITE_URL: 'https://boardgamecompany.in',
  PAYMENT_MODE: 'razorpay',
  RAZORPAY_KEY_ID: 'rzp_test_123',
  RAZORPAY_KEY_SECRET: 'rzp_secret_abc',
} as any;

const ctx = { waitUntil: vi.fn() } as any;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleGetPaymentConfig', () => {
  it('returns razorpay when enabled and manual_upi otherwise', async () => {
    const res1 = handleGetPaymentConfig(baseEnv);
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ mode: 'razorpay' });

    const res2 = handleGetPaymentConfig({ ...baseEnv, PAYMENT_MODE: 'manual_upi' });
    expect(await res2.json()).toEqual({ mode: 'manual_upi' });
  });
});

describe('handleVerifyPayment', () => {
  it('rejects invalid signatures with 400 before touching Supabase or Razorpay', async () => {
    const req = new Request('https://api.boardgamecompany.in/api/payments/verify', {
      method: 'POST',
      body: JSON.stringify({
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'deadbeef',
      }),
    });
    const res = await handleVerifyPayment(req, baseEnv, ctx);
    expect(res.status).toBe(400);
    expect(getSupabase).not.toHaveBeenCalled();
    expect(fetchRazorpayPayment).not.toHaveBeenCalled();
  });

  it('returns confirmed receipt including Customer Fee Bearer convenience fee delta', async () => {
    const sig = await signHex(baseEnv.RAZORPAY_KEY_SECRET, 'order_1|pay_1');
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'po_1',
                entity_type: 'registration',
                registration_id: 'reg_1',
                guild_member_id: null,
                amount_paise: 50000,
                status: 'created',
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    (fetchRazorpayPayment as any).mockResolvedValue({
      id: 'pay_1',
      entity: 'payment',
      order_id: 'order_1',
      amount: 51209, // ₹500 base + ₹12.09 Customer Fee Bearer convenience fee
      currency: 'INR',
      status: 'captured',
      method: 'card',
      amount_refunded: 0,
      refund_status: null,
      captured: true,
      created_at: 1700000000,
    });
    (confirmPaymentAndNotify as any).mockResolvedValue({ outcome: 'confirmed' });

    const req = new Request('https://api.boardgamecompany.in/api/payments/verify', {
      method: 'POST',
      body: JSON.stringify({
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: sig,
      }),
    });
    const res = await handleVerifyPayment(req, baseEnv, ctx);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.success).toBe(true);
    expect(body.status).toBe('confirmed');
    expect(body.receipt).toMatchObject({
      payment_id: 'pay_1',
      method: 'Card',
      amount_paid_paise: 51209,
      amount_paid_display: '₹512.09',
      convenience_fee_paise: 1209,
    });
  });

  it('returns 202 under_review when a late payment arrives after the event sold out', async () => {
    const sig = await signHex(baseEnv.RAZORPAY_KEY_SECRET, 'order_2|pay_2');
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'po_2',
                entity_type: 'registration',
                registration_id: 'reg_2',
                guild_member_id: null,
                amount_paise: 50000,
                status: 'expired',
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    (fetchRazorpayPayment as any).mockResolvedValue({
      id: 'pay_2',
      entity: 'payment',
      order_id: 'order_2',
      amount: 50000,
      currency: 'INR',
      status: 'captured',
      method: 'upi',
      amount_refunded: 0,
      refund_status: null,
      captured: true,
      created_at: 1700000000,
    });
    (confirmPaymentAndNotify as any).mockResolvedValue({ outcome: 'late_auth_sold_out' });

    const req = new Request('https://api.boardgamecompany.in/api/payments/verify', {
      method: 'POST',
      body: JSON.stringify({
        razorpay_order_id: 'order_2',
        razorpay_payment_id: 'pay_2',
        razorpay_signature: sig,
      }),
    });
    const res = await handleVerifyPayment(req, baseEnv, ctx);
    expect(res.status).toBe(202);
    const body = await res.json() as any;
    expect(body.status).toBe('under_review');
    expect(body.code).toBe('late_auth_sold_out');
  });
});

describe('handlePaymentCallback', () => {
  it('redirects POST error callback to /pay?order=...&status=failed', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { id: 'po_err' }, error: null }) }),
        }),
      }),
    });
    const form = new URLSearchParams({
      'error[code]': 'BAD_REQUEST_ERROR',
      'error[description]': 'Payment cancelled by user',
      'error[metadata][order_id]': 'order_err',
    });
    const req = new Request('https://api.boardgamecompany.in/api/payments/callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const res = await handlePaymentCallback(req, baseEnv, ctx);
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toContain('/pay?order=po_err&status=failed');
  });

  it('verifies GET Payment Link callback and redirects to /pay?order=...&status=confirmed', async () => {
    const sig = await signHex(baseEnv.RAZORPAY_KEY_SECRET, 'plink_1|reg_1|paid|pay_9');
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { id: 'po_link' }, error: null }) }),
        }),
      }),
    });
    (fetchRazorpayPayment as any).mockResolvedValue({
      id: 'pay_9',
      entity: 'payment',
      order_id: 'order_9',
      amount: 50000,
      currency: 'INR',
      status: 'captured',
      method: 'upi',
      amount_refunded: 0,
      refund_status: null,
      captured: true,
      created_at: 1700000000,
    });
    (confirmPaymentAndNotify as any).mockResolvedValue({ outcome: 'confirmed' });

    const qs = new URLSearchParams({
      razorpay_payment_link_id: 'plink_1',
      razorpay_payment_link_reference_id: 'reg_1',
      razorpay_payment_link_status: 'paid',
      razorpay_payment_id: 'pay_9',
      razorpay_signature: sig,
    });
    const req = new Request(`https://api.boardgamecompany.in/api/payments/callback?${qs}`);
    const res = await handlePaymentCallback(req, baseEnv, ctx);
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe('https://boardgamecompany.in/pay?order=po_link&status=confirmed');
  });
});

describe('handleCancelPaymentHold', () => {
  it('cancels any open payment link and releases the unpaid hold', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: 'po_hold',
                entity_type: 'registration',
                registration_id: 'reg_hold',
                guild_member_id: null,
                status: 'created',
                razorpay_payment_link_id: 'plink_hold',
              },
            }),
          }),
        }),
      }),
    });
    (releaseUnpaidHold as any).mockResolvedValue({ released: true });

    const req = new Request('https://api.boardgamecompany.in/api/payments/cancel-hold', {
      method: 'POST',
      body: JSON.stringify({ payment_order_id: 'po_hold' }),
    });
    const res = await handleCancelPaymentHold(req, baseEnv);
    expect(res.status).toBe(200);
    expect(cancelRazorpayPaymentLink).toHaveBeenCalledWith(baseEnv, 'plink_hold');
    expect(releaseUnpaidHold).toHaveBeenCalledWith(expect.anything(), 'registration', 'reg_hold', 'user');
  });
});

describe('handleGetPaymentOrder', () => {
  it('returns minimal non-PII summary for /pay recovery page', async () => {
    (releaseExpiredPaymentHolds as any).mockResolvedValue(0);
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'payment_orders') {
          const orderRow = {
            id: 'po_1',
            entity_type: 'registration',
            registration_id: 'reg_1',
            guild_member_id: null,
            razorpay_order_id: 'order_1',
            razorpay_payment_link_id: null,
            razorpay_payment_link_url: null,
            amount_paise: 50000,
            currency: 'INR',
            status: 'created',
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          };
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: orderRow }),
                single: async () => ({ data: orderRow }),
              }),
            }),
          };
        }
        if (table === 'registrations') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    payment_status: 'pending',
                    seats: 2,
                    total_amount: 500,
                    events: { name: 'Catan Night' },
                  },
                }),
              }),
            }),
          };
        }
        if (table === 'razorpay_payments') {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({ maybeSingle: async () => ({ data: null }) }),
                }),
              }),
            }),
          };
        }
        return null;
      },
    });

    const url = new URL('https://api.boardgamecompany.in/api/payments/order/po_1');
    const res = await handleGetPaymentOrder('po_1', url, baseEnv, ctx);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(body.order.title).toBe('Catan Night');
    expect(body.order.amount_inr).toBe(500);
    expect(body.order.razorpay.key_id).toBe('rzp_test_123');
    // Explicitly ensure no phone/email PII leaks on this public endpoint
    expect(body.order.phone).toBeUndefined();
    expect(body.order.email).toBeUndefined();
  });
});
