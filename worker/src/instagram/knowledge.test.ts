import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCommunityCache } from '../community';
import { publicPlans } from '../guild-plans';
import { V2 } from '../guild-plans.test-fixtures';
import type { PublicEvent } from '../public-events';
import {
  describeTiming, fillPlaceholders, loadKnowledge, renderEvent, renderKnowledge, type Knowledge,
} from './knowledge';

const NOW = new Date('2026-12-24T06:10:00Z'); // Thu 24 Dec, 11:40 AM in Bangalore
const SITE = 'https://boardgamecompany.in';

const EVENT: PublicEvent = {
  id: 'E1', name: 'Mind Games', description: 'Heavy\neuro games', date: '2027-01-10T07:30:00Z', end_date: null,
  is_all_day: false, venue: 'The Venue, Koramangala', price: 350,
  price_includes: 'Includes ₹150 redeemable at the venue', spots_remaining: 12, guild_path_exclusive: false,
  replay_pass_free: false, externally_managed: false, external_registration_url: null, choices: [], notes: null,
};

const PROMO = {
  id: 'p1', name: 'Holiday Sale', banner_text: null, discount_mode: 'percent', discount_percent: 10, tier_prices_inr: {},
  membership_starts_at: '2027-01-01', starts_at: '2026-12-20T00:00:00Z', ends_at: '2026-12-31T18:29:59Z', is_active: true,
} as any;

const BASE: Knowledge = {
  now: NOW,
  community: {
    website: SITE, whatsapp_group: 'https://chat.whatsapp.com/X', instagram: 'https://instagram.com/bgc', discord: null,
    admin_contact_whatsapp: 'https://wa.me/919606598024', admin_contact_phone: '+91 96065 98024',
    player_count: '4k+', about: 'We play games.',
  },
  events: { ok: true, data: [EVENT] },
  guild: { ok: true, data: publicPlans([V2.initiate, V2.pathfinder], null, '2026-12-24') },
  library: { ok: true, data: [{ title: 'Catan', player_count: '3-4' }, { title: 'SETI', player_count: null }] },
  answers: { ok: true, data: [
    { title: 'WhatsApp', asks: ['Got a group?'], action: 'answer', answer: 'Share {whatsapp_group}' },
    { title: 'Refunds', asks: [], action: 'hand_off', answer: 'ignored note' },
  ] },
};

const event = (over: Partial<PublicEvent>, now = NOW) => renderEvent({ ...EVENT, ...over }, SITE, now);

