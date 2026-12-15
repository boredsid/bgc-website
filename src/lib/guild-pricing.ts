// Display mirror of the Guild Path step of the price pipeline.
//
// The Worker's `applyGuildPathSeats` (worker/src/pricing.ts) is the authority;
// this copy lets the registration form show the price as the attendee types.
// It is fed the numbers /api/lookup-phone returns for the membership in force
// (`membership.benefits`), never a tier name, so plan terms live only in the
// database. A worker test runs both over the same cases
// (worker/src/guild-pricing-parity.test.ts) — change one, change both.

export type GuildTagAlong =
  | { kind: 'allowance'; remaining: number }
  | { kind: 'second_seat'; percent: number };

/** What /api/lookup-phone says the membership in force gives. */
export interface GuildBenefits {
  event_discount_percent: number;
  seat_discount_cap: number | null;
  tag_along: GuildTagAlong;
}

export function applyGuildPathSeats(args: {
  seatPrice: number;
  seats: number;
  existingSeats: number;
  eventDiscountPercent: number;
  seatDiscountCap: number | null;
  tagAlong: GuildTagAlong;
}): { seatCosts: number[]; selfSeatFree: boolean; tagAlongsUsed: number } {
  const { seatPrice, seats, existingSeats, eventDiscountPercent, seatDiscountCap, tagAlong } = args;
  const cap = seatDiscountCap ?? Infinity;
  const costAfter = (percent: number) => seatPrice - Math.min((seatPrice * percent) / 100, cap);

  const selfSeats = existingSeats === 0 ? Math.min(1, seats) : 0;
  let tagSeats: number;
  let tagCost: number;
  let tagAlongsUsed = 0;
  if (tagAlong.kind === 'second_seat') {
    tagSeats = existingSeats + selfSeats < 2 ? Math.min(1, seats - selfSeats) : 0;
    tagCost = costAfter(tagAlong.percent);
  } else {
    tagSeats = Math.min(seats - selfSeats, Math.max(0, tagAlong.remaining));
    tagCost = costAfter(100);
    tagAlongsUsed = tagSeats;
  }
  const fullSeats = seats - selfSeats - tagSeats;
  const selfCost = costAfter(eventDiscountPercent);

  return {
    seatCosts: [
      ...Array(fullSeats).fill(seatPrice),
      ...Array(tagSeats).fill(tagCost),
      ...Array(selfSeats).fill(selfCost),
    ],
    selfSeatFree: selfSeats > 0 && selfCost === 0,
    tagAlongsUsed,
  };
}

/**
 * The benefits to price with: what the lookup sent, or — from a Worker that
 * predates Guild Path v2 — the same numbers worked out from its older fields.
 */
export function guildBenefitsFrom(membership: {
  discount: string | null;
  plus_ones_remaining: number;
  benefits?: GuildBenefits | null;
}): GuildBenefits | null {
  if (membership.benefits) return membership.benefits;
  if (membership.discount === '20') {
    return { event_discount_percent: 20, seat_discount_cap: null, tag_along: { kind: 'second_seat', percent: 10 } };
  }
  if (membership.discount === 'free') {
    return {
      event_discount_percent: 100,
      seat_discount_cap: null,
      tag_along: { kind: 'allowance', remaining: membership.plus_ones_remaining },
    };
  }
  return null;
}
