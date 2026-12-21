import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from './supabase';
import {
  formatShortIstDate,
  pricePlanWithPromo,
  promoBannerCopy,
  toPublicPromo,
  type GuildPromo,
} from './guild-promos';
import { publicPlans } from './guild-plans';
import { handleGuildPlans } from './guild-plans-public';
import { HOST_PERK, V2 } from './guild-plans.test-fixtures';

const HOLIDAY_PERCENT: GuildPromo = {
  id: 'promo-holiday',
  name: 'Holiday Sale',
  banner_text: null,
  discount_mode: 'percent',
  discount_percent: 20,
  tier_prices_inr: {},
  membership_starts_at: '2027-01-01',
  starts_at: '2026-12-21T00:00:00+05:30',
  ends_at: '2026-12-31T23:59:59+05:30',
  is_active: true,
};

const HOLIDAY_CUSTOM: GuildPromo = {
  ...HOLIDAY_PERCENT,
  id: 'promo-custom',
  discount_mode: 'custom_prices',
  discount_percent: null,
  tier_prices_inr: {
    adventurer: 1999,
    pathfinder: 3999,
    guildmaster: 6499,
  },
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe('pricePlanWithPromo', () => {
  it('applies a flat percentage discount and defers start date to Jan 1', () => {
    const out = pricePlanWithPromo(V2.adventurer, HOLIDAY_PERCENT, '2026-12-21');
    expect(out).toEqual({
      list_price_inr: 2499,
      price_inr: 1999,
      discount_inr: 500,
      discount_percent: 20,
      discount_label: '20% OFF',
      promo_applied: true,
      starts_at: '2027-01-01',
      deferred_start: true,
      expires_at: '2027-04-01',
    });
  });

  it('applies custom per-tier sale prices and keeps omitted tiers at regular price while still deferring start', () => {
    const adv = pricePlanWithPromo(V2.adventurer, HOLIDAY_CUSTOM, '2026-12-21');
    expect(adv).toMatchObject({
      price_inr: 1999,
      discount_inr: 500,
      discount_label: 'Save ₹500',
      promo_applied: true,
      starts_at: '2027-01-01',
      deferred_start: true,
      expires_at: '2027-04-01',
    });

    const init = pricePlanWithPromo(V2.initiate, HOLIDAY_CUSTOM, '2026-12-21');
    expect(init).toMatchObject({
      price_inr: 999,
      discount_inr: 0,
      discount_label: null,
      promo_applied: true,
      starts_at: '2027-01-01',
      deferred_start: true,
      expires_at: '2027-02-01',
    });
  });

  it('never raises a plan price if a custom price is >= list price', () => {
    const bad: GuildPromo = { ...HOLIDAY_CUSTOM, tier_prices_inr: { initiate: 1200 }, membership_starts_at: null };
    const out = pricePlanWithPromo(V2.initiate, bad, '2026-12-21');
    expect(out.price_inr).toBe(999);
    expect(out.discount_inr).toBe(0);
    expect(out.promo_applied).toBe(false);
  });

  it('falls back to today once the deferred start date has passed', () => {
    const out = pricePlanWithPromo(V2.adventurer, HOLIDAY_PERCENT, '2027-01-05');
    expect(out.starts_at).toBe('2027-01-05');
    expect(out.deferred_start).toBe(false);
    expect(out.expires_at).toBe('2027-04-05');
  });

  it('never modifies the community host perk', () => {
    const out = pricePlanWithPromo(HOST_PERK, HOLIDAY_PERCENT, '2026-12-21');
    expect(out.price_inr).toBe(0);
    expect(out.promo_applied).toBe(false);
    expect(out.expires_at).toBeNull();
  });
});

describe('publicPlans & promoBannerCopy', () => {
  it('auto-generates clear banner copy and updates card bullets with deferred start', () => {
    expect(promoBannerCopy(HOLIDAY_PERCENT, '2026-12-21')).toBe(
      '20% off all plans · ends 31 Dec 2026 · validity starts 1 Jan 2027',
    );
    expect(promoBannerCopy(HOLIDAY_CUSTOM, '2026-12-21')).toBe(
      'Special sale prices · ends 31 Dec 2026 · validity starts 1 Jan 2027',
    );
    expect(formatShortIstDate('2027-01-01')).toBe('1 Jan 2027');

    const shown = publicPlans([V2.initiate, V2.adventurer], HOLIDAY_PERCENT, '2026-12-21');
    expect(shown.promo).toMatchObject({
      name: 'Holiday Sale',
      ends_label: '31 Dec 2026',
      membership_starts_at: '2027-01-01',
      membership_starts_label: '1 Jan 2027',
    });
    expect(shown.plans[1]).toMatchObject({
      price_inr: 1999,
      price_label: '₹1,999',
      original_price_inr: 2499,
      original_price_label: '₹2,499',
      discount_inr: 500,
      discount_label: '20% OFF',
      starts_at: '2027-01-01',
      starts_label: '1 Jan 2027',
      expires_at_preview: '2027-04-01',
      expires_label_preview: '1 Apr 2027',
    });
    expect(shown.plans[1].benefits.at(-1)).toBe('Valid for 3 months (starts 1 Jan 2027)');
  });

  it('uses custom banner text when provided', () => {
    const custom = toPublicPromo({ ...HOLIDAY_PERCENT, banner_text: 'Merry Meeples! Save 20% for 2027.' }, '2026-12-21');
    expect(custom?.banner_text).toBe('Merry Meeples! Save 20% for 2027.');
  });
});

describe('GET /api/guild-plans cache clamping near promo end', () => {
  it('clamps max-age to remaining seconds when a promo expires in less than a minute', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T18:29:35Z')); // 24s before 2026-12-31T23:59:59+05:30

    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'guild_plans') {
          return { select: () => ({ eq: () => ({ eq: async () => ({ data: [V2.adventurer], error: null }) }) }) };
        }
        if (table === 'guild_promos') {
          return {
            select: () => ({
              eq: () => ({
                lte: () => ({
                  gte: () => ({
                    order: () => ({
                      limit: () => ({
                        maybeSingle: async () => ({ data: HOLIDAY_PERCENT, error: null }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return null;
      },
    });

    const res = await handleGuildPlans({} as any);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=24');
    const body: any = await res.json();
    expect(body.promo.name).toBe('Holiday Sale');
    expect(body.plans[0].price_inr).toBe(1999);
  });
});
