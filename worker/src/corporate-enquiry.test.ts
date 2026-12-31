// worker/src/corporate-enquiry.test.ts
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

function mockEnv() {
  return {
    SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x',
    UPI_ID: 'x', BGC_SITE_URL: 'https://boardgamecompany.in',
    CF_ACCESS_TEAM_DOMAIN: 'x', CF_ACCESS_AUD: 'x', ADMIN_EMAILS: 'a@example.com', ENVIRONMENT: 'production',
  } as any;
}

let pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } } as any;

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./email', () => ({
  sendCorporateEnquiryAlertEmail: vi.fn(async () => {}),
  sendCorporateEnquiryAckEmail: vi.fn(async () => {}),
}));

import { getSupabase } from './supabase';
import { sendCorporateEnquiryAckEmail, sendCorporateEnquiryAlertEmail } from './email';
import { handleCorporateEnquiry, parsePreferredMonth, _resetCorporateEnquiryRateLimit } from './corporate-enquiry';

function buildSupabaseMock(capture: { form: any; args?: any }, opts: { saveError?: boolean; wroteAt?: string } = {}) {
  return {
    rpc: async (name: string, args: any) => {
      if (name !== 'corporate_lead_from_form') throw new Error('unexpected call ' + name);
      capture.form = args.p_form;
      capture.args = args;
      return opts.saveError
        ? { data: null, error: { message: 'boom' } }
        : { data: { id: 'lead-1', joined: Boolean(opts.wroteAt), wrote_at: opts.wroteAt ?? null }, error: null };
    },
  };
}

