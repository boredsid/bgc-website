import type { Env } from './index';
import { getSupabase } from './supabase';
import { sanitizePhone, sanitizeEmail, sanitizeName, sanitizeSource, jsonResponse } from './validation';
import { sendGuildPurchaseEmail, sendGuildPurchaseEmailTracked } from './email';
import { applyCreditsToTotal, recordCreditEvent } from './credits';
import {
  buildReceipt,
  cancelRazorpayPaymentLink,
  createRazorpayOrder,
  createRazorpayPaymentLink,
  isRazorpayEnabled,
} from './razorpay';
import { releaseUnpaidHold } from './payment-holds';
import {
  addMonthsClamped,
  fetchPlanOnSale,
  isGuildTier,
  PLAN_COLUMNS,
  publicPlans,
  tierName,
  type GuildPlan,
} from './guild-plans';
import { currentBangaloreDate } from './finance-date';
import { fetchActiveGuildPromo, pricePlanWithPromo, toPublicPromo } from './guild-promos';

const WEB_HOLD_TTL_MS = 15 * 60_000;
const MCP_LINK_TTL_MS = 2 * 60 * 60_000;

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
    expected_starts_at?: string | null;
    source?: string;
    channel?: 'web' | 'mcp';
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
  const now = new Date();
  const todayIst = currentBangaloreDate(now);
  const activePromo = await fetchActiveGuildPromo(supabase, now);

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
    const chosenPricing = pricePlanWithPromo(chosen, activePromo, todayIst);
    const priceChanged = typeof body.expected_price_inr === 'number' && body.expected_price_inr !== chosenPricing.price_inr;
    const expectedStart = typeof body.expected_starts_at === 'string' && body.expected_starts_at ? body.expected_starts_at : null;
    const currentDeferredStart = chosenPricing.deferred_start ? chosenPricing.starts_at : null;
    const startChanged = 'expected_starts_at' in body && expectedStart !== currentDeferredStart;
    if (!chosen.on_sale || priceChanged || startChanged) {
      const current = await fetchPlanOnSale(supabase, chosen.tier).catch(() => null);
      const shown = current ? publicPlans([current], activePromo, todayIst).plans[0] : null;
      return jsonResponse({
        error: shown
          ? `${shown.name} has changed since this page loaded — it's now ${shown.price_label} for ${shown.period_label}${shown.starts_label ? ` (starts ${shown.starts_label})` : ''}.`
          : `${chosen.name} isn't on sale right now.`,
        code: 'plan_changed',
        plan: shown,
        promo: toPublicPromo(activePromo, todayIst),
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
  const pricing = pricePlanWithPromo(plan, activePromo, todayIst);
  let amount = pricing.price_inr;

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

  // Calendar months in Bangalore time (IST), clamped to month-end
  // (31 Jan + 1 month = 28/29 Feb). Deferred when an active promo sets a
  // future `membership_starts_at` (e.g. Jan 1 during a December holiday sale).
  const startsAt = pricing.starts_at;
  const expiresAt = pricing.expires_at ?? addMonthsClamped(startsAt, months);

  // Apply user credits against the effective (post-promo) membership price
  const { creditsApplied, finalAmount } = await applyCreditsToTotal(supabase, userId, amount);
  amount = finalAmount;

  const razorpayActive = isRazorpayEnabled(env);
  const needsRazorpay = razorpayActive && amount > 0;
  const channel: 'web' | 'mcp' = body.channel === 'mcp' ? 'mcp' : 'web';
  const holdTtlMs = channel === 'mcp' ? MCP_LINK_TTL_MS : WEB_HOLD_TTL_MS;
  const expiresAtIso = needsRazorpay ? new Date(Date.now() + holdTtlMs).toISOString() : null;

  // When credits cover 100% of the membership (amount === 0), activate immediately.
  const initialStatus = amount === 0 ? 'paid' : 'pending';

  // Insert guild_path_members row
  const { data: purchase, error: purchaseError } = await supabase
    .from('guild_path_members')
    .insert({
      user_id: userId,
      tier,
      plan_id: plan.id,
      amount,
      credits_applied: creditsApplied,
      ...(pricing.promo_applied && activePromo
        ? { promo_id: activePromo.id, promo_discount_inr: pricing.discount_inr }
        : {}),
      status: initialStatus,
      starts_at: startsAt,
      expires_at: expiresAt,
      source,
      email_status: needsRazorpay ? null : 'sending',
      ...(needsRazorpay ? { payment_provider: 'razorpay', payment_expires_at: expiresAtIso } : {}),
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

  const planName = plan.name;

  if (needsRazorpay && expiresAtIso) {
    const receipt = buildReceipt('gld', purchase.id);
    const amountPaise = amount * 100;
    const description = `Guild Path — ${planName} Membership`;
    const notes = {
      entity_type: 'guild',
      entity_id: purchase.id,
      tier,
      plan_id: plan.id,
      phone,
    };

    try {
      if (channel === 'mcp') {
        const expireByUnix = Math.floor(new Date(expiresAtIso).getTime() / 1000);
        const callbackUrl = env.ENVIRONMENT === 'development'
          ? `${(env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '')}/api/payments/callback`
          : 'https://api.boardgamecompany.in/api/payments/callback';

        const plink = await createRazorpayPaymentLink(env, {
          amountPaise,
          description,
          referenceId: receipt,
          expireByUnix,
          customer: { name, email, contact: phone },
          callbackUrl,
          notes,
        });

        const { data: orderRow, error: orderErr } = await supabase
          .from('payment_orders')
          .insert({
            entity_type: 'guild',
            guild_member_id: purchase.id,
            user_id: userId,
            channel: 'mcp',
            razorpay_order_id: plink.order_id ?? null,
            razorpay_payment_link_id: plink.id,
            razorpay_payment_link_url: plink.short_url,
            receipt,
            amount_paise: amountPaise,
            currency: 'INR',
            status: 'created',
            expires_at: expiresAtIso,
          })
          .select('id')
          .single();

        if (orderErr || !orderRow) {
          await cancelRazorpayPaymentLink(env, plink.id);
          throw new Error('Failed to persist guild payment order');
        }

        ctx.waitUntil(
          sendGuildPurchaseEmailTracked(
            supabase,
            purchase.id,
            {
              to: email,
              name,
              tier_key: tier,
              tier_name: planName,
              period_months: months,
              starts_at: startsAt,
              expires_at: expiresAt,
              total_amount: amount,
              upi: { id: env.UPI_ID || '', payee_name: 'Board Game Company' },
              payment_url: plink.short_url,
              payment_link: { url: plink.short_url, expires_at: expiresAtIso },
            },
            env,
          ),
        );

        return jsonResponse({
          success: true,
          purchase_id: purchase.id,
          tier,
          name: planName,
          amount,
          starts_at: startsAt,
          expires_at: expiresAt,
          payment_required: true,
          payment_mode: 'razorpay',
          payment_order_id: orderRow.id,
          payment_url: plink.short_url,
          payment_expires_at: expiresAtIso,
        });
      }

      const rzpOrder = await createRazorpayOrder(env, {
        amountPaise,
        receipt,
        notes,
      });

      const { data: orderRow, error: orderErr } = await supabase
        .from('payment_orders')
        .insert({
          entity_type: 'guild',
          guild_member_id: purchase.id,
          user_id: userId,
          channel: 'web',
          razorpay_order_id: rzpOrder.id,
          receipt,
          amount_paise: amountPaise,
          currency: 'INR',
          status: 'created',
          expires_at: expiresAtIso,
        })
        .select('id')
        .single();

      if (orderErr || !orderRow) {
        throw new Error('Failed to persist guild payment order');
      }

      const siteUrl = (env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '');
      return jsonResponse({
        success: true,
        purchase_id: purchase.id,
        tier,
        name: planName,
        amount,
        starts_at: startsAt,
        expires_at: expiresAt,
        payment_required: true,
        payment_mode: 'razorpay',
        payment_order_id: orderRow.id,
        payment_url: `${siteUrl}/pay?order=${orderRow.id}`,
        payment_expires_at: expiresAtIso,
        razorpay: {
          key_id: env.RAZORPAY_KEY_ID,
          order_id: rzpOrder.id,
          amount_paise: amountPaise,
          currency: 'INR',
          name: 'Board Game Company',
          description,
          prefill: { name, email, contact: `+91${phone}` },
        },
      });
    } catch (err) {
      console.error('[guild-purchase] Razorpay order failed; rolling back hold:', err);
      await releaseUnpaidHold(supabase, 'guild', purchase.id, 'payment_failed');
      return jsonResponse(
        { error: 'Could not start payment right now. Your credits were not charged — please try again.' },
        502,
      );
    }
  }

  // Send confirmation email (free / credit-covered or legacy manual UPI)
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
    payment_required: amount > 0,
    payment_mode: amount > 0 ? 'manual_upi' : 'free',
  });
}
