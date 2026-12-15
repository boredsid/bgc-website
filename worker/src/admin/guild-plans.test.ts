import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from '../supabase';
import {
  handleDeleteGuildPlan,
  handleListGuildPlans,
  handleSetGuildPlanOnSale,
  handleUpdateGuildPlan,
  validatePlanFields,
} from './guild-plans';
import { handleGuildPlans } from '../guild-plans-public';
import { HOST_PERK, ORIGINAL, V2 } from '../guild-plans.test-fixtures';

const env = {} as any;
const patch = (body: unknown) => new Request('http://x', { method: 'PATCH', body: JSON.stringify(body) });

beforeEach(() => vi.clearAllMocks());

describe('validatePlanFields', () => {
  it('accepts the numbers an admin can change', () => {
    const out = validatePlanFields({
      price_inr: 2999, term_months: 3, event_discount_percent: 100, tag_along_seats: 2,
      replay_discount_percent: 25, replay_discount_max_inr: null, seat_discount_cap_inr: 1000,
      badge: '  Recommended ', color: '#A8E6CF', extra_benefit: '',
    });
    expect(out).toEqual({
      fields: {
        price_inr: 2999, term_months: 3, event_discount_percent: 100, tag_along_seats: 2,
        replay_discount_percent: 25, replay_discount_max_inr: null, seat_discount_cap_inr: 1000,
        badge: 'Recommended', color: '#A8E6CF', extra_benefit: null,
      },
    });
  });

  it('ignores fields admins may not change', () => {
    expect(validatePlanFields({ price_inr: 999, name: 'Legend', tier: 'legend', tag_along_kind: 'second_seat' }))
      .toEqual({ fields: { price_inr: 999 } });
  });

  it('explains each refusal in plain English', () => {
    const err = (body: Record<string, unknown>) => (validatePlanFields(body) as { error: string }).error;
    expect(err({ price_inr: 99.5 })).toMatch(/whole number of rupees/);
    expect(err({ price_inr: 200000 })).toMatch(/₹1,00,000/);
    expect(err({ term_months: 0 })).toMatch(/between 1 and 24 months/);
    expect(err({ event_discount_percent: 120 })).toMatch(/0% to 100%/);
    expect(err({ tag_along_seats: -1 })).toMatch(/0 to 20/);
    expect(err({ seat_discount_cap_inr: 'lots' })).toMatch(/No limit/);
    expect(err({ badge: 'An extremely long badge text' })).toMatch(/20 characters/);
    expect(err({ color: 'red' })).toMatch(/colours shown/);
    expect(err({ extra_benefit: 'x'.repeat(81) })).toMatch(/80 characters/);
    expect(err({})).toBe('Nothing to save.');
  });

  it('allows putting a plan on sale with no other change', () => {
    expect(validatePlanFields({ put_on_sale: true })).toEqual({ fields: {} });
  });
});

