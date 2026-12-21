import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./admin/payments', () => ({ issueRazorpayRefund: vi.fn() }));
vi.mock('./email', () => ({
  sendBookingSeatsCancelledEmail: vi.fn().mockResolvedValue(undefined),
  sendAdminPaymentAlertEmail: vi.fn().mockResolvedValue(undefined),
}));

import { getSupabase } from './supabase';
import { issueRazorpayRefund } from './admin/payments';
import { sendBookingSeatsCancelledEmail, sendAdminPaymentAlertEmail } from './email';
import {
  buildPricingSnapshot,
  computeCashFirstSplit,
  computePartialCancelPreview,
  computeRegistrationRefundSummary,
  handlePartialCancelPreview,
  handlePartialCancelSeats,
} from './partial-cancel';

function mockEnv() {
  return {
    SUPABASE_URL: 'x',
    SUPABASE_SERVICE_KEY: 'x',
    UPI_ID: 'bgc@upi',
    APPS_SCRIPT_URL: '',
    APPS_SCRIPT_SECRET: '',
    BGC_SITE_URL: 'https://boardgamecompany.in',
    CF_ACCESS_TEAM_DOMAIN: 'x',
    CF_ACCESS_AUD: 'x',
    ADMIN_EMAILS: 'admin@bgc.in',
    ENVIRONMENT: 'production',
  } as any;
}

function mockCtx() {
  const promises: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: vi.fn((p: Promise<unknown>) => promises.push(p)) } as any,
    flush: () => Promise.all(promises),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('computeRegistrationRefundSummary', () => {
  it('computes exact partial and full caps for a fresh Razorpay booking with convenience fee', () => {
    const s = computeRegistrationRefundSummary({
      total_amount: 1500,
      credits_applied: 0,
      convenience_fee_paise: 3540,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_1',
      captured_amount_paise: 153540,
    });
    expect(s.original_value_paise).toBe(150000);
    expect(s.remaining_ticket_value_paise).toBe(150000);
    expect(s.max_partial_razorpay_paise).toBe(150000);
    expect(s.max_full_razorpay_paise).toBe(153540);
    expect(s.max_credit_inr).toBe(1500);
    expect(s.max_manual_cash_paise).toBe(0);
  });

  it('caps remaining Razorpay refund after a prior partial Store Credit cancellation (no double refund)', () => {
    // 3 seats x 500 = 1500 via Razorpay; 2 seats previously cancelled to ₹1000 Store Credit.
    const s = computeRegistrationRefundSummary({
      total_amount: 1500,
      credits_applied: 0,
      convenience_fee_paise: 3540,
      credited_amount_inr: 1000,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_1',
      captured_amount_paise: 153540,
    });
    expect(s.remaining_ticket_value_paise).toBe(50000);
    expect(s.max_credit_inr).toBe(500);
    expect(s.max_partial_razorpay_paise).toBe(50000);
    expect(s.max_full_razorpay_paise).toBe(53540);
  });

  it('tracks mixed cash + credits across sequential partial and full cancellations cleanly', () => {
    // Paid ₹1200 Razorpay + ₹300 credits = ₹1500.
    // Step 1: 2 seats cancelled for ₹1000 via Razorpay.
    const afterStep1 = computeRegistrationRefundSummary({
      total_amount: 1200,
      credits_applied: 300,
      convenience_fee_paise: 0,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_mixed',
      captured_amount_paise: 120000,
      razorpay_active_refunds_paise: 100000,
    });
    expect(afterStep1.remaining_ticket_value_paise).toBe(50000);
    expect(afterStep1.max_partial_razorpay_paise).toBe(20000);
    expect(afterStep1.max_full_razorpay_paise).toBe(20000);
    expect(afterStep1.remaining_credits_on_cash_full_cancel_inr).toBe(300);
    expect(afterStep1.max_credit_inr).toBe(500);
  });

  it('prevents refunded convenience fee from reducing remaining credits_applied', () => {
    const s = computeRegistrationRefundSummary({
      total_amount: 1000,
      credits_applied: 500,
      convenience_fee_paise: 2360,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_fee',
      captured_amount_paise: 102360,
      razorpay_active_refunds_paise: 102360,
    });
    expect(s.remaining_ticket_value_paise).toBe(50000);
    expect(s.max_credit_inr).toBe(500);
    expect(s.max_full_razorpay_paise).toBe(0);
  });

  it('subtracts forfeited value so prior cancellation fees are never refunded later', () => {
    // 3 seats = 1500. Cancelled 2 seats (1000) with 200 fee -> refunded 800, forfeited 200.
    const s = computeRegistrationRefundSummary({
      total_amount: 1500,
      credits_applied: 0,
      forfeited_amount_paise: 20000,
      payment_provider: 'manual',
      manual_refunded_paise: 80000,
    });
    expect(s.remaining_ticket_value_paise).toBe(50000);
    expect(s.max_manual_cash_paise).toBe(50000);
    expect(s.max_credit_inr).toBe(500);
  });
});

