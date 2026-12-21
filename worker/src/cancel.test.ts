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
  it('credits only the remaining ticket value when full-cancelling after a prior partial cancellation', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r9', user_id: 'u1', payment_status: 'confirmed',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 1500, credits_applied: 0,
      credited_amount_inr: 1000,
    } as any, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST', body: JSON.stringify({ registration_id: 'r9', refund_mode: 'credit' }),
    });
    const res = await handleCancelRegistration(req, mockEnv());
    expect(res.status).toBe(200);
    expect(capture.creditInsert).toMatchObject({
      user_id: 'u1',
      amount: 500,
      reason: 'cancellation',
      registration_id: 'r9',
    });
  });

  it('blocks guest admins from manual cash refunds on full cancel with 403', async () => {
    const capture = { creditInsert: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock({
      id: 'r10', user_id: 'u1', payment_status: 'confirmed',
      payment_provider: 'manual',
      plus_ones_consumed: 0, discount_applied: null,
      total_amount: 500, credits_applied: 0,
    }, capture));

    const req = new Request('http://localhost/api/admin/cancel-registration', {
      method: 'POST',
      body: JSON.stringify({
        registration_id: 'r10',
        refund_mode: 'manual_refund',
        refund_account_id: 'acc_1',
        refund_method: 'upi',
      }),
    });
    const res = await handleCancelRegistration(req, mockEnv(), undefined, 'guest@example.com', false);
    expect(res.status).toBe(403);
  });
});

describe('handleCancelRegistration tag-along refunds (Guild Path v2)', () => {
  function mockWithMembers(reg: any, rows: Record<string, { id: string; plus_ones_used: number }>, capture: { lookedUp: any[]; updated: any[] }) {
    return {
      from: (table: string) => {
        if (table === 'registrations') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: reg, error: null }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'user_credits') return { insert: async () => ({ error: null }) };
        if (table === 'replay_pass_claims') return { delete: () => ({ eq: async () => ({ error: null }) }) };
        if (table === 'guild_path_members') {
          return {
            select: () => {
              const filters: Record<string, string> = {};
              const chain: any = {
                eq: (col: string, v: string) => { filters[col] = v; return chain; },
                order: () => chain,
                limit: () => chain,
                maybeSingle: async () => {
                  capture.lookedUp.push({ ...filters });
                  const row = filters.id ? rows[filters.id] : rows[`tier:${filters.tier}`];
                  return { data: row ?? null, error: null };
                },
              };
              return chain;
            },
            update: (patch: any) => ({ eq: async (_c: string, id: string) => { capture.updated.push({ id, ...patch }); return { error: null }; } }),
          };
        }
        return null;
      },
    };
  }

  const cancel = () => handleCancelRegistration(
    new Request('http://x/api/cancel', { method: 'POST', body: JSON.stringify({ registration_id: 'R1' }) }),
    mockEnv(),
  );

  it('refunds to exactly the membership recorded on the booking', async () => {
    const capture = { lookedUp: [] as any[], updated: [] as any[] };
    (getSupabase as any).mockReturnValue(mockWithMembers(
      { id: 'R1', user_id: 'U1', payment_status: 'confirmed', plus_ones_consumed: 2, discount_applied: 'pathfinder', guild_member_id: 'M-PF', total_amount: 0, credits_applied: 0 },
      { 'M-PF': { id: 'M-PF', plus_ones_used: 2 } },
      capture,
    ));
    const body: any = await (await cancel()).json();
    expect(capture.lookedUp[0]).toEqual({ id: 'M-PF' });
    expect(capture.updated).toEqual([{ id: 'M-PF', plus_ones_used: 0 }]);
    expect(body.plus_ones_refunded).toBe(2);
  });

  it('falls back to the tier match for bookings made before v2, Pathfinder included', async () => {
    const capture = { lookedUp: [] as any[], updated: [] as any[] };
    (getSupabase as any).mockReturnValue(mockWithMembers(
      { id: 'R1', user_id: 'U1', payment_status: 'pending', plus_ones_consumed: 1, discount_applied: 'guildmaster', guild_member_id: null, total_amount: 0, credits_applied: 0 },
      { 'tier:guildmaster': { id: 'M-GM', plus_ones_used: 3 } },
      capture,
    ));
    const body: any = await (await cancel()).json();
    expect(capture.lookedUp[0]).toMatchObject({ user_id: 'U1', status: 'paid', tier: 'guildmaster' });
    expect(capture.updated).toEqual([{ id: 'M-GM', plus_ones_used: 2 }]);
    expect(body.plus_ones_refunded).toBe(1);
  });

  it('refunds nothing for a discount that never used tag-alongs', async () => {
    const capture = { lookedUp: [] as any[], updated: [] as any[] };
    (getSupabase as any).mockReturnValue(mockWithMembers(
      { id: 'R1', user_id: 'U1', payment_status: 'confirmed', plus_ones_consumed: 1, discount_applied: 'initiate', guild_member_id: null, total_amount: 100, credits_applied: 0 },
      {},
      capture,
    ));
    const body: any = await (await cancel()).json();
    expect(capture.lookedUp).toEqual([]);
    expect(body.plus_ones_refunded).toBe(0);
  });
});