function req(body: unknown) {
  return new Request('http://localhost/api/corporate-enquiry', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

// "Now" is 21 Dec 2026, 10:00 IST.
const NOW = new Date('2026-12-21T04:30:00Z');

const VALID = {
  name: '  Priya Rao ',
  company: '  Acme   Labs ',
  email: 'Priya@Acme.com',
  phone: '+91 98450 31207',
  team_size: 40,
  preferred_month: '2027-02',
  venue: 'our_office',
  budget_band: '50k_1l',
  message: '  Quarterly offsite, mostly engineers. ',
  source: 'outreach-jan27',
  user_agent: 'test-agent',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  _resetCorporateEnquiryRateLimit();
  pending = [];
  (sendCorporateEnquiryAlertEmail as any).mockClear();
  (sendCorporateEnquiryAckEmail as any).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('parsePreferredMonth', () => {
  it('treats empty as "not sure yet"', () => {
    expect(parsePreferredMonth('', NOW)).toBeNull();
    expect(parsePreferredMonth(undefined, NOW)).toBeNull();
    expect(parsePreferredMonth(null, NOW)).toBeNull();
  });

  it('normalises to the first of the month', () => {
    expect(parsePreferredMonth('2027-02', NOW)).toBe('2027-02-01');
    expect(parsePreferredMonth('2027-02-14', NOW)).toBe('2027-02-01');
  });

  it('allows the current Bangalore month but not an earlier one', () => {
    expect(parsePreferredMonth('2026-12', NOW)).toBe('2026-12-01');
    expect(parsePreferredMonth('2026-11', NOW)).toBeUndefined();
  });

  it('uses Bangalore time at the month boundary', () => {
    // 31 Dec 2026, 19:00 UTC is already 1 Jan 2027 in Bangalore.
    const newYearIst = new Date('2026-12-31T19:00:00Z');
    expect(parsePreferredMonth('2026-12', newYearIst)).toBeUndefined();
    expect(parsePreferredMonth('2027-01', newYearIst)).toBe('2027-01-01');
  });

  it('rejects months too far ahead, bad months and other shapes', () => {
    expect(parsePreferredMonth('2028-12', NOW)).toBe('2028-12-01');
    expect(parsePreferredMonth('2029-01', NOW)).toBeUndefined();
    expect(parsePreferredMonth('2027-13', NOW)).toBeUndefined();
    expect(parsePreferredMonth('Feb 2027', NOW)).toBeUndefined();
    expect(parsePreferredMonth(202702, NOW)).toBeUndefined();
  });
});

describe('handleCorporateEnquiry', () => {
  it('saves a valid enquiry with cleaned-up values', async () => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    const res = await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(capture.form).toEqual({
      contact_name: 'Priya Rao',
      company: 'Acme Labs',
      email: 'priya@acme.com',
      phone: '9845031207',
      team_size: 40,
      preferred_month: '2027-02-01',
      venue: 'our_office',
      budget_band: '50k_1l',
      message: 'Quarterly offsite, mostly engineers.',
      source: 'outreach-jan27',
      user_agent: 'test-agent',
      domains: ['acme.com'],
    });
    expect(capture.args).toMatchObject({ p_domain: 'acme.com', p_today: '2026-12-21' });
  });

  it('never matches a company on a personal email address', async () => {
    const capture = { form: null as any, args: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    await handleCorporateEnquiry(req({ ...VALID, email: 'priya@gmail.com' }), mockEnv(), ctx);
    expect(capture.args.p_domain).toBeNull();
    expect(capture.form.domains).toEqual([]);
  });

  it('tells us when we had already written to them, and tells them nothing', async () => {
    (getSupabase as any).mockReturnValue(buildSupabaseMock({ form: null }, { wroteAt: '2026-12-15T03:30:00Z' }));
    const res = await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    expect(await res.json()).toEqual({ ok: true });
    await Promise.all(pending);
    expect((sendCorporateEnquiryAlertEmail as any).mock.calls[0][0].wrote_at).toBe('2026-12-15T03:30:00Z');
  });

  it('sends the admin alert and the thank-you email', async () => {
    (getSupabase as any).mockReturnValue(buildSupabaseMock({ form: null }));
    await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    await Promise.all(pending);
    expect(sendCorporateEnquiryAlertEmail).toHaveBeenCalledTimes(1);
    expect(sendCorporateEnquiryAckEmail).toHaveBeenCalledTimes(1);
    const enquiry = (sendCorporateEnquiryAlertEmail as any).mock.calls[0][0];
    expect(enquiry.id).toBe('lead-1');
    expect(enquiry.company).toBe('Acme Labs');
    expect(enquiry.email).toBe('priya@acme.com');
  });

  it('defaults optional answers to "not sure" and stores no message when blank', async () => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    const res = await handleCorporateEnquiry(
      req({ ...VALID, preferred_month: '', venue: '', budget_band: undefined, message: '   ', source: undefined }),
      mockEnv(), ctx,
    );
    expect(res.status).toBe(200);
    expect(capture.form.preferred_month).toBeNull();
    expect(capture.form.venue).toBe('not_sure');
    expect(capture.form.budget_band).toBe('not_sure');
    expect(capture.form.message).toBeNull();
    expect(capture.form.source).toBeNull();
  });

  it('accepts team size sent as text', async () => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    const res = await handleCorporateEnquiry(req({ ...VALID, team_size: ' 25 ' }), mockEnv(), ctx);
    expect(res.status).toBe(200);
    expect(capture.form.team_size).toBe(25);
  });

  it('quietly drops bot submissions that fill the hidden field', async () => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    const res = await handleCorporateEnquiry(req({ ...VALID, website: 'http://spam.example' }), mockEnv(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(capture.form).toBeNull();
    expect(sendCorporateEnquiryAlertEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid JSON', 'not json'],
    ['a missing name', { ...VALID, name: '  ' }],
    ['a missing company', { ...VALID, company: '' }],
    ['a company name that is too long', { ...VALID, company: 'x'.repeat(121) }],
    ['a bad email', { ...VALID, email: 'priya' }],
    ['a bad phone', { ...VALID, phone: '12345' }],
    ['a team of one', { ...VALID, team_size: 1 }],
    ['a huge team', { ...VALID, team_size: 2001 }],
    ['a fractional team size', { ...VALID, team_size: 12.5 }],
    ['a team size that is not a number', { ...VALID, team_size: 'forty' }],
    ['a past month', { ...VALID, preferred_month: '2026-06' }],
    ['an unknown venue', { ...VALID, venue: 'moon' }],
    ['an unknown budget', { ...VALID, budget_band: 'lots' }],
    ['a message that is too long', { ...VALID, message: 'x'.repeat(2001) }],
  ])('rejects %s with 400 and saves nothing', async (_label, body) => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    const res = await handleCorporateEnquiry(req(body), mockEnv(), ctx);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(typeof json.error).toBe('string');
    expect(capture.form).toBeNull();
  });

  it('returns 500 when the save fails, and sends no email', async () => {
    (getSupabase as any).mockReturnValue(buildSupabaseMock({ form: null }, { saveError: true }));
    const res = await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    expect(res.status).toBe(500);
    expect(sendCorporateEnquiryAlertEmail).not.toHaveBeenCalled();
    expect(sendCorporateEnquiryAckEmail).not.toHaveBeenCalled();
  });

  it('absorbs a double-click without saving twice', async () => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    capture.form = null;
    const res2 = await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    expect(res2.status).toBe(200);
    expect(capture.form).toBeNull();
  });

  it('lets an immediate retry through after a failed save', async () => {
    const capture = { form: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture, { saveError: true }));
    expect((await handleCorporateEnquiry(req(VALID), mockEnv(), ctx)).status).toBe(500);
    capture.form = null;
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));
    const res2 = await handleCorporateEnquiry(req(VALID), mockEnv(), ctx);
    expect(res2.status).toBe(200);
    expect(capture.form).not.toBeNull();
  });
});
