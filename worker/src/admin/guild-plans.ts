import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { today } from '../guild';
import {
  adminPlanLabel,
  planBenefitLines,
  PLAN_COLORS,
  PLAN_COLUMNS,
  sortPlans,
  type GuildPlan,
} from '../guild-plans';

/**
 * The Plans & prices page (full admins only; guest admins never reach
 * /api/admin/*). Admins change a plan's numbers and display; a version anyone
 * has bought is frozen in the database, so saving a change to one creates the
 * next version instead (`guild_plan_save`, migration 030).
 */

const AUDIT_COLUMNS = 'created_at, created_by, updated_at, updated_by';

/** What the editor may send. Name, family and the tag-along rule are not editable. */
export interface PlanFields {
  price_inr?: number;
  term_months?: number;
  event_discount_percent?: number;
  tag_along_seats?: number;
  replay_discount_percent?: number;
  replay_discount_max_inr?: number | null;
  seat_discount_cap_inr?: number | null;
  badge?: string | null;
  color?: string;
  extra_benefit?: string | null;
}

function wholeNumber(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function optionalText(value: unknown, max: number): { ok: true; value: string | null } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true, value: null };
  return trimmed.length <= max ? { ok: true, value: trimmed } : { ok: false };
}

/**
 * Check an edit, in the words an admin needs. Mirrors the database's range
 * checks, so a refusal reads as a suggested fix rather than a constraint name.
 */
export function validatePlanFields(body: Record<string, unknown>): { fields: PlanFields } | { error: string } {
  const fields: PlanFields = {};

  if ('price_inr' in body) {
    const v = wholeNumber(body.price_inr, 0, 100000);
    if (v === null) return { error: 'Price must be a whole number of rupees, from ₹0 to ₹1,00,000.' };
    fields.price_inr = v;
  }
  if ('term_months' in body) {
    const v = wholeNumber(body.term_months, 1, 24);
    if (v === null) return { error: 'A plan has to last between 1 and 24 months.' };
    fields.term_months = v;
  }
  if ('event_discount_percent' in body) {
    const v = wholeNumber(body.event_discount_percent, 0, 100);
    if (v === null) return { error: 'The event discount must be a whole percentage from 0% to 100%.' };
    fields.event_discount_percent = v;
  }
  if ('tag_along_seats' in body) {
    const v = wholeNumber(body.tag_along_seats, 0, 20);
    if (v === null) return { error: 'Free tag-along seats must be a whole number from 0 to 20.' };
    fields.tag_along_seats = v;
  }
  if ('replay_discount_percent' in body) {
    const v = wholeNumber(body.replay_discount_percent, 0, 100);
    if (v === null) return { error: 'The REPLAY pass discount must be a whole percentage from 0% to 100%.' };
    fields.replay_discount_percent = v;
  }
  if ('replay_discount_max_inr' in body) {
    if (body.replay_discount_max_inr === null) fields.replay_discount_max_inr = null;
    else {
      const v = wholeNumber(body.replay_discount_max_inr, 0, 100000);
      if (v === null) return { error: 'The REPLAY "up to" amount must be whole rupees, or switch it off for no limit.' };
      fields.replay_discount_max_inr = v;
    }
  }
  if ('seat_discount_cap_inr' in body) {
    if (body.seat_discount_cap_inr === null) fields.seat_discount_cap_inr = null;
    else {
      const v = wholeNumber(body.seat_discount_cap_inr, 0, 100000);
      if (v === null) return { error: '"Covers up to" must be whole rupees per ticket, or switch on "No limit".' };
      fields.seat_discount_cap_inr = v;
    }
  }
  if ('badge' in body) {
    const v = optionalText(body.badge, 20);
    if (!v.ok) return { error: 'Keep the badge to 20 characters or fewer, like "Recommended".' };
    fields.badge = v.value;
  }
  if ('color' in body) {
    if (typeof body.color !== 'string' || !(PLAN_COLORS as readonly string[]).includes(body.color)) {
      return { error: 'Pick one of the card colours shown.' };
    }
    fields.color = body.color;
  }
  if ('extra_benefit' in body) {
    const v = optionalText(body.extra_benefit, 80);
    if (!v.ok) return { error: 'Keep the extra benefit line to 80 characters or fewer.' };
    fields.extra_benefit = v.value;
  }

  if (Object.keys(fields).length === 0 && body.put_on_sale !== true) {
    return { error: 'Nothing to save.' };
  }
  return { fields };
}

interface MembershipCount {
  plan_id: string;
  status: string;
  expires_at: string;
}

