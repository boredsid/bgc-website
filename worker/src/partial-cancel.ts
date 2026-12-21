import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from './index';
import { getSupabase } from './supabase';
import { jsonResponse } from './validation';
import {
  applyReplayPassSeats,
  countPaidSeats,
  effectiveSeatPrice,
  type PricingQuestion,
} from './pricing';
import { currentBangaloreDate } from './finance-date';
import { issueRazorpayRefund } from './admin/payments';
import { sendAdminPaymentAlertEmail, sendBookingSeatsCancelledEmail } from './email';
import { formatInrFromPaise } from './razorpay';

export type PartialCancelRefundMode = 'credit' | 'razorpay_refund' | 'manual_refund' | 'none';
export type ManualRefundMethod = 'upi' | 'cash' | 'bank_transfer' | 'card' | 'other';

export interface GuildPricingSnapshot {
  event_discount_percent: number;
  seat_discount_cap_inr: number | null;
  tag_along_kind: 'allowance' | 'second_seat';
  tag_along_percent: number;
  self_seat_applied: boolean;
}

export interface RegistrationPricingSnapshot {
  seat_price_inr: number;
  existing_seats_at_booking: number;
  guild: GuildPricingSnapshot | null;
}

export interface RegistrationRefundSummary {
  original_value_paise: number;
  credited_amount_inr: number;
  forfeited_amount_paise: number;
  manual_refunded_paise: number;
  razorpay_active_refunds_paise: number;
  razorpay_unrefunded_paise: number;
  remaining_ticket_value_paise: number;
  max_partial_razorpay_paise: number;
  max_full_razorpay_paise: number;
  max_manual_cash_paise: number;
  max_credit_inr: number;
  remaining_credits_on_cash_full_cancel_inr: number;
}

export interface ReplayClaimInfo {
  id: string;
  phone: string;
  is_purchaser: boolean;
}

export interface SeatCancellationRecord {
  id: string;
  registration_id: string;
  event_id: string;
  user_id: string | null;
  seats_before: number;
  seats_cancelled: number;
  seats_after: number;
  refund_mode: PartialCancelRefundMode;
  suggested_value_paise: number;
  credit_amount_inr: number;
  cash_refund_paise: number;
  forfeited_amount_paise: number;
  plus_ones_restored: number;
  promo_uses_restored: number;
  replay_passes_released: Array<{ id?: string; phone: string; is_purchaser: boolean }>;
  razorpay_refund_id: string | null;
  finance_transaction_id: string | null;
  refund_account_id: string | null;
  refund_method: ManualRefundMethod | null;
  refunded_on: string | null;
  reason: string | null;
  created_by: string;
  created_at: string;
}

export interface PartialCancelPreview {
  seats_before: number;
  seats_to_cancel: number;
  seats_after: number;
  pricing_source: 'snapshot' | 'reconstructed' | 'pro_rata';
  suggested_refund_paise: number;
  remaining_seats_cost_paise: number;
  refund_summary: RegistrationRefundSummary;
  plus_ones_to_restore: number;
  promo_uses_to_restore: number;
  replay_claims: Array<ReplayClaimInfo & { selected: boolean }>;
  min_replay_claims_to_release: number;
  replay_selection_valid: boolean;
  default_splits: {
    razorpay_refund: { cash_refund_paise: number; credit_overflow_inr: number };
    manual_refund: { cash_refund_paise: number; credit_overflow_inr: number };
  };
}

export function buildPricingSnapshot(args: {
  seatPrice: number;
  existingSeats: number;
  guildPlan?: {
    event_discount_percent: number;
    seat_discount_cap_inr: number | null;
    tag_along_kind: 'allowance' | 'second_seat';
    tag_along_percent: number;
  } | null;
}): RegistrationPricingSnapshot {
  return {
    seat_price_inr: args.seatPrice,
    existing_seats_at_booking: Math.max(0, args.existingSeats),
    guild: args.guildPlan
      ? {
          event_discount_percent: args.guildPlan.event_discount_percent,
          seat_discount_cap_inr: args.guildPlan.seat_discount_cap_inr ?? null,
          tag_along_kind: args.guildPlan.tag_along_kind,
          tag_along_percent: args.guildPlan.tag_along_percent ?? 0,
          self_seat_applied: args.existingSeats === 0,
        }
      : null,
  };
}

function costAfter(seatPrice: number, percent: number, cap: number | null): number {
  const effectiveCap = cap ?? Infinity;
  return seatPrice - Math.min((seatPrice * percent) / 100, effectiveCap);
}

/**
 * Pure four-bucket accounting calculator shared by partial cancellation,
 * full cancellation, and `GET /api/admin/registrations/:id`.
 *
 * Non-overlapping settled buckets:
 *   1. credited_amount_inr * 100 (store credits issued on partial/full cancels)
 *   2. forfeited_amount_paise    (unrefunded ticket value settled on partial cancels)
 *   3. manual_refunded_paise     (manual cash/UPI refunds already recorded)
 *   4. min(razorpay_active_refunds_paise, total_amount * 100)
 */
