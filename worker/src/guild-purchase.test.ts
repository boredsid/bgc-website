import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./email', () => ({ sendGuildPurchaseEmail: vi.fn(async () => undefined) }));
vi.mock('./credits', () => ({
  applyCreditsToTotal: vi.fn(async (_s: any, _u: string, total: number) => ({ creditsApplied: 0, finalAmount: total })),
  recordCreditEvent: vi.fn(async () => undefined),
}));

import { getSupabase } from './supabase';
import { sendGuildPurchaseEmail } from './email';
import { applyCreditsToTotal } from './credits';
import { handleGuildPurchase } from './guild-purchase';
import { ORIGINAL, V2 } from './guild-plans.test-fixtures';
import type { GuildPromo } from './guild-promos';

const env = { SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x', UPI_ID: 'bgc@upi', BGC_SITE_URL: 'https://boardgamecompany.in' } as any;
const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;

const ALL = [ORIGINAL.initiate, ORIGINAL.adventurer, ORIGINAL.guildmaster, V2.initiate, V2.adventurer, V2.pathfinder, V2.guildmaster];
let inserted: any = null;

function setup(plans = ALL, activePromo: GuildPromo | null = null) {
  inserted = null;
  (getSupabase as any).mockReturnValue({
    from: (table: string) => {
      if (table === 'guild_promos') {
        return {
          select: () => ({
            eq: () => ({
              lte: () => ({
                gte: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({ data: activePromo, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'guild_plans') {
        return {
          select: () => {
            const filters: Record<string, unknown> = {};
            const chain: any = {
              eq: (col: string, v: unknown) => { filters[col] = v; return chain; },
              maybeSingle: async () => ({
                data: plans.find((p: any) => Object.entries(filters).every(([k, v]) => p[k] === v)) ?? null,
                error: null,
              }),
            };
            return chain;
          },
        };
      }
      if (table === 'users') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'U1' }, error: null }) }) }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === 'guild_path_members') {
        return {
          insert: (row: any) => {
            inserted = row;
            return { select: () => ({ single: async () => ({ data: { id: 'G1' }, error: null }) }) };
          },
        };
      }
      return null;
    },
  });
}

function buy(body: Record<string, unknown>) {
  return handleGuildPurchase(
    new Request('https://api.boardgamecompany.in/api/guild-purchase', {
      method: 'POST',
      body: JSON.stringify({ name: 'Asha', phone: '9876543210', email: 'a@b.com', ...body }),
    }),
    env,
    ctx,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-31T06:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('handleGuildPurchase', () => {
  it('sells the exact plan the page showed, at its price, for its term', async () => {
    setup();
    const res = await buy({ plan_id: V2.pathfinder.id, expected_price_inr: 4999 });
    expect(res.status).toBe(200);
    expect(inserted).toMatchObject({
      tier: 'pathfinder', plan_id: V2.pathfinder.id, amount: 4999, status: 'pending',
      starts_at: '2027-01-31', expires_at: '2027-07-31',
    });
    expect(await res.json()).toMatchObject({
      success: true, purchase_id: 'G1', tier: 'pathfinder', name: 'Pathfinder', amount: 4999, expires_at: '2027-07-31',
    });
    const email = (sendGuildPurchaseEmail as any).mock.calls[0][0];
    expect(email).toMatchObject({ tier_key: 'pathfinder', tier_name: 'Pathfinder', period_months: 6, total_amount: 4999 });
  });

  it('ends a one-month Initiate on the last day of a shorter month', async () => {
    setup();
    await buy({ plan_id: V2.initiate.id, expected_price_inr: 999 });
    expect(inserted).toMatchObject({ starts_at: '2027-01-31', expires_at: '2027-02-28', amount: 999 });
  });

  it('refuses with plan_changed when the price moved since the page loaded', async () => {
    setup();
    const res = await buy({ plan_id: V2.adventurer.id, expected_price_inr: 2000 });
    expect(res.status).toBe(409);
    const body: any = await res.json();
    expect(body.code).toBe('plan_changed');
    expect(body.plan).toMatchObject({ id: V2.adventurer.id, price_label: '₹2,499' });
    expect(body.error).toMatch(/₹2,499 for 3 months/);
    expect(inserted).toBeNull();
  });

  it('refuses with plan_changed, naming the plan now on sale, when the shown version went off sale', async () => {
    setup();
    const res = await buy({ plan_id: ORIGINAL.adventurer.id, expected_price_inr: 2000 });
    expect(res.status).toBe(409);
    expect((await res.json() as any).plan).toMatchObject({ id: V2.adventurer.id });
    expect(inserted).toBeNull();
  });

  it('sells the version on sale when only a tier is given (MCP)', async () => {
    setup();
    const res = await buy({ tier: 'guildmaster' });
    expect(res.status).toBe(200);
    expect(inserted).toMatchObject({ plan_id: V2.guildmaster.id, amount: 7999 });
  });

  it("says plainly when a family isn't on sale", async () => {
    setup([V2.initiate]);
    const res = await buy({ tier: 'pathfinder' });
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toBe("Pathfinder isn't on sale right now.");
  });

  it('rejects an unknown tier', async () => {
    setup();
    expect((await buy({ tier: 'legend' })).status).toBe(400);
  });

  it('applies credits against the plan price', async () => {
    setup();
    (applyCreditsToTotal as any).mockResolvedValueOnce({ creditsApplied: 500, finalAmount: 499 });
    const body: any = await (await buy({ plan_id: V2.initiate.id, expected_price_inr: 999 })).json();
    expect(body.amount).toBe(499);
    expect(inserted.amount).toBe(499);
  });

  it('applies an active Holiday Sale discount and defers starts_at to Jan 1', async () => {
    vi.setSystemTime(new Date('2026-12-22T10:00:00Z'));
    const holiday: GuildPromo = {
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
    setup(ALL, holiday);
    (applyCreditsToTotal as any).mockResolvedValueOnce({ creditsApplied: 200, finalAmount: 1799 });

    const res = await buy({
      plan_id: V2.adventurer.id,
      expected_price_inr: 1999,
      expected_starts_at: '2027-01-01',
    });
    expect(res.status).toBe(200);
    expect(applyCreditsToTotal).toHaveBeenCalledWith(expect.anything(), 'U1', 1999);
    expect(inserted).toMatchObject({
      tier: 'adventurer',
      plan_id: V2.adventurer.id,
      promo_id: 'promo-holiday',
      promo_discount_inr: 500,
      amount: 1799,
      credits_applied: 200,
      starts_at: '2027-01-01',
      expires_at: '2027-04-01',
    });
  });

  it('returns 409 plan_changed if the Holiday Sale ended between page load and submit', async () => {
    vi.setSystemTime(new Date('2027-01-01T00:05:00+05:30'));
    setup(ALL, null);
    const res = await buy({
      plan_id: V2.adventurer.id,
      expected_price_inr: 1999,
      expected_starts_at: '2027-01-01',
    });
    expect(res.status).toBe(409);
    const body: any = await res.json();
    expect(body.code).toBe('plan_changed');
    expect(body.plan.price_inr).toBe(2499);
    expect(body.promo).toBeNull();
    expect(inserted).toBeNull();
  });
});