describe('computeCashFirstSplit', () => {
  it('refunds entirely to cash when cash cap covers target', () => {
    expect(computeCashFirstSplit(100000, 120000, true)).toEqual({
      cash_refund_paise: 100000,
      credit_overflow_inr: 0,
    });
  });

  it('overflows excess to whole-rupee store credit when target exceeds cash paid', () => {
    expect(computeCashFirstSplit(100000, 80000, true)).toEqual({
      cash_refund_paise: 80000,
      credit_overflow_inr: 200,
    });
  });
});

describe('computePartialCancelPreview', () => {
  it('computes exact refund for a plain 3-seat booking cancelling 2 seats', () => {
    const summary = computeRegistrationRefundSummary({
      total_amount: 1500,
      credits_applied: 0,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_1',
      captured_amount_paise: 150000,
    });
    const preview = computePartialCancelPreview({
      registration: {
        id: 'reg_1',
        user_id: 'u_1',
        seats: 3,
        original_seats: 3,
        total_amount: 1500,
        credits_applied: 0,
        pricing_snapshot: buildPricingSnapshot({ seatPrice: 500, existingSeats: 0 }),
      },
      event: { price: 500, custom_questions: [] },
      replayClaims: [],
      refundSummary: summary,
      seatsToCancel: 2,
    });

    expect(preview.pricing_source).toBe('snapshot');
    expect(preview.seats_after).toBe(1);
    expect(preview.suggested_refund_paise).toBe(100000);
    expect(preview.remaining_seats_cost_paise).toBe(50000);
    expect(preview.plus_ones_to_restore).toBe(0);
    expect(preview.promo_uses_to_restore).toBe(0);
  });

  it('unwinds Guild Path tag-alongs and refunds paid guest seat accurately', () => {
    // Pathfinder: 100% self + 1 tag-along + 1 paid seat = ₹500 for 3 seats.
    const guildPlan = {
      event_discount_percent: 100,
      seat_discount_cap_inr: 1000,
      tag_along_kind: 'allowance' as const,
      tag_along_percent: 0,
    };
    const summary = computeRegistrationRefundSummary({
      total_amount: 500,
      credits_applied: 0,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_g',
      captured_amount_paise: 50000,
    });
    const preview = computePartialCancelPreview({
      registration: {
        id: 'reg_g',
        user_id: 'u_g',
        seats: 3,
        original_seats: 3,
        total_amount: 500,
        credits_applied: 0,
        discount_applied: 'pathfinder',
        plus_ones_consumed: 1,
        pricing_snapshot: buildPricingSnapshot({ seatPrice: 500, existingSeats: 0, guildPlan }),
      },
      event: { price: 500 },
      guildPlan,
      replayClaims: [],
      refundSummary: summary,
      seatsToCancel: 2,
    });

    expect(preview.plus_ones_to_restore).toBe(1);
    expect(preview.remaining_seats_cost_paise).toBe(0);
    expect(preview.suggested_refund_paise).toBe(50000);
  });

  it('respects Guild Path ₹1,000 per-seat discount cap on expensive events', () => {
    // ₹1,200 event: self ₹200 + tag-along ₹200 + paid ₹1,200 = ₹1,600. Cancel 2 -> 1 seat (₹200) stays -> refund ₹1,400.
    const guildPlan = {
      event_discount_percent: 100,
      seat_discount_cap_inr: 1000,
      tag_along_kind: 'allowance' as const,
      tag_along_percent: 0,
    };
    const summary = computeRegistrationRefundSummary({
      total_amount: 1600,
      credits_applied: 0,
      payment_provider: 'manual',
    });
    const preview = computePartialCancelPreview({
      registration: {
        id: 'reg_cap',
        user_id: 'u_cap',
        seats: 3,
        total_amount: 1600,
        credits_applied: 0,
        discount_applied: 'guildmaster',
        plus_ones_consumed: 1,
      },
      event: { price: 1200 },
      guildPlan,
      replayClaims: [],
      refundSummary: summary,
      seatsToCancel: 2,
    });

    expect(preview.pricing_source).toBe('reconstructed');
    expect(preview.plus_ones_to_restore).toBe(1);
    expect(preview.remaining_seats_cost_paise).toBe(20000);
    expect(preview.suggested_refund_paise).toBe(140000);
  });

  it('handles original Initiate second_seat discount (20% self + 10% 2nd + full 3rd)', () => {
    // 500/seat -> self 400, 2nd 450, 3rd 500 = 1350. Cancel 2 -> keep 1 (400) -> refund 950.
    const guildPlan = {
      event_discount_percent: 20,
      seat_discount_cap_inr: null,
      tag_along_kind: 'second_seat' as const,
      tag_along_percent: 10,
    };
    const summary = computeRegistrationRefundSummary({
      total_amount: 1350,
      credits_applied: 0,
      payment_provider: 'manual',
    });
    const preview = computePartialCancelPreview({
      registration: {
        id: 'reg_init',
        user_id: 'u_init',
        seats: 3,
        total_amount: 1350,
        credits_applied: 0,
        discount_applied: 'initiate',
      },
      event: { price: 500 },
      guildPlan,
      replayClaims: [],
      refundSummary: summary,
      seatsToCancel: 2,
    });

    expect(preview.pricing_source).toBe('reconstructed');
    expect(preview.remaining_seats_cost_paise).toBe(40000);
    expect(preview.suggested_refund_paise).toBe(95000);
  });

  it('adjusts suggested refund and enforces minimum releases for REPLAY pass claims', () => {
    // Alice (500) + Bob (REPLAY 0) + Charlie (500) = 1000. Cancel 2 -> 1 seat remains.
    const summary = computeRegistrationRefundSummary({
      total_amount: 1000,
      credits_applied: 0,
      payment_provider: 'razorpay',
      razorpay_payment_id: 'pay_rp',
      captured_amount_paise: 100000,
    });
    const reg = {
      id: 'reg_rp',
      user_id: 'u_rp',
      seats: 3,
      total_amount: 1000,
      credits_applied: 0,
      discount_applied: 'replay_pass',
    };
    const claims = [{ id: 'c_bob', phone: '9000000001', is_purchaser: false }];

    // If Bob's pass is released -> remaining seat is Alice (500) -> refund 500.
    const releasingBob = computePartialCancelPreview({
      registration: reg,
      event: { price: 500 },
      replayClaims: claims,
      refundSummary: summary,
      seatsToCancel: 2,
      requestedReleaseClaimIds: ['c_bob'],
    });
    expect(releasingBob.replay_selection_valid).toBe(true);
    expect(releasingBob.remaining_seats_cost_paise).toBe(50000);
    expect(releasingBob.suggested_refund_paise).toBe(50000);

    // If Bob's pass stays -> remaining seat is Bob (0) -> refund 1000.
    const keepingBob = computePartialCancelPreview({
      registration: reg,
      event: { price: 500 },
      replayClaims: claims,
      refundSummary: summary,
      seatsToCancel: 2,
      requestedReleaseClaimIds: [],
    });
    expect(keepingBob.replay_selection_valid).toBe(true);
    expect(keepingBob.remaining_seats_cost_paise).toBe(0);
    expect(keepingBob.suggested_refund_paise).toBe(100000);

    // With 2 claims and only 1 seat remaining, releasing 0 is invalid!
    const twoClaims = [
      { id: 'c_p', phone: '9000000000', is_purchaser: true },
      { id: 'c_b', phone: '9000000001', is_purchaser: false },
    ];
    const invalidSelection = computePartialCancelPreview({
      registration: { ...reg, total_amount: 500 },
      event: { price: 500 },
      replayClaims: twoClaims,
      refundSummary: computeRegistrationRefundSummary({ total_amount: 500, credits_applied: 0 }),
      seatsToCancel: 2,
      requestedReleaseClaimIds: [],
    });
    expect(invalidSelection.min_replay_claims_to_release).toBe(1);
    expect(invalidSelection.replay_selection_valid).toBe(false);
  });

  it('restores excess giveaway promo uses when remaining seats are fewer than promos consumed', () => {
    const summary = computeRegistrationRefundSummary({ total_amount: 500, credits_applied: 0 });
    const preview = computePartialCancelPreview({
      registration: {
        id: 'reg_pr',
        user_id: 'u_pr',
        seats: 3,
        total_amount: 500,
        credits_applied: 0,
        discount_applied: 'promo',
        promo_uses_consumed: 2,
      },
      event: { price: 500 },
      replayClaims: [],
      refundSummary: summary,
      seatsToCancel: 2,
    });
    expect(preview.promo_uses_to_restore).toBe(1);
    expect(preview.remaining_seats_cost_paise).toBe(0);
    expect(preview.suggested_refund_paise).toBe(50000);
  });

  it('falls back to pro-rata transparently when historical event price changed after booking', () => {
    const summary = computeRegistrationRefundSummary({ total_amount: 1200, credits_applied: 0 });
    const preview = computePartialCancelPreview({
      registration: {
        id: 'reg_old',
        user_id: 'u_old',
        seats: 3,
        total_amount: 1200, // was 400/seat when booked
        credits_applied: 0,
      },
      event: { price: 600 }, // event price later edited to 600
      replayClaims: [],
      refundSummary: summary,
      seatsToCancel: 2,
    });
    expect(preview.pricing_source).toBe('pro_rata');
    expect(preview.suggested_refund_paise).toBe(80000);
    expect(preview.remaining_seats_cost_paise).toBe(40000);
  });
});

