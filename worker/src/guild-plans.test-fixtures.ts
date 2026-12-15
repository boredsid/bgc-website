// Test fixtures: the plan rows migration 030 seeds, as the Worker reads them.
import type { GuildPlan } from './guild-plans';

const base = {
  kind: 'member' as const,
  tag_along_percent: 100,
  replay_discount_max_inr: null,
  seat_discount_cap_inr: 1000,
  badge: null,
  extra_benefit: null,
};

/** The plans sold before Guild Path v2 (version 1 of each family). */
export const ORIGINAL = {
  initiate: {
    ...base, id: 'plan-initiate-1', tier: 'initiate', version: 1, name: 'Initiate', price_inr: 600, term_months: 3,
    event_discount_percent: 20, tag_along_kind: 'second_seat', tag_along_seats: 0, tag_along_percent: 10,
    replay_discount_percent: 20, on_sale: false, first_on_sale_at: '2026-04-13T18:30:00Z', color: '#4ECDC4',
    extra_benefit: 'Early access and Guild Path only events',
  },
  adventurer: {
    ...base, id: 'plan-adventurer-1', tier: 'adventurer', version: 1, name: 'Adventurer', price_inr: 2000, term_months: 3,
    event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 1, replay_discount_percent: 100,
    replay_discount_max_inr: 1000, on_sale: false, first_on_sale_at: '2026-04-13T18:30:00Z', badge: 'Recommended', color: '#FFD166',
  },
  guildmaster: {
    ...base, id: 'plan-guildmaster-1', tier: 'guildmaster', version: 1, name: 'Guildmaster', price_inr: 8000, term_months: 12,
    event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 5, replay_discount_percent: 100,
    on_sale: false, first_on_sale_at: '2026-04-13T18:30:00Z', badge: 'Best Value', color: '#C3A6FF',
  },
} satisfies Record<string, GuildPlan>;

/** The Guild Path v2 plans, as they will be once put on sale. */
export const V2 = {
  initiate: {
    ...base, id: 'plan-initiate-2', tier: 'initiate', version: 2, name: 'Initiate', price_inr: 999, term_months: 1,
    event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 0, replay_discount_percent: 0,
    on_sale: true, first_on_sale_at: '2026-12-20T05:00:00Z', color: '#4ECDC4',
  },
  adventurer: {
    ...base, id: 'plan-adventurer-2', tier: 'adventurer', version: 2, name: 'Adventurer', price_inr: 2499, term_months: 3,
    event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 1, replay_discount_percent: 25,
    on_sale: true, first_on_sale_at: '2026-12-20T05:00:00Z', badge: 'Recommended', color: '#FFD166',
  },
  pathfinder: {
    ...base, id: 'plan-pathfinder-1', tier: 'pathfinder', version: 1, name: 'Pathfinder', price_inr: 4999, term_months: 6,
    event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 2, replay_discount_percent: 50,
    on_sale: true, first_on_sale_at: '2026-12-20T05:00:00Z', color: '#A8E6CF',
  },
  guildmaster: {
    ...base, id: 'plan-guildmaster-2', tier: 'guildmaster', version: 2, name: 'Guildmaster', price_inr: 7999, term_months: 12,
    event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 4, replay_discount_percent: 100,
    on_sale: true, first_on_sale_at: '2026-12-20T05:00:00Z', badge: 'Best Value', color: '#C3A6FF',
  },
} satisfies Record<string, GuildPlan>;

export const HOST_PERK: GuildPlan = {
  ...base, id: 'plan-host', tier: 'initiate', kind: 'community_host', version: 1, name: 'Community host perk',
  price_inr: 0, term_months: null, event_discount_percent: 20, tag_along_kind: 'second_seat', tag_along_seats: 0,
  tag_along_percent: 10, replay_discount_percent: 20, on_sale: false, first_on_sale_at: null, color: '#4ECDC4',
};