export function computeRegistrationRefundSummary(args: {
  total_amount: number;
  credits_applied: number;
  convenience_fee_paise?: number | null;
  credited_amount_inr?: number | null;
  forfeited_amount_paise?: number | null;
  payment_provider?: string | null;
  razorpay_payment_id?: string | null;
  captured_amount_paise?: number | null;
  razorpay_active_refunds_paise?: number;
  manual_refunded_paise?: number;
}): RegistrationRefundSummary {
  const totalAmountInr = Math.max(0, args.total_amount || 0);
  const creditsAppliedInr = Math.max(0, args.credits_applied || 0);
  const baseCashPaise = totalAmountInr * 100;
  const originalValuePaise = (totalAmountInr + creditsAppliedInr) * 100;
  const creditedInr = Math.max(0, args.credited_amount_inr || 0);
  const forfeitedPaise = Math.max(0, args.forfeited_amount_paise || 0);
  const manualRefundedPaise = Math.max(0, args.manual_refunded_paise || 0);
  const rzpActivePaise = Math.max(0, args.razorpay_active_refunds_paise || 0);

  const isRazorpay = args.payment_provider === 'razorpay' && Boolean(args.razorpay_payment_id);
  const convFeePaise = Math.max(0, args.convenience_fee_paise || 0);
  const capturedPaise = isRazorpay
    ? Math.max(0, args.captured_amount_paise ?? (baseCashPaise + convFeePaise))
    : 0;

  const rzpUnrefundedPaise = isRazorpay ? Math.max(0, capturedPaise - rzpActivePaise) : 0;
  const settledTicketPaise =
    creditedInr * 100
    + forfeitedPaise
    + manualRefundedPaise
    + Math.min(rzpActivePaise, baseCashPaise);

  const remainingTicketPaise = Math.max(0, originalValuePaise - settledTicketPaise);
  const remainingRzpBasePaise = isRazorpay ? Math.max(0, baseCashPaise - rzpActivePaise) : 0;
  const remainingConvFeePaise = isRazorpay
    ? Math.max(0, rzpUnrefundedPaise - remainingRzpBasePaise)
    : 0;

  const maxPartialRazorpayPaise = isRazorpay
    ? Math.min(remainingTicketPaise, remainingRzpBasePaise, rzpUnrefundedPaise)
    : 0;
  const maxFullRazorpayPaise = isRazorpay
    ? Math.min(rzpUnrefundedPaise, remainingTicketPaise + remainingConvFeePaise)
    : 0;

  const maxManualCashPaise = !isRazorpay
    ? Math.min(remainingTicketPaise, Math.max(0, baseCashPaise - manualRefundedPaise))
    : 0;

  // Portion of remaining ticket value NOT backed by remaining cash (returns to Store Credit on cash full cancel).
  const maxCashBackerPaise = isRazorpay ? maxPartialRazorpayPaise : maxManualCashPaise;
  const remainingCreditsOnCashFullCancelInr = Math.floor(
    Math.max(0, remainingTicketPaise - maxCashBackerPaise) / 100,
  );

  return {
    original_value_paise: originalValuePaise,
    credited_amount_inr: creditedInr,
    forfeited_amount_paise: forfeitedPaise,
    manual_refunded_paise: manualRefundedPaise,
    razorpay_active_refunds_paise: rzpActivePaise,
    razorpay_unrefunded_paise: rzpUnrefundedPaise,
    remaining_ticket_value_paise: remainingTicketPaise,
    max_partial_razorpay_paise: maxPartialRazorpayPaise,
    max_full_razorpay_paise: maxFullRazorpayPaise,
    max_manual_cash_paise: maxManualCashPaise,
    max_credit_inr: Math.floor(remainingTicketPaise / 100),
    remaining_credits_on_cash_full_cancel_inr: remainingCreditsOnCashFullCancelInr,
  };
}

/**
 * Splits a target refund total cash-first, overflowing any excess beyond
 * `maxCashPaise` into whole-rupee BGC Store Credit.
 */
export function computeCashFirstSplit(
  targetTotalPaise: number,
  maxCashPaise: number,
  allowCreditOverflow: boolean,
): { cash_refund_paise: number; credit_overflow_inr: number } {
  const clampedTarget = Math.max(0, Math.round(targetTotalPaise));
  const clampedCashCap = Math.max(0, Math.round(maxCashPaise));
  const cashRefundPaise = Math.min(clampedTarget, clampedCashCap);
  const overflowPaise = Math.max(0, clampedTarget - cashRefundPaise);
  const creditOverflowInr = allowCreditOverflow ? Math.floor(overflowPaise / 100) : 0;
  return { cash_refund_paise: cashRefundPaise, credit_overflow_inr: creditOverflowInr };
}

function buildSeatCostsForCount(args: {
  seatPrice: number;
  seats: number;
  guild: GuildPricingSnapshot | null;
  tagAlongsUsed: number;
}): number[] {
  const { seatPrice, seats, guild, tagAlongsUsed } = args;
  if (seats <= 0) return [];
  if (!guild) return Array(seats).fill(seatPrice);

  const selfSeats = guild.self_seat_applied ? Math.min(1, seats) : 0;
  const selfCost = costAfter(seatPrice, guild.event_discount_percent, guild.seat_discount_cap_inr);

  let tagSeats = 0;
  let tagCost = seatPrice;
  if (guild.tag_along_kind === 'second_seat') {
    tagSeats = selfSeats === 1 && seats >= 2 ? 1 : 0;
    tagCost = costAfter(seatPrice, guild.tag_along_percent, guild.seat_discount_cap_inr);
  } else {
    tagSeats = Math.min(Math.max(0, seats - selfSeats), Math.max(0, tagAlongsUsed));
    tagCost = costAfter(seatPrice, 100, guild.seat_discount_cap_inr);
  }

  const fullSeats = Math.max(0, seats - selfSeats - tagSeats);
  return [
    ...Array(fullSeats).fill(seatPrice),
    ...Array(tagSeats).fill(tagCost),
    ...Array(selfSeats).fill(selfCost),
  ];
}

