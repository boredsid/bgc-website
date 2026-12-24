import { MAX_MESSAGE_BYTES } from './graph';
import { renderKnowledge, type Knowledge } from './knowledge';

// The last word on what may be sent. Claude is told all of this too; these
// checks are for when it slips. Anything that fails goes to a person.

export type CheckResult = { ok: true; text: string } | { ok: false; reason: string };

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Fix what is only cosmetic: markdown and long dashes. */
export function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1: $2')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[*•]\s+/gm, '')
    .replace(/(\d)\s*[–—]\s*(?=[\d₹])/g, '$1-')
    .replace(/\s*[–—]\s*/g, ' - ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// With a scheme, or a bare domain such as boardgamecompany.in/library.
const LINK = /\bhttps?:\/\/[^\s<>"]+|(?<![@\w.-])(?:[a-z0-9-]+\.)+(?:com|in|gg|me|org|net|co|io|app|ly|link|events?|club|shop|store|xyz|info|live|page|site|online)\b(?:\/[^\s<>"]*)?/gi;

function normaliseLink(link: string): string {
  return link
    .replace(/[).,!?;:'"\]]+$/, '')
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .replace(/^[^/?#]+/, (host) => host.toLowerCase());
}

const linksIn = (text: string) => (text.match(LINK) ?? []).map(normaliseLink);

// ₹1,000 · Rs. 1000 · INR 1000 · 1000 rupees · 1000/- · 350 per person. Bare
// numbers under 100 aren't prices: "teams of 4 each", "2 per person".
const NUMBER = '(\\d[\\d,]*(?:\\.\\d+)?)(k\\b)?';
const AMOUNTS = [
  new RegExp(`(?:₹|\\brs\\.?|\\binr)\\s*${NUMBER}`, 'gi'),
  new RegExp(`${NUMBER}\\s*(?:rupees|rs\\b|inr\\b|bucks|\\/-)`, 'gi'),
  new RegExp(`${NUMBER}(?<=\\d{3}|k)\\s*(?:(?:per|a|each)\\s+(?:person|head|seat|ticket|month)|each\\b)`, 'gi'),
];

const amountsIn = (text: string): number[] =>
  AMOUNTS.flatMap((pattern) => [...text.matchAll(pattern)])
    .map((m) => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1));

/** "100% beginner friendly" is a figure of speech; "100% off" is not. */
const percentsIn = (text: string) =>
  [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|per\s?cent\b)(\s*(?:off|discount|refund))?/gi)]
    .filter((m) => m[1] !== '100' || m[2])
    .map((m) => Number(m[1]));

/** Ten or more digits in a row, however they are spaced. */
const phonesIn = (text: string) =>
  (text.replace(LINK, ' ').match(/\+?\d(?:[\s-]?\d){9,}/g) ?? []).map((p) => p.replace(/\D/g, ''));

const CLAIMS_HUMAN = /\b(?:i['’]?m|i am|this is)\s+(?:not\s+a\s+(?:ro)?bot\b|(?:an?\s+)?(?:actual\s+|real\s+)?(?:human|person)\b)/i;

const MAX_GROUP = 10;

function allowedAmounts(knowledge: Knowledge, facts: string): Set<number> {
  const allowed = new Set(amountsIn(facts));
  if (knowledge.events.ok) {
    for (const event of knowledge.events.data) {
      if (event.externally_managed) continue;
      const prices = [event.price, ...event.choices.flatMap((c) => c.options.map((o) => o.price_inr ?? 0))];
      for (const price of prices) {
        for (let people = 1; price > 0 && people <= MAX_GROUP; people++) allowed.add(price * people);
      }
    }
  }
  if (knowledge.guild.ok) {
    for (const plan of knowledge.guild.data.plans) if (plan.discount_inr > 0) allowed.add(plan.discount_inr);
  }
  return allowed;
}

/** Tidy a reply and make sure every link, amount and number in it is one of ours. */
export function checkReply(raw: string, knowledge: Knowledge): CheckResult {
  const text = tidy(raw);
  if (!text) return { ok: false, reason: 'The bot\'s reply was empty.' };
  if (CLAIMS_HUMAN.test(text)) return { ok: false, reason: 'The bot\'s reply sounded like it came from a person.' };

  const { stable, live } = renderKnowledge(knowledge);
  const facts = `${stable}\n${live}`;

  const links = new Set(linksIn(facts));
  if (linksIn(text).some((l) => !links.has(l))) {
    return { ok: false, reason: 'The bot\'s reply had a link that isn\'t one of ours.' };
  }
  const phones = phonesIn(facts);
  if (phonesIn(text).some((p) => !phones.some((known) => known.endsWith(p.slice(-10))))) {
    return { ok: false, reason: 'The bot\'s reply had a phone number that isn\'t ours.' };
  }
  const amounts = allowedAmounts(knowledge, facts);
  if (amountsIn(text).some((n) => n !== 0 && !amounts.has(n))) {
    return { ok: false, reason: 'The bot\'s reply had a price that isn\'t in the live details.' };
  }
  const percents = new Set(percentsIn(facts));
  if (percentsIn(text).some((n) => !percents.has(n))) {
    return { ok: false, reason: 'The bot\'s reply had a discount that isn\'t in the live details.' };
  }
  return { ok: true, text };
}

/** One message, or two split at a paragraph or sentence. Null if it needs more. */
export function splitForInstagram(text: string): string[] | null {
  if (bytes(text) <= MAX_MESSAGE_BYTES) return [text];
  // Latest break that keeps the first part within the limit. A full stop inside
  // a link or a price has no space after it, so those are never cut.
  for (const boundary of [/\n\n+/g, /\n|(?<=[.!?])\s+/g]) {
    let best: [string, string] | null = null;
    for (const m of text.matchAll(boundary)) {
      const first = text.slice(0, m.index).trim();
      const second = text.slice(m.index + m[0].length).trim();
      if (first && second && bytes(first) <= MAX_MESSAGE_BYTES && bytes(second) <= MAX_MESSAGE_BYTES) best = [first, second];
    }
    if (best) return best;
  }
  return null;
}
