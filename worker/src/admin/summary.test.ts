import { describe, it, expect } from 'vitest';
import { aggregateRegistrations, type RegRow, type EventRow } from './summary';

const event: EventRow = {
  id: 'e1', name: 'X', date: '2026-06-01T00:00:00Z',
  capacity: 30, custom_questions: [
    { id: 'meal', label: 'Meal', type: 'select', required: true, options: [{ value: 'Veg' }, { value: 'NonVeg' }] },
    { id: 'note', label: 'Note', type: 'text', required: false },
  ],
} as any;

const regs: RegRow[] = [
  { id: 'r1', user_id: 'u1', seats: 2, payment_status: 'confirmed', custom_answers: { meal: 'Veg', note: 'allergy: nuts' } },
  { id: 'r2', user_id: 'u2', seats: 1, payment_status: 'confirmed', custom_answers: { meal: 'NonVeg' } },
  { id: 'r3', user_id: 'u3', seats: 3, payment_status: 'pending', custom_answers: { meal: 'Veg' } },
  { id: 'r4', user_id: 'u4', seats: 1, payment_status: 'cancelled', custom_answers: { meal: 'Veg' } },
];

const guildUserIds = new Set(['u1']);

describe('aggregateRegistrations', () => {
  it('sums seats per status (not row count)', () => {
    const summary = aggregateRegistrations(event, regs, guildUserIds);
    expect(summary.totals.confirmed).toBe(3); // 2 + 1
    expect(summary.totals.pending).toBe(3);
    expect(summary.totals.cancelled).toBe(1);
  });

  it('capacity_used includes confirmed AND pending seats, excludes cancelled', () => {
    const summary = aggregateRegistrations(event, regs, guildUserIds);
    expect(summary.capacity_used).toBe(6); // 2 + 1 + 3
  });

  it('guild_member_count sums seats of confirmed regs whose user_id is in guild set', () => {
    const summary = aggregateRegistrations(event, regs, guildUserIds);
    expect(summary.guild_member_count).toBe(2); // r1 has 2 seats, user u1 in guild
  });

  it('host_count sums seats of confirmed community host registrations only', () => {
    const withHosts: RegRow[] = [
      ...regs,
      { id: 'r5', user_id: 'u5', seats: 1, payment_status: 'confirmed', custom_answers: null, is_community_host: true },
      { id: 'r6', user_id: 'u6', seats: 2, payment_status: 'confirmed', custom_answers: null, is_community_host: true },
      { id: 'r7', user_id: 'u7', seats: 1, payment_status: 'cancelled', custom_answers: null, is_community_host: true },
      { id: 'r8', user_id: 'u8', seats: 1, payment_status: 'pending', custom_answers: null, is_community_host: true },
    ];
    expect(aggregateRegistrations(event, withHosts, guildUserIds).host_count).toBe(3); // r5 + r6
    expect(aggregateRegistrations(event, regs, guildUserIds).host_count).toBe(0);
  });

  it('aggregates select answers by seats from confirmed and pending (excludes cancelled)', () => {
    const summary = aggregateRegistrations(event, regs, guildUserIds);
    const meal = summary.custom_question_summary.meal;
    // r1: 2 Veg seats, r2: 1 NonVeg seat, r3: 3 Veg seats (pending), r4: cancelled
    expect(meal).toEqual({ type: 'select', counts: { Veg: 5, NonVeg: 1 } });
  });

  it('collects text answers from confirmed and pending (excludes cancelled)', () => {
    const summary = aggregateRegistrations(event, regs, guildUserIds);
    const note = summary.custom_question_summary.note;
    expect(note).toEqual({ type: 'text', count: 1, answers: ['allergy: nuts'] });
  });

  it('sums paid_so_far across confirmed registrations only', () => {
    const withAmounts: RegRow[] = [
      { id: 'r1', user_id: 'u1', seats: 2, total_amount: 800, payment_status: 'confirmed', custom_answers: null },
      { id: 'r2', user_id: 'u2', seats: 1, total_amount: 400, payment_status: 'confirmed', custom_answers: null },
      { id: 'r3', user_id: 'u3', seats: 1, total_amount: 400, payment_status: 'pending', custom_answers: null },
      { id: 'r4', user_id: 'u4', seats: 1, total_amount: 400, payment_status: 'cancelled', custom_answers: null },
    ];
    expect(aggregateRegistrations(event, withAmounts, guildUserIds).paid_so_far).toBe(1200);
  });
});
