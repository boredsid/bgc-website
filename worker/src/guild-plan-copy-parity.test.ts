// The admin tool previews plan cards with a hand-copied generator
// (admin/src/lib/guildPlan.ts). This checks it writes exactly what the Worker
// serves to the site, for every seeded plan and a spread of edits.
import { describe, expect, it } from 'vitest';
import { adminPlanLabel, formatInr, planBenefitLines } from './guild-plans';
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
      expect(admin.adminPlanLabel(plan as any)).toEqual(adminPlanLabel(plan));
    }
  });

  it('formats rupees the same way', () => {
    for (const n of [0, 5, 999, 1000, 7999, 10000, 100000, 1234567]) {
      expect(admin.formatInr(n)).toBe(formatInr(n));
    }
  });
});
