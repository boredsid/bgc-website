import { describe, it, expect } from 'vitest';
import { membershipExpiry, membershipTermMonths } from './guildTerm';

describe('membershipTermMonths', () => {
  it("uses the term of the plan the member bought", () => {
    expect(membershipTermMonths({ tier: 'initiate', plan: { term_months: 1 } })).toBe(1);
    expect(membershipTermMonths({ tier: 'pathfinder', plan: { term_months: 6 } })).toBe(6);
    expect(membershipTermMonths({ tier: 'adventurer', plan: { term_months: 3 } })).toBe(3);
  });

  it('falls back to what the original plans sold when a row has no plan', () => {
    expect(membershipTermMonths({ tier: 'initiate' })).toBe(3);
    expect(membershipTermMonths({ tier: 'guildmaster', plan: null })).toBe(12);
  });

  it('falls back to the shortest term sold for anything unrecognised', () => {
    expect(membershipTermMonths({ tier: 'wanderer' })).toBe(1);
    expect(membershipTermMonths(null)).toBe(1);
  });
});

describe('membershipExpiry', () => {
  it('gives Adventurer three months, not six', () => {
    // The row that surfaced the old drift: this used to come out as 2027-02-07.
    expect(membershipExpiry('2026-08-11', 3)).toBe('2026-11-11');
  });

  it('dates every term the same way the purchase flow does', () => {
    expect(membershipExpiry('2026-08-11', 1)).toBe('2026-09-11');
    expect(membershipExpiry('2026-08-11', 6)).toBe('2027-02-11');
    expect(membershipExpiry('2026-08-11', 12)).toBe('2027-08-11');
  });

  it('lands on the same day of the month across a year boundary', () => {
    expect(membershipExpiry('2026-12-01', 3)).toBe('2027-03-01');
  });

  it('ends a month early rather than spilling into the next one', () => {
    expect(membershipExpiry('2027-01-31', 1)).toBe('2027-02-28');
    expect(membershipExpiry('2028-01-31', 1)).toBe('2028-02-29');
    expect(membershipExpiry('2027-03-31', 1)).toBe('2027-04-30');
    expect(membershipExpiry('2026-11-30', 3)).toBe('2027-02-28');
  });

  it('returns nothing for a start date that was left blank or malformed', () => {
    expect(membershipExpiry('', 3)).toBe('');
    expect(membershipExpiry('not-a-date', 3)).toBe('');
  });
});
