import type { ChipTone } from '@/components/fr/StatusChip';
import { formatINR } from './currency';

export type LeadStep =
  | 'phone_entered'
  | 'name_entered'
  | 'details_entered'
  | 'checkout_started'
  | 'payment_failed';

export interface LeadStepMeta {
  label: string;
  tone: ChipTone;
  rank: number;
  isCheckout: boolean;
}

export function leadStepMeta(step: string | null | undefined): LeadStepMeta {
  switch (step) {
    case 'payment_failed':
      return { label: 'Payment failed', tone: 'cancelled', rank: 4, isCheckout: true };
    case 'checkout_started':
      return { label: 'Reached checkout', tone: 'pending', rank: 3, isCheckout: true };
    case 'details_entered':
      return { label: 'Filled form', tone: 'neutral', rank: 2, isCheckout: false };
    case 'name_entered':
      return { label: 'Started form', tone: 'neutral', rank: 1, isCheckout: false };
    default:
      return { label: 'Phone only', tone: 'neutral', rank: 0, isCheckout: false };
  }
}

export function isCheckoutDropOff(step: string | null | undefined): boolean {
  return step === 'checkout_started' || step === 'payment_failed';
}

/**
 * Surfaces hot checkout drop-offs (Payment failed, then Reached checkout) above
 * earlier form drop-offs, keeping newest first within each tier.
 */
export function sortLeadsByStageThenRecency<T extends { last_step?: string | null; created_at: string }>(
  items: T[],
): T[] {
  return [...items].sort((a, b) => {
    const ma = leadStepMeta(a.last_step);
    const mb = leadStepMeta(b.last_step);
    if (ma.isCheckout !== mb.isCheckout) return ma.isCheckout ? -1 : 1;
    if (ma.isCheckout && mb.isCheckout && ma.rank !== mb.rank) return mb.rank - ma.rank;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });
}

export function leadDetailParts(lead: {
  last_step?: string | null;
  seats?: number | null;
  checkout_amount_inr?: number | null;
  payment_error?: string | null;
}): string[] {
  const parts: string[] = [];
  if (lead.seats && lead.seats > 0) {
    parts.push(`${lead.seats} ${lead.seats === 1 ? 'seat' : 'seats'}`);
  }
  if (typeof lead.checkout_amount_inr === 'number' && lead.checkout_amount_inr > 0) {
    parts.push(formatINR(lead.checkout_amount_inr));
  }
  if (lead.last_step === 'payment_failed' && lead.payment_error?.trim()) {
    const err = lead.payment_error.trim();
    parts.push(err.length > 60 ? `${err.slice(0, 57)}…` : err);
  }
  return parts;
}

export function dropOffWhatsappMessage(
  lead: { name?: string | null; last_step?: string | null; seats?: number | null },
  eventName: string,
): string {
  const first = lead.name?.trim().split(/\s+/)[0];
  const greeting = first ? `Hi ${first}!` : 'Hi!';
  const seatSuffix = lead.seats && lead.seats > 0
    ? ` (${lead.seats} ${lead.seats === 1 ? 'seat' : 'seats'})`
    : '';

  if (lead.last_step === 'payment_failed') {
    return `${greeting} Saw your payment didn't go through for ${eventName}${seatSuffix} — happy to send a fresh payment link if you'd still like to join!`;
  }
  if (lead.last_step === 'checkout_started') {
    return `${greeting} Saw you reached checkout for ${eventName}${seatSuffix} — did payment give you any trouble? Happy to send a fresh payment link if you'd still like to join!`;
  }
  return `${greeting} Saw you started signing up for ${eventName} at Board Game Company — anything we can help with?`;
}
