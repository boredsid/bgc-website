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

const WEB_HOLD_TTL_MS = 15 * 60_000;
const MCP_LINK_TTL_MS = 2 * 60 * 60_000;

const VALID_TIERS = ['initiate', 'adventurer', 'guildmaster'] as const;
type Tier = typeof VALID_TIERS[number];

const TIER_PRICES: Record<Tier, number> = {
  initiate: 600,
  adventurer: 2000,
  guildmaster: 8000,
};

const TIER_DURATION_MONTHS: Record<Tier, number> = {
  initiate: 3,
  adventurer: 3,
  guildmaster: 12,
};

const TIER_DISPLAY_NAME: Record<Tier, string> = {
  initiate: 'Initiate',
  adventurer: 'Adventurer',
  guildmaster: 'Guildmaster',
};

export async function handleGuildPurchase(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const body = await request.json<{
    name: string;
    phone: string;
    email: string;
    tier: string;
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

  if (!VALID_TIERS.includes(body.tier as Tier)) {
    return jsonResponse({ error: 'Invalid tier' }, 400);
  }

  const source = sanitizeSource(body.source);

  const tier = body.tier as Tier;
  let amount = TIER_PRICES[tier];

  const supabase = getSupabase(env);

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

  // Calculate dates
  const startsAt = new Date().toISOString().split('T')[0];
  const expiresDate = new Date();
  expiresDate.setMonth(expiresDate.getMonth() + TIER_DURATION_MONTHS[tier]);
  const expiresAt = expiresDate.toISOString().split('T')[0];

  // Apply user credits against the membership price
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
      amount,
      credits_applied: creditsApplied,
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

  const tierName = TIER_DISPLAY_NAME[tier];

  if (needsRazorpay && expiresAtIso) {
    const receipt = buildReceipt('gld', purchase.id);
    const amountPaise = amount * 100;
    const description = `Guild Path — ${tierName} Membership`;
    const notes = {
      entity_type: 'guild',
      entity_id: purchase.id,
      tier,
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
              tier_name: tierName,
              period_months: TIER_DURATION_MONTHS[tier],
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
          amount,
          payment_required: true,
          payment_mode: 'razorpay',
          payment_order_id: orderRow.id,
          payment_url: plink.short_url,
          expires_at: expiresAtIso,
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
        amount,
        payment_required: true,
        payment_mode: 'razorpay',
        payment_order_id: orderRow.id,
        payment_url: `${siteUrl}/pay?order=${orderRow.id}`,
        expires_at: expiresAtIso,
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
    ? `${env.BGC_SITE_URL}/pay?amount=${amount}&for=${encodeURIComponent(tierName + ' (Guild Path)')}`
    : '';

  ctx.waitUntil(
    sendGuildPurchaseEmail(
      {
        to: email,
        name,
        tier_key: tier,
        tier_name: tierName,
        period_months: TIER_DURATION_MONTHS[tier],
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
    amount,
    payment_required: amount > 0,
    payment_mode: amount > 0 ? 'manual_upi' : 'free',
  });
}