beforeEach(() => { clearCommunityCache(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('renderEvent', () => {
  it('gives date, distance, price, spots and a tracked link', () => {
    const text = event({});
    expect(text).toContain('When: Sun, 10 Jan 2027, 1:00 PM (in 17 days)');
    expect(text).toContain('Price: ₹350 per person');
    expect(text).toContain('Price note: Includes ₹150 redeemable at the venue');
    expect(text).toContain('Spots: available');
    expect(text).toContain(`${SITE}/register?event=E1&source=instagram-bot`);
    expect(text).toContain('About: Heavy euro games');
  });

  it('spells out a linked word, since a DM can\'t link one', () => {
    expect(event({ description: 'Read the [house rules](https://example.com/rules).' }))
      .toContain('About: Read the house rules (https://example.com/rules).');
  });

  it('says how many are left only when few are, and points to the waitlist when full', () => {
    expect(event({ spots_remaining: 6 })).toContain('Spots: available');
    expect(event({ spots_remaining: 5 })).toContain('Spots: 5 left');
    expect(event({ spots_remaining: 0 })).toMatch(/Spots: full.*waitlist/);
  });

  it('lists the games with prices and seats, and explains the price rule', () => {
    const text = event({ choices: [{ id: 'g', label: 'Pick a game', options: [
      { value: 'Blood Rage', price_inr: null, spots_left: 1 },
      { value: 'SETI', price_inr: 500, spots_left: 0 },
      { value: 'Demo', price_inr: 0, spots_left: null },
    ] }] });
    expect(text).toContain('Pick a game: Blood Rage (1 left); SETI (₹500, full); Demo (free)');
    expect(text).toContain('A choice below with its own price replaces this');
    expect(event({ choices: [{ id: 'g', label: 'Game', options: [{ value: 'A', price_inr: null, spots_left: null }] }] }))
      .not.toContain('replaces this');
  });

  it('never quotes a BGC price or spots for a partner event', () => {
    const text = event({ externally_managed: true, external_registration_url: 'https://partner.example/x', price: 0, spots_remaining: 0 });
    expect(text).toContain('Booking link: https://partner.example/x');
    expect(text).not.toMatch(/^Price:|^Spots:|\/register\?/m);
  });

  it('flags Guild-only, REPLAY-free and free events', () => {
    const text = event({ guild_path_exclusive: true, replay_pass_free: true, price: 0, price_includes: null });
    expect(text).toContain('Only for active Guild Path members');
    expect(text).toContain('REPLAY');
    expect(text).toContain('Price: Free');
    expect(text).not.toContain('Price note');
  });

  it('handles all-day and multi-day events', () => {
    const text = event({ is_all_day: true, date: '2026-12-23T18:30:00Z', end_date: '2026-12-26T18:29:59Z' }, new Date('2026-12-25T06:00:00Z'));
    expect(text).toContain('24 – 26 Dec 2026, All day (on now, already under way)');
  });
});

describe('describeTiming', () => {
  const at = (iso: string, now: string, is_all_day = false) => describeTiming({ date: iso, end_date: null, is_all_day }, new Date(now));
  it('counts Bangalore calendar days, not UTC ones', () => {
    // 11:30 PM and 12:30 AM IST fall on the same UTC day but different local ones.
    expect(at('2026-12-25T07:30:00Z', '2026-12-24T18:00:00Z')).toBe('tomorrow');
    expect(at('2026-12-25T07:30:00Z', '2026-12-24T19:00:00Z')).toBe('today');
    expect(at('2026-12-25T07:30:00Z', '2026-12-25T08:00:00Z')).toBe('today, already started');
    expect(at('2026-12-24T18:30:00Z', '2026-12-25T08:00:00Z', true)).toBe('today');
  });
});

describe('renderKnowledge', () => {
  it('puts slow-moving facts in stable and live ones in live', () => {
    const { stable, live } = renderKnowledge(BASE);
    expect(stable).toContain('2 games (players in brackets): Catan (3-4); SETI');
    expect(stable).toContain('- Answer: WhatsApp (e.g. "Got a group?"). Share https://chat.whatsapp.com/X');
    expect(stable).toContain('- Always hand off: Refunds.');
    expect(stable).not.toContain('ignored note');
    expect(stable).not.toMatch(/Mind Games|₹|2026/);
    expect(live).toContain('Thu, 24 Dec 2026, 11:40 AM, Bangalore time');
    expect(live).toContain('Pathfinder: ₹4,999 for 6 months.');
  });

  it('shows a sale with its end, old price and deferred start', () => {
    const { live } = renderKnowledge({ ...BASE, guild: { ok: true, data: publicPlans([V2.guildmaster], PROMO, '2026-12-24') } });
    expect(live).toContain('Holiday Sale, ends 31 Dec 2026');
    expect(live).toContain('usually ₹7,999');
    expect(live).toContain('Memberships bought now start on 1 Jan 2027');
  });

  it('never turns a failed lookup into "nothing on"', () => {
    const down = { ok: false } as const;
    const { stable, live } = renderKnowledge({ ...BASE, events: down, guild: down, library: down, answers: down });
    expect(live.match(/UNAVAILABLE/g)).toHaveLength(2);
    expect(stable).toContain('UNAVAILABLE. Hand off every message.');
    expect(live).not.toContain('None are announced');
    expect(renderKnowledge({ ...BASE, events: { ok: true, data: [] } }).live).toContain('None are announced right now');
  });

  it('fills known placeholders and leaves unknown ones visible', () => {
    expect(fillPlaceholders('{game_count} games, {player_count}, {nope}', BASE)).toBe('2 games, 4k+, {nope}');
    expect(fillPlaceholders('{game_count} games', { ...BASE, library: { ok: false } })).toBe('plenty of games');
  });
});

describe('loadKnowledge', () => {
  it('asks for public game columns only, and isolates one failed lookup', async () => {
    const selects: Record<string, string> = {};
    const chain = (table: string): any => {
      const result = table === 'guild_plans' ? { data: null, error: { message: 'down' } }
        : table === 'games' ? { data: [{ title: 'Catan', player_count: '3-4', owned_by: 'secret' }], error: null }
        : { data: table === 'community_details' || table === 'guild_promos' ? null : [], error: null };
      const q: any = { then: (ok: any, no: any) => Promise.resolve(result).then(ok, no) };
      for (const m of ['eq', 'gte', 'lte', 'order', 'in', 'neq', 'limit', 'maybeSingle']) q[m] = () => q;
      q.select = (cols: string) => { selects[table] = cols; return q; };
      return q;
    };
    const k = await loadKnowledge({ from: chain } as any, {}, NOW);
    expect(k.guild.ok).toBe(false);
    expect(k.events).toEqual({ ok: true, data: [] });
    expect(k.answers).toEqual({ ok: true, data: [] });
    expect(selects.games).toBe('title, player_count');
    expect(JSON.stringify(k)).not.toContain('secret');
  });
});
