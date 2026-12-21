import type { SupabaseClient } from '@supabase/supabase-js';
import { currentBangaloreDate } from './finance-date';
import {
  formatShortIstDate,
  pricePlanWithPromo,
  toPublicPromo,
  type GuildPromo,
  type PublicPromo,
} from './guild-promos';

/**
 * Guild Path plans (migration 030, Guild Path v2).
 *
 * Plans are rows in `guild_plans`, edited by full admins from the Plans &
 * prices page — this module holds no prices. It is the logic over those rows:
 * the card copy, which membership wins when someone holds several, and the
 * numbers the price pipeline needs.
 *
 * Each membership points at the exact plan *version* it was sold under, and a
 * version someone has bought is frozen in the database, so "honour what they
 * paid for" falls out of reading the membership's own plan. Never derive a
 * membership's benefits from its tier alone.
 */

export type GuildTier = 'initiate' | 'adventurer' | 'pathfinder' | 'guildmaster';

/** The four plan families, in the order they are shown and ranked. */
export const GUILD_TIERS: readonly GuildTier[] = ['initiate', 'adventurer', 'pathfinder', 'guildmaster'];

export type PlanKind = 'member' | 'community_host';
export type TagAlongKind = 'allowance' | 'second_seat';

/** The palette swatches a plan card may use (mirrored by the DB check). */
export const PLAN_COLORS = ['#4ECDC4', '#FFD166', '#A8E6CF', '#C3A6FF', '#FF6B6B', '#F47B20'] as const;

export interface GuildPlan {
  id: string;
  tier: GuildTier;
  kind: PlanKind;
  version: number;
  name: string;
  price_inr: number;
  /** Null only for the community host perk, which never expires. */
  term_months: number | null;
  event_discount_percent: number;
  tag_along_kind: TagAlongKind;
  tag_along_seats: number;
  tag_along_percent: number;
  replay_discount_percent: number;
  replay_discount_max_inr: number | null;
  seat_discount_cap_inr: number | null;
  on_sale: boolean;
  first_on_sale_at: string | null;
  badge: string | null;
  color: string;
  extra_benefit: string | null;
}

/** Every column a reader needs. Audit columns are left out on purpose. */
export const PLAN_COLUMNS =
  'id, tier, kind, version, name, price_inr, term_months, event_discount_percent, ' +
  'tag_along_kind, tag_along_seats, tag_along_percent, replay_discount_percent, ' +
  'replay_discount_max_inr, seat_discount_cap_inr, on_sale, first_on_sale_at, badge, color, extra_benefit';

export function isGuildTier(value: unknown): value is GuildTier {
  return typeof value === 'string' && (GUILD_TIERS as readonly string[]).includes(value);
}

export function tierOrder(tier: string): number {
  const i = (GUILD_TIERS as readonly string[]).indexOf(tier);
  return i === -1 ? -1 : i;
}

const TIER_NAMES: Record<GuildTier, string> = {
  initiate: 'Initiate',
  adventurer: 'Adventurer',
  pathfinder: 'Pathfinder',
  guildmaster: 'Guildmaster',
};

export function tierName(tier: string): string {
  return isGuildTier(tier) ? TIER_NAMES[tier] : tier;
}

// ---------------------------------------------------------------------------
// Reading plans
// ---------------------------------------------------------------------------

export function sortPlans<T extends Pick<GuildPlan, 'tier' | 'version'>>(plans: T[]): T[] {
  return [...plans].sort((a, b) => tierOrder(a.tier) - tierOrder(b.tier) || a.version - b.version);
}

/** The member plans on sale now, in family order. */
export async function fetchPlansOnSale(supabase: SupabaseClient): Promise<GuildPlan[]> {
  const { data, error } = await supabase
    .from('guild_plans')
    .select(PLAN_COLUMNS)
    .eq('kind', 'member')
    .eq('on_sale', true);
  if (error) throw new Error('Could not load Guild Path plans');
  return sortPlans((data || []) as unknown as GuildPlan[]);
}

