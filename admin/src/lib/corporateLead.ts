// Corporate leads: labels, which list a lead belongs in, and how it reads in a row.
// The labels are hand-copied from worker/src/corporate-lead-options.ts and
// worker/src/corporate-enquiry-options.ts; worker/src/corporate-lead-parity.test.ts
// checks the copies match.
import type { ChipTone } from '@/components/fr';
import { formatInr } from './currency';
import { todayIstYmd } from './guildPlan';
import { timeAgo } from './instagram';
import { formatPhoneDisplay } from './whatsapp';

export type LeadDirection = 'inbound' | 'outbound';
export type LeadStatus = 'new' | 'contacted' | 'talking' | 'proposal_sent' | 'won' | 'lost' | 'junk';
export type LeadChannel = 'website' | 'email' | 'whatsapp' | 'phone' | 'linkedin' | 'instagram' | 'referral' | 'in_person' | 'other';
export type CompanyType = 'startup' | 'vc_fund' | 'community' | 'workspace' | 'agency' | 'other';
export type ClosedReason = 'no_reply' | 'not_now' | 'budget' | 'someone_else' | 'not_a_fit';
export type LeadVenue = 'our_office' | 'offsite_venue' | 'need_venue' | 'not_sure';
export type LeadBudget = 'under_50k' | '50k_1l' | '1l_2l' | 'over_2l' | 'not_sure';
export type LogKind = 'wrote' | 'replied' | 'proposal' | 'booked' | 'closed' | 'reopened' | 'junk' | 'note' | 'follow_up';

/** Someone we talk to at the company. With no name, `role` is who to look for. */
export interface LeadContact {
  id: string;
  name: string | null;
  role: string | null;
  email: string | null;
  phone: string | null;
  is_main: boolean;
  created_at: string;
}

export interface CorporateLead {
  id: string;
  direction: LeadDirection;
  channel: LeadChannel;
  source: string | null;
  company: string;
  company_type: CompanyType | null;
  website: string | null;
  /** The main contact first. The four fields after this are a copy of that one. */
  contacts: LeadContact[];
  contact_name: string | null;
  contact_role: string | null;
  email: string | null;
  phone: string | null;
  team_size: number | null;
  preferred_month: string | null;
  venue: LeadVenue;
  budget_band: LeadBudget;
  message: string | null;
  why_now: string | null;
  mention: string | null;
  research_url: string | null;
  status: LeadStatus;
  closed_reason: ClosedReason | null;
  amount_inr: number | null;
  event_date: string | null;
  next_follow_up_on: string | null;
  last_contacted_at: string | null;
  replied_at: string | null;
  unanswered_count: number;
  enquired_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  past_client: { events: number; last_event_date: string } | null;
}

export interface LeadHistoryEntry {
  id: string;
  action_id: string;
  kind: LogKind | 'added' | 'enquiry';
  channel: LeadChannel | null;
  body: string | null;
  details: {
    from?: LeadStatus;
    to?: LeadStatus;
    amount_inr?: number;
    event_date?: string;
    reason?: ClosedReason;
    follow_up_on?: string;
    form?: Partial<Pick<CorporateLead, 'company' | 'contact_name' | 'email' | 'phone' | 'team_size' | 'preferred_month' | 'venue' | 'budget_band' | 'message' | 'source'>>;
    /** Who it was with, as they were called then. Missing on older entries. */
    contact?: { id: string; name?: string };
    /** The form came from someone who wasn't on the lead yet. */
    contact_added?: boolean;
    /** What the form replaced. */
    previous_contact?: { name?: string; role?: string; email?: string; phone?: string };
  };
  happened_at: string;
  created_by: string | null;
  created_at: string;
}

// ---------- Labels ----------

export const STAGE_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  talking: 'In conversation',
  proposal_sent: 'Proposal sent',
  won: 'Booked',
  lost: 'Not going ahead',
  junk: 'Junk',
};

const STAGE_TONES: Record<LeadStatus, ChipTone> = {
  new: 'pending',
  contacted: 'neutral',
  talking: 'teal',
  proposal_sent: 'teal',
  won: 'confirmed',
  lost: 'draft',
  junk: 'draft',
};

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

export const COMPANY_TYPE_LABELS: Record<CompanyType, string> = {
  startup: 'Startup',
  vc_fund: 'VC fund',
  community: 'Community',
  workspace: 'Workspace',
  agency: 'Agency',
  other: 'Something else',
};

