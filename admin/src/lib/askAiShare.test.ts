import { describe, expect, it } from 'vitest';
import { buildAnswerLink, buildShareText } from './askAiShare';

const base = {
  question: 'Who are our top regulars?',
  answer: 'Your top regular is **Asha**.',
  columns: ['name', 'events_attended', 'total_spent_inr'],
  rows: [
    { name: 'Asha', events_attended: 12, total_spent_inr: 9600 },
    { name: 'Ravi', events_attended: 9, total_spent_inr: 7200 },
  ],
  truncated: false,
  // 19:00 UTC is already the next day in Bangalore.
  askedAt: '2026-12-17T19:00:00Z',
};

describe('buildShareText', () => {
  it('writes a WhatsApp message with the question, answer, rows and date', () => {
    expect(buildShareText(base, { whatsapp: true })).toBe(
      [
        '*Who are our top regulars?*',
        'Your top regular is *Asha*.',
        '1. Asha — Events Attended: 12, Total Spent: ₹9,600\n2. Ravi — Events Attended: 9, Total Spent: ₹7,200',
        'BGC data as of 18 Dec 2026',
      ].join('\n\n'),
    );
  });

  it('leaves out bold markers when copied as plain text', () => {
    expect(buildShareText(base, { whatsapp: false })).not.toContain('*');
  });

  it('names the column when there is only one', () => {
    const text = buildShareText({ ...base, columns: ['bookings'], rows: [{ bookings: 42 }] }, { whatsapp: false });
    expect(text).toContain('\n\nBookings: 42\n\n');
  });

  it('lists 15 rows and says how many are left', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ name: `Person ${i + 1}` }));
    const text = buildShareText({ ...base, columns: ['name'], rows }, { whatsapp: false });
    expect(text).toContain('Person 15\n…and 25 more');
    expect(text).not.toContain('Person 16');
    expect(buildShareText({ ...base, columns: ['name'], rows, truncated: true }, { whatsapp: false })).toContain(
      '…and 25+ more',
    );
  });
});

describe('buildAnswerLink', () => {
  it('points at the answer inside the saved chat', () => {
    expect(buildAnswerLink('t1', 'm2')).toBe(`${window.location.origin}/ask?thread=t1&answer=m2`);
    expect(buildAnswerLink('t1', null)).toBe(`${window.location.origin}/ask?thread=t1`);
  });
});
