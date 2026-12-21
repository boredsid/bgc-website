import { describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./credits', () => ({ getUserBalance: vi.fn(async () => 0) }));
vi.mock('./promos', () => ({ getActivePromo: vi.fn(async () => null) }));

import { getSupabase } from './supabase';
import { handleLookupPhone } from './lookup-phone';
import { HOST_PERK, ORIGINAL, V2 } from './guild-plans.test-fixtures';

function lookup(memberships: unknown[]) {
  (getSupabase as any).mockReturnValue({
    from: (table: string) => table === 'users'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'U1', name: 'Ana', email: 'a@b.c', is_community_host: false }, error: null }) }) }) }
      : { select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({ order: async () => ({ data: memberships, error: null }) }) }) }) }) },
  });
  return handleLookupPhone(
    new Request('http://x/api/lookup-phone', { method: 'POST', body: JSON.stringify({ phone: '9876543210' }) }),
    {} as any,
  ).then((r) => r.json() as Promise<any>);
}

const row = (plan: any, extra: Record<string, unknown> = {}) => ({
  id: 'M1', tier: plan.tier, expires_at: '2027-06-01', plus_ones_used: 0, plan_id: plan.id, plan, ...extra,
});

describe('lookup-phone membership', () => {
  it("describes a v2 plan by its numbers, so the form never needs the plan's terms", async () => {
    const out = await lookup([row(V2.pathfinder, { plus_ones_used: 1 })]);
    expect(out.membership).toMatchObject({
      isMember: true,
      tier: 'pathfinder',
      label: 'Pathfinder',
      discount: 'free',
      plus_ones_remaining: 1,
      benefits: { event_discount_percent: 100, seat_discount_cap: 1000, tag_along: { kind: 'allowance', remaining: 1 } },
    });
  });

  it('keeps the pre-v2 fields meaningful for an older copy of the site', async () => {
    expect((await lookup([row(V2.initiate)])).membership).toMatchObject({ discount: 'free', plus_ones_remaining: 0 });
    expect((await lookup([row(ORIGINAL.guildmaster, { plus_ones_used: 2 })])).membership).toMatchObject({ discount: 'free', plus_ones_remaining: 3 });
    expect((await lookup([row(ORIGINAL.initiate)])).membership).toMatchObject({
      discount: '20',
      plus_ones_remaining: 0,
      benefits: { event_discount_percent: 20, tag_along: { kind: 'second_seat', percent: 10 } },
    });
  });

  it('names the community host perk', async () => {
    const out = await lookup([row(HOST_PERK, { source: 'community_host', expires_at: '2999-12-31', never_expires: true })]);
    expect(out.membership).toMatchObject({ label: 'Community host perk', discount: '20', never_expires: true });
  });

  it('reports no membership plainly', async () => {
    const out = await lookup([]);
    expect(out.membership).toMatchObject({ isMember: false, tier: null, discount: null, label: null, benefits: null });
  });

  it('checks membership expiry against the event date when event_id is provided', async () => {
    let checkedDate: string | null = null;
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'users') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'U1', name: 'Ana', email: 'a@b.c', is_community_host: false }, error: null }) }) }) };
        }
        if (table === 'events') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { date: '2027-01-04T13:00:00Z', replay_pass_free: false }, error: null }),
                neq: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        if (table === 'registrations') {
          const chain: any = { eq: () => chain, neq: async () => ({ data: [], error: null }) };
          return { select: () => chain };
        }
        if (table === 'guild_path_members') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  gte: (_col: string, val: string) => {
                    checkedDate = val;
                    // Membership expiring Dec 31 is filtered out by expires_at >= '2027-01-04'
                    const all = [row(V2.adventurer, { expires_at: '2026-12-31' })];
                    return { order: async () => ({ data: all.filter((m) => m.expires_at >= val), error: null }) };
                  },
                }),
              }),
            }),
          };
        }
        return { select: () => ({ eq: () => ({ neq: async () => ({ data: [], error: null }) }) }) };
      },
    });

    const out: any = await handleLookupPhone(
      new Request('http://x/api/lookup-phone', { method: 'POST', body: JSON.stringify({ phone: '9876543210', event_id: 'E-jan' }) }),
      {} as any,
    ).then((r) => r.json());

    expect(checkedDate).toBe('2027-01-04');
    expect(out.membership.isMember).toBe(false);
  });
});
