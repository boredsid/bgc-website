import { describe, expect, it } from 'vitest';
import {
  addDays, followUpText, formatDay, inView, lastWord, leadLine, leadMailto, leadWhatsappMessage, LEAD_VIEWS, matchesSearch,
  sameCompany, sortForView, stageOf, suggestClosing, type CorporateLead,
} from './corporateLead';

const TODAY = '2027-01-12';
const NOW = Date.parse('2027-01-12T06:00:00Z');
const lead = (fields: Partial<CorporateLead> = {}): CorporateLead => ({
  id: fields.company ?? 'a', direction: 'outbound', channel: 'email', source: null, company: 'Acme', company_type: null, website: null,
  contact_name: null, contact_role: null, email: null, phone: null, team_size: null, preferred_month: null, venue: 'not_sure', budget_band: 'not_sure',
  message: null, why_now: null, mention: null, research_url: null, status: 'new', closed_reason: null, amount_inr: null, event_date: null,
  next_follow_up_on: null, last_contacted_at: null, replied_at: null, unanswered_count: 0, enquired_at: null, created_by: null,
  created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z', past_client: null, ...fields,
});
const views = (l: CorporateLead) => LEAD_VIEWS.map((v) => v.value).filter((v) => inView(l, v, TODAY));

describe('which list a lead is in', () => {
  it.each([
    [{ direction: 'inbound' }, ['todo']],
    [{}, ['not_contacted']],
    [{ status: 'contacted', next_follow_up_on: '2027-01-13' }, ['in_progress']],
    [{ status: 'contacted', next_follow_up_on: TODAY }, ['todo', 'in_progress']],
    [{ status: 'talking', next_follow_up_on: '2027-01-02' }, ['todo', 'in_progress']],
    [{ status: 'proposal_sent' }, ['in_progress']],
    [{ status: 'won' }, ['booked']],
    [{ status: 'lost', closed_reason: 'budget' }, ['closed']],
    [{ status: 'lost', closed_reason: 'not_now', next_follow_up_on: TODAY }, ['todo', 'closed']],
    [{ status: 'junk', direction: 'inbound' }, ['closed']],
  ] as const)('%j', (fields, expected) => expect(views(lead(fields as Partial<CorporateLead>))).toEqual(expected));

  it('puts people waiting for an answer first, newest first, then the longest overdue', () => {
    const list = [
      lead({ company: 'Due today', status: 'contacted', next_follow_up_on: TODAY }),
      lead({ company: 'Asked first', direction: 'inbound', enquired_at: '2027-01-10T00:00:00Z' }),
      lead({ company: 'Overdue', status: 'talking', next_follow_up_on: '2027-01-03' }),
      lead({ company: 'Asked last', direction: 'inbound', enquired_at: '2027-01-11T00:00:00Z' }),
    ];
    expect(sortForView(list, 'todo').map((l) => l.company)).toEqual(['Asked last', 'Asked first', 'Overdue', 'Due today']);
    expect(list[0].company).toBe('Due today');
  });
});

