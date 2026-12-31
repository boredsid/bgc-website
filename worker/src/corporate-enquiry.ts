// worker/src/corporate-enquiry.ts
// POST /api/corporate-enquiry: the "Plan your event" form on /corporate.
// Saves it as a corporate lead, or adds it to the lead we already have for that
// company, with the person who asked as its main contact, then (best effort) alerts the admins and thanks the person who
// asked. The lead is the record; a failed email never fails the form.
//
// The reply is the same either way: someone filling in the form must not be
// able to tell that their company was already on our list.
import type { Env } from './index';
import { companyDomain, leadDomains } from './corporate-leads';
import { today } from './guild';
import { getSupabase } from './supabase';
import { sanitizeEmail, sanitizeName, sanitizePhone, sanitizeSource, jsonResponse } from './validation';
import { sendCorporateEnquiryAckEmail, sendCorporateEnquiryAlertEmail } from './email';
import {
  BUDGET_OPTIONS,
  COMPANY_MAX,
  MESSAGE_MAX,
  MONTHS_AHEAD_MAX,
  TEAM_SIZE_MAX,
  TEAM_SIZE_MIN,
  VENUE_OPTIONS,
  type BudgetBand,
  type Venue,
} from './corporate-enquiry-options';

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

// Best-effort, per-isolate dedup of double-clicks. Map(phone -> last ms).
const RATE_LIMIT_MS = 2000;
const lastSeen = new Map<string, number>();

export function _resetCorporateEnquiryRateLimit(): void {
  lastSeen.clear();
}

interface CorporateEnquiryBody {
  name?: unknown;
  company?: unknown;
  email?: unknown;
  phone?: unknown;
  team_size?: unknown;
  preferred_month?: unknown;
  venue?: unknown;
  budget_band?: unknown;
  message?: unknown;
  source?: unknown;
  user_agent?: unknown;
  // Honeypot: hidden from people, so anything in it came from a bot.
  website?: unknown;
}

export interface CorporateEnquiryRecord {
  id: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  team_size: number;
  preferred_month: string | null;
  venue: Venue;
  budget_band: BudgetBand;
  message: string | null;
  source: string | null;
  /** When we last wrote to this company, if they were already a lead. */
  wrote_at: string | null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function istMonthIndex(now: Date): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.getUTCFullYear() * 12 + ist.getUTCMonth();
}

/**
 * "2027-02" (or "2027-02-14") → "2027-02-01". Empty or missing → null
 * ("not sure yet"). Anything else, a past month, or one more than
 * MONTHS_AHEAD_MAX months out (Bangalore time) → undefined, meaning invalid.
 */
export function parsePreferredMonth(raw: unknown, now: Date = new Date()): string | null | undefined {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(raw.trim());
  if (!m) return undefined;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return undefined;
  const idx = Number(m[1]) * 12 + (month - 1);
  const current = istMonthIndex(now);
  if (idx < current || idx > current + MONTHS_AHEAD_MAX) return undefined;
  return `${m[1]}-${m[2]}-01`;
}

function pickOption<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T | null {
  if (raw === undefined || raw === null || raw === '') return fallback;
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

export async function handleCorporateEnquiry(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  let body: CorporateEnquiryBody;
  try {
    body = (await request.json()) as CorporateEnquiryBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid JSON' }, 400);

  // Look like success to a bot so it doesn't retry with the field cleared.
  if (str(body.website).trim()) return jsonResponse({ ok: true });

  const name = sanitizeName(str(body.name));
  if (!name) return jsonResponse({ error: 'Please enter your name.' }, 400);

  const company = str(body.company).trim().replace(/\s+/g, ' ');
  if (!company) return jsonResponse({ error: 'Please enter your company or team name.' }, 400);
  if (company.length > COMPANY_MAX) {
    return jsonResponse({ error: `Please shorten the company name to ${COMPANY_MAX} characters.` }, 400);
  }

  const email = sanitizeEmail(str(body.email));
  if (!email) return jsonResponse({ error: 'Please enter a valid email address.' }, 400);

  const phone = sanitizePhone(str(body.phone));
  if (!phone) return jsonResponse({ error: 'Please enter a valid 10-digit phone number.' }, 400);

  const teamSize = typeof body.team_size === 'number' ? body.team_size : Number(str(body.team_size).trim());
  if (!Number.isInteger(teamSize) || teamSize < TEAM_SIZE_MIN || teamSize > TEAM_SIZE_MAX) {
    return jsonResponse(
      { error: `Team size should be a whole number from ${TEAM_SIZE_MIN} to ${TEAM_SIZE_MAX.toLocaleString('en-IN')}.` },
      400,
    );
  }

  const preferredMonth = parsePreferredMonth(body.preferred_month);
  if (preferredMonth === undefined) {
    return jsonResponse({ error: 'Pick a month from this month onwards, or choose "Not sure yet".' }, 400);
  }

  const venue = pickOption<Venue>(body.venue, VENUE_OPTIONS, 'not_sure');
  if (!venue) return jsonResponse({ error: 'Pick where the event will happen.' }, 400);

  const budgetBand = pickOption<BudgetBand>(body.budget_band, BUDGET_OPTIONS, 'not_sure');
  if (!budgetBand) return jsonResponse({ error: 'Pick a budget range, or choose "Not sure yet".' }, 400);

  const message = str(body.message).trim();
  if (message.length > MESSAGE_MAX) {
    return jsonResponse({ error: `Please keep the message under ${MESSAGE_MAX.toLocaleString('en-IN')} characters.` }, 400);
  }

  const source = sanitizeSource(body.source);
  const userAgent = str(body.user_agent).slice(0, 500) || null;

  // Rate-limit drop (absorb double-clicks).
  const now = Date.now();
  const prev = lastSeen.get(phone);
  if (prev && now - prev < RATE_LIMIT_MS) return jsonResponse({ ok: true });
  lastSeen.set(phone, now);

  const supabase = getSupabase(env);
  const { data, error } = await supabase.rpc('corporate_lead_from_form', {
    p_form: {
      contact_name: name,
      company,
      email,
      phone,
      team_size: teamSize,
      preferred_month: preferredMonth,
      venue,
      budget_band: budgetBand,
      message: message || null,
      source,
      user_agent: userAgent,
      domains: leadDomains(email),
    },
    p_domain: companyDomain(email),
    p_today: today(),
  });

  if (error || !data) {
    // Only the message: the rest of a database error can quote what they typed.
    console.error('[corporate-enquiry] could not save', error?.message);
    // Let an immediate retry through rather than masking the failure as success.
    lastSeen.delete(phone);
    return jsonResponse(
      { error: 'We could not send your enquiry. Please try again, or message us on WhatsApp.' },
      500,
    );
  }

  const enquiry: CorporateEnquiryRecord = {
    id: data.id,
    name,
    company,
    email,
    phone,
    team_size: teamSize,
    preferred_month: preferredMonth,
    venue,
    budget_band: budgetBand,
    message: message || null,
    source,
    wrote_at: data.wrote_at ?? null,
  };

  ctx.waitUntil(
    Promise.allSettled([
      sendCorporateEnquiryAlertEmail(enquiry, env),
      sendCorporateEnquiryAckEmail(enquiry, env),
    ]),
  );

  return jsonResponse({ ok: true });
}
