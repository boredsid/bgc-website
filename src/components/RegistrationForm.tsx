import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { getSource } from '../lib/source';
import { formatEventDateLabel, formatEventWhen } from '../lib/event-date';
import { eventPlace } from '../lib/event-place';
import type {
  Event,
  PhoneLookupResponse,
  EventSpots,
  ReplayPassCheckResponse,
  CustomQuestion as CustomQuestionType,
} from '../lib/types';
import CustomQuestion from './CustomQuestion';
import PaymentSheet from './PaymentSheet';
import { useLeadCapture } from '../lib/use-lead-capture';
import { capacityProblem, optionSeatLimit, unansweredRequired } from '../lib/option-capacity';
import {
  formatCountdown,
  openRazorpayCheckout,
  type RazorpayCheckoutPayload,
  type RazorpayPaymentSuccess,
} from '../lib/razorpay-checkout';
import { applyGuildPathSeats, guildBenefitsFrom } from '../lib/guild-pricing';
import { BGC_GROUP, type BookingGroup } from '../lib/whatsapp-group';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL;

// Mirror of worker/src/pricing.ts effectiveSeatPrice. The public site is a
// separate package and can't import from worker/, so the rule is duplicated.
// If any selected option carries a price, the base price is ignored and the
// effective per-seat price is the sum of selected priced options; an explicit
// price of 0 counts as a priced selection.
function effectiveSeatPrice(
  questions: CustomQuestionType[],
  answers: Record<string, string | boolean>,
  basePrice: number,
): number {
  const priced: number[] = [];
  for (const q of questions) {
    if (q.type !== 'radio' && q.type !== 'select') continue;
    const answer = answers[q.id];
    if (typeof answer !== 'string' || answer === '') continue;
    const opt = q.options?.find((o) => o.value === answer);
    if (opt && opt.price !== undefined) priced.push(opt.price);
  }
  if (priced.length === 0) return basePrice;
  return priced.reduce((sum, p) => sum + p, 0);
}

// Mirror of worker/src/pricing.ts applyReplayPassSeats. A REPLAY pass belongs to
// one person and is worth one free seat, so a booking gets as many free seats as
// it has pass holders in it — the purchaser plus any companion whose number was
// entered. Seats already free (a Guild Path self-seat, a plus-one) are left be.
function applyReplayPassSeats(
  seatCosts: number[],
  passCount: number,
): { seatCosts: number[]; seatsCovered: number } {
  if (passCount <= 0) return { seatCosts, seatsCovered: 0 };
  const paidIndexes = seatCosts
    .map((cost, index) => ({ cost, index }))
    .filter((s) => s.cost > 0)
    .sort((a, b) => b.cost - a.cost)
    .slice(0, passCount)
    .map((s) => s.index);
  if (paidIndexes.length === 0) return { seatCosts, seatsCovered: 0 };
  const next = [...seatCosts];
  for (const i of paidIndexes) next[i] = 0;
  return { seatCosts: next, seatsCovered: paidIndexes.length };
}

// Same 10-digit rule as sanitizePhone in the Worker, so what the form counts as
// a pass holder is what the Worker will accept.
function phoneDigits(value: string): string | null {
  const match = value.replace(/[\s\-\(\)]/g, '').match(/^(?:\+?91)?(\d{10})$/);
  return match ? match[1] : null;
}

type CompanionStatus = 'idle' | 'checking' | 'pass' | 'no_pass' | 'claimed';

interface Companion {
  phone: string;
  status: CompanionStatus;
  editionName: string | null;
}

const BLANK_COMPANION: Companion = { phone: '', status: 'idle', editionName: null };

/**
 * The line under a companion's box. `covered` comes from the pricing pass, so a
 * number that holds a pass but was already counted (typed twice, or the
 * purchaser's own) says so rather than promising a second free seat.
 */
function companionNote(
  companion: Companion,
  covered: boolean,
  purchaserDigits: string | null,
): string | null {
  const digits = phoneDigits(companion.phone);
  if (!digits) return companion.phone.trim() ? 'Enter a 10-digit mobile number' : null;
  if (digits === purchaserDigits) return 'That’s your own number — your pass is already counted';
  if (companion.status === 'checking') return 'Checking…';
  if (companion.status === 'claimed') return 'This pass has already covered a seat for this event';
  if (companion.status === 'no_pass') return 'No confirmed pass on this number — this seat pays full price';
  if (companion.status === 'pass') {
    return covered
      ? `🎟️ ${companion.editionName || 'REPLAY'} pass — this seat is free`
      : 'Already added above';
  }
  return null;
}

type Step = 'form' | 'payment' | 'checkout_pending' | 'verifying' | 'under_review' | 'success';

interface ActiveOrderState {
  paymentOrderId: string;
  registrationId: string;
  expiresAt: string;
  totalAmount: number;
  razorpay: RazorpayCheckoutPayload;
}

interface VerifiedReceipt {
  payment_id: string;
  method: string;
  amount_paid_display: string;
  convenience_fee_paise?: number;
}

