// worker/src/corporate-enquiry-options.ts
// Allowed answers for the /corporate enquiry form and their plain-English labels.
// Hand-copied in src/components/CorporateEnquiryForm.tsx (site) and
// admin/src/lib/corporateEnquiry.ts (admin); keep all three in sync with the
// check constraints in supabase/migrations/043_corporate_enquiries.sql.

export const VENUE_OPTIONS = ['our_office', 'offsite_venue', 'need_venue', 'not_sure'] as const;
export type Venue = (typeof VENUE_OPTIONS)[number];

export const VENUE_LABELS: Record<Venue, string> = {
  our_office: 'At our office',
  offsite_venue: 'At a venue we have booked',
  need_venue: 'We need a venue',
  not_sure: 'Not sure yet',
};

export const BUDGET_OPTIONS = ['under_50k', '50k_1l', '1l_2l', 'over_2l', 'not_sure'] as const;
export type BudgetBand = (typeof BUDGET_OPTIONS)[number];

export const BUDGET_LABELS: Record<BudgetBand, string> = {
  under_50k: 'Under ₹50,000',
  '50k_1l': '₹50,000 – ₹1 lakh',
  '1l_2l': '₹1 – 2 lakh',
  over_2l: 'Over ₹2 lakh',
  not_sure: 'Not sure yet',
};

export const ENQUIRY_STATUSES = ['new', 'contacted', 'proposal_sent', 'won', 'lost', 'junk'] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

export const TEAM_SIZE_MIN = 2;
export const TEAM_SIZE_MAX = 2000;
export const COMPANY_MAX = 120;
export const MESSAGE_MAX = 2000;
export const ADMIN_NOTES_MAX = 4000;
// How far ahead someone can pick a month.
export const MONTHS_AHEAD_MAX = 24;

const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "2027-02-01" → "February 2027"; null → "Not sure yet". */
export function formatPreferredMonth(month: string | null | undefined): string {
  if (!month) return 'Not sure yet';
  const m = /^(\d{4})-(\d{2})/.exec(month);
  if (!m) return month;
  const idx = Number(m[2]) - 1;
  return idx >= 0 && idx < 12 ? `${MONTHS_LONG[idx]} ${m[1]}` : month;
}
