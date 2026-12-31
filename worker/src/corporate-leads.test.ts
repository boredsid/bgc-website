import { describe, expect, it } from 'vitest';
import { companyDomain, leadDomains } from './corporate-leads';

describe('which company an address belongs to', () => {
  it.each([
    ['https://www.plum.games/', 'plum.games'],
    ['hi@Plum.games', 'plum.games'],
    ['plum.games', 'plum.games'],
    ['http://blr.desk.co.in:8080/a?b=c#d', 'blr.desk.co.in'],
    ['https://www.fund.com/portfolio?regions=india', 'fund.com'],
    ['mailto@acme.com.', 'acme.com'],
  ])('reads %s as %s', (address, domain) => expect(companyDomain(address)).toBe(domain));

  it.each([
    'priya@gmail.com', 'a@yahoo.co.in', 'a@outlook.com', 'https://www.linkedin.com/company/acme', 'https://acme.notion.site',
    'https://linktr.ee/acme', 'not an address', 'localhost', '127.0.0.1', '', null, undefined,
  ])('says nothing for %s', (address) => expect(companyDomain(address)).toBeNull());

  it('keeps both when a site and its email differ, and one when they match', () => {
    expect(leadDomains('https://fern.sg', 'hello@fern.com')).toEqual(['fern.sg', 'fern.com']);
    expect(leadDomains('https://www.acme.com', 'hi@acme.com')).toEqual(['acme.com']);
    expect(leadDomains(null, 'someone@gmail.com')).toEqual([]);
  });
});