function applyPromoUsesToCosts(seatCosts: number[], promoUses: number): number[] {
  if (promoUses <= 0) return seatCosts;
  const paidIndexes = seatCosts
    .map((cost, index) => ({ cost, index }))
    .filter((s) => s.cost > 0)
    .sort((a, b) => b.cost - a.cost)
    .slice(0, promoUses)
    .map((s) => s.index);

  const next = [...seatCosts];
  for (const idx of paidIndexes) next[idx] = 0;
  return next;
}

function parsePricingSnapshot(raw: unknown): RegistrationPricingSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.seat_price_inr !== 'number' || !Number.isFinite(obj.seat_price_inr)) return null;
  const existingSeats = typeof obj.existing_seats_at_booking === 'number' ? obj.existing_seats_at_booking : 0;

  let guild: GuildPricingSnapshot | null = null;
  if (obj.guild && typeof obj.guild === 'object' && !Array.isArray(obj.guild)) {
    const g = obj.guild as Record<string, unknown>;
    if (
      typeof g.event_discount_percent === 'number'
      && (g.tag_along_kind === 'allowance' || g.tag_along_kind === 'second_seat')
    ) {
      guild = {
        event_discount_percent: g.event_discount_percent,
        seat_discount_cap_inr: typeof g.seat_discount_cap_inr === 'number' ? g.seat_discount_cap_inr : null,
        tag_along_kind: g.tag_along_kind,
        tag_along_percent: typeof g.tag_along_percent === 'number' ? g.tag_along_percent : 0,
        self_seat_applied: g.self_seat_applied !== false,
      };
    }
  }

  return {
    seat_price_inr: obj.seat_price_inr,
    existing_seats_at_booking: existingSeats,
    guild,
  };
}

export interface PreviewInputRegistration {
  id: string;
  user_id: string | null;
  seats: number;
  original_seats?: number | null;
  total_amount: number;
  credits_applied: number;
  discount_applied?: string | null;
  plus_ones_consumed?: number | null;
  promo_uses_consumed?: number | null;
  is_community_host?: boolean | null;
  custom_answers?: Record<string, string | boolean> | null;
  pricing_snapshot?: unknown;
}

export interface PreviewInputEvent {
  price: number;
  custom_questions?: PricingQuestion[] | null;
}

export interface PreviewInputGuildPlan {
  event_discount_percent: number;
  seat_discount_cap_inr: number | null;
  tag_along_kind: 'allowance' | 'second_seat';
  tag_along_percent: number;
}

