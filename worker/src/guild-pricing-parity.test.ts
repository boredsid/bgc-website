// The registration form prices from a hand-copied mirror of the Guild step
// (src/lib/guild-pricing.ts). This runs both over the same cases so they can't
// drift apart unnoticed.
import { describe, expect, it } from 'vitest';
import { applyGuildPathSeats as worker } from './pricing';
import { applyGuildPathSeats as site } from '../../src/lib/guild-pricing';

const cases: Parameters<typeof worker>[0][] = [];
for (const seatPrice of [0, 333, 500, 1000, 1400]) {
  for (const seats of [1, 2, 3, 6]) {
    for (const existingSeats of [0, 1, 2]) {
      for (const seatDiscountCap of [null, 1000]) {
        cases.push({ seatPrice, seats, existingSeats, eventDiscountPercent: 100, seatDiscountCap, tagAlong: { kind: 'allowance', remaining: 0 } });
        cases.push({ seatPrice, seats, existingSeats, eventDiscountPercent: 100, seatDiscountCap, tagAlong: { kind: 'allowance', remaining: 2 } });
        cases.push({ seatPrice, seats, existingSeats, eventDiscountPercent: 100, seatDiscountCap, tagAlong: { kind: 'allowance', remaining: 5 } });
        cases.push({ seatPrice, seats, existingSeats, eventDiscountPercent: 20, seatDiscountCap, tagAlong: { kind: 'second_seat', percent: 10 } });
        cases.push({ seatPrice, seats, existingSeats, eventDiscountPercent: 50, seatDiscountCap, tagAlong: { kind: 'allowance', remaining: 1 } });
      }
    }
  }
}

describe('Guild pricing: worker and registration-form mirror agree', () => {
  it(`gives identical results over ${cases.length} cases`, () => {
    for (const c of cases) expect(site(c)).toEqual(worker(c));
  });
});
