// The admin tool previews plan cards with a hand-copied generator
// (admin/src/lib/guildPlan.ts). This checks it writes exactly what the Worker
// serves to the site, for every seeded plan and a spread of edits.
import { describe, expect, it } from 'vitest';
import { adminPlanLabel, formatInr, planBenefitLines } from './guild-plans';
import { pricePlanWithPromo, promoBannerCopy, type GuildPromo } from './guild-promos';
import * as admin from '../../admin/src/lib/guildPlan';
import { HOST_PERK, ORIGINAL, V2 } from './guild-plans.test-fixtures';

const seeded = [...Object.values(ORIGINAL), ...Object.values(V2), HOST_PERK];
const variants = seeded.flatMap((p) => [
  p,
  { ...p, tag_along_seats: 1, replay_discount_max_inr: 750, extra_benefit: 'Free snacks' },
  { ...p, event_discount_percent: 0, replay_discount_percent: 0, term_months: p.term_months === null ? null : 24 },
  { ...p, seat_discount_cap_inr: null, on_sale: !p.on_sale, first_on_sale_at: null, price_inr: 123456 },
]);

describe('plan card copy: Worker and admin preview agree', () => {
  it('writes the same bullets and labels', () => {
    for (const plan of variants) {
      expect(admin.planBenefitLines(plan as any)).toEqual(planBenefitLines(plan));
      expect(admin.planBenefitLines(plan as any, { capLine: true })).toEqual(planBenefitLines(plan, { capLine: true }));
      expect(admin.planBenefitLines(plan as any, { deferredStartLabel: '1 Jan 2027' }))
        .toEqual(planBenefitLines(plan, { deferredStartLabel: '1 Jan 2027' }));
      expect(admin.adminPlanLabel(plan as any)).toEqual(adminPlanLabel(plan));
    }
  });

  it('formats rupees the same way', () => {
    for (const n of [0, 5, 999, 1000, 7999, 10000, 100000, 1234567]) {
      expect(admin.formatInr(n)).toBe(formatInr(n));
    }
  });

  it('computes identical promo pricing and banner copy', () => {
    const promos: GuildPromo[] = [
      {
        id: 'p1', name: 'Holiday Sale', banner_text: null,
        discount_mode: 'percent', discount_percent: 20, tier_prices_inr: {},
        membership_starts_at: '2027-01-01',
        starts_at: '2026-12-21T00:00:00+05:30', ends_at: '2026-12-31T23:59:59+05:30', is_active: true,
      },
      {
        id: 'p2', name: 'New Year Special', banner_text: null,
        discount_mode: 'custom_prices', discount_percent: null,
        tier_prices_inr: { adventurer: 1999, guildmaster: 6499 },
        membership_starts_at: '2027-01-01',
        starts_at: '2026-12-21T00:00:00+05:30', ends_at: '2026-12-31T23:59:59+05:30', is_active: true,
      },
    ];
    for (const promo of promos) {
      expect(admin.promoBannerPreview(promo as any, '2026-12-21')).toBe(promoBannerCopy(promo, '2026-12-21'));
      for (const plan of [V2.initiate, V2.adventurer, V2.pathfinder, V2.guildmaster]) {
        const w = pricePlanWithPromo(plan, promo, '2026-12-21');
        const a = admin.promoOverlayForPlan(plan as any, promo as any, '2026-12-21');
        expect(a?.price_inr).toBe(w.price_inr);
        expect(a?.discount_inr).toBe(w.discount_inr);
        expect(a?.discount_label).toBe(w.discount_label);
      }
    }
  });
});