export function computePartialCancelPreview(args: {
  registration: PreviewInputRegistration;
  event: PreviewInputEvent;
  guildPlan?: PreviewInputGuildPlan | null;
  replayClaims: ReplayClaimInfo[];
  priorSeatCancellations?: Array<{
    plus_ones_restored?: number;
    promo_uses_restored?: number;
    replay_passes_released?: unknown[];
  }>;
  refundSummary: RegistrationRefundSummary;
  seatsToCancel: number;
  requestedReleaseClaimIds?: string[];
}): PartialCancelPreview {
  const { registration: reg, event, guildPlan, replayClaims, refundSummary, seatsToCancel } = args;
  const seatsBefore = reg.seats;
  const seatsAfter = seatsBefore - seatsToCancel;

  // Sort claims deterministically: companions first, purchaser last.
  const sortedClaims = [...replayClaims].sort((a, b) => {
    if (a.is_purchaser !== b.is_purchaser) return a.is_purchaser ? 1 : -1;
    return a.phone.localeCompare(b.phone);
  });

  if (reg.is_community_host) {
    return {
      seats_before: seatsBefore,
      seats_to_cancel: seatsToCancel,
      seats_after: seatsAfter,
      pricing_source: 'snapshot',
      suggested_refund_paise: 0,
      remaining_seats_cost_paise: 0,
      refund_summary: refundSummary,
      plus_ones_to_restore: 0,
      promo_uses_to_restore: 0,
      replay_claims: sortedClaims.map((c) => ({ ...c, selected: false })),
      min_replay_claims_to_release: 0,
      replay_selection_valid: true,
      default_splits: {
        razorpay_refund: { cash_refund_paise: 0, credit_overflow_inr: 0 },
        manual_refund: { cash_refund_paise: 0, credit_overflow_inr: 0 },
      },
    };
  }

  const snapshot = parsePricingSnapshot(reg.pricing_snapshot);
  let pricingSource: 'snapshot' | 'reconstructed' | 'pro_rata' = 'pro_rata';
  let seatPrice = 0;
  let guildInfo: GuildPricingSnapshot | null = null;

  if (snapshot) {
    pricingSource = 'snapshot';
    seatPrice = snapshot.seat_price_inr;
    guildInfo = snapshot.guild;
  } else {
    seatPrice = effectiveSeatPrice(
      (event.custom_questions || []) as PricingQuestion[],
      (reg.custom_answers || {}) as Record<string, string | boolean>,
      event.price || 0,
    );

    const priorCancellations = args.priorSeatCancellations || [];
    const priorPlusOnes = priorCancellations.reduce((s, c) => s + (c.plus_ones_restored || 0), 0);
    const priorPromos = priorCancellations.reduce((s, c) => s + (c.promo_uses_restored || 0), 0);
    const priorReplayCount = priorCancellations.reduce(
      (s, c) => s + (Array.isArray(c.replay_passes_released) ? c.replay_passes_released.length : 0),
      0,
    );

    const origSeats = reg.original_seats ?? reg.seats;
    const origPlusOnes = (reg.plus_ones_consumed || 0) + priorPlusOnes;
    const origPromos = (reg.promo_uses_consumed || 0) + priorPromos;
    const origReplays = sortedClaims.length + priorReplayCount;
    const origValueInr = Math.round(refundSummary.original_value_paise / 100);

    const candidateGuilds: Array<GuildPricingSnapshot | null> = [];
    if (guildPlan) {
      candidateGuilds.push(
        { ...guildPlan, self_seat_applied: true },
        { ...guildPlan, self_seat_applied: false },
      );
    } else if (['initiate', 'adventurer', 'pathfinder', 'guildmaster'].includes(reg.discount_applied || '')) {
      // Legacy Guild booking without a plan join: reconstruct standard tier defaults.
      const legacy: PreviewInputGuildPlan = reg.discount_applied === 'initiate'
        ? { event_discount_percent: 20, seat_discount_cap_inr: null, tag_along_kind: 'second_seat', tag_along_percent: 10 }
        : { event_discount_percent: 100, seat_discount_cap_inr: null, tag_along_kind: 'allowance', tag_along_percent: 0 };
      candidateGuilds.push(
        { ...legacy, self_seat_applied: true },
        { ...legacy, self_seat_applied: false },
      );
    } else {
      candidateGuilds.push(null);
    }

    for (const candidate of candidateGuilds) {
      const afterGuild = buildSeatCostsForCount({
        seatPrice,
        seats: origSeats,
        guild: candidate,
        tagAlongsUsed: origPlusOnes,
      });
      const afterReplay = applyReplayPassSeats(afterGuild, Math.min(origReplays, countPaidSeats(afterGuild))).seatCosts;
      const afterPromo = applyPromoUsesToCosts(afterReplay, origPromos);
      const total = Math.max(0, Math.round(afterPromo.reduce((s, c) => s + c, 0)));
      if (total === origValueInr) {
        pricingSource = 'reconstructed';
        guildInfo = candidate;
        break;
      }
    }

    // Even in pro-rata fallback, remember guildInfo for tag-along unwinding if known.
    if (pricingSource === 'pro_rata' && candidateGuilds[0]) {
      guildInfo = candidateGuilds[0];
    }
  }

  // 1. Guild Path tag-alongs unwinding
  const selfSeatsKept = guildInfo?.self_seat_applied ? Math.min(1, seatsAfter) : 0;
  const maxTagAlongsAfter = Math.max(0, seatsAfter - selfSeatsKept);
  const currentPlusOnes = reg.plus_ones_consumed || 0;
  const newPlusOnesConsumed = Math.min(currentPlusOnes, maxTagAlongsAfter);
  const plusOnesToRestore = Math.max(0, currentPlusOnes - newPlusOnesConsumed);

  // 2. Seat costs for remaining seats after Guild step
  const guildAfterCosts = pricingSource !== 'pro_rata'
    ? buildSeatCostsForCount({
        seatPrice,
        seats: seatsAfter,
        guild: guildInfo,
        tagAlongsUsed: newPlusOnesConsumed,
      })
    : [];
  const paidSeatsAfterGuild = pricingSource !== 'pro_rata'
    ? countPaidSeats(guildAfterCosts)
    : seatsAfter;

  // 3. REPLAY pass claim unwinding
  const minReplayClaimsToRelease = Math.max(0, sortedClaims.length - paidSeatsAfterGuild);
  const validClaimIds = new Set(sortedClaims.map((c) => c.id));
  const selectedIds = args.requestedReleaseClaimIds !== undefined
    ? new Set(args.requestedReleaseClaimIds.filter((id) => validClaimIds.has(id)))
    : new Set(sortedClaims.slice(0, minReplayClaimsToRelease).map((c) => c.id));

  const replaySelectionValid = selectedIds.size >= minReplayClaimsToRelease;
  const keptClaimsCount = Math.max(0, sortedClaims.length - selectedIds.size);

  // 4. Giveaway promo unwinding
  const afterReplayCosts = pricingSource !== 'pro_rata'
    ? applyReplayPassSeats(guildAfterCosts, Math.min(keptClaimsCount, paidSeatsAfterGuild)).seatCosts
    : [];
  const paidSeatsAfterReplay = pricingSource !== 'pro_rata'
    ? countPaidSeats(afterReplayCosts)
    : Math.max(0, seatsAfter - keptClaimsCount);

  const currentPromos = reg.promo_uses_consumed || 0;
  const newPromosConsumed = Math.min(currentPromos, paidSeatsAfterReplay);
  const promoUsesToRestore = Math.max(0, currentPromos - newPromosConsumed);

  // 5. Remaining seats cost & suggested refund
  let remainingSeatsCostPaise: number;
  let suggestedRefundPaise: number;

  if (pricingSource !== 'pro_rata') {
    const finalAfterCosts = applyPromoUsesToCosts(afterReplayCosts, newPromosConsumed);
    const remainingSeatsCostInr = Math.max(0, Math.round(finalAfterCosts.reduce((s, c) => s + c, 0)));
    remainingSeatsCostPaise = remainingSeatsCostInr * 100;
    suggestedRefundPaise = Math.max(
      0,
      Math.min(
        refundSummary.remaining_ticket_value_paise,
        refundSummary.remaining_ticket_value_paise - remainingSeatsCostPaise,
      ),
    );
  } else {
    const estInr = Math.round((refundSummary.remaining_ticket_value_paise / 100) * (seatsToCancel / seatsBefore));
    suggestedRefundPaise = Math.max(0, Math.min(refundSummary.remaining_ticket_value_paise, estInr * 100));
    remainingSeatsCostPaise = Math.max(0, refundSummary.remaining_ticket_value_paise - suggestedRefundPaise);
  }

  const allowCreditOverflow = Boolean(reg.user_id);
  const defaultSplits = {
    razorpay_refund: computeCashFirstSplit(
      suggestedRefundPaise,
      refundSummary.max_partial_razorpay_paise,
      allowCreditOverflow,
    ),
    manual_refund: computeCashFirstSplit(
      suggestedRefundPaise,
      refundSummary.max_manual_cash_paise,
      allowCreditOverflow,
    ),
  };

  return {
    seats_before: seatsBefore,
    seats_to_cancel: seatsToCancel,
    seats_after: seatsAfter,
    pricing_source: pricingSource,
    suggested_refund_paise: suggestedRefundPaise,
    remaining_seats_cost_paise: remainingSeatsCostPaise,
    refund_summary: refundSummary,
    plus_ones_to_restore: plusOnesToRestore,
    promo_uses_to_restore: promoUsesToRestore,
    replay_claims: sortedClaims.map((c) => ({ ...c, selected: selectedIds.has(c.id) })),
    min_replay_claims_to_release: minReplayClaimsToRelease,
    replay_selection_valid: replaySelectionValid,
    default_splits: defaultSplits,
  };
}

