import { describe, it, expect, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./instagram-inbox', async (original) => ({ ...(await original<object>()), listWaitingChats: vi.fn(async () => []) }));
vi.mock('../payment-holds', () => ({ releaseExpiredPaymentHolds: vi.fn(async () => 0) }));

import { getSupabase } from '../supabase';
import { listWaitingChats } from './instagram-inbox';
import { aggregateRegistrations, handleSummary, type RegRow, type EventRow } from './summary';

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

function chainMock(result: { data?: any; count?: number | null; error?: any }) {
  const resolved = Promise.resolve({ data: result.data ?? [], count: result.count ?? 0, error: result.error ?? null });
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    neq: () => builder,
    gt: () => builder,
    gte: () => builder,
    lt: () => builder,
    lte: () => builder,
    in: () => builder,
    is: () => builder,
    not: () => builder,
    order: () => builder,
    limit: () => builder,
    then: (onFulfilled: any, onRejected: any) => resolved.then(onFulfilled, onRejected),
  };
  return builder;
}

describe('handleSummary waitlist_groups and needs_you', () => {
  it('groups active waitlists separately from drop-offs and includes both in needs_you counts', async () => {
    const now = Date.now();
    const soonIso = new Date(now + 2 * 86400_000).toISOString();
    const laterIso = new Date(now + 5 * 86400_000).toISOString();
    const pastIso = new Date(now - 2 * 86400_000).toISOString();

    const evFull = {
      id: 'ev-full', name: 'Full Night', date: soonIso, end_date: null, is_all_day: false, ends_at: soonIso,
      venue_name: 'Cafe', venue_area: 'HSR', capacity: 2, price: 400, description: null, price_includes: null,
      is_published: true, created_at: pastIso, externally_managed: false, external_registration_url: null, custom_questions: null,
    };
    const evSpotOpened = {
      id: 'ev-open', name: 'Spot Opened Night', date: laterIso, end_date: null, is_all_day: false, ends_at: laterIso,
      venue_name: 'Cafe', venue_area: 'HSR', capacity: 4, price: 400, description: null, price_includes: null,
      is_published: true, created_at: pastIso, externally_managed: false, external_registration_url: null, custom_questions: null,
    };

    let eventsCall = 0;
    let regsCall = 0;
    let leadsCall = 0;
    let guildCall = 0;
    let usersCall = 0;

    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'events') {
          eventsCall += 1;
          return eventsCall === 1 ? chainMock({ data: [evFull, evSpotOpened] }) : chainMock({ data: [] });
        }
        if (table === 'registrations') {
          regsCall += 1;
          if (regsCall === 1) {
            return chainMock({
              data: [
                { id: 'r1', event_id: 'ev-full', user_id: 'u1', phone: '9000000001', seats: 2, total_amount: 800, payment_status: 'confirmed', custom_answers: null },
                { id: 'r2', event_id: 'ev-open', user_id: 'u2', phone: '9000000002', seats: 2, total_amount: 800, payment_status: 'confirmed', custom_answers: null },
              ],
            });
          }
          if (regsCall === 2) return chainMock({ count: 0 });
          return chainMock({ data: [] });
        }
        if (table === 'guild_path_members') {
          guildCall += 1;
          if (guildCall === 2) return chainMock({ count: 0 });
          return chainMock({ data: [] });
        }
        if (table === 'leads') {
          leadsCall += 1;
          // 1st call: open drop-offs; 2nd call: active waitlists
          if (leadsCall === 1) {
            return chainMock({
              data: [
                {
                  id: 'd1', phone: '9111111111', name: 'Drop Person', seats: 1, event_id: 'ev-full',
                  last_step: 'checkout_started', waitlist_at: null, created_at: new Date(now - 3600_000).toISOString(),
                  events: evFull,
                },
                {
                  id: 'd2', phone: '9555555555', name: 'Other Drop', seats: 1, event_id: 'ev-open',
                  last_step: 'phone_entered', waitlist_at: null, created_at: new Date(now - 3600_000).toISOString(),
                  events: evSpotOpened,
                },
              ],
            });
          }
          return chainMock({
            data: [
              {
                id: 'w1', phone: '9222222222', name: 'First Full', email: 'f@x.com', seats: 2, event_id: 'ev-full',
                waitlist_at: new Date(now - 20 * 86400_000).toISOString(), created_at: new Date(now - 20 * 86400_000).toISOString(),
                events: evFull,
              },
              {
                id: 'w2', phone: '9333333333', name: 'Spot Waiter', email: 's@x.com', seats: 1, event_id: 'ev-open',
                waitlist_at: new Date(now - 7200_000).toISOString(), created_at: new Date(now - 7200_000).toISOString(),
                events: evSpotOpened,
              },
              {
                id: 'w-past', phone: '9444444444', name: 'Past Waiter', email: null, seats: 1, event_id: 'ev-past',
                waitlist_at: pastIso, created_at: pastIso,
                events: { id: 'ev-past', name: 'Old', date: pastIso, ends_at: pastIso, capacity: 2, is_published: true },
              },
            ],
          });
        }
        if (table === 'users') {
          usersCall += 1;
          return chainMock({ count: usersCall === 1 ? 10 : 2 });
        }
        if (table === 'user_promos') return chainMock({ count: 0 });
        return chainMock({ data: [] });
      },
    });

    const res = await handleSummary({} as any);
    expect(res.status).toBe(200);
    const body = await res.json() as any;

    // 2 upcoming waitlist groups + all drop-offs as one row = 3 people needs items
    expect(body.needs_you.waitlist_groups).toHaveLength(2);
    expect(body.needs_you.drop_off_groups).toHaveLength(2);
    expect(body.needs_you.rooms.people).toBe(3);
    expect(body.needs_you.total).toBe(3);
    expect(body.counts.waitlist_count).toBe(2);
    expect(body.counts.open_drop_offs).toBe(2);

    // Event with open spots bubbles ahead of full event
    expect(body.needs_you.waitlist_groups[0]).toMatchObject({
      event_id: 'ev-open',
      is_full: false,
      spots_open: 2,
      count: 1,
      total_seats: 1,
      suggested_event: null,
    });
    expect(body.needs_you.waitlist_groups[1]).toMatchObject({
      event_id: 'ev-full',
      is_full: true,
      spots_open: 0,
      count: 1,
      total_seats: 2,
      suggested_event: { id: 'ev-open', name: 'Spot Opened Night' },
    });
  });
});

describe('handleSummary Instagram chats', () => {
  const summary = async () => {
    (getSupabase as any).mockReturnValue({ from: () => chainMock({}) });
    const res = await handleSummary({} as any);
    return { status: res.status, body: await res.json() as any };
  };

  it('counts waiting chats as one thing to do, however many there are', async () => {
    const since = '2026-12-24T05:00:00+00:00';
    vi.mocked(listWaitingChats).mockResolvedValueOnce(['asha.plays', null, null, null].map((username) => ({ username, needs_human_since: since })));
    const { body } = await summary();
    expect(body.needs_you).toMatchObject({
      instagram_chats: { count: 4, oldest_since: since, names: ['asha.plays'] }, total: 1, rooms: { people: 1 },
    });
  });

  it('still loads Home when the chats cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(listWaitingChats).mockRejectedValueOnce(new Error('no such table'));
    const { status, body } = await summary();
    expect(status).toBe(200);
    expect(body.needs_you).toMatchObject({ instagram_chats: null, total: 0, unchecked: ['instagram'] });
  });
});
