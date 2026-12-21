import type { SupabaseClient } from '@supabase/supabase-js';
import { currentBangaloreDate } from './finance-date';
import {
  addMonthsClamped,
  formatInr,
  type GuildPlan,
  type GuildTier,
} from './guild-plans';

/**
 * Site-wide Guild Path promotions (migration 044).
 *
 * A promo overlays on top of the current `on_sale` plans in `guild_plans`
 * without creating throwaway plan versions. It supports:
 *   - `discount_mode = 'percent'`: uniform % off every plan (0–99%)
 *   - `discount_mode = 'custom_prices'`: explicit sale price per tier
 *   - optional `membership_starts_at`: deferred validity start date (e.g. Jan 1)
 *
 * Every public channel (website `/guild-path`, Agent Markdown, MCP, and Admin
 * "Sell a membership") reads through this module so prices and dates never drift.
 */

export type PromoDiscountMode = 'percent' | 'custom_prices';

export interface GuildPromo {
  id: string;
  name: string;
  banner_text: string | null;
  discount_mode: PromoDiscountMode;
  discount_percent: number | null;
  tier_prices_inr: Partial<Record<GuildTier, number>>;
  /** IST calendar date (`YYYY-MM-DD`). Null means membership starts today. */
  membership_starts_at: string | null;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
}

export interface EffectivePlanPricing {
  list_price_inr: number;
  price_inr: number;
  discount_inr: number;
  /** Whole percentage saved (rounded), or null when not discounted. */
  discount_percent: number | null;
  /** Short pill text like "20% OFF" or "Save ₹500", or null when not discounted. */
  discount_label: string | null;
  /** True when the promo changed either the price or the start date. */
  promo_applied: boolean;
  /** Effective membership start date (`YYYY-MM-DD`, IST). */
  starts_at: string;
  /** True when `starts_at` is strictly after today (IST). */
  deferred_start: boolean;
  /** Computed expiry date (`YYYY-MM-DD`, IST), or null for never-expiring perks. */
  expires_at: string | null;
}

export interface PublicPromo {
  id: string;
  name: string;
  banner_text: string;
  discount_mode: PromoDiscountMode;
  discount_percent: number | null;
  ends_at: string;
  ends_label: string;
  membership_starts_at: string | null;
  membership_starts_label: string | null;
}

export const PROMO_COLUMNS =
  'id, name, banner_text, discount_mode, discount_percent, tier_prices_inr, ' +
  'membership_starts_at, starts_at, ends_at, is_active';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `"2027-01-01"` → `"1 Jan 2027"`. */
export function formatShortIstDate(ymd: string): string {
  const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return ymd;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  if (monthIdx < 0 || monthIdx > 11) return ymd;
  return `${day} ${SHORT_MONTHS[monthIdx]} ${year}`;
}

/** ISO timestamp → Bangalore calendar date (`YYYY-MM-DD`). */
export function istDateOfIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return currentBangaloreDate(d);
}

/**
 * The site-wide promo currently live at `now`, or null.
 *
 * Resilient when `guild_promos` isn't present in a test mock or during a
 * pre-migration rollout (returns null rather than failing `/api/guild-plans`).
 */
export async function fetchActiveGuildPromo(
  supabase: SupabaseClient,
  now = new Date(),
): Promise<GuildPromo | null> {
  const table = supabase.from('guild_promos') as unknown as {
    select?: (cols: string) => unknown;
  } | null;
  if (!table || typeof table.select !== 'function') return null;

  const nowIso = now.toISOString();
  try {
    const query = table.select(PROMO_COLUMNS) as {
      eq?: (col: string, val: unknown) => {
        lte?: (col: string, val: unknown) => {
          gte?: (col: string, val: unknown) => {
            order?: (col: string, opts: { ascending: boolean }) => {
              limit?: (n: number) => {
                maybeSingle?: () => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
              };
            };
          };
        };
      };
    };
    if (typeof query.eq !== 'function') return null;
    const step1 = query.eq('is_active', true);
    if (typeof step1?.lte !== 'function') return null;
    const step2 = step1.lte('starts_at', nowIso);
    if (typeof step2?.gte !== 'function') return null;
    const step3 = step2.gte('ends_at', nowIso);
    if (typeof step3?.order !== 'function') return null;
    const step4 = step3.order('starts_at', { ascending: false });
    if (typeof step4?.limit !== 'function') return null;
    const step5 = step4.limit(1);
    if (typeof step5?.maybeSingle !== 'function') return null;

    const { data, error } = await step5.maybeSingle();
    if (error) {
      // During staged rollouts before migration 044 is applied, treat missing table as no promo.
      if (error.code === '42P01' || (error.message && error.message.includes('guild_promos'))) {
        console.warn('[guild-promos] skipping active promo lookup:', error.message);
        return null;
      }
      throw new Error('Could not load Guild Path promo');
    }
    return (data as GuildPromo | null) ?? null;
  } catch (err) {
    if (err instanceof Error && err.message === 'Could not load Guild Path promo') throw err;
    return null;
  }
}

