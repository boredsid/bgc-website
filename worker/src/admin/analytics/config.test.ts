import { describe, it, expect } from 'vitest';
import {
  computeNeurons,
  getDailyNeuronLimit,
  sanitizeSuggestedActions,
  DEFAULT_DAILY_NEURON_LIMIT,
  MAX_ALLOWED_DAILY_NEURON_LIMIT,
} from './config';

describe('analytics config helpers', () => {
  it('computes neurons accurately using official gpt-oss-120b rates with ceiling rounding', () => {
    expect(computeNeurons(0, 0)).toBe(0);
    // 1M input = 31,818 neurons; 1M output = 68,182 neurons
    expect(computeNeurons(1_000_000, 0)).toBe(31_818);
    expect(computeNeurons(0, 1_000_000)).toBe(68_182);
    // Typical single turn: 4,000 input + 1,000 output = 127.272 + 68.182 = 195.454 -> 196
    expect(computeNeurons(4_000, 1_000)).toBe(196);
    // Tiny positive usage never rounds down to 0
    expect(computeNeurons(10, 5)).toBe(1);
  });

  it('clamps daily neuron limit safely to <= 10,000', () => {
    expect(getDailyNeuronLimit({})).toBe(DEFAULT_DAILY_NEURON_LIMIT);
    expect(getDailyNeuronLimit({ AI_ANALYTICS_DAILY_NEURON_LIMIT: '8000' })).toBe(8000);
    expect(getDailyNeuronLimit({ AI_ANALYTICS_DAILY_NEURON_LIMIT: '25000' })).toBe(MAX_ALLOWED_DAILY_NEURON_LIMIT);
    expect(getDailyNeuronLimit({ AI_ANALYTICS_DAILY_NEURON_LIMIT: 'invalid' })).toBe(DEFAULT_DAILY_NEURON_LIMIT);
    expect(getDailyNeuronLimit({ AI_ANALYTICS_DAILY_NEURON_LIMIT: '50' })).toBe(DEFAULT_DAILY_NEURON_LIMIT);
  });

  it('strictly allowlists suggested admin action routes and blocks arbitrary or external URLs', () => {
    const actions = sanitizeSuggestedActions([
      { label: 'Add Priya as a booking', route: '/bookings/new' },
      { label: 'Evil link', route: 'https://evil.example.com' },
      { label: 'Unknown page', route: '/admin/secret' },
      { label: 'Duplicate', route: '/bookings/new' },
      { label: '', route: '/events' },
      { label: 'Third ignored', route: '/library' },
    ]);

    expect(actions).toEqual([
      { label: 'Add Priya as a booking', route: '/bookings/new' },
      { label: 'Open Upcoming Events', route: '/events' },
    ]);
  });
});
