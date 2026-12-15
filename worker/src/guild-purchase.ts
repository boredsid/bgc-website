import type { Env } from './index';
import { getSupabase } from './supabase';
import { sanitizePhone, sanitizeEmail, sanitizeName, sanitizeSource, jsonResponse } from './validation';
import { sendGuildPurchaseEmail } from './email';
import { applyCreditsToTotal, recordCreditEvent } from './credits';
import {
  addMonthsClamped,
  fetchPlanOnSale,
  isGuildTier,
  PLAN_COLUMNS,
  publicPlans,
  tierName,
  type GuildPlan,
} from './guild-plans';

/**
 * Buy a Guild Path plan.
 *
 * The site sends the exact `plan_id` it showed and the price it showed
 * (`expected_price_inr`); if either no longer matches what is on sale — an
 * admin changed the plan since the page loaded — the purchase is refused with
 * 409 `plan_changed` and the plan now on sale, so nobody is charged a number
 * they weren't shown. MCP (and any cached old copy of the site) sends only a
 * `tier`, meaning whatever version of that family is on sale.
 */

export async function handleGuildPurchase(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const body = await request.json<{
    name: string;
    phone: string;
    email: string;
    tier?: string;
    plan_id?: string;
    expected_price_inr?: number;
    source?: string;
  }>();

  // Validate inputs
  const phone = sanitizePhone(body.phone || '');
  if (!phone) return jsonResponse({ error: 'Invalid phone number' }, 400);

  const name = sanitizeName(body.name || '');
  if (!name) return jsonResponse({ error: 'Invalid name' }, 400);

  const email = sanitizeEmail(body.email || '');
  if (!email) return jsonResponse({ error: 'Invalid email' }, 400);

  const source = sanitizeSource(body.source);
  const supabase = getSupabase(env);

  let plan: GuildPlan | null;
  if (typeof body.plan_id === 'string' && body.plan_id) {
    const { data, error } = await supabase
      .from('guild_plans')
      .select(PLAN_COLUMNS)
      .eq('id', body.plan_id)
      .eq('kind', 'member')
      .maybeSingle();
    if (error) return jsonResponse({ error: 'Could not load that plan' }, 500);
    const chosen = data as unknown as GuildPlan | null;
    if (!chosen) return jsonResponse({ error: 'That plan no longer exists.' }, 400);
    const priceChanged = typeof body.expected_price_inr === 'number' && body.expected_price_inr !== chosen.price_inr;
    if (!chosen.on_sale || priceChanged) {
      const current = await fetchPlanOnSale(supabase, chosen.tier).catch(() => null);
      const shown = current ? publicPlans([current]).plans[0] : null;
      return jsonResponse({
        error: shown
          ? `${shown.name} has changed since this page loaded — it's now ${shown.price_label} for ${shown.period_label}.`
          : `${chosen.name} isn't on sale right now.`,
        code: 'plan_changed',
        plan: shown,
      }, 409);
    }
    plan = chosen;
  } else {
    if (!isGuildTier(body.tier)) return jsonResponse({ error: 'Invalid tier' }, 400);
    plan = await fetchPlanOnSale(supabase, body.tier).catch(() => null);
    if (!plan) return jsonResponse({ error: `${tierName(body.tier)} isn't on sale right now.` }, 400);
  }

  const tier = plan.tier;
  const months = plan.term_months ?? 1;
  let amount = plan.price_inr;

  // Upsert user — find by phone, update or insert
  const { data: existingUser } = await supabase
    .from('users')
    .select('id')
    .eq('phone', phone)
    .maybeSingle();

  let userId: string;

  if (existingUser) {
    await supabase
      .from('users')
      .update({ name, email, last_registered_at: new Date().toISOString() })
      .eq('id', existingUser.id);
    userId = existingUser.id;
  } else {
    const { data: newUser, error: userError } = await supabase
      .from('users')
      .insert({ phone, name, email, source })
      .select('id')
      .single();

    if (userError || !newUser) {
      return jsonResponse({ error: 'Failed to create user' }, 500);
    }
    userId = newUser.id;
  }

  // Calendar months, clamped to month-end (31 Jan + 1 month = 28/29 Feb).
  const startsAt = new Date().toISOString().split('T')[0];
  const expiresAt = addMonthsClamped(startsAt, months);

  // Apply user credits against the membership price
  const { creditsApplied, finalAmount } = await applyCreditsToTotal(supabase, userId, amount);
  amount = finalAmount;

  // Insert guild_path_members row
  const { data: purchase, error: purchaseError } = await supabase
    .from('guild_path_members')
    .insert({
      user_id: userId,
      tier,
      plan_id: plan.id,
      amount,
      status: 'pending',
      starts_at: startsAt,
      expires_at: expiresAt,
      source,
    })
    .select('id')
    .single();

  if (purchaseError || !purchase) {
    return jsonResponse({ error: 'Purchase failed' }, 500);
  }

  if (creditsApplied > 0) {
    await recordCreditEvent(supabase, {
      user_id: userId,
      amount: -creditsApplied,
      reason: 'guild_use',
      guild_member_id: purchase.id,
    });
  }

  // Send confirmation email (fire-and-forget)
  const planName = plan.name;
  const payment_url = env.BGC_SITE_URL
    ? `${env.BGC_SITE_URL}/pay?amount=${amount}&for=${encodeURIComponent(planName + ' (Guild Path)')}`
    : '';

  ctx.waitUntil(
    sendGuildPurchaseEmail(
      {
        to: email,
        name,
        tier_key: tier,
        tier_name: planName,
        period_months: months,
        starts_at: startsAt,
        expires_at: expiresAt,
        total_amount: amount,
        upi: {
          id: env.UPI_ID,
          payee_name: 'Board Game Company',
        },
        payment_url,
      },
      env
    ).catch((err) => console.error('[email] send error', err))
  );

  return jsonResponse({
    success: true,
    purchase_id: purchase.id,
    tier,
    name: planName,
    amount,
    starts_at: startsAt,
    expires_at: expiresAt,
  });
}