export default function RegistrationForm() {
  const [eventId, setEventId] = useState<string | null>(null);
  const [event, setEvent] = useState<Event | null>(null);
  const [spots, setSpots] = useState<EventSpots | null>(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState<Step>('form');
  const [paymentMode, setPaymentMode] = useState<'razorpay' | 'manual_upi'>('manual_upi');
  const [activeOrder, setActiveOrder] = useState<ActiveOrderState | null>(null);
  const [receipt, setReceipt] = useState<VerifiedReceipt | null>(null);
  const [group, setGroup] = useState<BookingGroup>(BGC_GROUP);
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<string | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [seats, setSeats] = useState(1);
  const [customAnswers, setCustomAnswers] = useState<Record<string, string | boolean>>({});
  const [detailsTouched, setDetailsTouched] = useState(false);
  const [membership, setMembership] = useState<PhoneLookupResponse['membership'] | null>(null);
  const [existingSeatsForEvent, setExistingSeatsForEvent] = useState(0);
  const [clashingEvent, setClashingEvent] = useState<PhoneLookupResponse['clashing_event']>(null);
  const [creditBalance, setCreditBalance] = useState(0);
  const [activePromo, setActivePromo] = useState<PhoneLookupResponse['active_promo']>(null);
  const [replayPass, setReplayPass] = useState<PhoneLookupResponse['replay_pass']>(null);
  // One slot per seat beyond the purchaser's, on REPLAY-perk events only.
  const [companions, setCompanions] = useState<Companion[]>([]);
  const [phoneLookedUp, setPhoneLookedUp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waitlistJoined, setWaitlistJoined] = useState(false);
  const [waitlistSubmitting, setWaitlistSubmitting] = useState(false);
  const [registrationId, setRegistrationId] = useState<string | null>(null);

  // Resolve payment mode dynamically from the Worker so switching modes needs no Pages rebuild.
  useEffect(() => {
    fetch(`${WORKER_URL}/api/payments/config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.mode === 'razorpay' || data?.mode === 'manual_upi') {
          setPaymentMode(data.mode);
        }
      })
      .catch(() => {
        // stay on default
      });
  }, []);

  // Tick the 15-minute hold countdown while an unpaid Razorpay checkout hold is active.
  useEffect(() => {
    if (step !== 'checkout_pending' || !activeOrder) {
      setCountdown(null);
      return;
    }
    const tick = () => setCountdown(formatCountdown(activeOrder.expiresAt));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [step, activeOrder]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramId = params.get('event');

    async function resolveEvent() {
      try {
        let id = paramId;

        if (!id) {
          const { data } = await supabase
            .from('events')
            .select('id')
            .eq('is_published', true)
            // ends_at, not date: a multi-day event that is running is still the
            // one someone landing on /register means to sign up for.
            .gte('ends_at', new Date().toISOString())
            // In-person events first (false sorts before true); an online event
            // is only the default when nothing in person is coming up.
            .order('is_online', { ascending: true })
            .order('date', { ascending: true })
            .limit(1)
            .maybeSingle();
          id =data?.id ?? null;
        }

        if (!id) return;

        setEventId(id);

        const eventRes = await supabase.from('events').select('*').eq('id', id).single();
        setEvent(eventRes.data);

        // Spots come from the Worker; if it's unreachable (e.g. *.workers.dev
        // blocked by privacy extensions/Firefox ETP), allow registration to
        // proceed with default capacity rather than blocking the whole page.
        if (!eventRes.data?.externally_managed) {
          try {
            const spotsRes = await fetch(`${WORKER_URL}/api/event-spots/${id}`);
            if (spotsRes.ok) setSpots(await spotsRes.json());
          } catch {
            // leave spots as null — UI already handles this gracefully
          }
        }
      } finally {
        setLoading(false);
      }
    }

    resolveEvent();
  }, []);

  const lookupPhone = useCallback(async (phoneValue: string, currentEventId: string | null) => {
    const cleaned = phoneValue.replace(/[\s\-\(\)]/g, '');
    const match = cleaned.match(/^(?:\+?91)?(\d{10})$/);
    if (!match) {
      setPhoneLookedUp(false);
      setMembership(null);
      setExistingSeatsForEvent(0);
      setClashingEvent(null);
      return;
    }

    try {
      const res = await fetch(`${WORKER_URL}/api/lookup-phone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: match[1], event_id: currentEventId }),
      });
      const data: PhoneLookupResponse = await res.json();

      if (data.user.found) {
        if (data.user.name) setName((cur) => cur || data.user.name!);
        if (data.user.email) setEmail((cur) => cur || data.user.email!);
      }
      setMembership(data.membership);
      setExistingSeatsForEvent(data.existing_seats_for_event ?? 0);
      setClashingEvent(data.clashing_event ?? null);
      setCreditBalance(data.credit_balance ?? 0);
      setActivePromo(data.active_promo ?? null);
      setReplayPass(data.replay_pass ?? null);
      setPhoneLookedUp(true);
    } catch {
      setPhoneLookedUp(false);
    }
  }, []);

  useEffect(() => {
    const cleaned = phone.replace(/[\s\-\(\)]/g, '');
    if (!/^(?:\+?91)?\d{10}$/.test(cleaned)) {
      if (phoneLookedUp) {
        setPhoneLookedUp(false);
        setMembership(null);
        setExistingSeatsForEvent(0);
        setClashingEvent(null);
        setCreditBalance(0);
        setActivePromo(null);
        setReplayPass(null);
      }
      return;
    }
    const t = setTimeout(() => lookupPhone(phone, eventId), 300);
    return () => clearTimeout(t);
  }, [phone, eventId, lookupPhone]);

  const replayPassFree = !!event?.replay_pass_free;

  // One companion slot per seat beyond the purchaser's own. Trimming keeps the
  // slots the person already filled in when they step the seat count down and
  // back up again.
  useEffect(() => {
    const wanted = replayPassFree ? Math.max(0, seats - 1) : 0;
    setCompanions((prev) => {
      if (prev.length === wanted) return prev;
      if (prev.length > wanted) return prev.slice(0, wanted);
      return [...prev, ...Array.from({ length: wanted - prev.length }, () => BLANK_COMPANION)];
    });
  }, [seats, replayPassFree]);

  const checkCompanionPass = useCallback(async (index: number, digits: string, currentEventId: string | null) => {
    setCompanions((prev) =>
      prev.map((c, i) => (i === index && phoneDigits(c.phone) === digits ? { ...c, status: 'checking' } : c)),
    );
    let next: Partial<Companion>;
    try {
      const res = await fetch(`${WORKER_URL}/api/replay-pass-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: digits, event_id: currentEventId }),
      });
      const data: ReplayPassCheckResponse = await res.json();
      next = {
        status: data.has_pass ? (data.already_claimed ? 'claimed' : 'pass') : 'no_pass',
        editionName: data.edition_name ?? null,
      };
    } catch {
      // Same fail-closed rule as the Worker: an unreachable check costs the
      // discount, never the registration.
      next = { status: 'no_pass', editionName: null };
    }
    // Only land the answer if the box still holds the number we asked about.
    setCompanions((prev) =>
      prev.map((c, i) => (i === index && phoneDigits(c.phone) === digits ? { ...c, ...next } : c)),
    );
  }, []);

  const companionSignature = companions.map((c) => `${c.phone}/${c.status}`).join('|');
  useEffect(() => {
    const pending = companions
      .map((c, index) => ({ index, digits: phoneDigits(c.phone), status: c.status }))
      .filter((c) => c.status === 'idle' && c.digits);
    if (pending.length === 0) return;
    const t = setTimeout(() => {
      for (const c of pending) checkCompanionPass(c.index, c.digits!, eventId);
    }, 400);
    return () => clearTimeout(t);
    // companionSignature stands in for `companions` so this fires on real edits
    // rather than on every render that rebuilds the array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companionSignature, eventId, checkCompanionPass]);

  const updateCompanionPhone = useCallback((index: number, value: string) => {
    setCompanions((prev) =>
      prev.map((c, i) => (i === index ? { phone: value, status: 'idle', editionName: null } : c)),
    );
  }, []);

  const updateCustomAnswer = useCallback((id: string, value: string | boolean) => {
    setCustomAnswers((prev) => ({ ...prev, [id]: value }));
    setDetailsTouched(true);
  }, []);

  useLeadCapture({ phone, name, eventId, detailsTouched, paused: step !== 'form' || submitting });

  function resetLookup() {
    setPhone('');
    setName('');
    setEmail('');
    setSeats(1);
    setCustomAnswers({});
    setDetailsTouched(false);
    setPhoneLookedUp(false);
    setMembership(null);
    setExistingSeatsForEvent(0);
    setClashingEvent(null);
    setCreditBalance(0);
    setActivePromo(null);
    setReplayPass(null);
    setCompanions([]);
  }

  if (loading) {
    return <div className="text-center py-12 text-[#1A1A1A]/60 font-heading">Loading...</div>;
  }

  if (!eventId || !event) {
    return (
      <div className="text-center py-8">
        <div className="text-5xl mb-4">🎲</div>
        <h1 className="font-heading text-2xl font-bold mb-2">Event Not Found</h1>
        <p className="text-[#1A1A1A]/70">This event doesn't exist or is no longer available.</p>
        <a href="/calendar" className="inline-block mt-6 btn btn-primary no-underline">
          View upcoming events
        </a>
      </div>
    );
  }

  if (event.externally_managed) {
    return (
      <div>
        <div className="mb-6 pb-6" style={{ borderBottom: '3px solid #1A1A1A' }}>
          <h1 className="font-heading text-2xl font-bold">{event.name}</h1>
          <p className="text-[#1A1A1A]/70 text-sm mt-1">
            {formatEventWhen(event)} · {eventPlace(event)}
          </p>
        </div>
        <div className="card-brutal p-6 text-center" style={{ background: '#A8E6CF' }}>
          <div className="text-4xl mb-3">↗</div>
          <h2 className="font-heading text-xl font-bold mb-2">Registration is managed by our event partner</h2>
          <p className="text-sm text-[#1A1A1A]/80 mb-5">
            Continue to the partner's website for availability, pricing, and registration details.
          </p>
          {event.external_registration_url ? (
            <a
              href={event.external_registration_url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary no-underline w-full sm:w-auto"
              style={{ whiteSpace: 'normal' }}
            >
              Continue to registration ↗
            </a>
          ) : (
            <p className="font-heading font-semibold">The registration link is temporarily unavailable.</p>
          )}
        </div>
      </div>
    );
  }

  const soldOut = spots && spots.remaining <= 0;
  // A chosen option with a few spots left caps the seat count too, so the
  // form never offers a booking the Worker would refuse.
  const optionLimit = optionSeatLimit(event.custom_questions || [], customAnswers, spots);
  const maxSeats = spots ? Math.min(spots.remaining, 10, optionLimit.max) : 10;
  const optionLimitsSeats = !!spots && optionLimit.max < Math.min(spots.remaining, 10);

  const seatPrice = effectiveSeatPrice(event.custom_questions || [], customAnswers, event.price);
  const grossTotal = seatPrice * seats;
  const promoFits = !!activePromo && seatPrice <= activePromo.max_event_price;

  // 1. Apply guild discount first, building a per-seat cost array.
  let seatCosts: number[] = Array(seats).fill(seatPrice);
  let total = grossTotal;
  let discountLabel = '';
  // The REPLAY pass is once per person, so it must not stack on a Guild Path
  // seat that is already free.
  let selfSeatFreeFromGuild = false;
  // The Guild step mirrors the Worker's applyGuildPathSeats exactly, fed the
  // numbers the lookup sent for the plan this person holds.
  const guildBenefits = membership?.isMember ? guildBenefitsFrom(membership) : null;
  if (guildBenefits) {
    const guild = applyGuildPathSeats({
      seatPrice,
      seats,
      existingSeats: existingSeatsForEvent,
      eventDiscountPercent: guildBenefits.event_discount_percent,
      seatDiscountCap: guildBenefits.seat_discount_cap,
      tagAlong: guildBenefits.tag_along,
    });
    seatCosts = guild.seatCosts;
    total = Math.round(seatCosts.reduce((s, c) => s + c, 0));
    selfSeatFreeFromGuild = guild.selfSeatFree;

    const planName = membership?.label || (membership?.tier ? membership.tier.charAt(0).toUpperCase() + membership.tier.slice(1) : 'Guild Path');
    const ownSeat = existingSeatsForEvent === 0 && seats > 0;
    const capBites = guildBenefits.seat_discount_cap !== null && seatPrice > guildBenefits.seat_discount_cap;
    const parts: string[] = [];
    if (ownSeat) {
      parts.push(guild.selfSeatFree ? 'your seat free' : `${guildBenefits.event_discount_percent}% off your seat`);
    }
    if (guildBenefits.tag_along.kind === 'second_seat') {
      const secondSeat = existingSeatsForEvent + (ownSeat ? 1 : 0) < 2 && seats - (ownSeat ? 1 : 0) > 0;
      if (secondSeat) parts.push(`${guildBenefits.tag_along.percent}% off second seat`);
    } else {
      const remaining = guildBenefits.tag_along.remaining;
      if (guild.tagAlongsUsed > 0) {
        const left = remaining - guild.tagAlongsUsed;
        parts.push(`${guild.tagAlongsUsed} tag-along${guild.tagAlongsUsed > 1 ? 's' : ''} free (${left} left)`);
      } else if (remaining > 0) {
        parts.push(`${remaining} free tag-along${remaining === 1 ? '' : 's'} left`);
      }
    }
    if (parts.length > 0) {
      discountLabel = `${planName} — ${parts.join(', ')}${capBites ? ` (Guild Path covers ₹${guildBenefits.seat_discount_cap} of each seat)` : ''}`;
    }
  }

  // 2. REPLAY passes cover one seat each — the purchaser's own, plus any
  // companion whose number checked out. A number that has already covered a
  // seat on this event, in any booking, is spent.
  const purchaserPassCounts =
    !!replayPass?.has_pass &&
    !replayPass.already_claimed &&
    existingSeatsForEvent === 0 &&
    !selfSeatFreeFromGuild;

  // Duplicates are one pass however many boxes they are typed into, and the
  // purchaser's own number is counted on its own terms above.
  const companionDigits: string[] = [];
  const seenDigits = new Set<string>([phoneDigits(phone) || '']);
  const companionCovered = companions.map((c) => {
    const digits = phoneDigits(c.phone);
    if (!digits || c.status !== 'pass' || seenDigits.has(digits)) return false;
    seenDigits.add(digits);
    companionDigits.push(digits);
    return true;
  });

  const passCount = (purchaserPassCounts ? 1 : 0) + companionDigits.length;
  const passEditionName =
    replayPass?.edition_name || companions.find((c) => c.editionName)?.editionName || 'REPLAY';

  let replayPassLabel = '';
  if (total > 0 && passCount > 0) {
    const applied = applyReplayPassSeats(seatCosts, passCount);
    if (applied.seatsCovered > 0) {
      seatCosts = applied.seatCosts;
      total = Math.round(seatCosts.reduce((s, c) => s + c, 0));
      replayPassLabel =
        applied.seatsCovered === 1 && purchaserPassCounts
          ? `🎟️ ${passEditionName} pass — your seat is free`
          : `🎟️ ${passEditionName} passes — ${applied.seatsCovered} seat${applied.seatsCovered > 1 ? 's' : ''} free`;
    }
  }

  // 3. If anything's still owed, giveaway covers highest-cost paid seats first.
  let promoLabel = '';
  let promoSeatsApplied = 0;
  if (total > 0 && promoFits) {
    const paidSeatsRemaining = seatCosts.filter((c) => c > 0).length;
    promoSeatsApplied = Math.min(paidSeatsRemaining, activePromo!.remaining_uses);
    if (promoSeatsApplied > 0) {
      const sortedCosts = [...seatCosts].sort((a, b) => b - a);
      const reduction = sortedCosts.slice(0, promoSeatsApplied).reduce((s, c) => s + c, 0);
      total = Math.max(0, Math.round(total - reduction));
      const remainingAfter = activePromo!.remaining_uses - promoSeatsApplied;
      promoLabel = `🎁 Free giveaway — ${promoSeatsApplied} seat${promoSeatsApplied > 1 ? 's' : ''} covered${remainingAfter > 0 ? ` (${remainingAfter} left)` : ''}`;
    }
  }
  const promoPreserved = promoFits && promoSeatsApplied === 0 && activePromo!.remaining_uses > 0;

  const subtotalAfterDiscount = total;
  const creditApplied = Math.max(0, Math.min(creditBalance, subtotalAfterDiscount));
  total = subtotalAfterDiscount - creditApplied;

  const guildGate =
    event.guild_path_exclusive && phoneLookedUp && membership?.isMember === false;

  // Nobody can be at two events that start at the same moment. The Worker
  // refuses this on /api/register too — this is just so the person finds out
  // before filling the rest of the form in.
  const clashGate = phoneLookedUp && !!clashingEvent;

  // The page's counts are from when it loaded, and someone else may have taken
  // the last seats since. Returns null if the Worker can't be reached.
  async function refreshSpots(): Promise<EventSpots | null> {
    try {
      const res = await fetch(`${WORKER_URL}/api/event-spots/${eventId}`);
      if (!res.ok) return null;
      const fresh: EventSpots = await res.json();
      setSpots(fresh);
      return fresh;
    } catch {
      return null;
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const questions = event?.custom_questions || [];
    const unanswered = unansweredRequired(questions, customAnswers);
    if (unanswered) {
      setError(unanswered);
      return;
    }

    // Re-check on fresh counts before anyone is sent off to pay. If the
    // Worker can't be reached, carry on — /api/register checks again.
    setSubmitting(true);
    const fresh = await refreshSpots();
    setSubmitting(false);
    const problem = fresh && capacityProblem(questions, customAnswers, fresh, seats);
    if (problem) {
      setError(problem);
      return;
    }

    if (total === 0) {
      await submitRegistration('confirmed');
    } else if (paymentMode === 'razorpay') {
      await startRazorpayRegistration();
    } else {
      setStep('payment');
    }
  }

  async function verifyRazorpayPayment(order: ActiveOrderState, response: RazorpayPaymentSuccess) {
    setStep('verifying');
    setCheckoutNotice(null);
    try {
      const res = await fetch(`${WORKER_URL}/api/payments/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(response),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setRegistrationId(order.registrationId);
        setReceipt(data.receipt || null);
        setGroup(data.whatsapp_group ?? BGC_GROUP);
        setActiveOrder(null);
        setStep('success');
        return;
      }
      if (res.status === 202 || data.status === 'under_review') {
        setCheckoutNotice(data.message || 'Payment received — our team is reviewing your spot.');
        setStep('under_review');
        return;
      }
      setCheckoutNotice(
        data.error || 'We could not confirm your payment yet. If money was deducted, click "Already paid? Check status" below.',
      );
      setStep('checkout_pending');
    } catch {
      setCheckoutNotice('Connection interrupted while verifying payment. Click "Already paid? Check status" below.');
      setStep('checkout_pending');
    }
  }

  async function launchCheckout(order: ActiveOrderState) {
    setStep('checkout_pending');
    setCheckoutNotice(null);
    try {
      const outcome = await openRazorpayCheckout(order.razorpay, WORKER_URL);
      if (outcome.status === 'paid') {
        await verifyRazorpayPayment(order, outcome.response);
      } else if (outcome.status === 'failed') {
        setCheckoutNotice(
          outcome.error.description || 'Payment did not go through. You can retry while your spot is held.',
        );
      } else if (outcome.status === 'dismissed') {
        setCheckoutNotice('Payment window closed — your spot is still held until the timer runs out.');
      }
    } catch (err) {
      setCheckoutNotice(err instanceof Error ? err.message : 'Could not open Razorpay Checkout. Please retry.');
    }
  }

  async function startRazorpayRegistration() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${WORKER_URL}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_id: eventId,
          name,
          phone,
          email,
          seats,
          custom_answers: customAnswers,
          payment_status: 'pending',
          companion_phones: companionDigits,
          source: getSource(),
          channel: 'web',
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        refreshSpots();
        setError(data.error || 'Registration failed');
        setSubmitting(false);
        return;
      }

      // Free / fully covered or worker in manual_upi fallback
      if (!data.payment_required) {
        setRegistrationId(data.registration_id);
        setGroup(data.whatsapp_group ?? BGC_GROUP);
        setStep('success');
        setSubmitting(false);
        return;
      }

      if (data.payment_mode !== 'razorpay' || !data.razorpay) {
        // Worker switched to manual_upi fallback mid-session
        setPaymentMode('manual_upi');
        setRegistrationId(data.registration_id);
        setStep('success');
        setSubmitting(false);
        return;
      }

      const order: ActiveOrderState = {
        paymentOrderId: data.payment_order_id,
        registrationId: data.registration_id,
        expiresAt: data.expires_at,
        totalAmount: data.total_amount ?? total,
        razorpay: data.razorpay,
      };
      setActiveOrder(order);
      setSubmitting(false);
      await launchCheckout(order);
    } catch {
      setError('Something went wrong starting payment. Please try again.');
      setSubmitting(false);
    }
  }

  async function checkActiveOrderStatus() {
    if (!activeOrder) return;
    setCheckingStatus(true);
    setCheckoutNotice(null);
    try {
      const res = await fetch(`${WORKER_URL}/api/payments/order/${encodeURIComponent(activeOrder.paymentOrderId)}?check=1`);
      const data = await res.json();
      const ord = data?.order;
      if (ord?.status === 'confirmed') {
        setRegistrationId(activeOrder.registrationId);
        setReceipt(ord.receipt || null);
        setGroup(ord.whatsapp_group ?? BGC_GROUP);
        setActiveOrder(null);
        setStep('success');
      } else if (ord?.status === 'under_review') {
        setCheckoutNotice('We received your payment and alerted our team to confirm your spot.');
        setStep('under_review');
      } else if (ord?.status === 'expired' || ord?.status === 'cancelled') {
        setActiveOrder(null);
        setError('Your reservation hold expired before payment completed. Please submit again to book.');
        setStep('form');
        refreshSpots();
      } else {
        setCheckoutNotice('No completed payment found yet — tap Retry Payment below to try again.');
      }
    } catch {
      setCheckoutNotice('Could not check payment status right now. Please try again.');
    }
    setCheckingStatus(false);
  }

  async function cancelActiveHold() {
    if (!activeOrder) {
      setStep('form');
      return;
    }
    setSubmitting(true);
    try {
      await fetch(`${WORKER_URL}/api/payments/cancel-hold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_order_id: activeOrder.paymentOrderId }),
      });
    } catch {
      // best effort
    }
    setActiveOrder(null);
    setCheckoutNotice(null);
    setSubmitting(false);
    setStep('form');
    refreshSpots();
  }

  async function submitRegistration(paymentStatus: 'pending' | 'confirmed') {
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`${WORKER_URL}/api/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_id: eventId,
          name,
          phone,
          email,
          seats,
          custom_answers: customAnswers,
          payment_status: paymentStatus,
          companion_phones: companionDigits,
          source: getSource(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        // Show the counts as they are now, not as they were at page load.
        refreshSpots();
        const message = data.error || 'Registration failed';
        // 'pending' only comes from the payment sheet, after they've paid.
        setError(
          paymentStatus === 'pending'
            ? `${message} If you've already paid, message us on WhatsApp at +91 96065 98024 and we'll sort it out.`
            : message,
        );
        setStep('form');
        setSubmitting(false);
        return;
      }

      setRegistrationId(data.registration_id);
      setGroup(data.whatsapp_group ?? BGC_GROUP);
      setStep('success');
    } catch {
      setError('Something went wrong. Please try again.');
      setStep('form');
    }
    setSubmitting(false);
  }

  async function joinWaitlist(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setWaitlistSubmitting(true);
    try {
      const res = await fetch(`${WORKER_URL}/api/waitlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_id: eventId,
          name,
          phone,
          email,
          seats,
          source: getSource(),
          user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        }),
      });
      const data = await res.json();
      if (data.available) {
        // A spot opened up between page load and submit. Reload so the page
        // re-resolves capacity and shows the normal registration form — a plain
        // setSpots could leave the user stranded on the waitlist form if the
        // spots re-fetch failed (stale soldOut, no registration path visible).
        window.location.reload();
        return;
      }
      if (!res.ok || !data.success) {
        setError(data.error || 'Could not join the waitlist. Please try again.');
        setWaitlistSubmitting(false);
        return;
      }
      setWaitlistJoined(true);
    } catch {
      setError('Something went wrong. Please try again.');
    }
    setWaitlistSubmitting(false);
  }

  if (step === 'verifying') {
    return (
      <div className="card-brutal p-8 text-center" style={{ background: '#FFF8E7' }}>
        <div className="text-5xl mb-4">⏳</div>
        <h1 className="font-heading text-2xl font-bold mb-2">Verifying your payment…</h1>
        <p className="text-sm text-[#1A1A1A]/70">
          Hold tight — confirming your spot with Razorpay. Please don't close this tab.
        </p>
      </div>
    );
  }

  if (step === 'under_review') {
    return (
      <div className="card-brutal p-8 text-center" style={{ background: '#FFD166' }}>
        <div className="text-5xl mb-4">🙌</div>
        <h1 className="font-heading text-2xl font-bold mb-3">Payment received — confirming your spot</h1>
        <p className="text-sm text-[#1A1A1A]/85 leading-relaxed mb-4">
          {checkoutNotice || 'Your payment came through after the hold timer ended, so our team has been alerted and will confirm your spot or refund you right away.'}
        </p>
        <a
          href="https://wa.me/919606598024"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block btn btn-black no-underline text-sm"
        >
          Message us on WhatsApp →
        </a>
      </div>
    );
  }

  if (step === 'checkout_pending' && activeOrder) {
    const expired = countdown === '0:00';
    return (
      <div className="card-brutal p-8 text-center" style={{ background: '#FFF8E7' }}>
        <span className="pill pill-yellow inline-block mb-3">
          {expired ? 'Hold expired' : countdown ? `Spot held for ${countdown}` : 'Spot reserved'}
        </span>
        <h1 className="font-heading text-2xl font-bold mb-2">Complete payment for {event.name}</h1>
        <p className="font-heading font-bold text-4xl my-3" style={{ color: '#F47B20' }}>
          ₹{activeOrder.totalAmount}
        </p>
        <p className="text-sm text-[#1A1A1A]/70 mb-4">
          {seats} {seats === 1 ? 'seat' : 'seats'} · UPI, Cards, Netbanking via Razorpay
        </p>
        {checkoutNotice && (
          <div className="card-brutal p-3 mb-5 text-sm text-left" style={{ background: '#FFFFFF', boxShadow: '3px 3px 0 #1A1A1A' }}>
            {checkoutNotice}
          </div>
        )}
        <div className="flex flex-col gap-3">
          {!expired && (
            <button
              type="button"
              onClick={() => launchCheckout(activeOrder)}
              className="btn btn-primary w-full"
            >
              Pay ₹{activeOrder.totalAmount} with Razorpay
            </button>
          )}
          <button
            type="button"
            disabled={checkingStatus}
            onClick={checkActiveOrderStatus}
            className="btn btn-black w-full disabled:opacity-50"
          >
            {checkingStatus ? 'Checking with Razorpay…' : 'Already paid? Check status'}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={cancelActiveHold}
            className="text-sm underline text-[#1A1A1A]/70 bg-transparent border-0 cursor-pointer py-2"
          >
            Edit details / cancel reservation hold
          </button>
        </div>
      </div>
    );
  }

  if (step === 'success') {
    return (
      <div className="card-brutal p-8 text-center" style={{ background: '#A8E6CF' }}>
        <div className="text-6xl mb-4">✅</div>
        <h1 className="font-heading text-3xl font-bold mb-3">You're in! 🎲</h1>
        <p className="text-[#1A1A1A]/85 mb-2">
          See you at <strong>{event.name}</strong> on{' '}
          {formatEventDateLabel(event, 'long')}.
        </p>
        <p className="text-sm text-[#1A1A1A]/70">
          {eventPlace(event)}
        </p>
        {receipt && (
          <div
            className="card-brutal p-4 mt-5 text-left text-sm max-w-sm mx-auto"
            style={{ background: '#FFFFFF', boxShadow: '4px 4px 0 #1A1A1A' }}
          >
            <div className="text-xs font-heading font-bold uppercase tracking-wider text-[#166534] mb-1">
              Payment confirmed
            </div>
            <div className="font-heading font-bold text-base">
              {receipt.amount_paid_display} via {receipt.method}
            </div>
            <div className="font-mono text-xs text-[#1A1A1A]/60 mt-1">
              Ref: {receipt.payment_id}
            </div>
          </div>
        )}
        {registrationId && !receipt && (
          <p className="text-xs text-[#1A1A1A]/60 mt-3">
            A confirmation email is on its way to <strong>{email}</strong>.
          </p>
        )}
        {event.is_online && (
          <p className="text-sm text-[#1A1A1A]/85 mt-4 max-w-sm mx-auto">
            Your joining link comes in a Google Calendar invite from <strong>hello@boardgamecompany.in</strong>, sent
            to <strong className="break-words">{email}</strong> once your booking is confirmed. Check spam if you don't see it.
          </p>
        )}
        <a
          href={group.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block mt-6 btn btn-black no-underline text-sm max-w-full"
          style={{ background: '#25D366', color: '#1A1A1A', padding: '8px 16px', whiteSpace: 'normal' }}
        >
          {group.for_event ? "Join this event's WhatsApp group" : 'Join the WhatsApp group to stay updated'}
        </a>
      </div>
    );
  }

  if (step === 'payment') {
    return (
      <PaymentSheet
        amount={total}
        payerName={name}
        onConfirm={() => submitRegistration('pending')}
        onClose={() => setStep('form')}
        submitting={submitting}
      />
    );
  }

  return (
    <div>
      <div className="mb-6 pb-6" style={{ borderBottom: '3px solid #1A1A1A' }}>
        <h1 className="font-heading text-2xl font-bold">{event.name}</h1>
        <p className="text-[#1A1A1A]/70 text-sm mt-1">
          {formatEventWhen(event)} · {eventPlace(event)}
        </p>
        <div className="flex items-center gap-3 mt-3">
          <span className="font-heading font-bold text-lg">₹{seatPrice} / person</span>
          {spots && (
            <span className="text-xs text-[#1A1A1A]/60">
              {spots.remaining} spot{spots.remaining !== 1 ? 's' : ''} remaining
            </span>
          )}
        </div>
        {event.price_includes && (
          <div className="card-brutal px-3 py-2 text-sm mt-3 font-heading font-semibold" style={{ background: '#FFD166', boxShadow: '3px 3px 0 #1A1A1A' }}>
            {event.price_includes}
          </div>
        )}
        {event.replay_pass_free && (
          <div className="mt-3">
            <span
              className="pill inline-block"
              style={{
                background: '#FFD166',
                padding: '6px 14px',
                fontSize: '0.75rem',
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                border: '2px solid #1A1A1A',
              }}
            >
              🎟️ Free with REPLAY Pass
            </span>
            <p className="mt-2 text-sm text-[#1A1A1A]/70 leading-relaxed">
              Registration for this event is free when you enter the phone number linked to a valid{' '}
              <a
                href="https://replaycon.in"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-[#1A1A1A] hover:text-[#F47B20] transition-colors"
              >
                REPLAY pass
              </a>
              . Anyone sitting with you who has their own pass is free too — add their number
              below. Seats without a pass follow the per-person price shown above.
            </p>
          </div>
        )}
        {event.guild_path_exclusive && (
          <div className="mt-3">
            <span
              className="pill inline-block"
              style={{
                background: '#C3A6FF',
                padding: '6px 14px',
                fontSize: '0.75rem',
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                border: '2px solid #1A1A1A',
              }}
            >
              👑 Guild Path Exclusive
            </span>
          </div>
        )}
      </div>

      {soldOut ? (
        waitlistJoined ? (
          <div className="card-brutal p-8 text-center" style={{ background: '#A8E6CF' }}>
            <div className="text-5xl mb-3">🎟️</div>
            <h2 className="font-heading text-2xl font-bold mb-2">You're on the waitlist!</h2>
            <p className="text-[#1A1A1A]/85">
              We'll WhatsApp or email you at <strong>{email}</strong> if a spot opens up for{' '}
              <strong>{event.name}</strong>.
            </p>
          </div>
        ) : (
          <div>
            <div className="card-brutal p-4 mb-5 text-center" style={{ background: '#FFD166' }}>
              <p className="font-heading font-bold">This event is full</p>
              <p className="text-sm text-[#1A1A1A]/75 mt-1">
                Join the waitlist and we'll reach out if a spot frees up.
              </p>
            </div>
            <form onSubmit={joinWaitlist}>
              <div className="mb-5">
                <label className="label-brutal">Phone Number</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="10-digit mobile number"
                  required
                  className="input-brutal"
                />
              </div>
              <div className="mb-5">
                <label className="label-brutal">Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your full name"
                  required
                  className="input-brutal"
                />
              </div>
              <div className="mb-5">
                <label className="label-brutal">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="your@email.com"
                  required
                  className="input-brutal"
                />
              </div>
              <div className="mb-5">
                <label className="label-brutal">Number of Seats</label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSeats(Math.max(1, seats - 1))}
                    className="w-10 h-10 rounded-lg font-heading font-bold text-lg cursor-pointer"
                    style={{ background: '#FFFFFF', border: '2px solid #1A1A1A', boxShadow: '3px 3px 0 #1A1A1A' }}
                  >
                    −
                  </button>
                  <span className="font-heading font-bold text-xl w-8 text-center">{seats}</span>
                  <button
                    type="button"
                    onClick={() => setSeats(Math.min(10, seats + 1))}
                    className="w-10 h-10 rounded-lg font-heading font-bold text-lg cursor-pointer"
                    style={{ background: '#FFFFFF', border: '2px solid #1A1A1A', boxShadow: '3px 3px 0 #1A1A1A' }}
                  >
                    +
                  </button>
                </div>
              </div>
              {error && (
                <div className="card-brutal p-4 mb-4" style={{ background: '#FF6B6B' }}>
                  <p className="font-heading font-semibold">{error}</p>
                </div>
              )}
              <button
                type="submit"
                disabled={waitlistSubmitting}
                className="btn btn-primary w-full disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {waitlistSubmitting ? 'Joining...' : 'Join the waitlist'}
              </button>
            </form>
          </div>
        )
      ) : (
        <form onSubmit={handleSubmit}>
          <div className="mb-5">
            <label className="label-brutal">Phone Number</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="10-digit mobile number"
              required
              className="input-brutal"
            />
          </div>

          {guildGate ? (
            <div
              className="card-brutal p-6 mt-2"
              style={{ background: '#C3A6FF' }}
            >
              <div className="text-3xl mb-2">👑</div>
              <h2 className="font-heading text-xl font-bold mb-2">
                Guild Path Exclusive Event
              </h2>
              <p className="text-sm text-[#1A1A1A]/85 leading-relaxed mb-4">
                This session is open only to current Guild Path members. Join the
                Guild Path to register for this and other member-only events,
                plus get discounts and free seats on regular events.
              </p>
              <a
                href="/guild-path"
                className="btn btn-primary no-underline inline-block"
              >
                Join Guild Path →
              </a>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={resetLookup}
                  className="text-sm underline text-[#1A1A1A]/70 bg-transparent border-0 cursor-pointer p-0"
                >
                  Try a different phone number
                </button>
              </div>
            </div>
          ) : clashGate ? (
            <div className="card-brutal p-6 mt-2" style={{ background: '#FFD166' }}>
              <div className="text-3xl mb-2">⏰</div>
              <h2 className="font-heading text-xl font-bold mb-2">
                You're already booked at that time
              </h2>
              <p className="text-sm text-[#1A1A1A]/85 leading-relaxed mb-2">
                This number is registered for{' '}
                <strong>{clashingEvent!.name}</strong> —{' '}
                {formatEventWhen(clashingEvent!)} — which starts at the same time
                as {event.name}. You can only be at one of them.
              </p>
              <p className="text-sm text-[#1A1A1A]/85 leading-relaxed mb-4">
                Want to switch? Message us and we'll move you across.
              </p>
              <a
                href="https://wa.me/919606598024"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary no-underline w-full sm:w-auto"
                style={{ whiteSpace: 'normal' }}
              >
                Message us on WhatsApp →
              </a>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={resetLookup}
                  className="text-sm underline text-[#1A1A1A]/70 bg-transparent border-0 cursor-pointer p-0"
                >
                  Try a different phone number
                </button>
              </div>
            </div>
          ) : (
            <>
              {phoneLookedUp && replayPassLabel && (
                <div className="mb-3">
                  <span
                    className="pill inline-block"
                    style={{ background: '#FFD166', padding: '8px 16px' }}
                  >
                    {replayPassLabel}
                  </span>
                </div>
              )}

              {phoneLookedUp && promoLabel && (
                <div className="mb-3">
                  <span
                    className="pill inline-block"
                    style={{ background: '#A8E6CF', padding: '8px 16px' }}
                  >
                    {promoLabel}
                  </span>
                </div>
              )}

              {phoneLookedUp && membership?.isMember && discountLabel && (
                <div className="mb-5">
                  <span
                    className="pill inline-block"
                    style={{ background: '#C3A6FF', padding: '8px 16px' }}
                  >
                    👑 {discountLabel}
                  </span>
                </div>
              )}

              {phoneLookedUp && activePromo && !promoFits && (
                <div className="mb-5 text-xs text-[#1A1A1A]/60">
                  You have a giveaway for events up to ₹{activePromo.max_event_price} — doesn't apply to this event.
                </div>
              )}

              {phoneLookedUp && promoPreserved && (
                <div className="mb-5 text-xs text-[#1A1A1A]/60">
                  🎁 Giveaway preserved — your Guild Path already covers this. {activePromo!.remaining_uses} use{activePromo!.remaining_uses === 1 ? '' : 's'} saved for later.
                </div>
              )}

              <div className="mb-5">
                <label className="label-brutal">Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your full name"
                  required
                  className="input-brutal"
                />
              </div>

              <div className="mb-5">
                <label className="label-brutal">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setDetailsTouched(true);
                  }}
                  placeholder="your@email.com"
                  required
                  className="input-brutal"
                  aria-describedby={event.is_online ? 'online-email-note' : undefined}
                />
                {event.is_online && (
                  <p id="online-email-note" className="text-xs text-[#1A1A1A]/70 mt-2">
                    We'll send the joining link here as a Google Calendar invite, so please check it's right. Coming with others? Share the link with them.
                  </p>
                )}
              </div>

              <div className="mb-5">
                <label className="label-brutal">Number of Seats</label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSeats(Math.max(1, seats - 1));
                      setDetailsTouched(true);
                    }}
                    className="w-10 h-10 rounded-lg font-heading font-bold text-lg cursor-pointer"
                    style={{ background: '#FFFFFF', border: '2px solid #1A1A1A', boxShadow: '3px 3px 0 #1A1A1A' }}
                  >
                    −
                  </button>
                  <span className="font-heading font-bold text-xl w-8 text-center">{seats}</span>
                  <button
                    type="button"
                    // Fresh counts can leave seats above the limit; never let
                    // "+" pull the count down.
                    onClick={() => {
                      if (seats < maxSeats) {
                        setSeats(seats + 1);
                        setDetailsTouched(true);
                      }
                    }}
                    className="w-10 h-10 rounded-lg font-heading font-bold text-lg cursor-pointer"
                    style={{ background: '#FFFFFF', border: '2px solid #1A1A1A', boxShadow: '3px 3px 0 #1A1A1A' }}
                  >
                    +
                  </button>
                </div>
                {optionLimitsSeats && seats >= maxSeats && optionLimit.reason && (
                  <p className="text-xs mt-2 text-[#1A1A1A]/70">{optionLimit.reason}</p>
                )}
              </div>

              {event.replay_pass_free && companions.length > 0 && (
                <div className="mb-5 card-brutal p-4" style={{ background: '#FFF4D6' }}>
                  <label className="label-brutal">Anyone else with a REPLAY pass?</label>
                  <p className="text-xs text-[#1A1A1A]/70 leading-relaxed mb-3">
                    Add the number linked to their pass and their seat is free too. One pass covers one
                    seat. Leave blank for anyone without a pass.
                  </p>
                  {companions.map((companion, i) => (
                    <div key={i} className={i === companions.length - 1 ? '' : 'mb-3'}>
                      <input
                        type="tel"
                        inputMode="numeric"
                        autoComplete="off"
                        value={companion.phone}
                        onChange={(e) => updateCompanionPhone(i, e.target.value)}
                        placeholder={`Seat ${i + 2} — 10-digit number (optional)`}
                        className="input-brutal"
                      />
                      {companionNote(companion, companionCovered[i], phoneDigits(phone)) && (
                        <p className="text-xs mt-1 font-heading font-semibold">
                          {companionNote(companion, companionCovered[i], phoneDigits(phone))}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {event.custom_questions?.map((q) => (
                <CustomQuestion
                  key={q.id}
                  question={q}
                  value={customAnswers[q.id] ?? (q.type === 'checkbox' ? false : '')}
                  onChange={(val) => updateCustomAnswer(q.id, val)}
                  optionCounts={spots?.option_counts?.[q.id]}
                  eventRemaining={spots?.remaining}
                  seats={seats}
                />
              ))}

              {creditApplied > 0 && (
                <div className="mt-6 mb-3 flex items-center justify-between text-sm font-heading">
                  <span>Credits applied (you have ₹{creditBalance})</span>
                  <span className="font-bold text-[#4A9B8E]">−₹{creditApplied}</span>
                </div>
              )}

              <div
                className={`card-brutal p-5 ${creditApplied > 0 ? 'mb-5' : 'mt-6 mb-5'} flex items-center justify-between`}
                style={{ background: '#FFD166' }}
              >
                <span className="font-heading font-bold text-sm uppercase tracking-wider">Total</span>
                <div className="text-right">
                  {grossTotal !== total && (
                    <span className="text-[#1A1A1A]/60 line-through text-sm mr-2">
                      ₹{grossTotal}
                    </span>
                  )}
                  <span className="font-heading font-bold text-3xl">₹{total}</span>
                </div>
              </div>

              {error && (
                <div
                  className="card-brutal p-4 mb-4"
                  style={{ background: '#FF6B6B' }}
                >
                  <p className="font-heading font-semibold">{error}</p>
                </div>
              )}

              <button type="submit" disabled={submitting} className="btn btn-primary w-full disabled:opacity-50 disabled:cursor-not-allowed">
                {submitting
                  ? 'Please wait...'
                  : total === 0
                    ? 'Get my spot'
                    : paymentMode === 'razorpay'
                      ? `Pay ₹${total}`
                      : 'Proceed to Pay'}
              </button>
              {total > 0 && (
                <p className="text-center text-xs text-[#1A1A1A]/60 mt-3 leading-relaxed">
                  {paymentMode === 'razorpay'
                    ? 'Secured by Razorpay · UPI, Cards & Netbanking (applicable payment gateway fees shown at checkout).'
                    : "You'll be able to pay via UPI in the next step."}{' '}
                  By continuing you agree to our{' '}
                  <a href="/terms" className="underline text-[#1A1A1A]/80">Terms</a> &amp;{' '}
                  <a href="/refund-policy" className="underline text-[#1A1A1A]/80">Refund Policy</a>.
                </p>
              )}
            </>
          )}
        </form>
      )}
    </div>
  );
}