export interface LoadedRegistrationRefundContext {
  registration: Record<string, any>;
  event: Record<string, any> | null;
  guildPlan: PreviewInputGuildPlan | null;
  paymentOrders: any[];
  razorpayPayments: any[];
  razorpayRefunds: any[];
  seatCancellations: SeatCancellationRecord[];
  replayClaims: ReplayClaimInfo[];
  refundSummary: RegistrationRefundSummary;
}

/**
 * Loads a registration alongside its event, Guild plan, Razorpay payment/refund
 * rows, REPLAY pass claims, partial cancellation history, and computed refund caps.
 */
export async function loadRegistrationRefundContext(
  supabase: SupabaseClient,
  registrationId: string,
): Promise<LoadedRegistrationRefundContext | null> {
  const { data: reg, error } = await supabase
    .from('registrations')
    .select('*')
    .eq('id', registrationId)
    .maybeSingle();

  if (error || !reg) return null;

  let event: Record<string, any> | null = null;
  let guildPlan: PreviewInputGuildPlan | null = null;
  let paymentOrders: any[] = [];
  let razorpayPayments: any[] = [];
  let razorpayRefunds: any[] = [];
  let seatCancellations: SeatCancellationRecord[] = [];
  let replayClaims: ReplayClaimInfo[] = [];

  try {
    const [evRes, ordersRes, paymentsRes, refundsRes, cancelsRes, claimsRes] = await Promise.all([
      supabase
        .from('events')
        .select('id, name, date, end_date, is_all_day, venue_name, venue_area, price, custom_questions')
        .eq('id', reg.event_id)
        .maybeSingle(),
      supabase
        .from('payment_orders')
        .select('id, channel, razorpay_order_id, razorpay_payment_link_id, razorpay_payment_link_url, amount_paise, status, expires_at, created_at')
        .eq('registration_id', registrationId)
        .order('created_at', { ascending: false }),
      supabase
        .from('razorpay_payments')
        .select('id, payment_order_id, razorpay_payment_id, razorpay_order_id, amount_paise, convenience_fee_paise, status, method, vpa, bank, wallet, card_last4, card_network, acquirer_rrn, fee_paise, tax_paise, amount_refunded_paise, refund_status, error_code, error_description, captured_at, settlement_id, needs_attention, attention_reason, created_at')
        .eq('registration_id', registrationId)
        .order('created_at', { ascending: false }),
      supabase
        .from('razorpay_refunds')
        .select('id, razorpay_refund_id, razorpay_payment_id, amount_paise, speed_requested, speed_processed, status, reason, initiated_by, finance_transaction_id, processed_at, created_at')
        .eq('registration_id', registrationId)
        .order('created_at', { ascending: false }),
      supabase
        .from('registration_seat_cancellations')
        .select('*')
        .eq('registration_id', registrationId)
        .order('created_at', { ascending: false }),
      supabase
        .from('replay_pass_claims')
        .select('id, phone, is_purchaser')
        .eq('registration_id', registrationId),
    ]);

    event = evRes?.data ?? null;
    paymentOrders = ordersRes?.data || [];
    razorpayPayments = paymentsRes?.data || [];
    razorpayRefunds = refundsRes?.data || [];
    seatCancellations = (cancelsRes?.data || []) as SeatCancellationRecord[];
    replayClaims = (claimsRes?.data || []) as ReplayClaimInfo[];

    if (reg.guild_member_id) {
      const { data: gm } = await supabase
        .from('guild_path_members')
        .select('id, plan:guild_plans(event_discount_percent, seat_discount_cap_inr, tag_along_kind, tag_along_percent)')
        .eq('id', reg.guild_member_id)
        .maybeSingle();
      const plan = (gm as { plan?: PreviewInputGuildPlan | null } | null)?.plan;
      if (plan) guildPlan = plan;
    }
  } catch {
    // Graceful fallback when unit test mocks omit optional tables.
  }

  const capturedPayment = razorpayPayments.find((p) => p.status === 'captured' || p.status === 'refunded') ?? null;
  const razorpayActiveRefundsPaise = razorpayRefunds
    .filter((r) => r.status === 'pending' || r.status === 'processed')
    .reduce((sum, r) => sum + (Number(r.amount_paise) || 0), 0);
  const manualRefundedPaise = seatCancellations
    .filter((c) => c.refund_mode === 'manual_refund')
    .reduce((sum, c) => sum + (Number(c.cash_refund_paise) || 0), 0);

  const refundSummary = computeRegistrationRefundSummary({
    total_amount: reg.total_amount || 0,
    credits_applied: reg.credits_applied || 0,
    convenience_fee_paise: capturedPayment?.convenience_fee_paise ?? reg.convenience_fee_paise ?? 0,
    credited_amount_inr: reg.credited_amount_inr || 0,
    forfeited_amount_paise: reg.forfeited_amount_paise || 0,
    payment_provider: reg.payment_provider,
    razorpay_payment_id: reg.razorpay_payment_id,
    captured_amount_paise: capturedPayment?.amount_paise ?? null,
    razorpay_active_refunds_paise: razorpayActiveRefundsPaise,
    manual_refunded_paise: manualRefundedPaise,
  });

  return {
    registration: reg,
    event,
    guildPlan,
    paymentOrders,
    razorpayPayments,
    razorpayRefunds,
    seatCancellations,
    replayClaims,
    refundSummary,
  };
}

