// Answers offered by the /corporate enquiry form. Hand-copied from
// worker/src/corporate-enquiry-options.ts; worker/src/corporate-enquiry-parity.test.ts
// checks the copies match.

export const VENUES = [
  { value: 'our_office', label: 'At our office' },
  { value: 'offsite_venue', label: 'At a venue we have booked' },
  { value: 'need_venue', label: 'We need a venue' },
  { value: 'not_sure', label: 'Not sure yet' },
] as const;

export const BUDGETS = [
  { value: 'under_50k', label: 'Under ₹50,000' },
  { value: '50k_1l', label: '₹50,000 – ₹1 lakh' },
  { value: '1l_2l', label: '₹1 – 2 lakh' },
  { value: 'over_2l', label: 'Over ₹2 lakh' },
  { value: 'not_sure', label: 'Not sure yet' },
] as const;

export const TEAM_SIZE_MIN = 2;
export const TEAM_SIZE_MAX = 2000;

export type Venue = (typeof VENUES)[number]['value'];
export type Budget = (typeof BUDGETS)[number]['value'];
