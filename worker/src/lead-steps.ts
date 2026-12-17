import type { SupabaseClient } from '@supabase/supabase-js';

export const LEAD_STEPS = [
  'phone_entered',
  'name_entered',
  'details_entered',
  'checkout_started',
  'payment_failed',
] as const;

export type LeadStep = (typeof LEAD_STEPS)[number];

export const PUBLIC_LEAD_STEPS = new Set<string>([
  'phone_entered',
  'name_entered',
  'details_entered',
]);

export const ABANDONED_HOLD_REASONS = new Set<string>([
  'payment_expired',
  'payment_failed',
  'user',
]);

export function leadStepRank(step: string | null | undefined): number {
  if (!step) return -1;
  return (LEAD_STEPS as readonly string[]).indexOf(step);
}

export function maxLeadStep(existing: string | null | undefined, incoming: LeadStep): LeadStep {
  return leadStepRank(existing) > leadStepRank(incoming) ? (existing as LeadStep) : incoming;
}

export function isCheckoutLeadStep(step: string | null | undefined): boolean {
  return step === 'checkout_started' || step === 'payment_failed';
}

/**
 * Unpaid self-serve Razorpay checkout holds that expired, failed, or were
 * dismissed by the user stay in `registrations` (so late UPI payments can
 * still be reconciled), but they are Drop-offs — not real bookings.
 * Admin-created payment links (`source === 'admin'`) stay visible under Cancelled.
 */
export function isAbandonedCheckoutRegistration(r: {
  payment_status?: string | null;
  razorpay_payment_id?: string | null;
  source?: string | null;
  cancellation_reason?: string | null;
}): boolean {
  return (
    r.payment_status === 'cancelled'
    && !r.razorpay_payment_id
    && r.source !== 'admin'
    && !!r.cancellation_reason
    && ABANDONED_HOLD_REASONS.has(r.cancellation_reason)
  );
}

/**
 * Unpaid self-serve Razorpay Guild Path checkout holds that expired, failed,
 * or were dismissed by the user.
 */
export function isAbandonedCheckoutGuildMember(m: {
  status?: string | null;
  razorpay_payment_id?: string | null;
  source?: string | null;
  cancellation_reason?: string | null;
}): boolean {
  return (
    m.status === 'cancelled'
    && !m.razorpay_payment_id
    && m.source !== 'admin'
    && !!m.cancellation_reason
    && ABANDONED_HOLD_REASONS.has(m.cancellation_reason)
  );
}

/**
 * Best-effort monotonic promotion of an event lead when a visitor reaches
 * Razorpay checkout or hits a Razorpay payment failure. Never overwrites a
 * converted lead and never regresses `payment_failed` back to `checkout_started`.
 */
export async function advanceCheckoutLead(
  supabase: SupabaseClient,
  args: {
    phone: string;
    eventId: string;
    step: 'checkout_started' | 'payment_failed';
    name?: string | null;
    email?: string | null;
    seats?: number | null;
    checkoutAmountInr?: number | null;
    paymentError?: string | null;
    source?: unknown;
  },
): Promise<void> {
  try {
    const { data: existing } = await supabase
      .from('leads')
      .select('converted_at, last_step')
      .eq('phone', args.phone)
      .eq('event_id', args.eventId)
      .maybeSingle();

    if (existing?.converted_at) return;

    const nextStep = maxLeadStep(existing?.last_step, args.step);
    const row: Record<string, unknown> = {
      phone: args.phone,
      event_id: args.eventId,
      last_step: nextStep,
      junk_at: null,
      updated_at: new Date().toISOString(),
    };

    const trimmedName = typeof args.name === 'string' ? args.name.trim().slice(0, 200) : '';
    if (trimmedName) row.name = trimmedName;

    const trimmedEmail = typeof args.email === 'string' ? args.email.trim().slice(0, 254) : '';
    if (trimmedEmail) row.email = trimmedEmail;

    if (typeof args.seats === 'number' && Number.isFinite(args.seats) && args.seats > 0) {
      row.seats = Math.floor(args.seats);
    }

    if (typeof args.checkoutAmountInr === 'number' && Number.isFinite(args.checkoutAmountInr) && args.checkoutAmountInr >= 0) {
      row.checkout_amount_inr = Math.round(args.checkoutAmountInr);
    }

    const trimmedErr = typeof args.paymentError === 'string' ? args.paymentError.trim().slice(0, 200) : '';
    if (trimmedErr) row.payment_error = trimmedErr;

    if (args.source && typeof args.source === 'object') {
      row.source = args.source;
    }

    await supabase
      .from('leads')
      .upsert(row, { onConflict: 'phone,event_id', ignoreDuplicates: false });
  } catch {
    // Best-effort — must never fail registration or webhook handling.
  }
}
