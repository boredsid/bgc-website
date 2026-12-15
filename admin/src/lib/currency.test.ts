import { describe, expect, it } from 'vitest';
import { formatInr, formatPaise, isValidDecimalRupee } from './currency';

describe('currency helpers', () => {
  it('formats whole rupees compactly and preserves exact paise when fractional', () => {
    expect(formatInr(500)).toBe('₹500');
    expect(formatInr(125000)).toBe('₹1,25,000');
    expect(formatInr(512.09)).toBe('₹512.09');
    expect(formatInr(12.5)).toBe('₹12.50');
    expect(formatInr(-23.6)).toBe('−₹23.60');
    expect(formatInr(-100)).toBe('−₹100');
    expect(formatInr(null)).toBe('—');
  });

  it('formats paise integers into INR strings', () => {
    expect(formatPaise(50000)).toBe('₹500');
    expect(formatPaise(51209)).toBe('₹512.09');
    expect(formatPaise(null)).toBe('—');
  });

  it('validates positive rupee amounts with at most two decimal places', () => {
    expect(isValidDecimalRupee(100)).toBe(true);
    expect(isValidDecimalRupee(12.5)).toBe(true);
    expect(isValidDecimalRupee(0.01)).toBe(true);
    expect(isValidDecimalRupee(0)).toBe(false);
    expect(isValidDecimalRupee(-5)).toBe(false);
    expect(isValidDecimalRupee(12.345)).toBe(false);
    expect(isValidDecimalRupee(null)).toBe(false);
  });
});
