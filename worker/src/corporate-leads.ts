// worker/src/corporate-leads.ts
// Which company a website or email address belongs to, so a form filled in by
// someone we wrote to can join the lead we already have.

/** Addresses anyone can have, and sites that host pages for others. They say nothing about a company. */
const SHARED_DOMAINS = [
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'zoho.com', 'zohomail.com', 'zohomail.in', 'rediffmail.com', 'yandex.com',
  'gmx.com', 'mail.com', 'fastmail.com', 'hey.com', 'duck.com',
  'linkedin.com', 'instagram.com', 'facebook.com', 'x.com', 'twitter.com', 'youtube.com', 'linktr.ee', 'google.com',
  'notion.site', 'notion.so', 'wixsite.com', 'wordpress.com', 'substack.com', 'medium.com', 'github.io', 'vercel.app',
  'netlify.app', 'framer.website', 'webflow.io', 'luma.com', 'lu.ma',
];

function isShared(domain: string): boolean {
  // yahoo.com, yahoo.co.in, ymail.com and the rest.
  if (/^(yahoo|ymail|rocketmail)\./.test(domain)) return true;
  return SHARED_DOMAINS.some((s) => domain === s || domain.endsWith(`.${s}`));
}

/** "https://www.plum.games/team" and "hi@plum.games" → "plum.games". Null when it's shared or isn't one. */
export function companyDomain(address: string | null | undefined): string | null {
  const text = (address ?? '').trim().toLowerCase();
  if (!text) return null;
  const host = text
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .split(/[/?#\s]/)[0]
    .replace(/^.*@/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[\d.]+$/.test(host)) return null;
  return isShared(host) ? null : host;
}

/** Every domain that means this company. A site and its email address can differ. */
export function leadDomains(website: string | null | undefined, email: string | null | undefined): string[] {
  return [...new Set([companyDomain(website), companyDomain(email)].filter((d): d is string => d !== null))];
}
