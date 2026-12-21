import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { currentBangaloreDate } from '../finance-date';
import {
  fetchPlansOnSale,
  formatInr,
  isGuildTier,
  tierName,
  type GuildTier,
} from '../guild-plans';
import {
  PROMO_COLUMNS,
  promoBannerCopy,
  type GuildPromo,
  type PromoDiscountMode,
} from '../guild-promos';

const AUDIT_COLUMNS = 'created_at, created_by, updated_at, updated_by';

export type PromoStatus = 'live' | 'scheduled' | 'ended' | 'paused';

export interface ValidatedPromoInput {
  name: string;
  banner_text: string | null;
  discount_mode: PromoDiscountMode;
  discount_percent: number | null;
  tier_prices_inr: Partial<Record<GuildTier, number>>;
  membership_starts_at: string | null;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

export function computePromoStatus(promo: Pick<GuildPromo, 'is_active' | 'starts_at' | 'ends_at'>, nowMs = Date.now()): PromoStatus {
  if (!promo.is_active) return 'paused';
  const startMs = Date.parse(promo.starts_at);
  const endMs = Date.parse(promo.ends_at);
  if (nowMs < startMs) return 'scheduled';
  if (nowMs > endMs) return 'ended';
  return 'live';
}

/**
 * Plain-English validation for creating or editing a Guild Path sale.
 * Merges with `existing` when handling PATCH updates so partial toggles (e.g.
 * `{ is_active: false }` or `{ ends_at: now }`) work cleanly.
 */
export function validatePromoPayload(
  body: Record<string, unknown>,
  existing?: GuildPromo | null,
): { data: ValidatedPromoInput } | { error: string } {
  const rawName = 'name' in body ? body.name : existing?.name;
  if (typeof rawName !== 'string' || rawName.trim().length < 1 || rawName.trim().length > 60) {
    return { error: 'Give this sale a short name (up to 60 characters), like "Holiday Sale".' };
  }
  const name = rawName.trim();

  let bannerText: string | null = existing?.banner_text ?? null;
  if ('banner_text' in body) {
    if (body.banner_text === null || body.banner_text === undefined || body.banner_text === '') {
      bannerText = null;
    } else if (typeof body.banner_text !== 'string') {
      return { error: 'Banner text must be plain text.' };
    } else {
      const trimmed = body.banner_text.trim();
      if (trimmed.length > 140) {
        return { error: 'Keep the banner message to 140 characters or fewer.' };
      }
      bannerText = trimmed || null;
    }
  }

  const rawMode = 'discount_mode' in body ? body.discount_mode : existing?.discount_mode;
  if (rawMode !== 'percent' && rawMode !== 'custom_prices') {
    return { error: 'Choose either "% off all plans" or "Custom sale price per plan".' };
  }
  const discountMode: PromoDiscountMode = rawMode;

  let discountPercent: number | null = discountMode === 'percent'
    ? (existing?.discount_percent ?? 0)
    : null;
  let tierPrices: Partial<Record<GuildTier, number>> = discountMode === 'custom_prices'
    ? { ...(existing?.tier_prices_inr ?? {}) }
    : {};

  if (discountMode === 'percent') {
    const rawPct = 'discount_percent' in body ? body.discount_percent : discountPercent;
    if (typeof rawPct !== 'number' || !Number.isInteger(rawPct) || rawPct < 0 || rawPct > 99) {
      return { error: 'Enter a whole percentage between 0% and 99%.' };
    }
    discountPercent = rawPct;
    tierPrices = {};
  } else {
    discountPercent = null;
    if ('tier_prices_inr' in body) {
      const rawMap = body.tier_prices_inr;
      if (rawMap === null || rawMap === undefined) {
        tierPrices = {};
      } else if (typeof rawMap !== 'object' || Array.isArray(rawMap)) {
        return { error: 'Custom prices must be a map of plan tiers to whole rupees.' };
      } else {
        const cleaned: Partial<Record<GuildTier, number>> = {};
        for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
          if (!isGuildTier(k)) {
            return { error: `Unknown plan tier "${k}".` };
          }
          if (v === null || v === undefined || v === '') continue;
          if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100000) {
            return { error: `${tierName(k)} sale price must be a whole number of rupees (₹0 to ₹1,00,000).` };
          }
          cleaned[k] = v;
        }
        tierPrices = cleaned;
      }
    }
  }

  let membershipStartsAt: string | null = existing?.membership_starts_at ?? null;
  if ('membership_starts_at' in body) {
    if (body.membership_starts_at === null || body.membership_starts_at === undefined || body.membership_starts_at === '') {
      membershipStartsAt = null;
    } else if (typeof body.membership_starts_at !== 'string' || !isValidYmd(body.membership_starts_at)) {
      return { error: 'Choose a valid start date (YYYY-MM-DD), or switch off the delayed start.' };
    } else {
      membershipStartsAt = body.membership_starts_at;
    }
  }

  const startsAt = parseIsoTimestamp('starts_at' in body ? body.starts_at : existing?.starts_at);
  if (!startsAt) {
    return { error: 'Choose when this sale starts.' };
  }
  const endsAt = parseIsoTimestamp('ends_at' in body ? body.ends_at : existing?.ends_at);
  if (!endsAt) {
    return { error: 'Choose when this sale ends.' };
  }
  if (Date.parse(endsAt) <= Date.parse(startsAt)) {
    return { error: 'The sale end time must be after its start time.' };
  }

  const isActive = 'is_active' in body
    ? Boolean(body.is_active)
    : (existing?.is_active ?? true);

  const hasDiscount = discountMode === 'percent'
    ? (discountPercent ?? 0) > 0
    : Object.keys(tierPrices).length > 0;
  if (!hasDiscount && !membershipStartsAt) {
    return { error: 'Add a discount or set a delayed membership start date so this sale does something.' };
  }

  return {
    data: {
      name,
      banner_text: bannerText,
      discount_mode: discountMode,
      discount_percent: discountPercent,
      tier_prices_inr: tierPrices,
      membership_starts_at: membershipStartsAt,
      starts_at: startsAt,
      ends_at: endsAt,
      is_active: isActive,
    },
  };
}

