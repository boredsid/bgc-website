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
});
