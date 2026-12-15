import { describe, expect, it } from 'vitest';
import {
  addMonthsClamped,
  adminPlanLabel,
  compareMemberships,
  formatInr,
  originalPlanFor,
  planBenefitLines,
  planFootnote,
  publicPlans,
  sortPlans,
  tagAlongsRemaining,
  benefitsFromPlan,
} from './guild-plans';
import { HOST_PERK, ORIGINAL, V2 } from './guild-plans.test-fixtures';

describe('planBenefitLines', () => {
  it('writes the new plans the way the brief does', () => {
    expect(planBenefitLines(V2.initiate)).toEqual([
      'Flat 100% off every event (excluding REPLAY)',
      'Valid for 1 month',
    ]);
    expect(planBenefitLines(V2.adventurer)).toEqual([
      'Flat 100% off every event (excluding REPLAY)',
      'Flat 100% off for one tag along for 1 event',
      'Flat 25% off for REPLAY passes',
      'Valid for 3 months',
    ]);
    expect(planBenefitLines(V2.pathfinder)).toEqual([
      'Flat 100% off every event (excluding REPLAY)',
      'Flat 100% off for one tag along for 2 events',
      'Flat 50% off for REPLAY passes',
      'Valid for 6 months',
    ]);
    expect(planBenefitLines(V2.guildmaster)).toEqual([
      'Flat 100% off every event (excluding REPLAY)',
      'Flat 100% off for one tag along for 4 events',
      'Flat 100% off for REPLAY passes',
      'Valid for 12 months',
    ]);
  });

  it('writes the original plans and the host perk from their numbers too', () => {
    expect(planBenefitLines(ORIGINAL.initiate)).toEqual([
      'Flat 20% off every event (excluding REPLAY)',
      'Flat 10% off for one tag along',
      'Flat 20% off for REPLAY passes',
      'Early access and Guild Path only events',
      'Valid for 3 months',
    ]);
    expect(planBenefitLines(ORIGINAL.adventurer)).toContain('Flat 100% off for REPLAY passes (up to ₹1,000)');
    expect(planBenefitLines(HOST_PERK).at(-1)).toBe('Never expires');
  });

  it('adds a per-card cap line only when asked', () => {
    expect(planBenefitLines(V2.adventurer, { capLine: true })).toContain(
      'Covers tickets up to ₹1,000 per event, cover charges included',
    );
  });
});

describe('planFootnote and publicPlans', () => {
  const onSale = [V2.initiate, V2.adventurer, V2.pathfinder, V2.guildmaster];

  it("keeps today's sentence when every plan shares a cap", () => {
    expect(planFootnote(onSale)).toBe(
      'All tiers are applicable for a maximum ticket price of ₹1,000 per event and are inclusive of cover charges.',
    );
    const shown = publicPlans(onSale);
    expect(shown.footnote).not.toBeNull();
    expect(shown.plans.every((p) => !p.benefits.some((b) => b.startsWith('Covers tickets')))).toBe(true);
  });

  it('moves the cap onto each card when plans differ, and drops it when there is none', () => {
    const mixed = [V2.initiate, { ...V2.guildmaster, seat_discount_cap_inr: 2000 }];
    const shown = publicPlans(mixed);
    expect(shown.footnote).toBeNull();
    expect(shown.plans[1].benefits).toContain('Covers tickets up to ₹2,000 per event, cover charges included');
    expect(planFootnote([{ ...V2.initiate, seat_discount_cap_inr: null }])).toBeNull();
    expect(planFootnote([])).toBeNull();
  });

  it('labels prices and terms for the page', () => {
    const [p] = publicPlans([V2.guildmaster]).plans;
    expect(p).toMatchObject({ price_label: '₹7,999', period_label: '12 months', badge: 'Best Value', tier: 'guildmaster' });
  });
});

describe('formatInr', () => {
  it('groups digits the Indian way', () => {
    expect(formatInr(0)).toBe('₹0');
    expect(formatInr(999)).toBe('₹999');
    expect(formatInr(7999)).toBe('₹7,999');
    expect(formatInr(100000)).toBe('₹1,00,000');
    expect(formatInr(1234567)).toBe('₹12,34,567');
  });
});

