import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('../razorpay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../razorpay')>();
  return {
    ...actual,
    createRazorpayPaymentLink: vi.fn(),
    cancelRazorpayPaymentLink: vi.fn(),
    fetchRazorpayPaymentLink: vi.fn(),
    fetchRazorpayOrderPayments: vi.fn(),
    fetchRazorpayPayment: vi.fn(),
  };
});
vi.mock('../payment-holds', () => ({
  confirmPaymentAndNotify: vi.fn(),
  releaseExpiredPaymentHolds: vi.fn().mockResolvedValue(0),
  releaseUnpaidHold: vi.fn().mockResolvedValue({ released: true }),
}));

import { getSupabase } from '../supabase';
import {
  cancelRazorpayPaymentLink,
  createRazorpayPaymentLink,
  fetchRazorpayOrderPayments,
  fetchRazorpayPaymentLink,
} from '../razorpay';
import { confirmPaymentAndNotify, releaseUnpaidHold } from '../payment-holds';
import {
  handleCancelManualPaymentLink,
  handleCreateManualPaymentLink,
  handleReconcileManualPaymentLink,
} from './payment-links';

const env = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SERVICE_KEY: 'svc',
  PAYMENT_MODE: 'razorpay',
  RAZORPAY_KEY_ID: 'rzp_live_test',
  RAZORPAY_KEY_SECRET: 'rzp_sec_test',
  BGC_SITE_URL: 'https://boardgamecompany.in',
  ENVIRONMENT: 'production',
} as any;

const ctx = { waitUntil: vi.fn() } as any;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('manual payment links admin API', () => {
  it('validates title, amount, category, and optional contact fields', async () => {
    const req1 = new Request('https://api.boardgamecompany.in/api/admin/finance/payment-links', {
      method: 'POST',
      body: JSON.stringify({ title: 'A', amount: 500, category_id: 'cat-1' }),
    });
    const res1 = await handleCreateManualPaymentLink(req1, env, 'admin@bgc.in');
    expect(res1.status).toBe(400);

    const req2 = new Request('https://api.boardgamecompany.in/api/admin/finance/payment-links', {
      method: 'POST',
      body: JSON.stringify({ title: 'Corporate Event', amount: 0.5, category_id: 'cat-1' }),
    });
    const res2 = await handleCreateManualPaymentLink(req2, env, 'admin@bgc.in');
    expect(res2.status).toBe(400);

    const req3 = new Request('https://api.boardgamecompany.in/api/admin/finance/payment-links', {
      method: 'POST',
      body: JSON.stringify({ title: 'Corporate Event', amount: 500, category_id: 'cat-1', customer_phone: '123' }),
    });
    const res3 = await handleCreateManualPaymentLink(req3, env, 'admin@bgc.in');
    expect(res3.status).toBe(400);
  });

  it('creates a standalone Razorpay payment link with decimal amount and optional expiry', async () => {
    const insertedOrders: any[] = [];
    const insertedLinks: any[] = [];

    const mockSupabase = {
      from: (table: string) => {
        if (table === 'finance_categories') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'cat-corp', name: 'Corporate events', transaction_type: 'income', is_active: true },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'manual_payment_links') {
          return {
            insert: (row: any) => {
              insertedLinks.push(row);
              return {
                select: () => ({
                  single: async () => ({ data: { id: 'link-uuid-1' }, error: null }),
                }),
              };
            },
            update: () => ({ eq: async () => ({ error: null }) }),
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: 'link-uuid-1',
                    title: 'Acme Corp Game Night',
                    amount_paise: 125050,
                    status: 'pending',
                    razorpay_payment_link_id: 'plink_abc',
                    razorpay_payment_link_url: 'https://rzp.io/i/abc',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'payment_orders') {
          return {
            insert: async (row: any) => {
              insertedOrders.push(row);
              return { error: null };
            },
          };
        }
        return null;
      },
    };
    (getSupabase as any).mockReturnValue(mockSupabase);
    (createRazorpayPaymentLink as any).mockResolvedValue({
      id: 'plink_abc',
      short_url: 'https://rzp.io/i/abc',
      status: 'created',
      order_id: 'order_abc',
    });

    const req = new Request('https://api.boardgamecompany.in/api/admin/finance/payment-links', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Acme Corp Game Night',
        amount: '1250.50',
        category_id: 'cat-corp',
        customer_name: 'Priya',
        customer_phone: '+91 9876543210',
        customer_email: 'priya@acme.com',
        expires_in_days: null,
        notify_sms: true,
        notify_email: false,
      }),
    });

    const res = await handleCreateManualPaymentLink(req, env, 'sid@bgc.in');
    expect(res.status).toBe(201);
    const json = (await res.json()) as any;
    expect(json.payment_link.razorpay_payment_link_url).toBe('https://rzp.io/i/abc');
    expect(insertedLinks[0].amount_paise).toBe(125050);
    expect(insertedLinks[0].expires_at).toBeNull();
    expect(insertedLinks[0].customer_phone).toBe('9876543210');
    expect(insertedOrders[0]).toMatchObject({
      entity_type: 'manual',
      manual_link_id: 'link-uuid-1',
      amount_paise: 125050,
      expires_at: null,
    });
    expect(createRazorpayPaymentLink).toHaveBeenCalledWith(
      env,
      expect.objectContaining({
        amountPaise: 125050,
        description: 'Acme Corp Game Night',
        expireByUnix: null,
        notifySms: true,
        notifyEmail: false,
        notes: expect.objectContaining({ entity_type: 'manual', entity_id: 'link-uuid-1' }),
      }),
    );
  });

  it('cancels an unpaid payment link on Razorpay and locally', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'link-1', status: 'pending', razorpay_payment_link_id: 'plink_1' },
              error: null,
            }),
          }),
        }),
      }),
    });
    (cancelRazorpayPaymentLink as any).mockResolvedValue(true);

    const res = await handleCancelManualPaymentLink('link-1', env);
    expect(res.status).toBe(200);
    expect(cancelRazorpayPaymentLink).toHaveBeenCalledWith(env, 'plink_1');
    expect(releaseUnpaidHold).toHaveBeenCalledWith(expect.anything(), 'manual', 'link-1', 'admin');
  });

  it('reconciles a paid manual payment link and triggers confirmation', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'po-manual-1',
                    manual_link_id: 'link-1',
                    razorpay_payment_link_id: 'plink_1',
                    status: 'created',
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    });
    (fetchRazorpayPaymentLink as any).mockResolvedValue({
      id: 'plink_1',
      status: 'paid',
      order_id: 'order_1',
    });
    (fetchRazorpayOrderPayments as any).mockResolvedValue([
      { id: 'pay_manual_1', status: 'captured', amount: 50000, method: 'upi' },
    ]);
    (confirmPaymentAndNotify as any).mockResolvedValue({ outcome: 'confirmed' });

    const res = await handleReconcileManualPaymentLink('link-1', env, ctx);
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.found_payment).toBe(true);
    expect(confirmPaymentAndNotify).toHaveBeenCalledWith(
      expect.anything(),
      env,
      ctx,
      'po-manual-1',
      expect.objectContaining({ id: 'pay_manual_1' }),
    );
  });
});