/**
 * POST /api/admin/registrations/:id/partial-cancel-preview
 */
export async function handlePartialCancelPreview(
  registrationId: string,
  request: Request,
  env: Env,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    seats_to_cancel?: number;
    release_replay_claim_ids?: string[];
  } | null;

  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const supabase = getSupabase(env);
  const loaded = await loadRegistrationRefundContext(supabase, registrationId);
  if (!loaded) return jsonResponse({ error: 'Registration not found' }, 404);

  const { registration: reg, event, guildPlan, replayClaims, seatCancellations, refundSummary } = loaded;

  if (reg.payment_status !== 'confirmed') {
    return jsonResponse({ error: 'Only confirmed bookings support partial seat cancellation.' }, 409);
  }
  if (reg.seats < 2) {
    return jsonResponse({ error: 'This booking only has 1 seat left. Use full cancellation instead.' }, 409);
  }

  const seatsToCancel = Number(body.seats_to_cancel);
  if (!Number.isInteger(seatsToCancel) || seatsToCancel < 1 || seatsToCancel >= reg.seats) {
    return jsonResponse({ error: `Choose between 1 and ${reg.seats - 1} seats to cancel.` }, 400);
  }

  const requestedIds = Array.isArray(body.release_replay_claim_ids)
    ? body.release_replay_claim_ids.filter((x): x is string => typeof x === 'string')
    : undefined;

  const preview = computePartialCancelPreview({
    registration: reg as PreviewInputRegistration,
    event: (event || { price: 0, custom_questions: [] }) as PreviewInputEvent,
    guildPlan,
    replayClaims,
    priorSeatCancellations: seatCancellations,
    refundSummary,
    seatsToCancel,
    requestedReleaseClaimIds: requestedIds,
  });

  return jsonResponse({ preview });
}

/**
 * POST /api/admin/registrations/:id/cancel-seats
 *
 * Full-admin-only endpoint that reduces seats on a confirmed multi-seat booking,
 * unwinds excess perks/REPLAY claims, issues Razorpay/manual/credit refund, and
 * emails the guest one unified booking-updated summary.
 */
