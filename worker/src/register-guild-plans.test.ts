// Guild Path v2: registration prices from the plan a membership was sold under.
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./event-clash', () => ({ findEventClash: vi.fn(async () => null), clashMessage: vi.fn(() => '') }));
vi.mock('./email', () => ({ sendEventRegistrationEmailTracked: vi.fn(async () => ({ ok: true })) }));
vi.mock('./credits', () => ({
  applyCreditsToTotal: vi.fn(async (_s: any, _u: string, total: number) => ({ creditsApplied: 0, finalAmount: total })),
  recordCreditEvent: vi.fn(async () => undefined),
}));
vi.mock('./promos', () => ({
  getApplicablePromo: vi.fn(async () => null),
  consumePromoUses: vi.fn(async () => true),
}));
vi.mock('./replay-client', () => ({ fetchReplayPassStatus: vi.fn(async () => ({ has_pass: false, edition_name: null })) }));

import { getSupabase } from './supabase';
import { handleRegister } from './register';
import { HOST_PERK, ORIGINAL, V2 } from './guild-plans.test-fixtures';

const env = { SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x', UPI_ID: 'x', BGC_SITE_URL: '', ENVIRONMENT: 'production' } as any;

interface Membership { id: string; tier: string; expires_at: string; plus_ones_used: number; source?: string; plan_id?: string; plan?: unknown }

const captured: { row: any; membershipUpdate: any; membershipUpdatedId: string | null } = {
  row: null, membershipUpdate: null, membershipUpdatedId: null,
};

function setup(opts: { price?: number; priorSeats?: number; eventDate?: string; memberships: Membership[] }) {
  captured.row = null;
  captured.membershipUpdate = null;
  captured.membershipUpdatedId = null;
  const priorRegs = opts.priorSeats ? [{ seats: opts.priorSeats }] : [];
  const regChain: any = { eq: () => regChain, neq: async () => ({ data: priorRegs, error: null }) };
  (getSupabase as any).mockReturnValue({
    from: (table: string) => {
      if (table === 'events') {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
            id: 'E1', name: 'Test', date: opts.eventDate ?? '2026-12-20T13:00:00Z', venue_name: 'V', venue_area: null,
            price: opts.price ?? 500, capacity: 20, custom_questions: [], price_includes: null,
            is_published: true, guild_path_exclusive: false, replay_pass_free: false,
          }, error: null }) }) }) }),
        };
      }
      if (table === 'registrations') {
        return {
          select: () => regChain,
          insert: (row: any) => {
            captured.row = row;
            return { select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) };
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
          select: () => ({ eq: () => ({ eq: () => ({ gte: (_col: string, cutoff: string) => ({
            order: async () => ({ data: opts.memberships.filter((m) => m.expires_at >= cutoff), error: null }),
          }) }) }) }),
          update: (patch: any) => {
            captured.membershipUpdate = patch;
            return { eq: async (_c: string, id: string) => { captured.membershipUpdatedId = id; return { error: null }; } };
          },
        };
      }
      if (table === 'leads') {
        const chain: any = { eq: () => chain, is: () => chain, then: (r: any) => r({ error: null }) };
        return { update: () => chain };
      }
      return null;
    },
  });
}

async function register(seats: number) {
  const res = await handleRegister(
    new Request('https://api.boardgamecompany.in/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Ana', phone: '9876543210', email: 'a@b.com',
        seats, custom_answers: {}, payment_status: 'pending',
      }),
    }),
    env,
    { waitUntil: () => {} } as any,
  );
  expect(res.status).toBe(200);
  return captured.row;
}

const member = (plan: any, extra: Partial<Membership> = {}): Membership => ({
  id: `M-${plan.id}`, tier: plan.tier, expires_at: '2027-06-01', plus_ones_used: 0, plan_id: plan.id, plan, ...extra,
});

beforeEach(() => vi.clearAllMocks());

describe('registration on Guild Path v2 plans', () => {
  it('a new ₹999 Initiate gets their own seat free and no tag-along', async () => {
    setup({ memberships: [member(V2.initiate)] });
    const row = await register(2);
    expect(row.total_amount).toBe(500);
    expect(row.discount_applied).toBe('initiate');
    expect(row.guild_member_id).toBe('M-plan-initiate-2');
    expect(row.plus_ones_consumed).toBe(0);
    expect(captured.membershipUpdate).toBeNull();
  });

  it('a Pathfinder brings both tag-alongs to one event, and they come off that membership', async () => {
    setup({ memberships: [member(V2.pathfinder)] });
    const row = await register(3);
    expect(row.total_amount).toBe(0);
    expect(row.payment_status).toBe('confirmed');
    expect(row.plus_ones_consumed).toBe(2);
    expect(captured.membershipUpdatedId).toBe('M-plan-pathfinder-1');
    expect(captured.membershipUpdate).toEqual({ plus_ones_used: 2 });
  });

  it('the Guild Path covers up to ₹1,000 of each seat; the member pays the rest', async () => {
    setup({ price: 1400, memberships: [member(V2.adventurer)] });
    const row = await register(2);
    expect(row.total_amount).toBe(800);
    expect(row.plus_ones_consumed).toBe(1);
  });

  it('an original Guildmaster keeps the 5 tag-alongs they bought', async () => {
    setup({ memberships: [member(ORIGINAL.guildmaster, { plus_ones_used: 4 })] });
    const row = await register(3);
    // Own seat + 1 remaining tag-along free; the third seat is paid.
    expect(row.total_amount).toBe(500);
    expect(captured.membershipUpdate).toEqual({ plus_ones_used: 5 });
  });

  it('an original Initiate is still 20% off their seat and 10% off the second', async () => {
    setup({ memberships: [member(ORIGINAL.initiate)] });
    expect((await register(2)).total_amount).toBe(850);
  });

  it('a host who buys the new Initiate is charged on it, not on the 20% host perk', async () => {
    setup({
      memberships: [
        member(HOST_PERK, { id: 'M-host', expires_at: '2999-12-31', source: 'community_host' }),
        member(V2.initiate, { expires_at: '2027-01-20' }),
      ],
    });
    const row = await register(1);
    expect(row.total_amount).toBe(0);
    expect(row.guild_member_id).toBe('M-plan-initiate-2');
  });

  it('a host with only the perk still gets 20% off', async () => {
    setup({ memberships: [member(HOST_PERK, { id: 'M-host', expires_at: '2999-12-31', source: 'community_host' })] });
    const row = await register(1);
    expect(row.total_amount).toBe(400);
    expect(row.guild_member_id).toBe('M-host');
  });

  it('records no membership for a non-member', async () => {
    setup({ memberships: [] });
    const row = await register(1);
    expect(row.total_amount).toBe(500);
    expect(row.guild_member_id).toBeNull();
    expect(row.discount_applied).toBeNull();
  });

  it('does not apply a membership that expires before the event date', async () => {
    setup({
      eventDate: '2027-01-04T13:00:00Z',
      memberships: [member(V2.adventurer, { expires_at: '2026-12-31' })],
    });
    const row = await register(1);
    expect(row.total_amount).toBe(500);
    expect(row.guild_member_id).toBeNull();
    expect(row.discount_applied).toBeNull();
  });

  it('allows early booking for a January event when membership expires after the event date', async () => {
    setup({
      eventDate: '2027-01-04T13:00:00Z',
      memberships: [member(V2.adventurer, { expires_at: '2027-04-01' })],
    });
    const row = await register(1);
    expect(row.total_amount).toBe(0);
    expect(row.discount_applied).toBe('adventurer');
  });
});