describe('how a lead reads', () => {
  it('names the first stage by who started it', () => {
    expect(stageOf(lead()).label).toBe('Not contacted');
    expect(stageOf(lead({ direction: 'inbound' })).label).toBe('New');
  });

  it('says what matters at each stage', () => {
    const line = (f: Partial<CorporateLead>) => leadLine(lead(f), NOW);
    expect(line({ direction: 'inbound', team_size: 45, preferred_month: '2027-02-01', enquired_at: '2027-01-12T04:00:00Z' })).toBe('45 people · February 2027 · came 2 hours ago');
    expect(line({ why_now: 'Raised a Series A.' })).toBe('Raised a Series A.');
    expect(line({ status: 'contacted', last_contacted_at: '2027-01-05T03:30:00Z', unanswered_count: 1 })).toBe('Wrote 5 Jan');
    expect(line({ status: 'proposal_sent', amount_inr: 150000, last_contacted_at: '2027-01-08T03:30:00Z', unanswered_count: 1 })).toBe('₹1,50,000 · Wrote 8 Jan');
    expect(line({ status: 'won', amount_inr: 200000, event_date: '2027-01-21' })).toBe('21 Jan · ₹2,00,000');
    expect(line({ status: 'lost', closed_reason: 'not_now', next_follow_up_on: '2027-04-01' })).toBe('Not now · try again 1 Apr');
  });

  it('says who spoke last', () => {
    const at = { last_contacted_at: '2027-01-05T03:30:00Z' };
    expect(lastWord(lead(), TODAY)).toBe('');
    expect(lastWord(lead({ ...at, unanswered_count: 3 }), TODAY)).toBe('Wrote 3 times, last on 5 Jan');
    expect(lastWord(lead({ ...at, replied_at: '2027-01-07T20:00:00Z' }), TODAY)).toBe('Replied 8 Jan'); // 1:30 the next day in Bangalore
    expect(lastWord(lead({ ...at, replied_at: '2027-01-02T00:00:00Z', unanswered_count: 1 }), TODAY)).toBe('Wrote 5 Jan');
  });

  it('suggests closing after the first message and two follow-ups', () => {
    expect(suggestClosing(lead({ status: 'contacted', unanswered_count: 2 }))).toBe(false);
    expect(suggestClosing(lead({ status: 'contacted', unanswered_count: 3 }))).toBe(true);
    expect(suggestClosing(lead({ status: 'lost', unanswered_count: 3 }))).toBe(false);
  });

  it('words follow-up days', () => {
    expect(['2027-01-10', TODAY, '2027-01-13', '2027-01-20', '2028-01-20'].map((d) => followUpText(d, TODAY)))
      .toEqual(['Follow-up was due 10 Jan', 'Follow up today', 'Follow up tomorrow', 'Follow up 20 Jan', 'Follow up 20 Jan 2028']);
    expect(formatDay('2027-01-12', { weekday: true, today: TODAY })).toBe('Tue, 12 Jan');
    // New Year is not worth a year; last January is.
    expect(['2027-01-07', '2026-01-07'].map((d) => formatDay(d, { today: '2026-12-31' }))).toEqual(['7 Jan', '7 Jan']);
    expect(formatDay('2025-12-13', { today: '2026-12-31' })).toBe('13 Dec 2025');
    expect(addDays('2027-02-27', 3)).toBe('2027-03-02');
  });
});

describe('finding a lead', () => {
  const l = lead({ company: 'Plum Games', contact_name: 'Priya Rao', email: 'hi@plum.games', phone: '9845031207' });
  it.each(['plum', 'PRIYA', '@plum', '98450 31207', '+91 98450', '31207', ' '])('by %s', (q) => expect(matchesSearch(l, q)).toBe(true));
  it.each(['acme', '99999', '12'])('not by %s', (q) => expect(matchesSearch(l, q)).toBe(false));

  it('spots the same company, however it is typed', () => {
    const list = [l, lead({ company: 'Acme' })];
    expect(sameCompany(list, ' plum  GAMES ')).toEqual([l]);
    expect(sameCompany(list, 'Plum Games', l.id)).toEqual([]);
    expect(sameCompany(list, '  ')).toEqual([]);
  });
});

it('only thanks companies that wrote to us', () => {
  const them = { company: 'Acme', contact_name: 'Priya Rao', email: 'p@acme.com' };
  expect(leadWhatsappMessage({ ...them, direction: 'inbound' })).toBe('Hi Priya, this is Board Game Company. Thanks for your enquiry about a game event for Acme!');
  expect(leadWhatsappMessage({ ...them, direction: 'outbound', contact_name: null })).toBe('Hi, this is Board Game Company.');
  expect(leadMailto({ ...them, direction: 'outbound' })).toBe('mailto:p@acme.com?subject=A%20board%20game%20event%20for%20Acme');
});
