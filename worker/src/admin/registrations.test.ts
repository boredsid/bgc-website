import { describe, expect, it, vi } from 'vitest';

function mockEnv() {
  return {
    SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x',
    UPI_ID: 'x', APPS_SCRIPT_URL: '', APPS_SCRIPT_SECRET: '', BGC_SITE_URL: '',
    CF_ACCESS_TEAM_DOMAIN: 'x', CF_ACCESS_AUD: 'x', ADMIN_EMAILS: '', ENVIRONMENT: 'production',
  } as any;
}

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from '../supabase';
import { handleListRegistrations, handleUpdateRegistration } from './registrations';

interface Prior {
  id: string;
  user_id: string | null;
  payment_status: 'pending' | 'confirmed' | 'cancelled';
  payment_provider?: 'manual' | 'razorpay';
  razorpay_payment_id?: string | null;
  total_amount: number;
  credits_applied: number;
  payment_account_id?: string | null;
  paid_at?: string | null;
  payment_method?: string | null;
}

interface Capture {
  creditInsert: any;
  updatedRow: any;
  releasedReplayClaims?: boolean;
}

function buildSupabaseMock(prior: Prior, balanceRows: { amount: number }[], capture: Capture) {
  return {
    from: (table: string) => {
      if (table === 'registrations') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: prior, error: null }),
            }),
          }),
          update: (row: any) => {
            capture.updatedRow = row;
            return {
              eq: () => ({
                error: null,
                select: () => ({
                  maybeSingle: async () => ({ data: { ...prior, ...row }, error: null }),
                }),
              }),
            };
          },
        };
      }
      if (table === 'user_credits') {
        return {
          select: () => ({ eq: async () => ({ data: balanceRows, error: null }) }),
          insert: async (row: any) => { capture.creditInsert = row; return { error: null }; },
        };
      }
      if (table === 'replay_pass_claims') {
        return {
          delete: () => ({
            eq: async () => { capture.releasedReplayClaims = true; return { error: null }; },
          }),
        };
      }
      return null;
    },
  };
}

function patchReg(id: string, body: any) {
  return new Request(`http://localhost/api/admin/registrations/${id}`, {
    method: 'PATCH', body: JSON.stringify(body),
  });
}

describe('handleUpdateRegistration credit transitions', () => {
  it('confirmed → cancelled inserts +refund cancellation row', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      { id: 'r1', user_id: 'u1', payment_status: 'confirmed', total_amount: 300, credits_applied: 500 },
      [], cap,
    ));
    const res = await handleUpdateRegistration('r1', patchReg('r1', { payment_status: 'cancelled' }), mockEnv());
    expect(res.status).toBe(200);
    expect(cap.creditInsert).toMatchObject({
      user_id: 'u1', amount: 800, reason: 'cancellation', registration_id: 'r1',
    });
  });

  it('cancelled → confirmed with sufficient balance inserts -refund reversal row', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      { id: 'r2', user_id: 'u1', payment_status: 'cancelled', total_amount: 300, credits_applied: 500 },
      [{ amount: 800 }], cap,
    ));
    const res = await handleUpdateRegistration('r2', patchReg('r2', {
      payment_status: 'confirmed',
      payment_account_id: 'finance-account-1',
      paid_at: '2026-06-01',
      payment_method: 'upi',
    }), mockEnv());
    expect(res.status).toBe(200);
    expect(cap.creditInsert).toMatchObject({
      user_id: 'u1', amount: -800, reason: 'cancellation_reversal', registration_id: 'r2',
    });
  });

  it('cancelled → confirmed with insufficient balance returns 400 and inserts no row', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      { id: 'r3', user_id: 'u1', payment_status: 'cancelled', total_amount: 300, credits_applied: 500 },
      [{ amount: 200 }], cap,
    ));
    const res = await handleUpdateRegistration('r3', patchReg('r3', { payment_status: 'confirmed' }), mockEnv());
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toContain('already spent');
    expect(cap.creditInsert).toBeNull();
    expect(cap.updatedRow).toBeNull();
  });

  it('pending → cancelled inserts no credit row', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      { id: 'r4', user_id: 'u1', payment_status: 'pending', total_amount: 800, credits_applied: 0 },
      [], cap,
    ));
    const res = await handleUpdateRegistration('r4', patchReg('r4', { payment_status: 'cancelled' }), mockEnv());
    expect(res.status).toBe(200);
    expect(cap.creditInsert).toBeNull();
  });

  it('non-status update does not touch credits', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      { id: 'r5', user_id: 'u1', payment_status: 'confirmed', total_amount: 300, credits_applied: 500 },
      [], cap,
    ));
    const res = await handleUpdateRegistration('r5', patchReg('r5', { name: 'Renamed' }), mockEnv());
    expect(res.status).toBe(200);
    expect(cap.creditInsert).toBeNull();
  });

  it('pending → confirmed with a positive amount requires payment details', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      { id: 'r6', user_id: 'u1', payment_status: 'pending', total_amount: 800, credits_applied: 0 },
      [], cap,
    ));

    const res = await handleUpdateRegistration(
      'r6',
      patchReg('r6', { payment_status: 'confirmed' }),
      mockEnv(),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'payment_details_required' });
    expect(cap.updatedRow).toBeNull();
  });

  it('protects confirmed Razorpay payments from downgrade to pending or amount edits', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      {
        id: 'r7',
        user_id: 'u1',
        payment_status: 'confirmed',
        payment_provider: 'razorpay',
        razorpay_payment_id: 'pay_test123',
        total_amount: 500,
        credits_applied: 0,
        payment_account_id: 'rzp-acc',
        paid_at: '2026-12-15T10:00:00Z',
        payment_method: 'upi',
      },
      [],
      cap,
    ));

    const downgrade = await handleUpdateRegistration('r7', patchReg('r7', { payment_status: 'pending' }), mockEnv());
    expect(downgrade.status).toBe(409);

    const amountEdit = await handleUpdateRegistration('r7', patchReg('r7', { total_amount: 400 }), mockEnv());
    expect(amountEdit.status).toBe(409);
  });

  it('blocks decreasing seats on a confirmed booking via PATCH with 409 use_partial_cancel', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      {
        id: 'r8',
        user_id: 'u1',
        seats: 3,
        payment_status: 'confirmed',
        total_amount: 1500,
        credits_applied: 0,
      } as any,
      [],
      cap,
    ));

    const res = await handleUpdateRegistration('r8', patchReg('r8', { seats: 1 }), mockEnv());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'use_partial_cancel' });
    expect(cap.updatedRow).toBeNull();
  });

  it('blocks reversing a cancelled booking that already had a cash refund', async () => {
    const cap: Capture = { creditInsert: null, updatedRow: null };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(
      {
        id: 'r9',
        user_id: 'u1',
        payment_status: 'cancelled',
        refund_status: 'full_refund',
        refunded_amount_paise: 50000,
        total_amount: 500,
        credits_applied: 0,
      } as any,
      [{ amount: 500 }],
      cap,
    ));

    const res = await handleUpdateRegistration('r9', patchReg('r9', { payment_status: 'confirmed' }), mockEnv());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'cannot_reverse_refunded_booking' });
  });
});