describe('handlePartialCancelSeats & handlePartialCancelPreview', () => {
  function buildMockSupabase(opts: {
    reg: Record<string, any>;
    event?: Record<string, any>;
    payments?: any[];
    refunds?: any[];
    seatCancellations?: any[];
    replayClaims?: any[];
    rpcResult?: { data: any; error: any };
  }) {
    const rpcCalls: Array<{ fn: string; params: any }> = [];
    const supabase = {
      from: (table: string) => {
        if (table === 'registrations') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.reg, error: null }) }) }),
          };
        }
        if (table === 'events') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.event ?? { id: 'ev_1', name: 'Catan Night', date: '2026-12-26T16:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Clubhouse', venue_area: 'Indiranagar', price: 500, custom_questions: [] }, error: null }) }) }),
          };
        }
        if (table === 'payment_orders') {
          return { select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) };
        }
        if (table === 'razorpay_payments') {
          return { select: () => ({ eq: () => ({ order: async () => ({ data: opts.payments ?? [], error: null }) }) }) };
        }
        if (table === 'razorpay_refunds') {
          return { select: () => ({ eq: () => ({ order: async () => ({ data: opts.refunds ?? [], error: null }) }) }) };
        }
        if (table === 'registration_seat_cancellations') {
          return { select: () => ({ eq: () => ({ order: async () => ({ data: opts.seatCancellations ?? [], error: null }) }) }) };
        }
        if (table === 'replay_pass_claims') {
          return { select: () => ({ eq: async () => ({ data: opts.replayClaims ?? [], error: null }) }) };
        }
        return null;
      },
      rpc: vi.fn(async (fn: string, params: any) => {
        rpcCalls.push({ fn, params });
        return opts.rpcResult ?? {
          data: {
            ok: true,
            registration: { ...opts.reg, seats: opts.reg.seats - params.p_seats_to_cancel },
            seat_cancellation: { id: 'sc_1', seats_cancelled: params.p_seats_to_cancel },
          },
          error: null,
        };
      }),
    };
    return { supabase, rpcCalls };
  }

  it('executes store-credit partial cancel via RPC and sends booking_seats_cancelled email', async () => {
    const { supabase, rpcCalls } = buildMockSupabase({
      reg: {
        id: 'reg_1', event_id: 'ev_1', user_id: 'u_1', name: 'Priya', email: 'priya@example.com',
        seats: 3, total_amount: 1500, credits_applied: 0, payment_status: 'confirmed',
        payment_provider: 'manual',
      },
    });
    (getSupabase as any).mockReturnValue(supabase);
    const { ctx, flush } = mockCtx();

    const req = new Request('http://localhost/api/admin/registrations/reg_1/cancel-seats', {
      method: 'POST',
      body: JSON.stringify({
        expected_seats: 3,
        seats_to_cancel: 2,
        refund_mode: 'credit',
        reason: 'Two friends travelling',
      }),
    });

    const res = await handlePartialCancelSeats('reg_1', req, mockEnv(), ctx, 'admin@bgc.in');
    await flush();

    expect(res.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe('apply_partial_seat_cancellation');
    expect(rpcCalls[0].params).toMatchObject({
      p_registration_id: 'reg_1',
      p_expected_seats: 3,
      p_seats_to_cancel: 2,
      p_refund_mode: 'credit',
      p_credit_amount_inr: 1000,
      p_cash_refund_paise: 0,
      p_forfeited_paise: 0,
      p_reason: 'Two friends travelling',
    });
    expect(sendBookingSeatsCancelledEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'priya@example.com',
        seats_cancelled: 2,
        seats_remaining: 1,
        refund_mode: 'credit',
        credit_amount_inr: 1000,
      }),
      expect.anything(),
    );
  });

  it('executes mixed Razorpay + credit overflow partial cancel with skipEmail: true (single unified email)', async () => {
    const { supabase, rpcCalls } = buildMockSupabase({
      reg: {
        id: 'reg_mix', event_id: 'ev_1', user_id: 'u_1', name: 'Asha', email: 'asha@example.com',
        seats: 3, total_amount: 800, credits_applied: 700, payment_status: 'confirmed',
        payment_provider: 'razorpay', razorpay_payment_id: 'pay_mix',
      },
      payments: [{ razorpay_payment_id: 'pay_mix', amount_paise: 80000, convenience_fee_paise: 0, status: 'captured' }],
    });
    (getSupabase as any).mockReturnValue(supabase);
    (issueRazorpayRefund as any).mockResolvedValue({
      ok: true,
      refund: { razorpay_refund_id: 'rfnd_mix', amount_paise: 80000, speed_processed: 'normal', status: 'processed' },
    });
    const { ctx, flush } = mockCtx();

    const req = new Request('http://localhost/api/admin/registrations/reg_mix/cancel-seats', {
      method: 'POST',
      body: JSON.stringify({
        expected_seats: 3,
        seats_to_cancel: 2,
        refund_mode: 'razorpay_refund',
        refund_speed: 'normal',
      }),
    });

    const res = await handlePartialCancelSeats('reg_mix', req, mockEnv(), ctx, 'admin@bgc.in');
    await flush();

    expect(res.status).toBe(200);
    expect(issueRazorpayRefund).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        razorpayPaymentId: 'pay_mix',
        amountPaise: 80000,
        skipEmail: true,
      }),
    );
    expect(rpcCalls[0].params).toMatchObject({
      p_refund_mode: 'razorpay_refund',
      p_cash_refund_paise: 80000,
      p_credit_amount_inr: 200,
      p_razorpay_refund_id: 'rfnd_mix',
    });
    expect(sendBookingSeatsCancelledEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        cash_refund_paise: 80000,
        credit_amount_inr: 200,
        razorpay_refund_id: 'rfnd_mix',
      }),
      expect.anything(),
    );
  });

  it('aborts cleanly with zero DB mutations if Razorpay refund API fails', async () => {
    const { supabase, rpcCalls } = buildMockSupabase({
      reg: {
        id: 'reg_fail', event_id: 'ev_1', user_id: 'u_1', name: 'Dev', email: 'dev@example.com',
        seats: 3, total_amount: 1500, credits_applied: 0, payment_status: 'confirmed',
        payment_provider: 'razorpay', razorpay_payment_id: 'pay_fail',
      },
      payments: [{ razorpay_payment_id: 'pay_fail', amount_paise: 150000, convenience_fee_paise: 0, status: 'captured' }],
    });
    (getSupabase as any).mockReturnValue(supabase);
    (issueRazorpayRefund as any).mockResolvedValue({ ok: false, status: 502, error: 'Razorpay balance low' });
    const { ctx } = mockCtx();

    const req = new Request('http://localhost/api/admin/registrations/reg_fail/cancel-seats', {
      method: 'POST',
      body: JSON.stringify({ expected_seats: 3, seats_to_cancel: 2, refund_mode: 'razorpay_refund' }),
    });

    const res = await handlePartialCancelSeats('reg_fail', req, mockEnv(), ctx, 'admin@bgc.in');
    expect(res.status).toBe(502);
    expect(rpcCalls).toHaveLength(0);
    expect(sendBookingSeatsCancelledEmail).not.toHaveBeenCalled();
  });

  it('alerts admins if DB RPC fails after Razorpay already accepted the refund', async () => {
    const { supabase } = buildMockSupabase({
      reg: {
        id: 'reg_alert', event_id: 'ev_1', user_id: 'u_1', name: 'Dev', email: 'dev@example.com',
        seats: 3, total_amount: 1500, credits_applied: 0, payment_status: 'confirmed',
        payment_provider: 'razorpay', razorpay_payment_id: 'pay_alert',
      },
      payments: [{ razorpay_payment_id: 'pay_alert', amount_paise: 150000, convenience_fee_paise: 0, status: 'captured' }],
      rpcResult: { data: { ok: false, status: 409, error: 'seats_changed' }, error: null },
    });
    (getSupabase as any).mockReturnValue(supabase);
    (issueRazorpayRefund as any).mockResolvedValue({
      ok: true,
      refund: { razorpay_refund_id: 'rfnd_alert', amount_paise: 100000, status: 'processed' },
    });
    const { ctx, flush } = mockCtx();

    const req = new Request('http://localhost/api/admin/registrations/reg_alert/cancel-seats', {
      method: 'POST',
      body: JSON.stringify({ expected_seats: 3, seats_to_cancel: 2, refund_mode: 'razorpay_refund' }),
    });

    const res = await handlePartialCancelSeats('reg_alert', req, mockEnv(), ctx, 'admin@bgc.in');
    await flush();
    expect(res.status).toBe(409);
    expect(sendAdminPaymentAlertEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining('rfnd_alert'),
      }),
      expect.anything(),
    );
  });

  it('rejects expected_seats mismatch with 409, pending bookings with 409, and records forfeited fee when refunding less than suggested', async () => {
    const { supabase, rpcCalls } = buildMockSupabase({
      reg: {
        id: 'reg_fee', event_id: 'ev_1', user_id: 'u_1', name: 'Riya', email: null,
        seats: 3, total_amount: 1500, credits_applied: 0, payment_status: 'confirmed',
        payment_provider: 'manual',
      },
    });
    (getSupabase as any).mockReturnValue(supabase);
    const { ctx } = mockCtx();

    const stale = await handlePartialCancelSeats(
      'reg_fee',
      new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ expected_seats: 4, seats_to_cancel: 1, refund_mode: 'credit' }) }),
      mockEnv(),
      ctx,
    );
    expect(stale.status).toBe(409);

    // Refund ₹800 on ₹1000 cancelled seats (₹200 cancellation fee forfeited)
    const manualRes = await handlePartialCancelSeats(
      'reg_fee',
      new Request('http://localhost/x', {
        method: 'POST',
        body: JSON.stringify({
          expected_seats: 3,
          seats_to_cancel: 2,
          refund_mode: 'manual_refund',
          refund_amount_inr: 800,
          refund_account_id: 'acc_1',
          refund_method: 'upi',
          refunded_on: '2026-12-21',
        }),
      }),
      mockEnv(),
      ctx,
    );
    expect(manualRes.status).toBe(200);
    expect(rpcCalls[0].params).toMatchObject({
      p_refund_mode: 'manual_refund',
      p_cash_refund_paise: 80000,
      p_forfeited_paise: 20000,
      p_refund_account_id: 'acc_1',
      p_refund_method: 'upi',
      p_refunded_on: '2026-12-21',
    });

    // Pending booking rejected on preview too
    const pendingMock = buildMockSupabase({
      reg: {
        id: 'reg_p', event_id: 'ev_1', user_id: 'u_1', name: 'Pending', seats: 3,
        total_amount: 1500, credits_applied: 0, payment_status: 'pending',
      },
    });
    (getSupabase as any).mockReturnValue(pendingMock.supabase);
    const prevRes = await handlePartialCancelPreview(
      'reg_p',
      new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ seats_to_cancel: 1 }) }),
      mockEnv(),
    );
    expect(prevRes.status).toBe(409);
  });
});