describe('compareMemberships', () => {
  const m = (plan: any, expires_at = '2027-01-01') => ({ plan, expires_at });
  const best = (...rows: ReturnType<typeof m>[]) => [...rows].sort(compareMemberships).at(-1)!.plan.id;

  it('ranks host < original Initiate < new Initiate < Adventurer < Pathfinder < Guildmaster', () => {
    const order = [HOST_PERK, ORIGINAL.initiate, V2.initiate, V2.adventurer, V2.pathfinder, V2.guildmaster];
    const shuffled = [order[3], order[0], order[5], order[1], order[4], order[2]].map((p) => m(p));
    expect(shuffled.sort(compareMemberships).map((r) => r.plan.id)).toEqual(order.map((p) => p.id));
  });

  it('charges a host who buys the new Initiate on the new Initiate, not the sentinel-dated perk', () => {
    expect(best(m(HOST_PERK, '2999-12-31'), m(V2.initiate, '2027-01-20'))).toBe(V2.initiate.id);
  });

  it("prefers an original Guildmaster's 5 tag-alongs to a new one's 4", () => {
    expect(best(m(V2.guildmaster, '2027-12-31'), m(ORIGINAL.guildmaster, '2027-02-01'))).toBe(ORIGINAL.guildmaster.id);
  });

  it('breaks a true tie on expiry', () => {
    expect(best(m({ ...V2.adventurer, id: 'a' }, '2027-01-01'), m({ ...V2.adventurer, id: 'b' }, '2027-03-01'))).toBe('b');
  });
});

describe('benefitsFromPlan and tagAlongsRemaining', () => {
  it('counts down an allowance and never goes negative', () => {
    expect(benefitsFromPlan(V2.pathfinder, 1).tagAlong).toEqual({ kind: 'allowance', remaining: 1 });
    expect(tagAlongsRemaining(ORIGINAL.guildmaster, 7)).toBe(0);
    expect(tagAlongsRemaining(V2.guildmaster, 0)).toBe(4);
  });

  it('gives second-seat plans their percentage and no counter', () => {
    expect(benefitsFromPlan(HOST_PERK, 3)).toEqual({
      eventDiscountPercent: 20,
      seatDiscountCap: 1000,
      tagAlong: { kind: 'second_seat', percent: 10 },
    });
    expect(tagAlongsRemaining(HOST_PERK, 0)).toBe(0);
  });
});

describe('originalPlanFor', () => {
  it('reproduces the pre-v2 terms for a row that arrives without its plan', () => {
    expect(originalPlanFor('adventurer')).toMatchObject({ tag_along_seats: 1, event_discount_percent: 100 });
    expect(originalPlanFor('guildmaster')).toMatchObject({ tag_along_seats: 5 });
    expect(originalPlanFor('initiate')).toMatchObject({ event_discount_percent: 20, tag_along_kind: 'second_seat' });
    expect(originalPlanFor('initiate', 'community_host').kind).toBe('community_host');
  });
});

describe('adminPlanLabel', () => {
  it('tells versions apart by price and launch month, never a version number', () => {
    expect(adminPlanLabel(ORIGINAL.adventurer)).toBe('Adventurer · ₹2,000 plan · from Apr 2026');
    expect(adminPlanLabel(V2.adventurer)).toBe('Adventurer · ₹2,499 plan · from Dec 2026 (on sale)');
    expect(adminPlanLabel({ ...V2.pathfinder, on_sale: false, first_on_sale_at: null })).toBe('Pathfinder · ₹4,999 plan · draft');
    expect(adminPlanLabel(HOST_PERK)).toBe('Community host perk');
  });
});

describe('sortPlans', () => {
  it('orders by family, then version', () => {
    const sorted = sortPlans([V2.guildmaster, ORIGINAL.initiate, V2.pathfinder, V2.initiate]);
    expect(sorted.map((p) => p.id)).toEqual(['plan-initiate-1', 'plan-initiate-2', 'plan-pathfinder-1', 'plan-guildmaster-2']);
  });
});

describe('addMonthsClamped', () => {
  it('adds calendar months', () => {
    expect(addMonthsClamped('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonthsClamped('2026-12-15', 6)).toBe('2027-06-15');
    expect(addMonthsClamped('2026-12-15', 12)).toBe('2027-12-15');
  });

  it('clamps to the end of a shorter month instead of spilling over', () => {
    expect(addMonthsClamped('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonthsClamped('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonthsClamped('2027-03-31', 1)).toBe('2027-04-30');
    expect(addMonthsClamped('2026-11-30', 3)).toBe('2027-02-28');
  });
});