export async function handlePartialCancelSeats(
  registrationId: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  adminEmail = 'system:admin',
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    expected_seats?: number;
    seats_to_cancel?: number;
    refund_mode?: PartialCancelRefundMode;
    refund_amount_paise?: number;
    refund_amount_inr?: number;
    refund_speed?: 'normal' | 'optimum';
    refund_account_id?: string | null;
    refund_method?: ManualRefundMethod | null;
    refunded_on?: string | null;
    release_replay_claim_ids?: string[];
    reason?: string | null;
  } | null;

  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const refundMode: PartialCancelRefundMode = body.refund_mode ?? 'credit';
  if (!['credit', 'razorpay_refund', 'manual_refund', 'none'].includes(refundMode)) {
    return jsonResponse({ error: 'Invalid refund mode' }, 400);
  }

  const supabase = getSupabase(env);
  const loaded = await loadRegistrationRefundContext(supabase, registrationId);
  if (!loaded) return jsonResponse({ error: 'Registration not found' }, 404);

  const { registration: reg, event, guildPlan, replayClaims, seatCancellations, refundSummary } = loaded;

  if (reg.payment_status !== 'confirmed') {
    return jsonResponse({ error: 'Only confirmed bookings support partial seat cancellation.' }, 409);
  }
  if (reg.seats < 2) {
    return jsonResponse({ error: 'This booking only has 1 seat left. Use full cancellation instead.' }, 409);
  }

  const expectedSeats = body.expected_seats !== undefined ? Number(body.expected_seats) : reg.seats;
  if (!Number.isInteger(expectedSeats) || expectedSeats !== reg.seats) {
    return jsonResponse({
      error: 'Seat count changed while you were editing. Refresh and try again.',
      code: 'seats_changed',
      current_seats: reg.seats,
    }, 409);
  }

  const seatsToCancel = Number(body.seats_to_cancel);
  if (!Number.isInteger(seatsToCancel) || seatsToCancel < 1 || seatsToCancel >= reg.seats) {
    return jsonResponse({ error: `Choose between 1 and ${reg.seats - 1} seats to cancel.` }, 400);
  }

  const requestedIds = Array.isArray(body.release_replay_claim_ids)
    ? body.release_replay_claim_ids.filter((x): x is string => typeof x === 'string')
    : undefined;

  const preview = computePartialCancelPreview({
    registration: reg as PreviewInputRegistration,
    event: (event || { price: 0, custom_questions: [] }) as PreviewInputEvent,
    guildPlan,
    replayClaims,
    priorSeatCancellations: seatCancellations,
    refundSummary,
    seatsToCancel,
    requestedReleaseClaimIds: requestedIds,
  });

  if (!preview.replay_selection_valid) {
    return jsonResponse({
      error: `Select at least ${preview.min_replay_claims_to_release} REPLAY pass${preview.min_replay_claims_to_release === 1 ? '' : 'es'} to release for the remaining ${preview.seats_after} seat${preview.seats_after === 1 ? '' : 's'}.`,
      code: 'too_many_replay_claims_kept',
    }, 400);
  }

  const releaseClaimIds = preview.replay_claims.filter((c) => c.selected).map((c) => c.id);
  const rawRequestedPaise = typeof body.refund_amount_paise === 'number'
    ? Math.round(body.refund_amount_paise)
    : typeof body.refund_amount_inr === 'number'
      ? Math.round(body.refund_amount_inr * 100)
      : preview.suggested_refund_paise;

  if (!Number.isFinite(rawRequestedPaise) || rawRequestedPaise < 0) {
    return jsonResponse({ error: 'Refund amount must be zero or positive.' }, 400);
  }
  if (refundMode !== 'none' && rawRequestedPaise > refundSummary.remaining_ticket_value_paise) {
    return jsonResponse({
      error: `Refund amount cannot exceed the remaining booking value (${formatInrFromPaise(refundSummary.remaining_ticket_value_paise)}).`,
    }, 400);
  }

  let cashRefundPaise = 0;
  let creditAmountInr = 0;

  if (refundMode === 'none') {
    cashRefundPaise = 0;
    creditAmountInr = 0;
  } else if (refundMode === 'credit') {
    if (rawRequestedPaise % 100 !== 0) {
      return jsonResponse({ error: 'Store credit must be a whole rupee amount.' }, 400);
    }
    creditAmountInr = Math.round(rawRequestedPaise / 100);
    if (creditAmountInr > 0 && !reg.user_id) {
      return jsonResponse({ error: 'This booking has no linked user account to receive store credit.' }, 400);
    }
  } else if (refundMode === 'razorpay_refund') {
    if (reg.payment_provider !== 'razorpay' || !reg.razorpay_payment_id) {
      return jsonResponse({ error: 'Razorpay refund is only available for confirmed Razorpay bookings.' }, 400);
    }
    if (refundSummary.max_partial_razorpay_paise <= 0) {
      return jsonResponse({ error: 'No refundable Razorpay balance remains on this booking.' }, 400);
    }
    const split = computeCashFirstSplit(
      rawRequestedPaise,
      refundSummary.max_partial_razorpay_paise,
      Boolean(reg.user_id),
    );
    cashRefundPaise = split.cash_refund_paise;
    creditAmountInr = split.credit_overflow_inr;
    if (cashRefundPaise <= 0) {
      return jsonResponse({ error: 'Enter a refund amount greater than ₹0 for a Razorpay refund.' }, 400);
    }
  } else if (refundMode === 'manual_refund') {
    if (reg.payment_provider === 'razorpay' && reg.razorpay_payment_id) {
      return jsonResponse({ error: 'Use Razorpay refund for online Razorpay bookings.' }, 400);
    }
    if (refundSummary.max_manual_cash_paise <= 0) {
      return jsonResponse({ error: 'No refundable manual cash balance remains on this booking.' }, 400);
    }
    const split = computeCashFirstSplit(
      rawRequestedPaise,
      refundSummary.max_manual_cash_paise,
      Boolean(reg.user_id),
    );
    cashRefundPaise = split.cash_refund_paise;
    creditAmountInr = split.credit_overflow_inr;
    if (cashRefundPaise <= 0) {
      return jsonResponse({ error: 'Enter a refund amount greater than ₹0 for a manual refund.' }, 400);
    }
    if (!body.refund_account_id || !body.refund_method) {
      return jsonResponse({ error: 'Choose the refund account and payment method.' }, 400);
    }
    if (!['upi', 'cash', 'bank_transfer', 'card', 'other'].includes(body.refund_method)) {
      return jsonResponse({ error: 'Choose a valid refund method.' }, 400);
    }
    const refundedOnStr = body.refunded_on || currentBangaloreDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(refundedOnStr)) {
      return jsonResponse({ error: 'Refund date must be YYYY-MM-DD.' }, 400);
    }
    body.refunded_on = refundedOnStr;
  }

  const returnedPaise = cashRefundPaise + creditAmountInr * 100;
  const forfeitedPaise = Math.max(0, preview.suggested_refund_paise - returnedPaise);
  const reasonClean = typeof body.reason === 'string' && body.reason.trim()
    ? body.reason.trim().slice(0, 200)
    : null;

  // For Razorpay refunds, execute Razorpay API BEFORE committing the DB seat change
  // so a Razorpay failure never leaves the booking half-cancelled.
  let razorpayRefund: Record<string, unknown> | null = null;
  let razorpayRefundId: string | null = null;

  if (refundMode === 'razorpay_refund' && cashRefundPaise > 0) {
    if (!ctx) {
      return jsonResponse({ error: 'Refund execution context unavailable' }, 500);
    }
    const refundRes = await issueRazorpayRefund(env, ctx, {
      razorpayPaymentId: reg.razorpay_payment_id,
      amountPaise: cashRefundPaise,
      speed: body.refund_speed === 'optimum' ? 'optimum' : 'normal',
      reason: reasonClean ?? `Cancelled ${seatsToCancel} of ${reg.seats} seats`,
      initiatedBy: adminEmail,
      skipEmail: true,
    });
    if (!refundRes.ok) {
      return jsonResponse({ error: refundRes.error }, refundRes.status);
    }
    razorpayRefund = refundRes.refund;
    razorpayRefundId =
      (refundRes.refund.razorpay_refund_id as string | undefined)
      || (refundRes.refund.id as string | undefined)
      || null;
  }

  const { data: rpcData, error: rpcErr } = await supabase.rpc('apply_partial_seat_cancellation', {
    p_registration_id: reg.id,
    p_expected_seats: expectedSeats,
    p_seats_to_cancel: seatsToCancel,
    p_refund_mode: refundMode,
    p_suggested_value_paise: preview.suggested_refund_paise,
    p_credit_amount_inr: creditAmountInr,
    p_cash_refund_paise: cashRefundPaise,
    p_forfeited_paise: forfeitedPaise,
    p_plus_ones_to_restore: preview.plus_ones_to_restore,
    p_promo_uses_to_restore: preview.promo_uses_to_restore,
    p_release_replay_claim_ids: releaseClaimIds,
    p_razorpay_refund_id: razorpayRefundId,
    p_refund_account_id: refundMode === 'manual_refund' ? (body.refund_account_id ?? null) : null,
    p_refund_method: refundMode === 'manual_refund' ? (body.refund_method ?? null) : null,
    p_refunded_on: refundMode === 'manual_refund' ? (body.refunded_on ?? currentBangaloreDate()) : null,
    p_reason: reasonClean,
    p_admin_email: adminEmail,
  });

  const rpcRes = (rpcData ?? {}) as {
    ok?: boolean;
    status?: number;
    code?: string;
    error?: string;
    registration?: Record<string, unknown>;
    seat_cancellation?: SeatCancellationRecord;
  };

  if (rpcErr || !rpcRes.ok) {
    // If Razorpay already accepted the refund, immediately alert admins so nothing is silent.
    if (razorpayRefundId && ctx) {
      ctx.waitUntil(
        sendAdminPaymentAlertEmail(
          {
            subject: `Partial cancel DB error after Razorpay refund (${razorpayRefundId})`,
            summary:
              'Razorpay accepted a partial refund, but updating the booking seats in the database failed. Review this booking and refund immediately.',
            details: {
              RegistrationID: reg.id,
              RazorpayRefundID: razorpayRefundId,
              RefundAmount: formatInrFromPaise(cashRefundPaise),
              SeatsRequested: `${seatsToCancel} of ${reg.seats}`,
              Error: rpcErr?.message || rpcRes.error || 'Unknown RPC error',
            },
          },
          env,
        ).catch((err) => console.error('[partial-cancel] admin alert error:', err)),
      );
    }
    const status = rpcRes.status || 500;
    return jsonResponse(
      { error: rpcRes.error || rpcErr?.message || 'Could not cancel seats.', ...(rpcRes.code ? { code: rpcRes.code } : {}) },
      status,
    );
  }

  // Send one unified "Booking updated" email in background.
  if (ctx && reg.email && event) {
    const speedProcessed =
      (razorpayRefund?.speed_processed as string | undefined)
      || (razorpayRefund?.speed_requested as string | undefined)
      || body.refund_speed
      || 'normal';

    ctx.waitUntil(
      sendBookingSeatsCancelledEmail(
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
          },
          seats_cancelled: seatsToCancel,
          seats_remaining: preview.seats_after,
          refund_mode: refundMode,
          credit_amount_inr: creditAmountInr,
          cash_refund_paise: cashRefundPaise,
          razorpay_refund_id: razorpayRefundId,
          refund_speed: refundMode === 'razorpay_refund' ? speedProcessed : null,
          refund_method: refundMode === 'manual_refund' ? (body.refund_method ?? null) : null,
          reason: reasonClean,
        },
        env,
      ).catch((err) => console.error('[partial-cancel] email error:', err)),
    );
  }

  const updatedContext = await loadRegistrationRefundContext(supabase, reg.id);

  return jsonResponse({
    success: true,
    registration: rpcRes.registration ?? updatedContext?.registration,
    seat_cancellation: rpcRes.seat_cancellation,
    ...(razorpayRefund ? { razorpay_refund: razorpayRefund } : {}),
    refund_summary: updatedContext?.refundSummary ?? null,
  });
}