describe('handleListRegistrations abandoned checkout filtering', () => {
  function mockList(rows: any[]) {
    const builder: any = {
      select: () => builder,
      order: () => builder,
      eq: () => builder,
      then: (resolve: any) => resolve({ data: rows, error: null }),
    };
    (getSupabase as any).mockReturnValue({ from: () => builder });
  }

  it('hides unpaid self-serve abandoned Razorpay holds while keeping real bookings and admin cancellations', async () => {
    mockList([
      { id: 'confirmed_1', payment_status: 'confirmed', payment_provider: 'razorpay', razorpay_payment_id: 'pay_1', cancellation_reason: null, source: null },
      { id: 'abandoned_exp', payment_status: 'cancelled', payment_provider: 'razorpay', razorpay_payment_id: null, cancellation_reason: 'payment_expired', source: null },
      { id: 'abandoned_fail', payment_status: 'cancelled', payment_provider: 'razorpay', razorpay_payment_id: null, cancellation_reason: 'payment_failed', source: null },
      { id: 'abandoned_user', payment_status: 'cancelled', payment_provider: 'razorpay', razorpay_payment_id: null, cancellation_reason: 'user', source: 'instagram' },
      { id: 'real_cancel_paid', payment_status: 'cancelled', payment_provider: 'razorpay', razorpay_payment_id: 'pay_2', cancellation_reason: 'admin', source: null },
      { id: 'real_cancel_manual', payment_status: 'cancelled', payment_provider: 'manual', razorpay_payment_id: null, cancellation_reason: null, source: null },
      { id: 'admin_link_exp', payment_status: 'cancelled', payment_provider: 'razorpay', razorpay_payment_id: null, cancellation_reason: 'payment_expired', source: 'admin' },
    ]);

    const res = await handleListRegistrations(new URL('http://localhost/api/admin/registrations'), mockEnv());
    expect(res.status).toBe(200);
    const body = await res.json() as { registrations: Array<{ id: string }> };
    expect(body.registrations.map((r) => r.id)).toEqual([
      'confirmed_1',
      'real_cancel_paid',
      'real_cancel_manual',
      'admin_link_exp',
    ]);

    const resAll = await handleListRegistrations(
      new URL('http://localhost/api/admin/registrations?include_abandoned=1'),
      mockEnv(),
    );
    const bodyAll = await resAll.json() as { registrations: Array<{ id: string }> };
    expect(bodyAll.registrations).toHaveLength(7);
  });
});
