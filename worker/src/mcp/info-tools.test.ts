import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('../credits', () => ({ getUserBalance: vi.fn(async () => 150) }));

import { getSupabase } from '../supabase';
import { infoTools } from './info-tools';
import { V2 } from '../guild-plans.test-fixtures';

const env = { UPI_ID: 'bgc@upi', BGC_SITE_URL: 'https://boardgamecompany.in' } as any;
const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;

function tool(name: string) {
  const t = infoTools.find((t) => t.name === name);
  if (!t) throw new Error(`missing tool ${name}`);
  return t;
}

describe('get_community_links', () => {
  it('returns all community links and the cancellation contact', async () => {
    const out = await tool('get_community_links').handler({}, env, ctx) as any;
    expect(out.whatsapp_group).toBe('https://chat.whatsapp.com/GL1h4jipksfCW4vm7OtZjp');
    expect(out.instagram).toBe('https://instagram.com/boardgamecompany');
    expect(out.discord).toBe('https://discord.gg/7ck6U59UuJ');
    expect(out.website).toBe('https://boardgamecompany.in');
    expect(out.admin_contact_whatsapp).toBe('https://wa.me/919606598024');
    expect(out.admin_contact_phone).toBe('+91 96065 98024');
    expect(out.cancellations).toContain('wa.me/919606598024');
  });
});

