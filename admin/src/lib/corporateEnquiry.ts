// Labels for enquiries from the /corporate form. Hand-copied from
// worker/src/corporate-enquiry-options.ts; worker/src/corporate-enquiry-parity.test.ts
// checks the copies match.
import type { ChipTone } from '@/components/fr';

export type EnquiryStatus = 'new' | 'contacted' | 'proposal_sent' | 'won' | 'lost' | 'junk';
export type EnquiryVenue = 'our_office' | 'offsite_venue' | 'need_venue' | 'not_sure';
export type EnquiryBudget = 'under_50k' | '50k_1l' | '1l_2l' | 'over_2l' | 'not_sure';

export interface CorporateEnquiry {
  id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  team_size: number;
  preferred_month: string | null;
  venue: EnquiryVenue;
  budget_band: EnquiryBudget;
  message: string | null;
  source: string | null;
  status: EnquiryStatus;
  admin_notes: string | null;
  created_at: string;
  updated_at: string;
}

export const VENUE_LABELS: Record<EnquiryVenue, string> = {
  our_office: 'At our office',
  offsite_venue: 'At a venue we have booked',
  need_venue: 'We need a venue',
  not_sure: 'Not sure yet',
};

export const BUDGET_LABELS: Record<EnquiryBudget, string> = {
  under_50k: 'Under ₹50,000',
  '50k_1l': '₹50,000 – ₹1 lakh',
  '1l_2l': '₹1 – 2 lakh',
  over_2l: 'Over ₹2 lakh',
  not_sure: 'Not sure yet',
};

/** The same venues, said about them and not by them. "Not sure" says nothing worth reading. */
const VENUE_SHORT: Record<EnquiryVenue, string> = {
  our_office: 'At their office',
  offsite_venue: 'At a venue they’ve booked',
  need_venue: 'Needs a venue',
  not_sure: '',
};

/** "February 2027 · At their office · ₹1 – 2 lakh", leaving out whatever they weren't sure about. */
export function enquirySummary(e: Pick<CorporateEnquiry, 'preferred_month' | 'venue' | 'budget_band'>): string {
  return [
    e.preferred_month ? formatPreferredMonth(e.preferred_month) : '',
    VENUE_SHORT[e.venue],
    e.budget_band === 'not_sure' ? '' : BUDGET_LABELS[e.budget_band],
  ].filter(Boolean).join(' · ') || 'No month, venue or budget picked yet.';
}

/** Stages in the order an enquiry moves through them. */
export const ENQUIRY_STAGES: { value: EnquiryStatus; label: string; tone: ChipTone }[] = [
  { value: 'new', label: 'New', tone: 'pending' },
  { value: 'contacted', label: 'Contacted', tone: 'teal' },
  { value: 'proposal_sent', label: 'Proposal sent', tone: 'neutral' },
  { value: 'won', label: 'Booked', tone: 'confirmed' },
  { value: 'lost', label: 'Not going ahead', tone: 'cancelled' },
  { value: 'junk', label: 'Junk or spam', tone: 'draft' },
];

export function stageMeta(status: EnquiryStatus) {
  return ENQUIRY_STAGES.find((s) => s.value === status) ?? ENQUIRY_STAGES[0];
}

export const OPEN_STAGES: EnquiryStatus[] = ['new', 'contacted', 'proposal_sent'];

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

/** When it came in, in Bangalore time: "21 Dec, 3:05 pm". */
export function formatReceived(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

export function enquiryWhatsappMessage(e: Pick<CorporateEnquiry, 'name' | 'company'>): string {
  const first = e.name.trim().split(/\s+/)[0] || e.name;
  return `Hi ${first}, this is Board Game Company. Thanks for your enquiry about a game event for ${e.company}!`;
}

export function enquiryMailto(e: Pick<CorporateEnquiry, 'email' | 'company'>): string {
  return `mailto:${e.email}?subject=${encodeURIComponent(`Your game event for ${e.company}`)}`;
}