/**
 * Effective membership start date (`YYYY-MM-DD`, IST).
 *
 * When a promo specifies `membership_starts_at` in the future (e.g. `2027-01-01`),
 * buyers get that date so their validity clock starts then instead of today.
 */
export function resolveMembershipStart(
  promo: Pick<GuildPromo, 'membership_starts_at'> | null | undefined,
  todayIst = currentBangaloreDate(),
): { startsAt: string; deferred: boolean } {
  const deferredDate = promo?.membership_starts_at;
  if (deferredDate && /^\d{4}-\d{2}-\d{2}$/.test(deferredDate) && deferredDate > todayIst) {
    return { startsAt: deferredDate, deferred: true };
  }
  return { startsAt: todayIst, deferred: false };
}

/**
 * Price a single Guild plan under an optional active promo.
 *
 * Never raises a plan's price above its list price: in `custom_prices` mode,
 * any tier omitted or priced >= `plan.price_inr` simply sells at list price
 * (while still inheriting any deferred `membership_starts_at`).
 */
export function pricePlanWithPromo(
  plan: Pick<GuildPlan, 'tier' | 'kind' | 'price_inr' | 'term_months'>,
  promo: GuildPromo | null | undefined,
  todayIst = currentBangaloreDate(),
): EffectivePlanPricing {
  const listPrice = plan.price_inr;
  const { startsAt, deferred } = resolveMembershipStart(promo, todayIst);
  const expiresAt = plan.term_months !== null ? addMonthsClamped(startsAt, plan.term_months) : null;

  if (!promo || plan.kind !== 'member') {
    return {
      list_price_inr: listPrice,
      price_inr: listPrice,
      discount_inr: 0,
      discount_percent: null,
      discount_label: null,
      promo_applied: false,
      starts_at: startsAt,
      deferred_start: false,
      expires_at: expiresAt,
    };
  }

  let effectivePrice = listPrice;
  if (promo.discount_mode === 'percent') {
    const pct = Math.max(0, Math.min(99, promo.discount_percent ?? 0));
    if (pct > 0) {
      effectivePrice = Math.max(0, Math.round((listPrice * (100 - pct)) / 100));
    }
  } else if (promo.discount_mode === 'custom_prices') {
    const raw = promo.tier_prices_inr?.[plan.tier];
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < listPrice) {
      effectivePrice = raw;
    }
  }

  const discountInr = Math.max(0, listPrice - effectivePrice);
  const effectivePercent = listPrice > 0 && discountInr > 0
    ? Math.round((discountInr / listPrice) * 100)
    : null;

  let discountLabel: string | null = null;
  if (discountInr > 0) {
    if (promo.discount_mode === 'percent' && promo.discount_percent && promo.discount_percent > 0) {
      discountLabel = `${promo.discount_percent}% OFF`;
    } else {
      discountLabel = `Save ${formatInr(discountInr)}`;
    }
  }

  return {
    list_price_inr: listPrice,
    price_inr: effectivePrice,
    discount_inr: discountInr,
    discount_percent: effectivePercent,
    discount_label: discountLabel,
    promo_applied: discountInr > 0 || deferred,
    starts_at: startsAt,
    deferred_start: deferred,
    expires_at: expiresAt,
  };
}

/** Auto-generated banner sentence when the admin leaves `banner_text` blank. */
export function promoBannerCopy(promo: GuildPromo, todayIst = currentBangaloreDate()): string {
  if (promo.banner_text && promo.banner_text.trim()) {
    return promo.banner_text.trim();
  }
  const parts: string[] = [];
  if (promo.discount_mode === 'percent' && promo.discount_percent && promo.discount_percent > 0) {
    parts.push(`${promo.discount_percent}% off all plans`);
  } else if (promo.discount_mode === 'custom_prices' && Object.keys(promo.tier_prices_inr || {}).length > 0) {
    parts.push('Special sale prices');
  }
  parts.push(`ends ${formatShortIstDate(istDateOfIso(promo.ends_at))}`);
  if (promo.membership_starts_at && promo.membership_starts_at > todayIst) {
    parts.push(`validity starts ${formatShortIstDate(promo.membership_starts_at)}`);
  }
  return parts.join(' · ');
}

/** Public-facing promo metadata served by `GET /api/guild-plans`. */
export function toPublicPromo(
  promo: GuildPromo | null | undefined,
  todayIst = currentBangaloreDate(),
): PublicPromo | null {
  if (!promo) return null;
  const { startsAt, deferred } = resolveMembershipStart(promo, todayIst);
  return {
    id: promo.id,
    name: promo.name,
    banner_text: promoBannerCopy(promo, todayIst),
    discount_mode: promo.discount_mode,
    discount_percent: promo.discount_mode === 'percent' ? (promo.discount_percent ?? 0) : null,
    ends_at: promo.ends_at,
    ends_label: formatShortIstDate(istDateOfIso(promo.ends_at)),
    membership_starts_at: deferred ? startsAt : null,
    membership_starts_label: deferred ? formatShortIstDate(startsAt) : null,
  };
}