function plansOnSaleMock(plans: unknown[] | null, promo: unknown = null) {
  return {
    from: (table: string) => {
      if (table === 'guild_promos') {
        return {
          select: () => ({
            eq: () => ({
              lte: () => ({
                gte: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({ data: promo, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table !== 'guild_plans') throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            eq: async () => (plans ? { data: plans, error: null } : { data: null, error: { message: 'down' } }),
          }),
        }),
      };
    },
  };
}

describe('get_guild_info', () => {
  it('returns the plans on sale, in tier order, read from the plans table', async () => {
    (getSupabase as any).mockReturnValue(plansOnSaleMock([V2.guildmaster, V2.initiate, V2.pathfinder, V2.adventurer]));
    const out = await tool('get_guild_info').handler({}, env, ctx) as any;
    expect(out.tiers.map((t: any) => t.key)).toEqual(['initiate', 'adventurer', 'pathfinder', 'guildmaster']);
    const byKey = Object.fromEntries(out.tiers.map((t: any) => [t.key, t]));
    expect(byKey.initiate.price_inr).toBe(999);
    expect(byKey.pathfinder.price_inr).toBe(4999);
    expect(byKey.pathfinder.period).toBe('6 months');
    expect(byKey.pathfinder.benefits).toContain('Flat 50% off for REPLAY passes');
    expect(byKey.initiate.period).toBe('1 month');
    expect(out.note).toBe('All tiers are applicable for a maximum ticket price of ₹1,000 per event and are inclusive of cover charges.');
    expect(out.purchase_url).toBe('https://boardgamecompany.in/guild-path');
  });

  it('surfaces active site-wide promo discounts and deferred start dates', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-22T10:00:00Z'));
      (getSupabase as any).mockReturnValue(
        plansOnSaleMock([V2.adventurer], {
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
        }),
      );
      const out = await tool('get_guild_info').handler({}, env, ctx) as any;
      expect(out.active_promo).toMatchObject({
        name: 'Holiday Sale',
        membership_starts_at: '2027-01-01',
      });
      expect(out.tiers[0]).toMatchObject({
        price_inr: 1999,
        original_price_inr: 2499,
        discount_label: '20% OFF',
        starts_at: '2027-01-01',
        expires_at_preview: '2027-04-01',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('points at the website when the plans cannot be loaded', async () => {
    (getSupabase as any).mockReturnValue(plansOnSaleMock(null));
    await expect(tool('get_guild_info').handler({}, env, ctx)).rejects.toThrow(/boardgamecompany\.in\/guild-path/);
  });
});

describe('my_status', () => {
  it('rejects an invalid phone with a friendly message', async () => {
    await expect(tool('my_status').handler({ phone: '12345' }, env, ctx))
      .rejects.toThrow(/valid Indian phone/i);
  });

  it('reports found=false for an unknown phone', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
    });
    const out = await tool('my_status').handler({ phone: '9876543210' }, env, ctx) as any;
    expect(out.found).toBe(false);
  });

  it('returns registrations, membership, waitlist, and credit balance', async () => {
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'users') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
            data: { id: 'U1', name: 'Asha', email: 'a@b.com' } }) }) }) };
        }
        if (table === 'registrations') {
          return { select: () => ({ eq: () => ({ neq: async () => ({ data: [
            { seats: 2, total_amount: 900, payment_status: 'confirmed',
              events: { name: 'Catan Night', date: '2099-01-15', end_date: null, is_all_day: false,
                ends_at: '2099-01-15', venue_name: 'Dice District' } },
            { seats: 1, total_amount: 500, payment_status: 'pending',
              events: { name: 'Old Event', date: '2001-01-01', end_date: null, is_all_day: false,
                ends_at: '2001-01-01', venue_name: 'X' } },
          ] }) }) }) };
        }
        if (table === 'guild_path_members') {
          return { select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({
            order: async () => ({ data: [{ tier: 'adventurer', expires_at: '2099-12-31', plus_ones_used: 0 }], error: null }),
          }) }) }) }) };
        }
        if (table === 'leads') {
          return { select: () => ({ eq: () => ({ not: () => ({ is: async () => ({ data: [
            { seats: 2, waitlist_at: '2026-07-01T00:00:00Z',
              events: { name: 'Full House Night', date: '2099-02-01', end_date: null, is_all_day: false,
                ends_at: '2099-02-01' } },
          ] }) }) }) }) };
        }
        return null;
      },
    });

    const out = await tool('my_status').handler({ phone: '9876543210' }, env, ctx) as any;
    expect(out.found).toBe(true);
    expect(out.name).toBe('Asha');
    expect(out.upcoming_registrations).toHaveLength(1); // past event filtered out
    expect(out.upcoming_registrations[0].event).toBe('Catan Night');
    expect(out.upcoming_registrations[0].payment_status).toBe('confirmed');
    expect(out.guild_membership.tier).toBe('adventurer');
    expect(out.waitlist).toHaveLength(1);
    expect(out.credit_balance_inr).toBe(150);
  });

  it('drops an event right after Bangalore midnight instead of waiting for UTC midnight', async () => {
    vi.useFakeTimers();
    try {
      // 01:00 IST on 22 Dec is still 21 Dec in UTC (19:30Z).
      vi.setSystemTime(new Date('2026-12-22T01:00:00+05:30'));
      (getSupabase as any).mockReturnValue({
        from: (table: string) => {
          if (table === 'users') {
            return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
              data: { id: 'U1', name: 'Asha', email: 'a@b.com' } }) }) }) };
          }
          if (table === 'registrations') {
            return { select: () => ({ eq: () => ({ neq: async () => ({ data: [
              { seats: 1, total_amount: 500, payment_status: 'confirmed',
                events: { name: 'Yesterday Night', date: '2026-12-21T18:00:00+05:30', end_date: null, is_all_day: false,
                  ends_at: '2026-12-21T23:59:59+05:30', venue_name: 'Dice District' } },
              { seats: 1, total_amount: 500, payment_status: 'confirmed',
                events: { name: 'Today Night', date: '2026-12-22T18:00:00+05:30', end_date: null, is_all_day: false,
                  ends_at: '2026-12-22T23:59:59+05:30', venue_name: 'Dice District' } },
            ] }) }) }) };
          }
          if (table === 'guild_path_members') {
            return { select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({
              order: async () => ({ data: [], error: null }),
            }) }) }) }) };
          }
          if (table === 'leads') {
            return { select: () => ({ eq: () => ({ not: () => ({ is: async () => ({ data: [] }) }) }) }) };
          }
          return null;
        },
      });

      const out = await tool('my_status').handler({ phone: '9876543210' }, env, ctx) as any;
      expect(out.upcoming_registrations.map((r: any) => r.event)).toEqual(['Today Night']);
    } finally {
      vi.useRealTimers();
    }
  });
});
