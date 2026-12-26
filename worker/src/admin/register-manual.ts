import { emailEvent } from '../event-place';
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { sanitizePhone, sanitizeEmail, sanitizeName, jsonResponse, missingRequiredAnswers } from '../validation';
import { sendEventRegistrationEmailTracked } from '../email';
import { applyCreditsToTotal, recordCreditEvent } from '../credits';
import { consumePromoUses, getApplicablePromo, restorePromoUses } from '../promos';
import { effectiveSeatPrice, applyReplayPassSeats, applyGuildPathSeats, countPaidSeats, type PricingQuestion } from '../pricing';
import {
  attachClaims,
  claimReplayPasses,
  fetchPassStatuses,
  normaliseCompanionPhones,
  releaseClaims,
  type ClaimedPass,
} from '../replay-pass-claims';
import { currentBangaloreDate } from '../finance-date';
import { eventDateIst, getActiveMembership } from '../guild';
import { benefitsFromPlan } from '../guild-plans';
import { assertCommunityHost } from './community-hosts';
import { clashMessage, findEventClash } from '../event-clash';
import { isRazorpayEnabled } from '../razorpay';
import { createPaymentLinkForEntity } from './payments';
import { releaseExpiredPaymentHolds } from '../payment-holds';
import { buildPricingSnapshot } from '../partial-cancel';

