import { describe, it, expect } from 'vitest';
import { flattenGuildMembers, type GuildRow } from './export-guild';
import { ORIGINAL, V2 } from '../guild-plans.test-fixtures';

describe('flattenGuildMembers', () => {
  const rows: GuildRow[] = [
    {
      id: 'g1', user_id: 'u1', tier: 'adventurer', status: 'paid',
      starts_at: '2026-01-01', expires_at: '2027-01-01',
      plus_ones_used: 2, source: 'web', plan: ORIGINAL.adventurer,
      users: { name: 'Alice', phone: '9876500001', email: 'a@x.com' },
    },
    {
      id: 'g2', user_id: 'u2', tier: 'initiate', status: 'pending',
      starts_at: null, expires_at: null,
      plus_ones_used: 0, source: null,
      users: { name: 'Bob', phone: '9876500002', email: null },
    },
  ];

  it('returns the documented header order', () => {
    const { headers } = flattenGuildMembers(rows);
    expect(headers).toEqual(['name', 'phone', 'email', 'tier', 'plan', 'status', 'starts_at', 'expires_at', 'plus_ones_used', 'source']);
  });

  it('flattens joined user fields and member fields', () => {
    const { rows: out } = flattenGuildMembers(rows);
    expect(out[0]).toEqual({
      name: 'Alice', phone: '9876500001', email: 'a@x.com',
      tier: 'adventurer', plan: 'Adventurer · ₹2,000 plan · from Apr 2026', status: 'paid',
      starts_at: '2026-01-01', expires_at: '2027-01-01',
      plus_ones_used: 2, source: 'web',
    });
  });

  it('names which version of a plan someone holds, and leaves it blank when unknown', () => {
    const v2: GuildRow[] = [{ ...rows[0], tier: 'pathfinder', plan: V2.pathfinder }];
    expect(flattenGuildMembers(v2).rows[0].plan).toBe('Pathfinder · ₹4,999 plan · from Dec 2026 (on sale)');
    expect(flattenGuildMembers([rows[1]]).rows[0].plan).toBe('');
  });

  it('handles missing user joins gracefully (null name/email, empty phone)', () => {
    const orphan: GuildRow[] = [{ ...rows[1], users: null }];
    const out = flattenGuildMembers(orphan).rows[0];
    expect(out.name).toBe('');
    expect(out.email).toBe('');
    expect(out.phone).toBe('');
  });
});