export const REASON_LABELS: Record<ClosedReason, string> = {
  no_reply: 'No reply',
  not_now: 'Not now',
  budget: 'Budget',
  someone_else: 'Went with someone else',
  not_a_fit: 'Not a fit',
};

export const VENUE_LABELS: Record<LeadVenue, string> = {
  our_office: 'At our office',
  offsite_venue: 'At a venue we have booked',
  need_venue: 'We need a venue',
  not_sure: 'Not sure yet',
};

export const BUDGET_LABELS: Record<LeadBudget, string> = {
  under_50k: 'Under ₹50,000',
  '50k_1l': '₹50,000 – ₹1 lakh',
  '1l_2l': '₹1 – 2 lakh',
  over_2l: 'Over ₹2 lakh',
  not_sure: 'Not sure yet',
};

/** The same venues, said about them and not by them. */
export const VENUE_FOR_US: Record<LeadVenue, string> = {
  our_office: 'At their office',
  offsite_venue: 'At a venue they’ve booked',
  need_venue: 'Needs a venue',
  not_sure: 'Not sure yet',
};

export const DIRECTION_LABELS: Record<LeadDirection, string> = { inbound: 'Inbound', outbound: 'Outbound' };

/** Days until the next follow-up, unless someone picks another date. */
export const FOLLOW_UP_DAYS = { wrote: 7, replied: 3, proposal: 5, reopened: 3 } as const;

/** The first message and two follow-ups. After that, suggest closing. */
export const SUGGEST_CLOSE_AFTER = 3;

/** "New" for a company that asked us; "Not contacted" for one we picked. */
export function stageOf(lead: Pick<CorporateLead, 'status' | 'direction'>): { label: string; tone: ChipTone } {
  if (lead.status === 'new' && lead.direction === 'outbound') return { label: 'Not contacted', tone: 'draft' };
  return { label: STAGE_LABELS[lead.status], tone: STAGE_TONES[lead.status] };
}

// ---------- People ----------

const lookFor = (role: string) => `Look for: ${role}`;

/** What to call someone: their name, or the best we have. */
export const contactLabel = (c: Pick<LeadContact, 'name' | 'role' | 'email' | 'phone'>): string =>
  c.name ?? c.email ?? (c.phone ? formatPhoneDisplay(c.phone) : c.role ? lookFor(c.role) : 'Contact');

/** Their role, unless `contactLabel` already says it. */
export const contactRole = (c: LeadContact): string =>
  !c.role ? '' : c.name ? c.role : c.email || c.phone ? lookFor(c.role) : '';

/** A named person is a better main contact than an inbox. */
export const shouldBeMain = (contacts: LeadContact[], name: string): boolean =>
  contacts.length === 0 || (name.trim() !== '' && !contacts.some((c) => c.is_main && c.name));