function promoWriteError(message: string | undefined): Response {
  const msg = message || '';
  if (msg.includes('GUILD_PROMO_OVERLAP')) {
    return jsonResponse(
      {
        error: 'Another active sale overlaps these dates. Pause or shorten that sale first so prices never clash.',
        code: 'guild_promo_overlap',
      },
      409,
    );
  }
  console.error('[guild-promos] write failed', msg);
  return jsonResponse({ error: "Couldn't save the sale. Try again." }, 500);
}

interface PromoMemberStatRow {
  promo_id: string | null;
  status: string;
  promo_discount_inr: number | null;
}

export async function handleListGuildPromos(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const [promosRes, membersRes] = await Promise.all([
    supabase
      .from('guild_promos')
      .select(`${PROMO_COLUMNS}, ${AUDIT_COLUMNS}`)
      .order('starts_at', { ascending: false }),
    supabase
      .from('guild_path_members')
      .select('promo_id, status, promo_discount_inr')
      .not('promo_id', 'is', null),
  ]);

  if (promosRes.error || membersRes.error) {
    return jsonResponse({ error: "Couldn't load Guild Path sales" }, 500);
  }

  const stats = new Map<string, { paid_count: number; total_count: number; total_discount_inr: number }>();
  for (const row of (membersRes.data || []) as PromoMemberStatRow[]) {
    if (!row.promo_id) continue;
    const s = stats.get(row.promo_id) ?? { paid_count: 0, total_count: 0, total_discount_inr: 0 };
    s.total_count += 1;
    if (row.status === 'paid') {
      s.paid_count += 1;
      s.total_discount_inr += row.promo_discount_inr ?? 0;
    }
    stats.set(row.promo_id, s);
  }

  const now = new Date();
  const nowMs = now.getTime();
  const todayIst = currentBangaloreDate(now);

  const promos = ((promosRes.data || []) as unknown as Array<GuildPromo & Record<string, unknown>>).map((p) => {
    const s = stats.get(p.id) ?? { paid_count: 0, total_count: 0, total_discount_inr: 0 };
    return {
      ...p,
      status: computePromoStatus(p, nowMs),
      banner_preview: promoBannerCopy(p, todayIst),
      paid_members_count: s.paid_count,
      total_members_count: s.total_count,
      total_discount_inr: s.total_discount_inr,
    };
  });

  const activePromo = promos.find((p) => p.status === 'live') ?? null;
  return jsonResponse({ promos, active_promo: activePromo });
}

