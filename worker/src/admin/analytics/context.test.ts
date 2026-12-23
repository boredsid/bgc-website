import { describe, expect, it } from 'vitest';
import { buildSystemInstructions } from './context';
import { validateReadOnlySql } from './sql-guard';

const instructions = buildSystemInstructions(
  { venues: [], financeCategories: [], financeAccounts: [], guildPlans: [] },
  new Date('2026-12-23T06:00:00Z'),
);

describe('Ask AI instructions', () => {
  it('pins the Guild Path definitions so repeated questions use the same rules', () => {
    for (const term of ['*Members*', '*Counting people*', '*First-time*', '*Savings*', '*How often they came*']) {
      expect(instructions).toContain(term);
    }
    expect(instructions).toContain("`status = 'paid' AND is_host_perk = false`");
  });

  it('pins revenue, new vs returning attendees and regulars', () => {
    expect(instructions).toContain('DEFAULT: plain "revenue"');
    expect(instructions).toContain('**New vs returning attendees:**');
    expect(instructions).toContain('Leave out free host seats (`r.is_community_host = false`)');
  });

  it('only teaches example queries that the read-only guard accepts', () => {
    const examples = instructions
      .split('## GOLD SQL EXAMPLES')[1]
      .split('## RESPONSE PROTOCOL')[0]
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^(SELECT|WITH)\s/.test(line));

    expect(examples).toHaveLength(8);
    for (const sql of examples) expect(validateReadOnlySql(sql)).toEqual({ ok: true, sql });
  });
});
