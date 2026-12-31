// worker/src/corporate-lead-options.ts
// What an admin can pick on a corporate lead, with plain-English labels.
// Hand-copied in admin/src/lib/corporateLead.ts; corporate-lead-parity.test.ts
// checks the two agree. The values must match the check constraints in
// supabase/migrations/055_corporate_leads.sql. What the website form asks
// (venue, budget, team size) is in corporate-enquiry-options.ts.

export const LEAD_DIRECTIONS = ['inbound', 'outbound'] as const;
export type LeadDirection = (typeof LEAD_DIRECTIONS)[number];

export const LEAD_STATUSES = ['new', 'contacted', 'talking', 'proposal_sent', 'won', 'lost', 'junk'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const STAGE_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  talking: 'In conversation',
  proposal_sent: 'Proposal sent',
  won: 'Booked',
  lost: 'Not going ahead',
  junk: 'Junk',
};

export const LEAD_CHANNELS = [
  'website', 'email', 'whatsapp', 'phone', 'linkedin', 'instagram', 'referral', 'in_person', 'other',
] as const;
export type LeadChannel = (typeof LEAD_CHANNELS)[number];

export const CHANNEL_LABELS: Record<LeadChannel, string> = {
  website: 'Website form',
  email: 'Email',
  whatsapp: 'WhatsApp',
  phone: 'Phone call',
  linkedin: 'LinkedIn',
  instagram: 'Instagram',
  referral: 'Introduction',
  in_person: 'Met in person',
  other: 'Another way',
};

export const COMPANY_TYPES = ['startup', 'vc_fund', 'community', 'workspace', 'agency', 'other'] as const;
export type CompanyType = (typeof COMPANY_TYPES)[number];

export const COMPANY_TYPE_LABELS: Record<CompanyType, string> = {
  startup: 'Startup',
  vc_fund: 'VC fund',
  community: 'Community',
  workspace: 'Workspace',
  agency: 'Agency',
  other: 'Something else',
};

export const CLOSED_REASONS = ['no_reply', 'not_now', 'budget', 'someone_else', 'not_a_fit'] as const;
export type ClosedReason = (typeof CLOSED_REASONS)[number];

export const REASON_LABELS: Record<ClosedReason, string> = {
  no_reply: 'No reply',
  not_now: 'Not now',
  budget: 'Budget',
  someone_else: 'Went with someone else',
  not_a_fit: 'Not a fit',
};

/** What an admin can log. 'added' and 'enquiry' also appear in a lead's history. */
export const LOG_KINDS = ['wrote', 'replied', 'proposal', 'booked', 'closed', 'reopened', 'junk', 'note', 'follow_up'] as const;
export type LogKind = (typeof LOG_KINDS)[number];

/** Days until the next follow-up, unless the admin picks another date. */
export const FOLLOW_UP_DAYS = { wrote: 7, replied: 3, proposal: 5, reopened: 3 } as const;

/** The first message and two follow-ups. After that, Admin suggests closing. */
export const SUGGEST_CLOSE_AFTER = 3;

/** How far ahead a follow-up or an event can be. */
export const DAYS_AHEAD_MAX = 730;
export const NOTE_MAX = 4000;