export async function handleCreateGuildPromo(
  request: Request,
  env: Env,
  adminEmail = 'system:admin',
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid request body' }, 400);

  const checked = validatePromoPayload(body);
  if ('error' in checked) return jsonResponse({ error: checked.error }, 400);

  const supabase = getSupabase(env);
  if (checked.data.discount_mode === 'custom_prices') {
    const onSale = await fetchPlansOnSale(supabase).catch(() => []);
    for (const plan of onSale) {
      const override = checked.data.tier_prices_inr[plan.tier];
      if (override !== undefined && override >= plan.price_inr) {
        return jsonResponse(
          {
            error: `${plan.name}'s sale price (${formatInr(override)}) must be less than its regular price (${formatInr(plan.price_inr)}). Leave it blank to keep it at regular price.`,
          },
          400,
        );
      }
    }
  }

  const { data, error } = await supabase
    .from('guild_promos')
    .insert({
      ...checked.data,
      created_by: adminEmail,
      updated_by: adminEmail,
    })
    .select(`${PROMO_COLUMNS}, ${AUDIT_COLUMNS}`)
    .single();

  if (error || !data) return promoWriteError(error?.message);

  const promo = data as unknown as GuildPromo & Record<string, unknown>;
  return jsonResponse(
    {
      promo: {
        ...promo,
        status: computePromoStatus(promo),
        banner_preview: promoBannerCopy(promo),
        paid_members_count: 0,
        total_members_count: 0,
        total_discount_inr: 0,
      },
    },
    201,
  );
}

export async function handleUpdateGuildPromo(
  id: string,
  request: Request,
  env: Env,
  adminEmail = 'system:admin',
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid request body' }, 400);

  const supabase = getSupabase(env);
  const { data: existingRow, error: loadErr } = await supabase
    .from('guild_promos')
    .select(`${PROMO_COLUMNS}, ${AUDIT_COLUMNS}`)
    .eq('id', id)
    .maybeSingle();

  if (loadErr) return jsonResponse({ error: "Couldn't load that sale" }, 500);
  if (!existingRow) return jsonResponse({ error: 'That sale no longer exists. Refresh the page.' }, 404);

  const existing = existingRow as unknown as GuildPromo;
  const checked = validatePromoPayload(body, existing);
  if ('error' in checked) return jsonResponse({ error: checked.error }, 400);

  if (checked.data.discount_mode === 'custom_prices') {
    const onSale = await fetchPlansOnSale(supabase).catch(() => []);
    for (const plan of onSale) {
      const override = checked.data.tier_prices_inr[plan.tier];
      if (override !== undefined && override >= plan.price_inr) {
        return jsonResponse(
          {
            error: `${plan.name}'s sale price (${formatInr(override)}) must be less than its regular price (${formatInr(plan.price_inr)}). Leave it blank to keep it at regular price.`,
          },
          400,
        );
      }
    }
  }

  const { data, error } = await supabase
    .from('guild_promos')
    .update({
      ...checked.data,
      updated_by: adminEmail,
    })
    .eq('id', id)
    .select(`${PROMO_COLUMNS}, ${AUDIT_COLUMNS}`)
    .single();

  if (error || !data) return promoWriteError(error?.message);

  const promo = data as unknown as GuildPromo & Record<string, unknown>;
  return jsonResponse({
    promo: {
      ...promo,
      status: computePromoStatus(promo),
      banner_preview: promoBannerCopy(promo),
    },
  });
}

export async function handleDeleteGuildPromo(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data: existing, error: loadErr } = await supabase
    .from('guild_promos')
    .select('id')
    .eq('id', id)
    .maybeSingle();

  if (loadErr) return jsonResponse({ error: "Couldn't load that sale" }, 500);
  if (!existing) return jsonResponse({ error: 'That sale no longer exists. Refresh the page.' }, 404);

  const { count, error: countErr } = await supabase
    .from('guild_path_members')
    .select('id', { count: 'exact', head: true })
    .eq('promo_id', id);

  if (countErr) return jsonResponse({ error: "Couldn't check who bought under this sale" }, 500);
  if ((count ?? 0) > 0) {
    return jsonResponse(
      { error: 'Members bought under this sale, so it stays in your history. Pause or end it instead.' },
      409,
    );
  }

  const { error: deleteErr } = await supabase.from('guild_promos').delete().eq('id', id);
  if (deleteErr) {
    return jsonResponse({ error: "Couldn't delete that sale. Pause it instead." }, 409);
  }
  return jsonResponse({ success: true });
}