// ---------- Dates ----------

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

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** "12 Jan", with the year when it's more than six months away. Pass `weekday` for "Tue, 12 Jan". */
export function formatDay(day: string, { weekday = false, today = todayIstYmd() } = {}): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  return new Intl.DateTimeFormat('en-IN', {
    ...(weekday ? { weekday: 'short' } : {}),
    day: 'numeric',
    month: 'short',
    ...(day.slice(0, 4) === today.slice(0, 4) || Math.abs(d.getTime() - Date.parse(`${today}T00:00:00Z`)) < 183 * 86_400_000 ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(d);
}

/** The Bangalore day of a timestamp. */
export const dayOf = (iso: string) => todayIstYmd(new Date(iso));

export function followUpText(day: string, today = todayIstYmd()): string {
  if (day < today) return `Follow-up was due ${formatDay(day, { today })}`;
  if (day === today) return 'Follow up today';
  if (day === addDays(today, 1)) return 'Follow up tomorrow';
  return `Follow up ${formatDay(day, { today })}`;
}

// ---------- Lists ----------

export type LeadView = 'todo' | 'not_contacted' | 'in_progress' | 'booked' | 'closed';

export const LEAD_VIEWS: { value: LeadView; label: string }[] = [
  { value: 'todo', label: 'To do' },
  { value: 'not_contacted', label: 'Not contacted' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'booked', label: 'Booked' },
  { value: 'closed', label: 'Closed' },
];

const isUnanswered = (l: CorporateLead) => l.status === 'new' && l.direction === 'inbound';
export const isDue = (l: CorporateLead, today = todayIstYmd()) => l.next_follow_up_on !== null && l.next_follow_up_on <= today;

export function inView(lead: CorporateLead, view: LeadView, today = todayIstYmd()): boolean {
  switch (view) {
    case 'todo': return isUnanswered(lead) || isDue(lead, today);
    case 'not_contacted': return lead.status === 'new' && lead.direction === 'outbound';
    case 'in_progress': return lead.status === 'contacted' || lead.status === 'talking' || lead.status === 'proposal_sent';
    case 'booked': return lead.status === 'won';
    case 'closed': return lead.status === 'lost' || lead.status === 'junk';
  }
}

const text = (v: string | null) => v ?? '';
const LATER = '9999-12-31';

/** What to look at first, for each list. */
export function sortForView(leads: CorporateLead[], view: LeadView): CorporateLead[] {
  const byName = (a: CorporateLead, b: CorporateLead) => a.company.localeCompare(b.company);
  const byDue = (a: CorporateLead, b: CorporateLead) =>
    (a.next_follow_up_on ?? LATER).localeCompare(b.next_follow_up_on ?? LATER) || byName(a, b);
  const order: Record<LeadView, (a: CorporateLead, b: CorporateLead) => number> = {
    // Someone waiting for a first answer comes before anyone we are chasing.
    todo: (a, b) => Number(isUnanswered(b)) - Number(isUnanswered(a))
      || (isUnanswered(a) ? text(b.enquired_at).localeCompare(text(a.enquired_at)) : byDue(a, b)),
    not_contacted: byName,
    in_progress: byDue,
    booked: (a, b) => (b.event_date ?? LATER).localeCompare(a.event_date ?? LATER) || byName(a, b),
    closed: (a, b) => Number(a.status === 'junk') - Number(b.status === 'junk') || b.updated_at.localeCompare(a.updated_at),
  };
  return [...leads].sort(order[view]);
}

export function matchesSearch(lead: CorporateLead, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  if ([lead.company, ...lead.contacts.flatMap((c) => [c.name, c.email])].some((v) => v?.toLowerCase().includes(q))) return true;
  if (!/^[\d\s+()-]+$/.test(q)) return false;
  // Phones are kept without the country code.
  const digits = q.replace(/^\+\s*91/, '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  return digits.length >= 3 && lead.contacts.some((c) => c.phone?.includes(digits));
}

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** Other leads for the same company, e.g. last year's booking. */
export function sameCompany(leads: CorporateLead[], company: string, exceptId?: string): CorporateLead[] {
  const key = nameKey(company);
  return key ? leads.filter((l) => l.id !== exceptId && nameKey(l.company) === key) : [];
}

/** How things stand between us: "Wrote 3 times, last on 5 Jan", "Replied 8 Jan". */
export function lastWord(lead: CorporateLead, today = todayIstYmd()): string {
  const wrote = lead.last_contacted_at;
  const replied = lead.replied_at;
  if (replied && (lead.unanswered_count === 0 || !wrote)) return `Replied ${formatDay(dayOf(replied), { today })}`;
  if (!wrote) return '';
  const day = formatDay(dayOf(wrote), { today });
  return lead.unanswered_count > 1 ? `Wrote ${lead.unanswered_count} times, last on ${day}` : `Wrote ${day}`;
}

/** The second line of a row. The follow-up is shown beside it. */
export function leadLine(lead: CorporateLead, now = Date.now()): string {
  const today = todayIstYmd(new Date(now));
  const people = lead.team_size ? `${lead.team_size} people` : '';
  const month = lead.preferred_month ? formatPreferredMonth(lead.preferred_month) : '';
  const amount = lead.amount_inr !== null ? formatInr(lead.amount_inr) : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  switch (lead.status) {
    case 'new':
      if (lead.direction === 'inbound') return join(people, month, `came ${timeAgo(lead.enquired_at ?? lead.created_at, now)}`);
      return lead.why_now ?? join(lead.company_type ? COMPANY_TYPE_LABELS[lead.company_type] : '', people, month);
    case 'contacted':
    case 'talking':
      return join(lastWord(lead, today), people, month);
    case 'proposal_sent':
      return join(amount, lastWord(lead, today), people);
    case 'won':
      return join(lead.event_date ? formatDay(lead.event_date, { today }) : 'No event date yet', amount, people);
    case 'lost':
      return join(
        lead.closed_reason ? REASON_LABELS[lead.closed_reason] : '',
        lead.next_follow_up_on ? `try again ${formatDay(lead.next_follow_up_on, { today })}` : '',
      );
    case 'junk':
      return lead.contact_name ?? '';
  }
}

export const suggestClosing = (lead: CorporateLead) =>
  lead.unanswered_count >= SUGGEST_CLOSE_AFTER && (lead.status === 'contacted' || lead.status === 'talking' || lead.status === 'proposal_sent');

// ---------- Home ----------

/** "February 2027 · At their office · ₹1 – 2 lakh", leaving out whatever they weren't sure about. */
export function enquirySummary(e: Pick<CorporateLead, 'preferred_month' | 'venue' | 'budget_band'>): string {
  return [
    e.preferred_month ? formatPreferredMonth(e.preferred_month) : '',
    e.venue === 'not_sure' ? '' : VENUE_FOR_US[e.venue],
    e.budget_band === 'not_sure' ? '' : BUDGET_LABELS[e.budget_band],
  ].filter(Boolean).join(' · ') || 'No month, venue or budget picked yet.';
}

// ---------- Contacting them ----------

type Company = Pick<CorporateLead, 'company' | 'direction'>;

export function leadWhatsappMessage(lead: Company, contact: Pick<LeadContact, 'name'>): string {
  const first = contact.name?.trim().split(/\s+/)[0];
  const hello = `Hi${first ? ` ${first}` : ''}, this is Board Game Company.`;
  return lead.direction === 'inbound' ? `${hello} Thanks for your enquiry about a game event for ${lead.company}!` : hello;
}

export function leadMailto(lead: Company, email: string): string {
  const subject = lead.direction === 'inbound' ? `Your game event for ${lead.company}` : `A board game event for ${lead.company}`;
  return `mailto:${email}?subject=${encodeURIComponent(subject)}`;
}

// ---------- History ----------

export function historyTitle(h: LeadHistoryEntry): string {
  const by = h.channel && h.channel !== 'other' ? CHANNEL_LABELS[h.channel] : '';
  const name = h.details.contact?.name;
  const who = name && /^\+?\d+$/.test(name) ? formatPhoneDisplay(name) : name;
  switch (h.kind) {
    case 'added': return 'Added to the list';
    case 'enquiry': return 'Filled in the website form';
    case 'wrote': return `We wrote to ${who ?? 'them'}${by && ` · ${by}`}`;
    case 'replied': return `${who ?? 'They'} replied${by && ` · ${by}`}`;
    case 'proposal': return `Proposal sent${who ? ` to ${who}` : ''}${h.details.amount_inr !== undefined ? ` · ${formatInr(h.details.amount_inr)}` : ''}`;
    case 'booked': return ['Booked', h.details.event_date ? formatDay(h.details.event_date) : '', h.details.amount_inr !== undefined ? formatInr(h.details.amount_inr) : ''].filter(Boolean).join(' · ');
    case 'closed': return h.details.reason ? `Closed · ${REASON_LABELS[h.details.reason]}` : 'Closed';
    case 'reopened': return 'Reopened';
    case 'junk': return 'Marked as junk';
    case 'note': return 'Note';
    case 'follow_up': return h.details.follow_up_on ? `Follow-up set for ${formatDay(h.details.follow_up_on)}` : 'Follow-up changed';
  }
}

/** "Wrote 5 Jan · Replied 8 Jan" for one person, from what was logged with them. */
export function contactLastWord(contactId: string, history: LeadHistoryEntry[], today = todayIstYmd()): string {
  const last = (label: string, ...kinds: LeadHistoryEntry['kind'][]) => {
    const days = history.filter((h) => h.details.contact?.id === contactId && kinds.includes(h.kind)).map((h) => dayOf(h.happened_at));
    return days.length ? `${label} ${formatDay(days.sort().at(-1)!, { today })}` : '';
  };
  return [last('Wrote', 'wrote', 'proposal'), last('Replied', 'replied'), last('Sent the form', 'enquiry')].filter(Boolean).join(' · ');
}
