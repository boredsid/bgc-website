import type { Env } from './index';
import { getSupabase } from './supabase';
import { sanitizePhone, sanitizeEmail, sanitizeName, sanitizeSource, jsonResponse } from './validation';
import { sendEventRegistrationEmailTracked } from './email';
import { applyCreditsToTotal, recordCreditEvent } from './credits';
import { consumePromoUses, getApplicablePromo } from './promos';
import { effectiveSeatPrice, applyReplayPassSeats, countPaidSeats } from './pricing';
import {
  attachClaims,
  claimReplayPasses,
  fetchPassStatuses,
  normaliseCompanionPhones,
  releaseClaims,
  type ClaimedPass,
} from './replay-pass-claims';
import { getActiveMembership } from './guild';
import { clashMessage, findEventClash } from './event-clash';

export async function handleRegister(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = await request.json<{
    event_id: string;
    name: string;
    phone: string;
    email: string;
    seats: number;
    custom_answers: Record<string, string | boolean>;
    payment_status: 'pending' | 'confirmed';
    companion_phones?: string[];
    source?: string;
  }>();

  // Validate inputs
  const phone = sanitizePhone(body.phone || '');
  if (!phone) return jsonResponse({ error: 'Invalid phone number' }, 400);

  const name = sanitizeName(body.name || '');
  if (!name) return jsonResponse({ error: 'Invalid name' }, 400);

  const email = sanitizeEmail(body.email || '');
  if (!email) return jsonResponse({ error: 'Invalid email' }, 400);

  const seats = Math.floor(body.seats);
  if (seats < 1 || seats > 20) return jsonResponse({ error: 'Invalid seat count' }, 400);

  if (!body.event_id) return jsonResponse({ error: 'Missing event ID' }, 400);
  if (!['pending', 'confirmed'].includes(body.payment_status)) {
    return jsonResponse({ error: 'Invalid payment status' }, 400);
  }

  const source = sanitizeSource(body.source);

  const supabase = getSupabase(env);

  // Fetch event
  const { data: event } = await supabase
    .from('events')
    .select('*')
    .eq('id', body.event_id)
    .eq('is_published', true)
    .single();

  if (!event) return jsonResponse({ error: 'Event not found' }, 404);
  if (event.externally_managed) {
    return jsonResponse({
      error: 'Registrations for this event are managed by the event partner.',
      code: 'external_registration',
      external_registration_url: event.external_registration_url,
    }, 409);
  }

  // Nobody can sit at two tables that start at the same moment. Checked before
  // anything is written, and against the phone rather than the account, so a
  // second booking under a fresh name on the same number is caught too.
  const clash = await findEventClash(supabase, body.event_id, event.date, phone);
  if (clash) {
    return jsonResponse({
      error: `${clashMessage(clash)} You can only be at one of them — cancel that registration first if you'd rather come to this one.`,
      code: 'time_clash',
      clashing_event: { id: clash.event.id, name: clash.event.name, date: clash.event.date },
    }, 409);
  }

  // Check spots remaining
  const { data: regs } = await supabase
    .from('registrations')
    .select('seats')
    .eq('event_id', body.event_id)
    .neq('payment_status', 'cancelled');

  const registered = (regs || []).reduce((sum, r) => sum + r.seats, 0);
  const remaining = event.capacity - registered;

  if (seats > remaining) {
    return jsonResponse({ error: `Only ${remaining} spots remaining` }, 400);
  }

  // Validate custom questions
  const customQuestions = (event.custom_questions || []) as Array<{
    id: string;
    label: string;
    type: string;
    required: boolean;
    options?: Array<{ value: string; capacity?: number }>;
  }>;

  const customAnswers = body.custom_answers || {};

  for (const q of customQuestions) {
    const answer = customAnswers[q.id];
    if (q.required && (answer === undefined || answer === null || answer === '')) {
      return jsonResponse({ error: `"${q.label}" is required` }, 400);
    }

    if (answer && q.options) {
      const option = q.options.find((o) => o.value === answer);
      if (q.type !== 'checkbox' && q.type !== 'text' && !option) {
        return jsonResponse({ error: `Invalid option for "${q.label}"` }, 400);
      }
      if (option?.capacity !== undefined) {
        const { data: allRegs } = await supabase
          .from('registrations')
          .select('seats, custom_answers')
          .eq('event_id', body.event_id)
          .neq('payment_status', 'cancelled');

        const optionCount = (allRegs || []).reduce((sum, r) => {
          const a = r.custom_answers as Record<string, string> | null;
          return a && a[q.id] === answer ? sum + r.seats : sum;
        }, 0);

        if (optionCount + seats > option.capacity) {
          // Never say "spots remaining" here: the MCP register tool reads that
          // phrase as "event full" and steers the agent to the waitlist.
          // Mirrored in src/lib/option-capacity.ts.
          const left = Math.max(0, option.capacity - optionCount);
          const error = left === 0
            ? `"${option.value}" is full — please pick another option.`
            : `Only ${left} spot${left === 1 ? '' : 's'} left for "${option.value}" — book ${left} seat${left === 1 ? '' : 's'} or pick another option.`;
          return jsonResponse({ error }, 400);
        }
      }
    }
  }

  const seatPrice = effectiveSeatPrice(customQuestions, customAnswers, event.price);

  // Look up the user (if any) and their active guild membership BEFORE creating
  // a user row. This lets us gate guild-exclusive events without polluting the
  // users table with phantom rows for non-members who get rejected.
  const { data: existingUser } = await supabase
    .from('users')
    .select('id')
    .eq('phone', phone)
    .maybeSingle();

  const member = existingUser ? await getActiveMembership(supabase, existingUser.id) : null;

  if (event.guild_path_exclusive && !member) {
    return jsonResponse({ success: false, error: 'guild_path_required' }, 403);
  }

  // Now safe to upsert the user — gate has passed.
  let userId: string;
  if (existingUser) {
    userId = existingUser.id;
    await supabase
      .from('users')
      .update({ name, email, last_registered_at: new Date().toISOString() })
      .eq('id', userId);
  } else {
    const { data: newUser, error: userError } = await supabase
      .from('users')
      .insert({ phone, name, email, source })
      .select('id')
      .single();
    if (userError || !newUser) {
      return jsonResponse({ error: 'Registration failed' }, 500);
    }
    userId = newUser.id;
  }

  let totalAmount = seatPrice * seats;
  let discountApplied: string | null = null;
  let plusOnesToConsume = 0;
  let membershipIdToUpdate: string | null = null;
  let membershipNewPlusOnesUsed = 0;
  let promoIdUsed: string | null = null;
  let promoSeatsConsumed = 0;
  // Whether the Guild Path already covered the purchaser's own seat. Their
  // REPLAY pass is a once-per-person perk, so it must not stack on top of it.
  let selfSeatFreeFromGuild = false;
  // Per-seat cost array so the promo can cover the most-expensive seats first.
  let seatCosts: number[] = Array(seats).fill(seatPrice);

  // Both the Guild Path discount and the REPLAY pass are once-per-person perks,
  // so both need to know what this user already holds for the event.
  let existingSeats = 0;
  if (member || event.replay_pass_free) {
    const { data: priorRegs } = await supabase
      .from('registrations')
      .select('seats')
      .eq('event_id', body.event_id)
      .eq('user_id', userId)
      .neq('payment_status', 'cancelled');
    existingSeats = (priorRegs || []).reduce((sum, r) => sum + r.seats, 0);
  }

  if (member) {
    if (member.tier === 'initiate') {
      const firstSeats = existingSeats === 0 ? Math.min(1, seats) : 0;
      const afterFirst = seats - firstSeats;
      const secondSeats = existingSeats + firstSeats < 2 ? Math.min(1, afterFirst) : 0;
      const fullSeats = afterFirst - secondSeats;
      seatCosts = [
        ...Array(fullSeats).fill(seatPrice),
        ...Array(secondSeats).fill(seatPrice * 0.9),
        ...Array(firstSeats).fill(seatPrice * 0.8),
      ];
      totalAmount = Math.round(seatCosts.reduce((s, c) => s + c, 0));
      discountApplied = 'initiate';
    } else if (member.tier === 'adventurer' || member.tier === 'guildmaster') {
      const cap = member.tier === 'adventurer' ? 1 : 5;
      const remainingCap = Math.max(0, cap - member.plus_ones_used);

      const selfSeats = existingSeats === 0 ? Math.min(1, seats) : 0;
      selfSeatFreeFromGuild = selfSeats > 0;
      const plusOneCandidates = seats - selfSeats;
      plusOnesToConsume = Math.min(plusOneCandidates, remainingCap);
      const paidSeats = plusOneCandidates - plusOnesToConsume;

      // Free seats from guild are 0, paid seats are at full seatPrice.
      seatCosts = [
        ...Array(paidSeats).fill(seatPrice),
        ...Array(selfSeats + plusOnesToConsume).fill(0),
      ];
      totalAmount = paidSeats * seatPrice;
      discountApplied = member.tier;
      membershipIdToUpdate = member.id;
      membershipNewPlusOnesUsed = member.plus_ones_used + plusOnesToConsume;
    }
  }

  // REPLAY passes cover one seat each on events flagged for the perk — the
  // purchaser's own, plus anyone sitting with them whose number was entered.
  // Pass ownership lives in the REPLAY project, so this is a cross-worker call;
  // it fails closed (no pass) rather than failing the registration.
  //
  // Claims are staked before the registration row exists: the unique index on
  // (event_id, phone) is what settles two bookings racing for the same number,
  // and the price can only be worked out once that race is decided.
  let replayClaimIds: string[] = [];
  if (event.replay_pass_free && totalAmount > 0) {
    const candidates: ClaimedPass[] = [];

    // The purchaser's own entitlement is spent if they already hold seats here,
    // or if the Guild Path just made their seat free.
    if (existingSeats === 0 && !selfSeatFreeFromGuild) {
      candidates.push({ phone, isPurchaser: true, editionName: null });
    }
    for (const companion of normaliseCompanionPhones(body.companion_phones, phone, seats, sanitizePhone)) {
      candidates.push({ phone: companion, isPurchaser: false, editionName: null });
    }

    if (candidates.length > 0) {
      const statuses = await fetchPassStatuses(env, candidates);
      // Never claim more passes than there are seats left to pay for: a claim
      // spent on an already-free seat locks that pass out of the event for good
      // and buys nothing.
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

  // Apply giveaway promo to any remaining paid seats (highest cost first).
  // If totalAmount is already 0, the promo is preserved.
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

  // Apply user credits against the remaining balance
  const { creditsApplied, finalAmount } = await applyCreditsToTotal(supabase, userId, totalAmount);
  totalAmount = finalAmount;

  // Insert registration
  // Public callers never verify a positive payment. Only the gated admin
  // workflow can mark money as received and supply the finance metadata.
  const paymentStatus = totalAmount > 0 ? 'pending' : 'confirmed';
  const { data: registration, error: regError } = await supabase
    .from('registrations')
    .insert({
      event_id: body.event_id,
      user_id: userId,
      name,
      phone,
      email,
      seats,
      total_amount: totalAmount,
      discount_applied: discountApplied,
      custom_answers: customAnswers,
      payment_status: paymentStatus,
      plus_ones_consumed: plusOnesToConsume,
      credits_applied: creditsApplied,
      promo_id: promoIdUsed,
      promo_uses_consumed: promoSeatsConsumed,
      email_status: 'sending',
      source,
    })
    .select('id')
    .single();

  if (regError) {
    // The claims were staked on a booking that never happened — hand those
    // passes back so they can still be used for this event.
    await releaseClaims(supabase, replayClaimIds);
    return jsonResponse({ error: 'Registration failed' }, 500);
  }

  // Adopt the claims now that there is a registration to attach them to.
  await attachClaims(supabase, replayClaimIds, registration.id);

  // Convert any open lead matching this phone+event. Best-effort — failures here
  // must not fail the registration.
  try {
    await supabase
      .from('leads')
      .update({
        converted_at: new Date().toISOString(),
        registration_id: registration.id,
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
      registration_id: registration.id,
    });
  }

  if (membershipIdToUpdate && plusOnesToConsume > 0) {
    await supabase
      .from('guild_path_members')
      .update({ plus_ones_used: membershipNewPlusOnesUsed })
      .eq('id', membershipIdToUpdate);
  }

  const customQuestionsForEmail = customQuestions
    .filter((q) => {
      const a = customAnswers[q.id];
      return a !== undefined && a !== null && a !== '' && a !== false;
    })
    .map((q) => ({
      id: q.id,
      label: q.label,
      answer: customAnswers[q.id] as string | boolean,
    }));

  const payment_url = env.BGC_SITE_URL
    ? `${env.BGC_SITE_URL}/pay?amount=${totalAmount}&for=${encodeURIComponent(event.name)}`
    : '';

  ctx.waitUntil(
    sendEventRegistrationEmailTracked(
      supabase,
      registration.id,
      {
        to: email,
        name,
        event: {
          name: event.name,
          date: event.date,
          end_date: event.end_date ?? null,
          is_all_day: !!event.is_all_day,
          venue_name: event.venue_name,
          venue_area: event.venue_area ?? null,
          price_includes: event.price_includes ?? null,
        },
        seats,
        total_amount: totalAmount,
        discount_applied: discountApplied,
        custom_questions: customQuestionsForEmail,
        upi: {
          id: env.UPI_ID,
          payee_name: 'Board Game Company',
        },
        payment_url,
      },
      env
    )
  );

  return jsonResponse({ success: true, registration_id: registration.id });
}