/** The version of one family on sale now, or null when that family isn't sold. */
export async function fetchPlanOnSale(supabase: SupabaseClient, tier: GuildTier): Promise<GuildPlan | null> {
  const { data, error } = await supabase
    .from('guild_plans')
    .select(PLAN_COLUMNS)
    .eq('kind', 'member')
    .eq('tier', tier)
    .eq('on_sale', true)
    .maybeSingle();
  if (error) throw new Error('Could not load the Guild Path plan');
  return (data as unknown as GuildPlan | null) ?? null;
}

// ---------------------------------------------------------------------------
// The original plans, as a fallback
// ---------------------------------------------------------------------------

/**
 * The plans as they were before migration 030, by tier.
 *
 * Production memberships always carry their plan (`plan_id` is not null and
 * every reader embeds it), so this exists only for a row that arrives without
 * one — older test fixtures, mainly. It is what such a row was sold under.
 */
export function originalPlanFor(tier: string, source?: string | null): GuildPlan {
  const base = {
    kind: 'member' as PlanKind,
    version: 1,
    tag_along_percent: 100,
    replay_discount_max_inr: null as number | null,
    seat_discount_cap_inr: 1000 as number | null,
    on_sale: false,
    first_on_sale_at: null,
    badge: null,
    extra_benefit: null,
  };
  if (source === 'community_host') {
    return {
      ...base, id: 'original:community_host', tier: 'initiate', kind: 'community_host',
      name: 'Community host perk', price_inr: 0, term_months: null, event_discount_percent: 20,
      tag_along_kind: 'second_seat', tag_along_seats: 0, tag_along_percent: 10,
      replay_discount_percent: 20, color: '#4ECDC4',
    };
  }
  if (tier === 'adventurer') {
    return {
      ...base, id: 'original:adventurer', tier, name: 'Adventurer', price_inr: 2000, term_months: 3,
      event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 1,
      replay_discount_percent: 100, replay_discount_max_inr: 1000, color: '#FFD166',
    };
  }
  if (tier === 'guildmaster') {
    return {
      ...base, id: 'original:guildmaster', tier, name: 'Guildmaster', price_inr: 8000, term_months: 12,
      event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 5,
      replay_discount_percent: 100, color: '#C3A6FF',
    };
  }
  if (tier === 'pathfinder') {
    // Pathfinder never existed before 030; a row without its plan gets the
    // terms it was first sold at.
    return {
      ...base, id: 'original:pathfinder', tier, name: 'Pathfinder', price_inr: 4999, term_months: 6,
      event_discount_percent: 100, tag_along_kind: 'allowance', tag_along_seats: 2,
      replay_discount_percent: 50, color: '#A8E6CF',
    };
  }
  return {
    ...base, id: 'original:initiate', tier: 'initiate', name: 'Initiate', price_inr: 600, term_months: 3,
    event_discount_percent: 20, tag_along_kind: 'second_seat', tag_along_seats: 0, tag_along_percent: 10,
    replay_discount_percent: 20, color: '#4ECDC4',
  };
}

/** A membership's plan: the embedded one, or the original terms for its tier. */
export function planOfMembership(row: {
  id?: string;
  tier: string;
  source?: string | null;
  plan?: GuildPlan | null;
}): GuildPlan {
  if (row.plan) return row.plan;
  return originalPlanFor(row.tier, row.source);
}

// ---------------------------------------------------------------------------
// Which membership applies
// ---------------------------------------------------------------------------

/**
 * Sort key for "which of someone's active memberships applies".
 *
 * A paid plan beats the host perk; then family; then the richer plan within a
 * family (the new ₹999 Initiate beats the original 20% one, an original
 * Guildmaster's 5 tag-alongs beat a new one's 4); expiry only breaks ties.
 */
