// The /corporate form (site) and the Enquiries page (admin) hand-copy the
// Worker's answer lists and labels. This checks all three agree.
import { describe, expect, it } from 'vitest';
import * as worker from './corporate-enquiry-options';
import * as site from '../../src/lib/corporate-enquiry-options';
import * as admin from '../../admin/src/lib/corporateEnquiry';

describe('corporate enquiry options: Worker, site and admin agree', () => {
  it('offers the same venues with the same labels', () => {
    expect(site.VENUES.map((v) => v.value)).toEqual([...worker.VENUE_OPTIONS]);
    for (const v of site.VENUES) expect(v.label).toBe(worker.VENUE_LABELS[v.value]);
    expect(admin.VENUE_LABELS).toEqual(worker.VENUE_LABELS);
  });

  it('offers the same budgets with the same labels', () => {
    expect(site.BUDGETS.map((b) => b.value)).toEqual([...worker.BUDGET_OPTIONS]);
    for (const b of site.BUDGETS) expect(b.label).toBe(worker.BUDGET_LABELS[b.value]);
    expect(admin.BUDGET_LABELS).toEqual(worker.BUDGET_LABELS);
  });

  it('uses the same team size limits', () => {
    expect(site.TEAM_SIZE_MIN).toBe(worker.TEAM_SIZE_MIN);
    expect(site.TEAM_SIZE_MAX).toBe(worker.TEAM_SIZE_MAX);
  });

  it('knows the same stages and formats months the same way', () => {
    expect(admin.ENQUIRY_STAGES.map((s) => s.value)).toEqual([...worker.ENQUIRY_STATUSES]);
    for (const m of ['2027-02-01', '2026-12-01', null]) {
      expect(admin.formatPreferredMonth(m)).toBe(worker.formatPreferredMonth(m));
    }
  });
});
