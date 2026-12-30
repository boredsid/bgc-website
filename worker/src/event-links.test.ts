import { describe, expect, it } from 'vitest';
import { linkParts as site, linkWords } from '../../src/lib/event-links';
import { linkParts, spellOutLinks } from './event-links';

const RULES = 'https://example.com/rules';

const cases: Record<string, [string, ReturnType<typeof linkParts>]> = {
  'linked words': [`Read the [house rules](${RULES}) first.`, [
    { text: 'Read the ' }, { text: 'house rules', url: RULES }, { text: ' first.' },
  ]],
  'two links in a row': [`[One](${RULES})[Two](http://two.in)`, [
    { text: 'One', url: RULES }, { text: 'Two', url: 'http://two.in' },
  ]],
  'a pasted address, without the full stop after it': [`See ${RULES}. Bring snacks`, [
    { text: 'See ' }, { text: RULES, url: RULES }, { text: '. Bring snacks' },
  ]],
  'a pasted address inside brackets': [`Rules (${RULES}) apply`, [
    { text: 'Rules (' }, { text: RULES, url: RULES }, { text: ') apply' },
  ]],
  'an address with its own brackets': ['[Go](https://en.wikipedia.org/wiki/Go_(game))!', [
    { text: 'Go', url: 'https://en.wikipedia.org/wiki/Go_(game)' }, { text: '!' },
  ]],
  'a missing https:// and stray spaces': ['[ Rules ] ( example.com/rules )', [
    { text: 'Rules', url: RULES },
  ]],
  'a missing last bracket, where only the address links': [`[Rules](${RULES}`, [
    { text: '[Rules](' }, { text: RULES, url: RULES },
  ]],
};

const leftAsTyped = [
  'Heavy euro games, from 2 pm.',
  'Bring a friend [optional] (or two)',
  '[Snacks](optional)',
  '[Snacks](e.g.)',
  '[rules]https//example.com',
  '[rules](/library)',
  '[rules](javascript:alert(1))',
  '[rules](JavaScript:alert(1)//example.com)',
  '[rules](data:text/html,hi)',
  '[rules](mailto:someone@example.com)',
  '[ ](https:///)',
  'https://',
  '  spaces\nand lines  ',
  '',
];

describe('linkParts', () => {
  for (const [name, [text, parts]] of Object.entries(cases)) {
    it(`reads ${name}`, () => expect(linkParts(text)).toEqual(parts));
  }

  it('leaves everything else exactly as typed', () => {
    for (const text of leftAsTyped) {
      expect(linkParts(text)).toEqual(text ? [{ text }] : []);
      // An unchanged invite is what stops guests being emailed again.
      expect(spellOutLinks(text)).toBe(text);
    }
  });

  it('is the same on the website', () => {
    const texts = [...Object.values(cases).map(([text]) => text), ...leftAsTyped];
    for (const text of texts) expect(site(text)).toEqual(linkParts(text));
  });

  it('stays quick on long, broken input', () => {
    const started = Date.now();
    for (const text of ['['.repeat(20000), '[a]('.repeat(5000), `[a](${'('.repeat(20000)}`, `https://${'('.repeat(20000)}`]) linkParts(text);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('plain-text versions', () => {
  it('spells the address out after the words', () => {
    expect(spellOutLinks(`Read the [house rules](${RULES}). Map: ${RULES}`))
      .toBe(`Read the house rules (${RULES}). Map: ${RULES}`);
  });

  it('can keep only the words', () => {
    expect(linkWords(`Read the [house rules](${RULES}).`)).toBe('Read the house rules.');
  });
});
