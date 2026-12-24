import { beforeEach, describe, expect, it, vi } from 'vitest';
import { countOptionSeats, loadUpcomingEvents } from './public-events';

const EVENT = {
  id: 'E1', name: 'Mind Games', description: 'Heavy games', date: '2027-01-10T07:30:00Z', end_date: null, is_all_day: false,
  venue_name: 'The Venue', venue_area: 'Koramangala', price: 350, price_includes: null, capacity: 16,
  guild_path_exclusive: false, replay_pass_free: false, externally_managed: false, external_registration_url: null,
  llm_notes: 'Bring water',
  custom_questions: [
    { id: 'g', label: 'Game', type: 'radio', options: [{ value: 'Blood Rage', capacity: 4 }, { value: 'SETI', price: 500 }] },
    { id: 'n', label: 'Anything else?', type: 'text' },
  ],
};

function db(events: unknown, regs: unknown) {
  return {
    from: (table: string) => table === 'events'
      ? { select: () => ({ eq: () => ({ gte: () => ({ order: async () => events }) }) }) }
      : { select: () => ({ in: () => ({ neq: async () => regs }) }) },
  } as any;
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('loadUpcomingEvents', () => {
  it('counts seats, not bookings, for the event and each limited option', async () => {
    const out = await loadUpcomingEvents(db({ data: [EVENT], error: null }, { data: [
      { event_id: 'E1', seats: 3, custom_answers: { g: 'Blood Rage' } },
      { event_id: 'E1', seats: 2, custom_answers: { g: 'SETI' } },
      { event_id: 'other', seats: 9, custom_answers: null },
    ], error: null }));
    expect(out).toMatchObject({ ok: true, data: [{
      spots_remaining: 11, venue: 'The Venue, Koramangala', notes: 'Bring water',
      choices: [{ label: 'Game', options: [
        { value: 'Blood Rage', price_inr: null, spots_left: 1 },
        { value: 'SETI', price_inr: 500, spots_left: null },
      ] }],
    }] });
  });

  it('tells "none" apart from "could not load"', async () => {
    expect(await loadUpcomingEvents(db({ data: [], error: null }, null))).toEqual({ ok: true, data: [] });
    expect(await loadUpcomingEvents(db({ data: null, error: { message: 'down' } }, null))).toEqual({ ok: false });
  });

  it('fails rather than showing every seat free when bookings cannot be read', async () => {
    expect(await loadUpcomingEvents(db({ data: [EVENT], error: null }, { data: null, error: { message: 'down' } })))
      .toEqual({ ok: false });
  });
});

describe('countOptionSeats', () => {
  it('skips questions without limits and survives missing answers', () => {
    expect(countOptionSeats(
      [{ id: 'a', options: [{ capacity: 2 }] }, { id: 'b', options: [{}] }, { id: 'c' }],
      [{ seats: 2, custom_answers: { a: 'x', b: 'y' } }, { seats: 1, custom_answers: null }, { seats: 1 }],
    )).toEqual({ a: { x: 2 } });
    expect(countOptionSeats(null, [])).toEqual({});
  });
});
