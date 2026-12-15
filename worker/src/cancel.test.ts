import { describe, expect, it, vi } from 'vitest';

function mockEnv() {
  return {
    SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x',
    UPI_ID: 'x', APPS_SCRIPT_URL: '', APPS_SCRIPT_SECRET: '', BGC_SITE_URL: '',
    CF_ACCESS_TEAM_DOMAIN: 'x', CF_ACCESS_AUD: 'x', ADMIN_EMAILS: '', ENVIRONMENT: 'production',
  } as any;
}

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./admin/payments', () => ({ issueRazorpayRefund: vi.fn() }));

import { getSupabase } from './supabase';
import { issueRazorpayRefund } from './admin/payments';
import { handleCancelRegistration } from './cancel';

interface RegFixture {
  id: string;
  user_id: string | null;
  payment_status: 'pending' | 'confirmed' | 'cancelled';
  payment_provider?: string | null;
  razorpay_payment_id?: string | null;
  plus_ones_consumed: number;
  discount_applied: string | null;
  total_amount: number;
  credits_applied: number;
}

function buildSupabaseMock(
  reg: RegFixture,
  capture: { creditInsert: any; claimsReleasedFor?: string | null },
) {
  return {
    from: (table: string) => {
      if (table === 'registrations') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: reg, error: null }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === 'user_credits') {
        return {
          insert: async (row: any) => { capture.creditInsert = row; return { error: null }; },
        };
      }
      if (table === 'replay_pass_claims') {
        return {
          delete: () => ({
            eq: async (_col: string, id: string) => {
              capture.claimsReleasedFor = id;
              return { error: null };
            },
          }),
        };
      }
      if (table === 'guild_path_members') {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      return null;
    },
  };
}

describe('handleCancelRegistration', () => {
  it('credits user with total_amount + credits_applied when cancelling a confirmed registration', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r1', user_id: 'u1', payment_status: 'confirmed',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 300, credits_applied: 500,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST', body: JSON.stringify({ registration_id: 'r1' }),
    });
    const res = await handleCancelRegistration(req, mockEnv());
    expect(res.status).toBe(200);
    expect(capture.creditInsert).toMatchObject({
      user_id: 'u1', amount: 800, reason: 'cancellation', registration_id: 'r1',
    });
  });

  it('does not credit when cancelling a pending registration', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r2', user_id: 'u1', payment_status: 'pending',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 800, credits_applied: 0,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST', body: JSON.stringify({ registration_id: 'r2' }),
    });
    const res = await handleCancelRegistration(req, mockEnv());
    expect(res.status).toBe(200);
    expect(capture.creditInsert).toBeNull();
  });

  it('is a no-op when already cancelled', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r3', user_id: 'u1', payment_status: 'cancelled',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 800, credits_applied: 0,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST', body: JSON.stringify({ registration_id: 'r3' }),
    });
    const res = await handleCancelRegistration(req, mockEnv());
    const body = await res.json() as { success: boolean; already_cancelled?: boolean };
    expect(body.already_cancelled).toBe(true);
    expect(capture.creditInsert).toBeNull();
  });

  it('releases the REPLAY passes the booking spent, pending or not', async () => {
    for (const status of ['confirmed', 'pending'] as const) {
      const capture = { creditInsert: null as any, claimsReleasedFor: null as string | null };
      (getSupabase as any).mockReturnValue(buildSupabaseMock({
        id: 'r5', user_id: 'u1', payment_status: status,
        plus_ones_consumed: 0, discount_applied: 'replay_pass',
        total_amount: 0, credits_applied: 0,
      }, capture));

      const req = new Request('http://localhost/api/admin/cancel-registration', {
        method: 'POST', body: JSON.stringify({ registration_id: 'r5' }),
      });
      await handleCancelRegistration(req, mockEnv());
      expect(capture.claimsReleasedFor).toBe('r5');
    }
  });

  it('does not credit when user_id is null', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r4', user_id: null, payment_status: 'confirmed',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 300, credits_applied: 0,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST', body: JSON.stringify({ registration_id: 'r4' }),
    });
    const res = await handleCancelRegistration(req, mockEnv());
    expect(res.status).toBe(200);
    expect(capture.creditInsert).toBeNull();
  });

  it('restores credits_applied when cancelling a pending registration', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r6', user_id: 'u1', payment_status: 'pending',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 300, credits_applied: 200,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST', body: JSON.stringify({ registration_id: 'r6' }),
    });
    const res = await handleCancelRegistration(req, mockEnv());
    expect(res.status).toBe(200);
    expect(capture.creditInsert).toMatchObject({
      user_id: 'u1',
      amount: 200,
      reason: 'payment_expired_release',
      registration_id: 'r6',
    });
  });

  it('blocks guest admins from issuing Razorpay refunds with 403', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r7', user_id: 'u1', payment_status: 'confirmed',
      payment_provider: 'razorpay', razorpay_payment_id: 'pay_rzp_1',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 500, credits_applied: 0,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST',
      body: JSON.stringify({ registration_id: 'r7', refund_mode: 'razorpay_refund' }),
    });
    const res = await handleCancelRegistration(req, mockEnv(), { waitUntil: vi.fn() } as any, 'guest@example.com', false);
    expect(res.status).toBe(403);
    expect(issueRazorpayRefund).not.toHaveBeenCalled();
  });

  it('issues Razorpay refund for cash portion and restores credits_applied to BGC wallet', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r8', user_id: 'u1', payment_status: 'confirmed',
      payment_provider: 'razorpay', razorpay_payment_id: 'pay_rzp_2',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 300, credits_applied: 200,
    }, capture));
    (issueRazorpayRefund as any).mockResolvedValue({
      ok: true,
      refund: { razorpay_refund_id: 'rfnd_8', amount_paise: 30000, status: 'processed' },
    });

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST',
      body: JSON.stringify({ registration_id: 'r8', refund_mode: 'razorpay_refund', refund_speed: 'normal' }),
    });
    const res = await handleCancelRegistration(req, mockEnv(), { waitUntil: vi.fn() } as any, 'admin@bgc.in', true);
    expect(res.status).toBe(200);
    expect(issueRazorpayRefund).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ razorpayPaymentId: 'pay_rzp_2', speed: 'normal' }),
    );
    // Cash portion went to Razorpay, so ONLY credits_applied (₹200) is credited back to wallet
    expect(capture.creditInsert).toMatchObject({
      user_id: 'u1',
      amount: 200,
      reason: 'cancellation',
      registration_id: 'r8',
    });
  });
});
