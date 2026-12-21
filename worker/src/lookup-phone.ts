import type { Env } from './index';
import { getSupabase } from './supabase';
import { sanitizePhone, jsonResponse } from './validation';
import { getUserBalance } from './credits';
import { getActivePromo } from './promos';
import { fetchReplayPassStatus } from './replay-client';
import { fetchClaimedPhones } from './replay-pass-claims';
import { eventDateIst, getActiveMembership } from './guild';
import { tagAlongsRemaining } from './guild-plans';
import { findEventClash, type ClashingEvent } from './event-clash';
import { releaseExpiredPaymentHolds } from './payment-holds';

export async function handleLookupPhone(request: Request, env: Env): Promise<Response> {
  const body = await request.json<{ phone: string; event_id?: string }>();
  const phone = sanitizePhone(body.phone || '');

  if (!phone) {
    return jsonResponse({ error: 'Invalid phone number' }, 400);
  }

  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);

  const userResult = await supabase
    .from('users')
    .select('id, name, email, is_community_host')
    .eq('phone', phone)
    .maybeSingle();

  const user = userResult.data;

  // When looking up for a specific event, load the event first so membership
  // eligibility is checked against the event date (`expires_at >= eventDate`)
  // instead of today — matching handleRegister and handleManualRegister.
  let event: { date: string | null; replay_pass_free: boolean | null } | null = null;
  if (body.event_id) {
    const { data: ev } = await supabase
      .from('events')
      .select('date, replay_pass_free')
      .eq('id', body.event_id)
      .maybeSingle();
    event = ev ?? null;
  }

  const member = user
    ? await getActiveMembership(supabase, user.id, {
        onDate: event?.date ? eventDateIst(event.date) : undefined,
      })
    : null;

  // Everything comes from the plan this membership was sold under. `discount`
  // and `plus_ones_remaining` keep their pre-v2 meaning for any cached copy of
  // the site ('20' = a second-seat plan, the original Initiate or the host
  // perk; 'free' = everything else); `benefits` is what current clients price
  // from, so the browser never needs to know a plan's terms by its tier.
  const plan = member?.plan ?? null;
  const plusOnesRemaining = member && plan ? tagAlongsRemaining(plan, member.plus_ones_used) : 0;
  const discount: string | null = plan ? (plan.tag_along_kind === 'second_seat' ? '20' : 'free') : null;
  const benefits = plan
    ? {
        event_discount_percent: plan.event_discount_percent,
        seat_discount_cap: plan.seat_discount_cap_inr,
        tag_along: plan.tag_along_kind === 'second_seat'
          ? { kind: 'second_seat' as const, percent: plan.tag_along_percent }
          : { kind: 'allowance' as const, remaining: plusOnesRemaining },
      }
    : null;

  let existingSeatsForEvent = 0;
  if (user && body.event_id) {
    const { data: priorRegs } = await supabase
      .from('registrations')
      .select('seats')
      .eq('event_id', body.event_id)
      .eq('user_id', user.id)
      .neq('payment_status', 'cancelled');
    existingSeatsForEvent = (priorRegs || []).reduce((sum, r) => sum + r.seats, 0);
  }

  // Only ask REPLAY when the event actually offers the perk — the cross-worker
  // call shouldn't sit on the critical path of every other event's lookup.
  let replayPass: {
    has_pass: boolean;
    edition_name: string | null;
    already_claimed: boolean;
  } | null = null;
  // The other event this number is already booked for at this one's start time.
  // The form uses it to stop someone before they fill the whole thing in; the
  // register endpoint enforces the same rule for real.
  let clashingEvent: ClashingEvent | null = null;
  if (body.event_id) {
    if (event?.date) {
      const clash = await findEventClash(supabase, body.event_id, event.date, phone);
      clashingEvent = clash?.event ?? null;
    }

    if (event?.replay_pass_free) {
      // `already_claimed` covers the case where someone else's booking named
      // this number as a companion — the pass is spent even though this person
      // has no registration of their own.
      const [status, claimed] = await Promise.all([
        fetchReplayPassStatus(env, phone),
        fetchClaimedPhones(supabase, body.event_id, [phone]),
      ]);
      replayPass = {
        has_pass: status.has_pass,
        edition_name: status.edition_name,
        already_claimed: claimed.has(phone),
      };
    }
  }

  const creditBalance = user ? await getUserBalance(supabase, user.id) : 0;
  const activePromo = user ? await getActivePromo(supabase, user.id) : null;

  return jsonResponse({
    user: {
      found: !!user,
      name: user?.name || null,
      email: user?.email || null,
      is_community_host: !!user?.is_community_host,
    },
    membership: {
      isMember: !!member,
      tier: member?.tier || null,
      discount,
      plus_ones_remaining: plusOnesRemaining,
      never_expires: !!member?.never_expires,
      label: plan?.name ?? null,
      benefits,
    },
    existing_seats_for_event: existingSeatsForEvent,
    clashing_event: clashingEvent,
    replay_pass: replayPass,
    credit_balance: creditBalance,
    active_promo: activePromo
      ? {
          remaining_uses: activePromo.remaining_uses,
          max_event_price: activePromo.max_event_price,
          expires_at: activePromo.expires_at,
        }
      : null,
  });
}
