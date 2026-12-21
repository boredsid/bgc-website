import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from '../supabase';
import {
  computePromoStatus,
  handleCreateGuildPromo,
  handleDeleteGuildPromo,
  handleListGuildPromos,
  handleUpdateGuildPromo,
  validatePromoPayload,
} from './guild-promos';
import { V2 } from '../guild-plans.test-fixtures';

const env = {} as any;
const post = (body: unknown) => new Request('http://x', { method: 'POST', body: JSON.stringify(body) });
const patch = (body: unknown) => new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) });

const VALID_PERCENT = {
  name: 'Holiday Sale',
  discount_mode: 'percent',
  discount_percent: 20,
  membership_starts_at: '2027-01-01',
  starts_at: '2026-12-21T00:00:00+05:30',
  ends_at: '2026-12-31T23:59:59+05:30',
  is_active: true,
};

beforeEach(() => vi.clearAllMocks());

describe('validatePromoPayload', () => {
  it('accepts percent promos and custom-price promos', () => {
    const pct = validatePromoPayload(VALID_PERCENT);
    expect('data' in pct && pct.data.discount_percent).toBe(20);
    expect('data' in pct && pct.data.membership_starts_at).toBe('2027-01-01');

    const custom = validatePromoPayload({
      ...VALID_PERCENT,
      discount_mode: 'custom_prices',
      discount_percent: null,
      tier_prices_inr: { adventurer: 1999, pathfinder: 3999 },
    });
    expect('data' in custom && custom.data.tier_prices_inr).toEqual({ adventurer: 1999, pathfinder: 3999 });
  });

  it('allows a 0% promo when a deferred start date is set', () => {
    const out = validatePromoPayload({
      ...VALID_PERCENT,
      discount_percent: 0,
      membership_starts_at: '2027-01-01',
    });
    expect('data' in out).toBe(true);
  });

  it('rejects a promo with neither discount nor deferred start date', () => {
    const out = validatePromoPayload({
      ...VALID_PERCENT,
      discount_percent: 0,
      membership_starts_at: null,
    });
    expect('error' in out && out.error).toMatch(/Add a discount or set a delayed/);
  });

  it('rejects invalid dates and percentages with plain-English fixes', () => {
    expect((validatePromoPayload({ ...VALID_PERCENT, name: '' }) as any).error).toMatch(/short name/);
    expect((validatePromoPayload({ ...VALID_PERCENT, discount_percent: 100 }) as any).error).toMatch(/0% and 99%/);
    expect((validatePromoPayload({ ...VALID_PERCENT, ends_at: '2026-12-20T00:00:00+05:30' }) as any).error).toMatch(/after its start time/);
    expect((validatePromoPayload({ ...VALID_PERCENT, membership_starts_at: '2027-02-30' }) as any).error).toMatch(/valid start date/);
  });
});

describe('computePromoStatus', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  it('distinguishes live, scheduled, ended, and paused sales', () => {
    expect(computePromoStatus(VALID_PERCENT as any, now)).toBe('live');
    expect(computePromoStatus({ ...VALID_PERCENT, is_active: false } as any, now)).toBe('paused');
    expect(computePromoStatus({ ...VALID_PERCENT, starts_at: '2026-12-26T00:00:00Z' } as any, now)).toBe('scheduled');
    expect(computePromoStatus({ ...VALID_PERCENT, ends_at: '2026-12-24T00:00:00Z' } as any, now)).toBe('ended');
  });
});

describe('handleCreateGuildPromo', () => {
  it('rejects custom sale price >= regular plan price', async () => {
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'guild_plans') {
          return { select: () => ({ eq: () => ({ eq: async () => ({ data: [V2.adventurer], error: null }) }) }) };
        }
        return null;
      },
    });
    const res = await handleCreateGuildPromo(
      post({
        ...VALID_PERCENT,
        discount_mode: 'custom_prices',
        tier_prices_inr: { adventurer: 2499 },
      }),
      env,
      'admin@bgc.in',
    );
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toMatch(/must be less than its regular price/);
  });

  it('turns an overlap trigger error into a clear 409', async () => {
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'guild_promos') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: null, error: { message: 'GUILD_PROMO_OVERLAP' } }),
              }),
            }),
          };
        }
        return null;
      },
    });
    const res = await handleCreateGuildPromo(post(VALID_PERCENT), env, 'admin@bgc.in');
    expect(res.status).toBe(409);
    expect((await res.json() as any).code).toBe('guild_promo_overlap');
  });
});

describe('handleListGuildPromos, handleUpdateGuildPromo & handleDeleteGuildPromo', () => {
  it('lists promos with paid member counts and discount totals', async () => {
    const nowIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 86400_000).toISOString();
    const futureIso = new Date(Date.now() + 86400_000).toISOString();
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'guild_promos') {
          return {
            select: () => ({
              order: async () => ({
                data: [{
                  id: 'p1', ...VALID_PERCENT, starts_at: pastIso, ends_at: futureIso,
                  created_at: nowIso, created_by: 'a@b.c', updated_at: nowIso, updated_by: 'a@b.c',
                }],
                error: null,
              }),
            }),
          };
        }
        return {
          select: () => ({
            not: async () => ({
              data: [
                { promo_id: 'p1', status: 'paid', promo_discount_inr: 500 },
                { promo_id: 'p1', status: 'paid', promo_discount_inr: 1000 },
                { promo_id: 'p1', status: 'cancelled', promo_discount_inr: 500 },
              ],
              error: null,
            }),
          }),
        };
      },
    });
    const res = await handleListGuildPromos(env);
    const body: any = await res.json();
    expect(body.active_promo.id).toBe('p1');
    expect(body.promos[0]).toMatchObject({
      status: 'live',
      paid_members_count: 2,
      total_members_count: 3,
      total_discount_inr: 1500,
    });
  });

  it('pauses an existing sale via partial PATCH', async () => {
    let updated: any = null;
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'p1', ...VALID_PERCENT }, error: null }) }) }),
        update: (patchRow: any) => {
          updated = patchRow;
          return {
            eq: () => ({
              select: () => ({
                single: async () => ({ data: { id: 'p1', ...VALID_PERCENT, is_active: false }, error: null }),
              }),
            }),
          };
        },
      }),
    });
    const res = await handleUpdateGuildPromo('p1', patch({ is_active: false }), env, 'admin@bgc.in');
    expect(res.status).toBe(200);
    expect(updated.is_active).toBe(false);
    expect((await res.json() as any).promo.status).toBe('paused');
  });

  it('refuses to delete a sale that members have used, and deletes unused ones', async () => {
    const del = vi.fn(() => ({ eq: async () => ({ error: null }) }));
    const mockForCount = (count: number) => {
      (getSupabase as any).mockReturnValue({
        from: (table: string) => table === 'guild_promos'
          ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'p1' }, error: null }) }) }), delete: del }
          : { select: () => ({ eq: async () => ({ count, error: null }) }) },
      });
    };

    mockForCount(2);
    expect((await handleDeleteGuildPromo('p1', env)).status).toBe(409);
    expect(del).not.toHaveBeenCalled();

    mockForCount(0);
    expect((await handleDeleteGuildPromo('p1', env)).status).toBe(200);
    expect(del).toHaveBeenCalled();
  });
});