export async function handleManualRegister(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  adminEmail = 'system:admin',
  useDefaultPaymentAccount = false,
): Promise<Response> {
  const body = await request.json<{
    event_id: string;
    name: string;
    phone: string;
    email?: string;
    seats: number;
    custom_answers?: Record<string, string | boolean>;
    payment_status: 'pending' | 'confirmed';
    allow_overbook?: boolean;
    allow_clash?: boolean;
    payment_account_id?: string;
    paid_at?: string;
    payment_method?: 'upi' | 'cash' | 'bank_transfer' | 'card' | 'other';
    is_community_host?: boolean;
    companion_phones?: string[];
    create_payment_link?: boolean;
  }>().catch(() => null);

  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  // A community host seat is a manual registration with the money taken out:
  // it fills a spot and answers the event's questions, but is always free and
  // skips every discount, perk, and credit in the pricing pipeline.
  const asCommunityHost = body.is_community_host === true;
  if (asCommunityHost) body.payment_status = 'confirmed';

  const phone = sanitizePhone(body.phone || '');
  if (!phone) return jsonResponse({ error: 'Invalid phone number' }, 400);
  const name = sanitizeName(body.name || '');
  if (!name) return jsonResponse({ error: 'Invalid name' }, 400);
  let email = body.email ? sanitizeEmail(body.email) : null;
  if (body.email && !email) return jsonResponse({ error: 'Invalid email' }, 400);
  const seats = Math.floor(body.seats);
  if (seats < 1 || seats > 20) return jsonResponse({ error: 'Invalid seat count' }, 400);
  if (!body.event_id) return jsonResponse({ error: 'Missing event ID' }, 400);
  if (!['pending', 'confirmed'].includes(body.payment_status)) {
    return jsonResponse({ error: 'Invalid payment status' }, 400);
  }

  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);

  let hostUser: { id: string; name: string | null; email: string | null } | null = null;
  if (asCommunityHost) {
    hostUser = await assertCommunityHost(supabase, phone);
    if (!hostUser) {
      return jsonResponse({
        error: 'That number isn\'t on the community host list. Mark them as a community host on their user page first.',
        code: 'not_a_community_host',
      }, 400);
    }
  }

  const { data: event } = await supabase
    .from('events')
    .select('*')
    .eq('id', body.event_id)
    .maybeSingle();
  if (!event) return jsonResponse({ error: 'Event not found' }, 404);
  if (event.externally_managed) {
    return jsonResponse({
      error: 'Registrations for this event are managed by the event partner.',
      code: 'external_registration',
      external_registration_url: event.external_registration_url,
    }, 409);
  }

  // A host seat can use the address on the host's own profile.
  if (event.is_online && !email && hostUser?.email) email = sanitizeEmail(hostUser.email);
  if (event.is_online && !email) {
    return jsonResponse({
      error: 'Add an email address. This is an online event, and the joining link is sent by email.',
      code: 'email_required',
    }, 400);
  }

  const customQuestions = (event.custom_questions || []) as PricingQuestion[];

  // A host still needs to answer the event's questions — which table they're
  // running, what they're bringing — so the run sheet is complete.
  if (asCommunityHost) {
    const missing = missingRequiredAnswers(customQuestions, body.custom_answers);
    if (missing.length > 0) {
      return jsonResponse({
        error: `Answer ${missing.join(', ')} before adding this host.`,
        code: 'custom_answers_required',
        missing,
      }, 400);
    }
  }

  // Host seats are free regardless of what the answers would otherwise price at.
  const seatPrice = asCommunityHost
    ? 0
    : effectiveSeatPrice(customQuestions, body.custom_answers || {}, event.price);

  // Same-start-time clash. Unlike the public form this is a warning, not a
  // wall — an admin sometimes genuinely needs both rows (a host covering two
  // tables, a booking being moved) — so it returns a structured 409 the UI
  // prompts on, then resubmits with allow_clash.
  if (!body.allow_clash) {
    const clash = await findEventClash(supabase, body.event_id, event.date, phone);
    if (clash) {
      return jsonResponse(
        {
          error: `${clashMessage(clash)} Adding this one books them for two events at once.`,
          clash_detected: true,
          clashing_event: {
            id: clash.event.id,
            name: clash.event.name,
            date: clash.event.date,
            seats: clash.seats,
          },
        },
        409,
      );
    }
  }

  // Capacity check (excludes cancelled). Over-capacity is allowed but must be
  // explicitly confirmed by the admin: the first attempt returns a structured
  // warning so the UI can prompt, then resubmits with allow_overbook.
  const { data: regs } = await supabase
    .from('registrations')
    .select('seats')
    .eq('event_id', body.event_id)
    .neq('payment_status', 'cancelled');
  const taken = (regs || []).reduce((sum: number, r: any) => sum + r.seats, 0);
  if (taken + seats > event.capacity && !body.allow_overbook) {
    return jsonResponse(
      {
        error: `This event is full (${taken}/${event.capacity}). Registering ${seats} more would put it at ${taken + seats}/${event.capacity}.`,
        capacity_exceeded: true,
        capacity: event.capacity,
        taken,
        requested: seats,
      },
      409,
    );
  }

  // Upsert user
  const { data: existingUser } = await supabase.from('users').select('id').eq('phone', phone).maybeSingle();
  let userId: string;
  if (existingUser) {
    userId = existingUser.id;
    await supabase.from('users').update({ name, email, last_registered_at: new Date().toISOString() }).eq('id', userId);
  } else {
    const { data: newUser, error: userErr } = await supabase
      .from('users')
      .insert({ phone, name, email, source: 'admin' })
      .select('id').single();
    if (userErr || !newUser) return jsonResponse({ error: 'Could not create user' }, 500);
    userId = newUser.id;
  }

  // Apply guild discount first; giveaway promo then covers any remaining
  // paid seats. If guild brings the total to ₹0, the promo stays preserved.
  // A host seat skips all of it — their perks stay banked for when they attend
  // as a guest rather than run the table.
  const member = asCommunityHost
    ? null
    : await getActiveMembership(supabase, userId, { onDate: eventDateIst(event.date) });

  let totalAmount = seatPrice * seats;
  let discountApplied: string | null = asCommunityHost ? 'community_host' : null;
  let plusOnesToConsume = 0;
  let membershipIdToUpdate: string | null = null;
  let membershipNewPlusOnesUsed = 0;
  // The membership that gave this booking its Guild discount (for refunds).
  let guildMemberId: string | null = null;
  let promoIdUsed: string | null = null;
  let promoSeatsConsumed = 0;
  let seatCosts: number[] = Array(seats).fill(seatPrice);
  // Whether the Guild Path already covered this person's own seat — their
  // REPLAY pass is a once-per-person perk and must not stack on top of it.
  let selfSeatFreeFromGuild = false;

  // Both the Guild Path discount and the REPLAY pass are once-per-person perks,
  // so both need to know what this user already holds for the event.
  let existingSeats = 0;
  if (!asCommunityHost && (member || event.replay_pass_free)) {
    const { data: priorRegs } = await supabase
      .from('registrations')
      .select('seats')
      .eq('event_id', body.event_id)
      .eq('user_id', userId)
      .neq('payment_status', 'cancelled');
    existingSeats = (priorRegs || []).reduce((sum, r) => sum + r.seats, 0);
  }

  // Same Guild step as the public path, from the plan this membership was
  // sold under (Guild Path v2), never from its tier alone.
  if (member) {
    const guild = applyGuildPathSeats({
      seatPrice,
      seats,
      existingSeats,
      ...benefitsFromPlan(member.plan, member.plus_ones_used),
    });
    seatCosts = guild.seatCosts;
    totalAmount = Math.round(seatCosts.reduce((s, c) => s + c, 0));
    selfSeatFreeFromGuild = guild.selfSeatFree;
    discountApplied = member.tier;
    guildMemberId = member.id;
    plusOnesToConsume = guild.tagAlongsUsed;
    if (plusOnesToConsume > 0) {
      membershipIdToUpdate = member.id;
      membershipNewPlusOnesUsed = member.plus_ones_used + plusOnesToConsume;
    }
  }

  // REPLAY passes cover one seat each, same rule as the public form: this
  // person's own, plus any companion number the admin entered.
  let replayClaimIds: string[] = [];
  if (event.replay_pass_free && totalAmount > 0) {
    const candidates: ClaimedPass[] = [];
    if (existingSeats === 0 && !selfSeatFreeFromGuild) {
      candidates.push({ phone, isPurchaser: true, editionName: null });
    }
    for (const companion of normaliseCompanionPhones(body.companion_phones, phone, seats, sanitizePhone)) {
      candidates.push({ phone: companion, isPurchaser: false, editionName: null });
    }

    if (candidates.length > 0) {
      const statuses = await fetchPassStatuses(env, candidates);
      const holders = candidates
        .filter((c) => statuses.get(c.phone)?.hasPass)
        .map((c) => ({ ...c, editionName: statuses.get(c.phone)?.editionName ?? null }))
        .slice(0, countPaidSeats(seatCosts));

      const { won, claimIds } = await claimReplayPasses(supabase, body.event_id, holders);
      replayClaimIds = claimIds;

      const applied = applyReplayPassSeats(seatCosts, won.length);
      if (applied.seatsCovered > 0) {
        seatCosts = applied.seatCosts;
        totalAmount = Math.round(seatCosts.reduce((s, c) => s + c, 0));
        if (!discountApplied) discountApplied = 'replay_pass';
      }
    }
  }

  // Past this point the booking holds REPLAY claims, so every way out has to
  // hand them back — otherwise a mistyped payment date locks those passes out
  // of the event for good.
  const abort = async (payload: Record<string, unknown>, status: number) => {
    await releaseClaims(supabase, replayClaimIds);
    if (promoIdUsed && promoSeatsConsumed > 0) {
      await restorePromoUses(supabase, promoIdUsed, promoSeatsConsumed);
    }
    return jsonResponse(payload, status);
  };

  if (totalAmount > 0) {
    const applicablePromo = await getApplicablePromo(supabase, userId, seatPrice);
    if (applicablePromo) {
      const paidSeatsRemaining = seatCosts.filter((c) => c > 0).length;
      const toConsume = Math.min(paidSeatsRemaining, applicablePromo.remaining_uses);
      if (toConsume > 0) {
        const ok = await consumePromoUses(supabase, applicablePromo, toConsume);
        if (ok) {
          promoIdUsed = applicablePromo.id;
          promoSeatsConsumed = toConsume;
          const sortedCosts = [...seatCosts].sort((a, b) => b - a);
          const reduction = sortedCosts.slice(0, toConsume).reduce((s, c) => s + c, 0);
          totalAmount = Math.max(0, Math.round(totalAmount - reduction));
          if (!discountApplied) discountApplied = 'promo';
        }
      }
    }
  }

  const { creditsApplied, finalAmount } = await applyCreditsToTotal(supabase, userId, totalAmount);
  totalAmount = finalAmount;

  if (body.payment_status === 'confirmed' && totalAmount > 0) {
    if ((!body.payment_account_id || !body.paid_at || !body.payment_method) && useDefaultPaymentAccount) {
      const { data: defaultAccount } = await supabase
        .from('finance_accounts')
        .select('id')
        .eq('is_default', true)
        .eq('is_active', true)
        .maybeSingle();
      if (defaultAccount) {
        body.payment_account_id = defaultAccount.id;
        body.paid_at = currentBangaloreDate();
        body.payment_method = 'upi';
      }
    }
    if (!body.payment_account_id || !body.paid_at || !body.payment_method) {
      return abort({
        error: useDefaultPaymentAccount
          ? 'A full admin must set a default finance account before guest admins can confirm payments.'
          : 'Choose where and when payment was received before creating a confirmed registration.',
        code: 'payment_details_required',
      }, 400);
    }
    if (Number.isNaN(Date.parse(body.paid_at))) {
      return abort({ error: 'Payment date must be valid' }, 400);
    }
    if (!['upi', 'cash', 'bank_transfer', 'card', 'other'].includes(body.payment_method)) {
      return abort({ error: 'Choose a valid payment method' }, 400);
    }
  }

  const pricingSnapshot = asCommunityHost
    ? null
    : buildPricingSnapshot({
        seatPrice,
        existingSeats,
        guildPlan: member?.plan
          ? {
              event_discount_percent: member.plan.event_discount_percent,
              seat_discount_cap_inr: member.plan.seat_discount_cap_inr ?? null,
              tag_along_kind: member.plan.tag_along_kind,
              tag_along_percent: member.plan.tag_along_percent ?? 0,
            }
          : null,
      });

  const { data: reg, error: regErr } = await supabase
    .from('registrations')
    .insert({
      event_id: body.event_id,
      user_id: userId,
      name, phone, email,
      seats,
      original_seats: seats,
      pricing_snapshot: pricingSnapshot,
      total_amount: totalAmount,
      discount_applied: discountApplied,
      custom_answers: body.custom_answers || {},
      payment_status: body.payment_status,
      plus_ones_consumed: plusOnesToConsume,
      guild_member_id: guildMemberId,
      credits_applied: creditsApplied,
      promo_id: promoIdUsed,
      promo_uses_consumed: promoSeatsConsumed,
      is_community_host: asCommunityHost,
      email_status: email ? 'sending' : null,
      source: asCommunityHost ? 'community_host' : 'admin',
      payment_account_id: body.payment_status === 'confirmed' && totalAmount > 0 ? body.payment_account_id : null,
      paid_at: body.payment_status === 'confirmed' && totalAmount > 0 ? body.paid_at : null,
      payment_method: body.payment_status === 'confirmed' && totalAmount > 0 ? body.payment_method : null,
      payment_recorded_by: body.payment_status === 'confirmed' && totalAmount > 0 ? adminEmail : null,
    })
    .select('id')
    .single();

  if (regErr || !reg) {
    console.error('[register-manual] insert failed', regErr);
    return abort({ error: 'Registration failed' }, 500);
  }

  await attachClaims(supabase, replayClaimIds, reg.id);

  // Convert any open lead matching this phone+event (e.g. a waitlist entry).
  // Best-effort — failures here must not fail the registration.
  try {
    await supabase
      .from('leads')
      .update({
        converted_at: new Date().toISOString(),
        registration_id: reg.id,
        updated_at: new Date().toISOString(),
      })
      .eq('phone', phone)
      .eq('event_id', body.event_id)
      .is('converted_at', null)
      .is('junk_at', null);
  } catch {
    // swallow
  }

  if (creditsApplied > 0) {
    await recordCreditEvent(supabase, {
      user_id: userId,
      amount: -creditsApplied,
      reason: 'registration_use',
      registration_id: reg.id,
    });
  }

  if (membershipIdToUpdate && plusOnesToConsume > 0) {
    await supabase
      .from('guild_path_members')
      .update({ plus_ones_used: membershipNewPlusOnesUsed })
      .eq('id', membershipIdToUpdate);
  }

  const wantsPaymentLink = body.create_payment_link === true
    && body.payment_status === 'pending'
    && totalAmount > 0
    && isRazorpayEnabled(env);

  let paymentLinkUrl: string | null = null;
  let paymentOrderId: string | null = null;
  let paymentLinkExpiresAt: string | null = null;

  if (wantsPaymentLink) {
    try {
      const linkRes = await createPaymentLinkForEntity(env, ctx, 'registration', reg.id, adminEmail, Boolean(email));
      if (linkRes.ok) {
        paymentLinkUrl = linkRes.payment_link_url;
        paymentOrderId = linkRes.payment_order_id;
        paymentLinkExpiresAt = linkRes.expires_at;
      }
    } catch (err) {
      console.error('[register-manual] payment link creation failed:', err);
    }
  }

  if (email && !paymentLinkUrl) {
    const customForEmail = customQuestions
      .map((q) => ({ id: q.id, label: q.label, answer: (body.custom_answers || {})[q.id] }))
      .filter((q) => q.answer !== undefined && q.answer !== null && q.answer !== '' && q.answer !== false);

    const payment_url = env.BGC_SITE_URL
      ? `${env.BGC_SITE_URL}/pay?amount=${totalAmount}&for=${encodeURIComponent(event.name)}`
      : '';

    ctx.waitUntil(
      sendEventRegistrationEmailTracked(
        supabase,
        reg.id,
        {
          to: email, name,
          event: emailEvent(event),
          seats, total_amount: totalAmount, discount_applied: discountApplied,
          custom_questions: customForEmail as any,
          upi: { id: env.UPI_ID, payee_name: 'Board Game Company' },
          payment_url,
          booking_confirmed: body.payment_status === 'confirmed',
        },
        env,
      )
    );
  }

  return jsonResponse({
    success: true,
    registration_id: reg.id,
    total_amount: totalAmount,
    ...(paymentLinkUrl ? {
      payment_link_url: paymentLinkUrl,
      payment_order_id: paymentOrderId,
      payment_expires_at: paymentLinkExpiresAt,
    } : {}),
  });
}
