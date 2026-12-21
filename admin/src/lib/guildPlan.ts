/**
 * Guild Path plans in the admin tool (Guild Path v2).
 *
 * Plans are rows the Worker serves from `guild_plans`; this module only
 * formats them. `planBenefitLines` and `adminPlanLabel` are hand-copied from
 * worker/src/guild-plans.ts so the Plans & prices editor can preview a card
 * as you type — a worker test checks the copies agree
 * (worker/src/guild-plan-copy-parity.test.ts).
 */

export type GuildTier = 'initiate' | 'adventurer' | 'pathfinder' | 'guildmaster';

export const GUILD_TIERS: readonly GuildTier[] = ['initiate', 'adventurer', 'pathfinder', 'guildmaster'];

export const TIER_NAMES: Record<GuildTier, string> = {
  initiate: 'Initiate',
  adventurer: 'Adventurer',
  pathfinder: 'Pathfinder',
  guildmaster: 'Guildmaster',
};

/** The card colours a plan may use, with names admins can read. */
export const PLAN_COLORS: { value: string; name: string }[] = [
  { value: '#4ECDC4', name: 'Teal' },
  { value: '#FFD166', name: 'Yellow' },
  { value: '#A8E6CF', name: 'Green' },
  { value: '#C3A6FF', name: 'Purple' },
  { value: '#FF6B6B', name: 'Pink' },
  { value: '#F47B20', name: 'Orange' },
];

export interface GuildPlan {
  id: string;
  tier: GuildTier;
  kind: 'member' | 'community_host';
  version: number;
  name: string;
  price_inr: number;
  term_months: number | null;
  event_discount_percent: number;
  tag_along_kind: 'allowance' | 'second_seat';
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
  /** Added by the Worker for the admin tool. */
  label?: string;
}

/** A plan as the Plans & prices page lists it. */
export interface AdminGuildPlan extends GuildPlan {
  label: string;
  benefits: string[];
  active_members: number;
  /** Someone has bought (or been quoted) this version, so its terms are frozen. */
  sold: boolean;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

/** "₹7,999", "₹1,00,000". */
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

/** The bullets on a plan's card. Copy of the Worker's planBenefitLines. */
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function monthYearIst(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 330 * 60 * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Copy of the Worker's adminPlanLabel: price and launch month, never a version number. */
export function adminPlanLabel(plan: GuildPlan): string {
  if (plan.kind === 'community_host') return plan.name;
  const parts = [plan.name, `${formatInr(plan.price_inr)} plan`];
  if (plan.first_on_sale_at) parts.push(`from ${monthYearIst(plan.first_on_sale_at)}`);
  else parts.push('draft');
  return parts.join(' · ') + (plan.on_sale ? ' (on sale)' : '');
}

/**
 * A short name for a membership in lists: the plan's name when it's the
 * version on sale, or with its price when it's an older one.
 */
export function memberPlanShort(m: { tier: string; plan?: GuildPlan | null }): string {
  const plan = m.plan;
  if (!plan) return TIER_NAMES[m.tier as GuildTier] ?? m.tier;
  if (plan.kind === 'community_host') return plan.name;
  return plan.on_sale ? plan.name : `${plan.name} · ${formatInr(plan.price_inr)} plan`;
}

// ---------------------------------------------------------------------------
// Site-wide Guild Path promotions
// ---------------------------------------------------------------------------

export type PromoDiscountMode = 'percent' | 'custom_prices';
export type PromoStatus = 'live' | 'scheduled' | 'ended' | 'paused';

export interface AdminGuildPromo {
  id: string;
  name: string;
  banner_text: string | null;
  discount_mode: PromoDiscountMode;
  discount_percent: number | null;
  tier_prices_inr: Partial<Record<GuildTier, number>>;
  membership_starts_at: string | null;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  status: PromoStatus;
  banner_preview: string;
  paid_members_count?: number;
  total_members_count?: number;
  total_discount_inr?: number;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string;
}

export interface PromoCardOverlay {
  price_inr: number;
  original_price_inr: number | null;
  discount_inr: number;
  discount_label: string | null;
  deferredStartLabel: string | null;
}

/** `"2027-01-01"` → `"1 Jan 2027"`. */
export function formatShortIstDate(ymd: string): string {
  const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return ymd;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIdx < 0 || monthIdx > 11) return ymd;
  return `${day} ${MONTHS[monthIdx]} ${year}`;
}

export function todayIstYmd(now = new Date()): string {
  const shifted = new Date(now.getTime() + 330 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Mirror of Worker's `pricePlanWithPromo` for admin live previews and SellGuildPage. */
export function promoOverlayForPlan(
  plan: Pick<GuildPlan, 'tier' | 'kind' | 'price_inr'>,
  promo: Pick<AdminGuildPromo, 'discount_mode' | 'discount_percent' | 'tier_prices_inr' | 'membership_starts_at'> | null | undefined,
  todayIst = todayIstYmd(),
): PromoCardOverlay | null {
  if (!promo || plan.kind !== 'member') return null;

  const listPrice = plan.price_inr;
  let effectivePrice = listPrice;
  if (promo.discount_mode === 'percent') {
    const pct = Math.max(0, Math.min(99, promo.discount_percent ?? 0));
    if (pct > 0) effectivePrice = Math.max(0, Math.round((listPrice * (100 - pct)) / 100));
  } else if (promo.discount_mode === 'custom_prices') {
    const raw = promo.tier_prices_inr?.[plan.tier];
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < listPrice) {
      effectivePrice = raw;
    }
  }

  const discountInr = Math.max(0, listPrice - effectivePrice);
  const discountLabel = discountInr > 0
    ? (promo.discount_mode === 'percent' && promo.discount_percent && promo.discount_percent > 0
      ? `${promo.discount_percent}% OFF`
      : `Save ${formatInr(discountInr)}`)
    : null;

  const deferredStartLabel =
    promo.membership_starts_at && promo.membership_starts_at > todayIst
      ? formatShortIstDate(promo.membership_starts_at)
      : null;

  if (discountInr === 0 && !deferredStartLabel) return null;

  return {
    price_inr: effectivePrice,
    original_price_inr: discountInr > 0 ? listPrice : null,
    discount_inr: discountInr,
    discount_label: discountLabel,
    deferredStartLabel,
  };
}

/** Auto-generated banner sentence matching Worker's `promoBannerCopy`. */
export function promoBannerPreview(
  promo: Pick<AdminGuildPromo, 'banner_text' | 'discount_mode' | 'discount_percent' | 'tier_prices_inr' | 'ends_at' | 'membership_starts_at'>,
  todayIst = todayIstYmd(),
): string {
  if (promo.banner_text && promo.banner_text.trim()) return promo.banner_text.trim();
  const parts: string[] = [];
  if (promo.discount_mode === 'percent' && promo.discount_percent && promo.discount_percent > 0) {
    parts.push(`${promo.discount_percent}% off all plans`);
  } else if (promo.discount_mode === 'custom_prices' && Object.keys(promo.tier_prices_inr || {}).length > 0) {
    parts.push('Special sale prices');
  }
  if (promo.ends_at) {
    const d = new Date(promo.ends_at);
    if (!Number.isNaN(d.getTime())) {
      parts.push(`ends ${formatShortIstDate(todayIstYmd(d))}`);
    }
  }
  if (promo.membership_starts_at && promo.membership_starts_at > todayIst) {
    parts.push(`validity starts ${formatShortIstDate(promo.membership_starts_at)}`);
  }
  return parts.join(' · ');
}