export async function handleListGuildPlans(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const [plansRes, membersRes] = await Promise.all([
    supabase.from('guild_plans').select(`${PLAN_COLUMNS}, ${AUDIT_COLUMNS}`),
    supabase.from('guild_path_members').select('plan_id, status, expires_at'),
  ]);
  if (plansRes.error || membersRes.error) return jsonResponse({ error: "Couldn't load the plans" }, 500);

  const now = today();
  const counts = new Map<string, { active: number; total: number }>();
  for (const m of (membersRes.data || []) as MembershipCount[]) {
    const c = counts.get(m.plan_id) ?? { active: 0, total: 0 };
    c.total += 1;
    if (m.status === 'paid' && m.expires_at >= now) c.active += 1;
    counts.set(m.plan_id, c);
  }

  const plans = sortPlans((plansRes.data || []) as unknown as Array<GuildPlan & Record<string, unknown>>)
    .map((p) => {
      const c = counts.get(p.id) ?? { active: 0, total: 0 };
      return {
        ...p,
        label: adminPlanLabel(p),
        benefits: planBenefitLines(p),
        active_members: c.active,
        // Any membership at all — pending and cancelled ones included — freezes
        // a version's terms, because someone was quoted them.
        sold: c.total > 0,
      };
    });

  return jsonResponse({ plans });
}

function planRpcError(message: string | undefined): Response {
  const msg = message || '';
  if (msg.includes('GUILD_PLAN_NOT_FOUND')) return jsonResponse({ error: 'That plan no longer exists. Refresh the page.' }, 404);
  if (msg.includes('GUILD_PLAN_HOST_PERK')) {
    return jsonResponse({ error: "The community host perk can't be changed here — ask a developer." }, 400);
  }
  if (msg.includes('GUILD_PLAN_SOLD')) {
    return jsonResponse({
      error: 'Someone bought this plan while you were editing. Save again to create a new version.',
      code: 'guild_plan_sold',
    }, 409);
  }
  if (msg.includes('guild_plans_one_on_sale_per_tier')) {
    return jsonResponse({ error: 'Another version of this plan just went on sale. Refresh and try again.' }, 409);
  }
  console.error('[guild-plans] rpc failed', msg);
  return jsonResponse({ error: "Couldn't save the plan. Try again." }, 500);
}

export async function handleUpdateGuildPlan(
  id: string,
  request: Request,
  env: Env,
  adminEmail = 'system:admin',
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return jsonResponse({ error: 'Invalid request body' }, 400);
  const checked = validatePlanFields(body);
  if ('error' in checked) return jsonResponse({ error: checked.error }, 400);

  const supabase = getSupabase(env);
  const { data, error } = await supabase.rpc('guild_plan_save', {
    p_plan_id: id,
    p_fields: checked.fields,
    p_put_on_sale: body.put_on_sale === true,
    p_actor: adminEmail,
  });
  if (error) return planRpcError(error.message);

  const result = data as { plan: GuildPlan; created_new_version: boolean };
  return jsonResponse({
    plan: { ...result.plan, label: adminPlanLabel(result.plan), benefits: planBenefitLines(result.plan) },
    created_new_version: result.created_new_version,
  });
}

export async function handleSetGuildPlanOnSale(
  id: string,
  request: Request,
  env: Env,
  adminEmail = 'system:admin',
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { on_sale?: unknown } | null;
  if (!body || typeof body.on_sale !== 'boolean') {
    return jsonResponse({ error: 'Say whether the plan should be on sale.' }, 400);
  }
  const supabase = getSupabase(env);
  const { data, error } = await supabase.rpc('guild_plan_set_on_sale', {
    p_plan_id: id,
    p_on_sale: body.on_sale,
    p_actor: adminEmail,
  });
  if (error) return planRpcError(error.message);
  const plan = data as GuildPlan;
  return jsonResponse({ plan: { ...plan, label: adminPlanLabel(plan), benefits: planBenefitLines(plan) } });
}

/** Only a draft nobody has bought can be deleted; everything else is history. */
export async function handleDeleteGuildPlan(id: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const { data: plan, error } = await supabase
    .from('guild_plans')
    .select('id, kind, on_sale')
    .eq('id', id)
    .maybeSingle();
  if (error) return jsonResponse({ error: "Couldn't load that plan" }, 500);
  if (!plan) return jsonResponse({ error: 'That plan no longer exists. Refresh the page.' }, 404);
  if (plan.kind !== 'member') return jsonResponse({ error: "The community host perk can't be deleted." }, 400);
  if (plan.on_sale) return jsonResponse({ error: 'Take this plan off sale before deleting it.' }, 400);

  const { count, error: countError } = await supabase
    .from('guild_path_members')
    .select('id', { count: 'exact', head: true })
    .eq('plan_id', id);
  if (countError) return jsonResponse({ error: "Couldn't check who holds this plan" }, 500);
  if ((count ?? 0) > 0) {
    return jsonResponse({ error: 'People have bought this version, so it stays as a record. Take it off sale instead.' }, 409);
  }

  const { error: deleteError } = await supabase.from('guild_plans').delete().eq('id', id);
  if (deleteError) {
    // The foreign key refuses if a purchase landed in the meantime.
    return jsonResponse({ error: 'Someone just bought this version, so it stays as a record.' }, 409);
  }
  return jsonResponse({ success: true });
}
