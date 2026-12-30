import { describe, expect, it } from 'vitest';
import { editDistance, markTyped, normalise } from './marking';

describe('normalise', () => {
  it.each([
    ['The Beatles!', 'beatles'], ['  São Paulo ', 'sao paulo'], ["Settler's", 'settlers'], ['Dungeons & Dragons', 'dungeons and dragons'],
    ['Seven Wonders', '7 wonders'], ['1,000', '1000'], ['1,00,000', '100000'], ['The', 'the'], ['बेंगलुरु', normalise('बेंगलुरु')],
  ])('%s → %s', (from, to) => expect(normalise(from)).toBe(to));
});

describe('markTyped', () => {
  const mark = (given: string, answer = 'France', accept: string[] = []) => markTyped(given, answer, accept);

  it('marks matches right whatever the case, accents or punctuation', () => {
    for (const x of ['France', 'france', ' FRANCE! ', 'the France']) expect(mark(x)).toBe(true);
    expect(mark('newyork', 'New York')).toBe(true);
    expect(mark('7', 'Seven')).toBe(true);
    expect(mark('Brazil', 'Brasil', ['Brazil'])).toBe(true);
  });

  it('sends close ones to the host instead of guessing', () => {
    for (const x of ['Frnace', 'Frances', 'Franse']) expect(mark(x)).toBeNull();
    expect(mark('Tagore', 'Rabindranath Tagore')).toBeNull();
    expect(mark('Rabindranath Tagor', 'Rabindranath Tagore')).toBeNull();
  });

  it('marks anything else wrong', () => {
    for (const x of ['Russia', 'Greece', '', '   ', '???']) expect(mark(x)).toBe(false);
    expect(mark('Oslo', 'Oman')).toBe(false);
    expect(mark('ox', 'pig')).toBe(false);
  });

  it('never treats a number as nearly right', () => {
    expect(mark('1921', '1912')).toBe(false);
    expect(mark('44', '45')).toBe(false);
    expect(mark('Apollo 12', 'Apollo 11')).toBe(false);
    expect(mark('3.5', '35')).toBe(false);
    expect(mark('Appolo 11', 'Apollo 11')).toBeNull();
  });
});

it('counts a swap as one edit', () => {
  expect(editDistance('frnace', 'france')).toBe(1);
  expect(editDistance('', 'abc')).toBe(3);
});