describe('handleUpdateGuildPlan', () => {
  function rpcMock(result: { data?: unknown; error?: { message: string } }) {
    const rpc = vi.fn(async () => ({ data: result.data ?? null, error: result.error ?? null }));
    (getSupabase as any).mockReturnValue({ rpc });
    return rpc;
  }

  it('saves through guild_plan_save with the admin as actor and reports a new version', async () => {
    const rpc = rpcMock({ data: { plan: { ...V2.adventurer, id: 'new', version: 3, price_inr: 2999, on_sale: false, first_on_sale_at: null }, created_new_version: true } });
    const res = await handleUpdateGuildPlan(V2.adventurer.id, patch({ price_inr: 2999 }), env, 'admin@bgc.in');
    expect(rpc).toHaveBeenCalledWith('guild_plan_save', {
      p_plan_id: V2.adventurer.id, p_fields: { price_inr: 2999 }, p_put_on_sale: false, p_actor: 'admin@bgc.in',
    });
    const body: any = await res.json();
    expect(body.created_new_version).toBe(true);
    expect(body.plan.label).toBe('Adventurer · ₹2,999 plan · draft');
    expect(body.plan.benefits).toContain('Flat 25% off for REPLAY passes');
  });

  it('passes put_on_sale through', async () => {
    const rpc = rpcMock({ data: { plan: V2.pathfinder, created_new_version: false } });
    await handleUpdateGuildPlan(V2.pathfinder.id, patch({ badge: 'New', put_on_sale: true }), env);
    expect((rpc.mock.calls[0] as any)[1].p_put_on_sale).toBe(true);
  });

  it('turns a sold-while-editing race into an instruction', async () => {
    rpcMock({ error: { message: 'GUILD_PLAN_SOLD' } });
    const res = await handleUpdateGuildPlan(V2.initiate.id, patch({ price_inr: 1099 }), env);
    expect(res.status).toBe(409);
    expect((await res.json() as any).error).toMatch(/Save again to create a new version/);
  });

  it('refuses the host perk', async () => {
    rpcMock({ error: { message: 'GUILD_PLAN_HOST_PERK' } });
    const res = await handleUpdateGuildPlan(HOST_PERK.id, patch({ price_inr: 0 }), env);
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toMatch(/ask a developer/);
  });

  it('never reaches the database with invalid numbers', async () => {
    const rpc = rpcMock({});
    const res = await handleUpdateGuildPlan(V2.initiate.id, patch({ term_months: 36 }), env);
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('handleSetGuildPlanOnSale', () => {
  it('calls guild_plan_set_on_sale', async () => {
    const rpc = vi.fn(async () => ({ data: V2.pathfinder, error: null }));
    (getSupabase as any).mockReturnValue({ rpc });
    const res = await handleSetGuildPlanOnSale(V2.pathfinder.id, new Request('http://x', { method: 'POST', body: JSON.stringify({ on_sale: true }) }), env, 'a@b.c');
    expect(rpc).toHaveBeenCalledWith('guild_plan_set_on_sale', { p_plan_id: V2.pathfinder.id, p_on_sale: true, p_actor: 'a@b.c' });
    expect((await res.json() as any).plan.label).toBe('Pathfinder · ₹4,999 plan · from Dec 2026 (on sale)');
  });

  it('needs a yes or no', async () => {
    (getSupabase as any).mockReturnValue({ rpc: vi.fn() });
    const res = await handleSetGuildPlanOnSale('x', new Request('http://x', { method: 'POST', body: '{}' }), env);
    expect(res.status).toBe(400);
  });
});

describe('handleListGuildPlans', () => {
  it('lists every version in family order with labels, benefits and who holds it', async () => {
    (getSupabase as any).mockReturnValue({
      from: (table: string) => ({
        select: async () => table === 'guild_plans'
          ? { data: [V2.guildmaster, HOST_PERK, ORIGINAL.adventurer, V2.adventurer], error: null }
          : {
              data: [
                { plan_id: ORIGINAL.adventurer.id, status: 'paid', expires_at: '2099-01-01' },
                { plan_id: ORIGINAL.adventurer.id, status: 'paid', expires_at: '2020-01-01' },
                { plan_id: HOST_PERK.id, status: 'paid', expires_at: '2999-12-31' },
                { plan_id: V2.adventurer.id, status: 'pending', expires_at: '2099-01-01' },
              ],
              error: null,
            },
      }),
    });
    const body: any = await (await handleListGuildPlans(env)).json();
    expect(body.plans.map((p: any) => p.id)).toEqual([HOST_PERK.id, ORIGINAL.adventurer.id, V2.adventurer.id, V2.guildmaster.id]);
    const byId = Object.fromEntries(body.plans.map((p: any) => [p.id, p]));
    expect(byId[ORIGINAL.adventurer.id]).toMatchObject({ active_members: 1, sold: true });
    // A pending purchase freezes the version too — someone was quoted it.
    expect(byId[V2.adventurer.id]).toMatchObject({ active_members: 0, sold: true });
    expect(byId[V2.guildmaster.id]).toMatchObject({ active_members: 0, sold: false });
    expect(byId[HOST_PERK.id].label).toBe('Community host perk');
  });
});

describe('handleDeleteGuildPlan', () => {
  function deleteMock(plan: unknown, holders: number) {
    const del = vi.fn(() => ({ eq: async () => ({ error: null }) }));
    (getSupabase as any).mockReturnValue({
      from: (table: string) => table === 'guild_plans'
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: plan, error: null }) }) }), delete: del }
        : { select: () => ({ eq: async () => ({ count: holders, error: null }) }) },
    });
    return del;
  }

  it('deletes a draft nobody bought', async () => {
    const del = deleteMock({ id: 'd', kind: 'member', on_sale: false }, 0);
    expect((await handleDeleteGuildPlan('d', env)).status).toBe(200);
    expect(del).toHaveBeenCalled();
  });

  it('keeps anything someone bought, anything on sale, and the host perk', async () => {
    expect((await handleDeleteGuildPlan('d', (deleteMock({ id: 'd', kind: 'member', on_sale: false }, 3), env))).status).toBe(409);
    expect((await handleDeleteGuildPlan('d', (deleteMock({ id: 'd', kind: 'member', on_sale: true }, 0), env))).status).toBe(400);
    expect((await handleDeleteGuildPlan('h', (deleteMock({ id: 'h', kind: 'community_host', on_sale: false }, 0), env))).status).toBe(400);
  });
});

describe('GET /api/guild-plans', () => {
  it('serves the plans on sale with generated copy, cached for a minute', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [V2.pathfinder, V2.initiate], error: null }) }) }) }),
    });
    const res = await handleGuildPlans(env);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    const body: any = await res.json();
    expect(body.plans.map((p: any) => p.tier)).toEqual(['initiate', 'pathfinder']);
    expect(body.plans[1]).toMatchObject({ price_label: '₹4,999', period_label: '6 months' });
    expect(body.plans[1]).not.toHaveProperty('created_by');
    expect(body.footnote).toMatch(/₹1,000 per event/);
  });

  it('answers 502 rather than an empty list when the plans cannot be read', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: null, error: { message: 'down' } }) }) }) }),
    });
    const res = await handleGuildPlans(env);
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
