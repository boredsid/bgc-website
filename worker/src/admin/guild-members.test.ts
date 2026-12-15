import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from '../supabase';
import { handleUpdateGuildMember } from './guild-members';

function mockEnv() {
  return {
    SUPABASE_URL: 'x',
    SUPABASE_SERVICE_KEY: 'x',
  } as any;
}

function patch(body: Record<string, unknown>) {
  return new Request('http://localhost/api/admin/guild-members/member-1', {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

function buildMock(prior: Record<string, unknown>, capture: { update: Record<string, unknown> | null }) {
  return {
    from: (table: string) => {
      if (table !== 'guild_path_members') return null;
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: prior, error: null }),
          }),
        }),
        update: (row: Record<string, unknown>) => {
          capture.update = row;
          return {
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({ data: { ...prior, ...row }, error: null }),
              }),
            }),
          };
        },
      };
    },
  };
}

describe('handleUpdateGuildMember payment transitions', () => {
  it('requires payment details when marking a positive membership paid', async () => {
    const capture = { update: null };
    (getSupabase as any).mockReturnValue(buildMock({
      id: 'member-1',
      status: 'pending',
      amount: 1000,
      payment_account_id: null,
      paid_at: null,
      payment_method: null,
    }, capture));

    const response = await handleUpdateGuildMember('member-1', patch({ status: 'paid' }), mockEnv());

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'payment_details_required' });
    expect(capture.update).toBeNull();
  });

  it('records the admin when a paid membership receives complete payment details', async () => {
    const capture = { update: null as Record<string, unknown> | null };
    (getSupabase as any).mockReturnValue(buildMock({
      id: 'member-1',
      status: 'pending',
      amount: 1000,
      payment_account_id: null,
      paid_at: null,
      payment_method: null,
    }, capture));

    const response = await handleUpdateGuildMember('member-1', patch({
      status: 'paid',
      payment_account_id: 'account-1',
      paid_at: '2026-07-28',
      payment_method: 'upi',
    }), mockEnv(), 'admin@boardgamecompany.in');

    expect(response.status).toBe(200);
    expect(capture.update).toMatchObject({
      status: 'paid',
      payment_account_id: 'account-1',
      payment_recorded_by: 'admin@boardgamecompany.in',
    });
  });

  it('allows non-payment edits on a legacy paid membership', async () => {
    const capture = { update: null as Record<string, unknown> | null };
    (getSupabase as any).mockReturnValue(buildMock({
      id: 'member-1',
      status: 'paid',
      amount: 1000,
      payment_account_id: null,
      paid_at: null,
      payment_method: null,
    }, capture));

    const response = await handleUpdateGuildMember(
      'member-1',
      patch({ plus_ones_used: 1 }),
      mockEnv(),
    );

    expect(response.status).toBe(200);
    expect(capture.update).toEqual({ plus_ones_used: 1 });
  });
});

describe('handleUpdateGuildMember plan changes (Guild Path v2)', () => {
  function planMock(prior: Record<string, unknown>, plans: Record<string, unknown>, capture: { update: Record<string, unknown> | null }) {
    const base = buildMock(prior, capture);
    return {
      from: (table: string) => table === 'guild_plans'
        ? { select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: plans[id] ?? null, error: null }) }) }) }
        : base.from(table),
    };
  }
  const paidAdventurer = { id: 'member-1', status: 'paid', amount: 2000, tier: 'adventurer', source: 'web', plan_id: 'plan-adventurer-1' };

  it('moves a membership onto a plan on sale, and its tier follows the plan', async () => {
    const capture = { update: null as Record<string, unknown> | null };
    (getSupabase as any).mockReturnValue(planMock(paidAdventurer, {
      'plan-pathfinder-1': { id: 'plan-pathfinder-1', tier: 'pathfinder', kind: 'member', on_sale: true },
    }, capture));
    const res = await handleUpdateGuildMember('member-1', patch({ plan_id: 'plan-pathfinder-1' }), mockEnv());
    expect(res.status).toBe(200);
    expect(capture.update).toEqual({ plan_id: 'plan-pathfinder-1', tier: 'pathfinder' });
  });

  it('refuses a plan that is not on sale', async () => {
    const capture = { update: null as Record<string, unknown> | null };
    (getSupabase as any).mockReturnValue(planMock(paidAdventurer, {
      'plan-old': { id: 'plan-old', tier: 'guildmaster', kind: 'member', on_sale: false },
    }, capture));
    const res = await handleUpdateGuildMember('member-1', patch({ plan_id: 'plan-old' }), mockEnv());
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toBe('Pick a plan that is on sale now.');
    expect(capture.update).toBeNull();
  });

  it("locks a community host's perk", async () => {
    const capture = { update: null as Record<string, unknown> | null };
    (getSupabase as any).mockReturnValue(planMock({ ...paidAdventurer, tier: 'initiate', source: 'community_host', plan_id: 'plan-host' }, {}, capture));
    const res = await handleUpdateGuildMember('member-1', patch({ plan_id: 'plan-pathfinder-1' }), mockEnv());
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toMatch(/Community hosts/);
  });

  it("tolerates an older admin tool sending the same tier, but not a new one without a plan", async () => {
    const capture = { update: null as Record<string, unknown> | null };
    (getSupabase as any).mockReturnValue(planMock(paidAdventurer, {}, capture));
    expect((await handleUpdateGuildMember('member-1', patch({ tier: 'adventurer', plus_ones_used: 0 }), mockEnv())).status).toBe(200);
    expect(capture.update).toEqual({ plus_ones_used: 0 });
    const res = await handleUpdateGuildMember('member-1', patch({ tier: 'guildmaster' }), mockEnv());
    expect(res.status).toBe(400);
    expect((await res.json() as any).error).toMatch(/pick a plan/);
  });
});