export function compareMemberships(
  a: { plan: GuildPlan; expires_at: string },
  b: { plan: GuildPlan; expires_at: string },
): number {
  const key = (m: { plan: GuildPlan }) => [
    m.plan.kind === 'member' ? 1 : 0,
    tierOrder(m.plan.tier),
    m.plan.event_discount_percent,
    m.plan.tag_along_kind === 'allowance' ? m.plan.tag_along_seats : 0,
  ];
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return a.expires_at < b.expires_at ? -1 : a.expires_at > b.expires_at ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Pricing
// ---------------------------------------------------------------------------

export type GuildTagAlong =
  | { kind: 'allowance'; remaining: number }
  | { kind: 'second_seat'; percent: number };

export interface PlanBenefits {
  eventDiscountPercent: number;
  seatDiscountCap: number | null;
  tagAlong: GuildTagAlong;
}

/** The numbers the price pipeline needs, given how many tag-alongs are spent. */
export function benefitsFromPlan(plan: GuildPlan, tagAlongsUsed: number): PlanBenefits {
  return {
    eventDiscountPercent: plan.event_discount_percent,
    seatDiscountCap: plan.seat_discount_cap_inr,
    tagAlong: plan.tag_along_kind === 'second_seat'
      ? { kind: 'second_seat', percent: plan.tag_along_percent }
      : { kind: 'allowance', remaining: Math.max(0, plan.tag_along_seats - Math.max(0, tagAlongsUsed)) },
  };
}

/** Free tag-along seats left on a membership; 0 for second-seat plans. */
export function tagAlongsRemaining(plan: GuildPlan, used: number): number {
  if (plan.tag_along_kind !== 'allowance') return 0;
  return Math.max(0, plan.tag_along_seats - Math.max(0, used));
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

/** "₹7,999", "₹1,00,000" — Indian digit grouping without relying on Intl. */
export function formatInr(n: number): string {
  const whole = Math.round(Math.abs(n)).toString();
  const sign = n < 0 ? '-' : '';
  if (whole.length <= 3) return `${sign}₹${whole}`;
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${sign}₹${rest},${last3}`;
}

export function periodLabel(months: number | null): string {
  if (months === null) return 'never expires';
  return `${months} month${months === 1 ? '' : 's'}`;
}

/**
 * The bullets on a plan's card, generated from its numbers so the copy can
 * never disagree with what the plan charges. Mirrored by hand in
 * admin/src/lib/guildPlan.ts for the editor's live preview.
 */
export function planBenefitLines(
  plan: GuildPlan,
  opts: { capLine?: boolean; deferredStartLabel?: string | null } = {},
): string[] {
  const lines: string[] = [];
  if (plan.event_discount_percent > 0) {
    lines.push(`Flat ${plan.event_discount_percent}% off every event (excluding REPLAY)`);
  }
  if (plan.tag_along_kind === 'second_seat') {
    if (plan.tag_along_percent > 0) lines.push(`Flat ${plan.tag_along_percent}% off for one tag along`);
  } else if (plan.tag_along_seats > 0) {
    const n = plan.tag_along_seats;
    lines.push(`Flat 100% off for one tag along for ${n} event${n === 1 ? '' : 's'}`);
  }
  if (plan.replay_discount_percent > 0) {
    const max = plan.replay_discount_max_inr;
    lines.push(`Flat ${plan.replay_discount_percent}% off for REPLAY passes${max === null ? '' : ` (up to ${formatInr(max)})`}`);
  }
  if (plan.extra_benefit) lines.push(plan.extra_benefit);
  if (opts.capLine && plan.seat_discount_cap_inr !== null) {
    lines.push(`Covers tickets up to ${formatInr(plan.seat_discount_cap_inr)} per event, cover charges included`);
  }
  if (plan.term_months === null) {
    lines.push('Never expires');
  } else if (opts.deferredStartLabel) {
    lines.push(`Valid for ${periodLabel(plan.term_months)} (starts ${opts.deferredStartLabel})`);
  } else {
    lines.push(`Valid for ${periodLabel(plan.term_months)}`);
  }
  return lines;
}

/** The one cap all these plans share, or null when they differ or have none. */
export function sharedSeatCap(plans: GuildPlan[]): number | null {
  if (plans.length === 0) return null;
  const caps = new Set(plans.map((p) => p.seat_discount_cap_inr));
  if (caps.size !== 1) return null;
  return plans[0].seat_discount_cap_inr;
}

/** The line under the cards. Today's wording, with the number filled in. */
export function planFootnote(plans: GuildPlan[]): string | null {
  const cap = sharedSeatCap(plans);
  if (cap === null) return null;
  return `All tiers are applicable for a maximum ticket price of ${formatInr(cap)} per event and are inclusive of cover charges.`;
}

/** A plan as the public site and agents see it. */
export interface PublicPlan {
  id: string;
  tier: GuildTier;
  name: string;
  /** Effective price the buyer pays now (after any active site-wide promo). */
  price_inr: number;
  price_label: string;
  /** Regular list price when a promo discounts this plan; null otherwise. */
  original_price_inr: number | null;
  original_price_label: string | null;
  /** Rupees saved under the active promo (0 when no discount). */
  discount_inr: number;
  /** Short badge like "20% OFF" or "Save ₹500", or null when not discounted. */
  discount_label: string | null;
  /** Deferred start date (`YYYY-MM-DD`, IST) when validity starts in the future; null otherwise. */
  starts_at: string | null;
  /** Formatted deferred start date (e.g. "1 Jan 2027"), or null. */
  starts_label: string | null;
  /** Expected expiry date (`YYYY-MM-DD`, IST) when purchased now. */
  expires_at_preview: string | null;
  /** Formatted expected expiry date (e.g. "1 Apr 2027"), or null. */
  expires_label_preview: string | null;
  term_months: number;
  period_label: string;
  color: string;
  badge: string | null;
  benefits: string[];
  replay_discount_percent: number;
  seat_discount_cap_inr: number | null;
}

export function publicPlans(
  plans: GuildPlan[],
  promo: GuildPromo | null = null,
  todayIst = currentBangaloreDate(),
): { plans: PublicPlan[]; footnote: string | null; promo: PublicPromo | null } {
  const footnote = planFootnote(plans);
  const publicPromo = toPublicPromo(promo, todayIst);
  return {
    plans: plans.map((p) => {
      const pricing = pricePlanWithPromo(p, promo, todayIst);
      const deferredStartLabel = pricing.deferred_start ? formatShortIstDate(pricing.starts_at) : null;
      return {
        id: p.id,
        tier: p.tier,
        name: p.name,
        price_inr: pricing.price_inr,
        price_label: formatInr(pricing.price_inr),
        original_price_inr: pricing.discount_inr > 0 ? pricing.list_price_inr : null,
        original_price_label: pricing.discount_inr > 0 ? formatInr(pricing.list_price_inr) : null,
        discount_inr: pricing.discount_inr,
        discount_label: pricing.discount_label,
        starts_at: pricing.deferred_start ? pricing.starts_at : null,
        starts_label: deferredStartLabel,
        expires_at_preview: pricing.expires_at,
        expires_label_preview: pricing.expires_at ? formatShortIstDate(pricing.expires_at) : null,
        term_months: p.term_months ?? 0,
        period_label: periodLabel(p.term_months),
        color: p.color,
        badge: p.badge,
        benefits: planBenefitLines(p, { capLine: footnote === null, deferredStartLabel }),
        replay_discount_percent: p.replay_discount_percent,
        seat_discount_cap_inr: p.seat_discount_cap_inr,
      };
    }),
    footnote,
    promo: publicPromo,
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Apr 2026", in Bangalore time. */
function monthYearIst(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 330 * 60 * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * How admins tell versions apart. Never a version number: price, then when it
 * went on sale. Mirrored in admin/src/lib/guildPlan.ts.
 */
export function adminPlanLabel(plan: GuildPlan): string {
  if (plan.kind === 'community_host') return plan.name;
  const parts = [plan.name, `${formatInr(plan.price_inr)} plan`];
  if (plan.first_on_sale_at) parts.push(`from ${monthYearIst(plan.first_on_sale_at)}`);
  else parts.push('draft');
  return parts.join(' · ') + (plan.on_sale ? ' (on sale)' : '');
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/**
 * `startIso` (YYYY-MM-DD) plus `months` calendar months, clamped to the end of
 * a shorter month: 31 Jan + 1 → 28/29 Feb, never 3 Mar. Mirrored by
 * membershipExpiry in admin/src/lib/guildTerm.ts.
 */
export function addMonthsClamped(startIso: string, months: number): string {
  const [y, m, d] = startIso.split('-').map(Number);
  const targetMonthIndex = (m - 1) + months;
  const ty = y + Math.floor(targetMonthIndex / 12);
  const tm = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
