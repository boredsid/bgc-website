import { useEffect, useState } from 'react';
import PaymentSheet from './PaymentSheet';
import { getSource } from '../lib/source';
import {
  formatCountdown,
  openRazorpayCheckout,
  type RazorpayCheckoutPayload,
  type RazorpayPaymentSuccess,
} from '../lib/razorpay-checkout';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL;
const ADMIN_WHATSAPP = 'https://wa.me/919606598024';

/**
 * A Guild Path plan as GET /api/guild-plans serves it. Plans are edited by
 * BGC's admins (Plans & prices), so nothing about them is baked into the
 * site: prices, terms, card copy and the footnote all come from the Worker.
 */
export interface Plan {
  id: string;
  tier: string;
  name: string;
  price_inr: number;
  price_label: string;
  original_price_inr?: number | null;
  original_price_label?: string | null;
  discount_inr?: number;
  discount_label?: string | null;
  starts_at?: string | null;
  starts_label?: string | null;
  expires_at_preview?: string | null;
  expires_label_preview?: string | null;
  term_months: number;
  period_label: string;
  color: string;
  badge: string | null;
  benefits: string[];
}

export interface Promo {
  id: string;
  name: string;
  banner_text: string;
  discount_mode: 'percent' | 'custom_prices';
  discount_percent: number | null;
  ends_at: string;
  ends_label: string;
  membership_starts_at: string | null;
  membership_starts_label: string | null;
}

interface PlansResponse {
  plans: Plan[];
  footnote: string | null;
  promo?: Promo | null;
}

type Step = 'idle' | 'form' | 'payment' | 'checkout_pending' | 'verifying' | 'success';

interface ActiveGuildOrder {
  paymentOrderId: string;
  purchaseId: string;
  expiresAt: string;
  amount: number;
  razorpay: RazorpayCheckoutPayload;
}

interface VerifiedReceipt {
  payment_id: string;
  method: string;
  amount_paid_display: string;
}

/**
 * The "RECOMMENDED" band on top of a plan card. Its height (h-11, border
 * included) is exactly how far cards without a badge are pushed down
 * (md:mt-11), so every card's own top edge — and the name and price under
 * it — lines up along a row, with the band standing above it.
 */
const BADGE_BAND = 'h-11 flex items-center justify-center px-7 bg-[#1A1A1A] text-white font-heading font-bold text-sm uppercase tracking-[0.18em]';

async function fetchPlans(): Promise<PlansResponse> {
  const res = await fetch(`${WORKER_URL}/api/guild-plans`);
  if (!res.ok) throw new Error('plans unavailable');
  return res.json();
}

/** Tailwind needs whole class names, so the column count is picked from a table. */
const LG_COLUMNS: Record<number, string> = {
  1: 'lg:grid-cols-1 max-w-md',
  2: 'lg:grid-cols-2 max-w-3xl',
  3: 'lg:grid-cols-3 max-w-5xl',
  // Four in a row only once each card has room for "₹7,999 / 12 months".
  4: 'xl:grid-cols-4 max-w-6xl',
};

export default function GuildPurchase() {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [footnote, setFootnote] = useState<string | null>(null);
  const [promo, setPromo] = useState<Promo | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [step, setStep] = useState<Step>('idle');
  const [paymentMode, setPaymentMode] = useState<'razorpay' | 'manual_upi'>('manual_upi');
  const [selectedTier, setSelectedTier] = useState<Plan | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [creditBalance, setCreditBalance] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [activeOrder, setActiveOrder] = useState<ActiveGuildOrder | null>(null);
  const [receipt, setReceipt] = useState<VerifiedReceipt | null>(null);
  const [instantActivated, setInstantActivated] = useState(false);
  const [countdown, setCountdown] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${WORKER_URL}/api/payments/config`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.mode === 'razorpay' || data?.mode === 'manual_upi') {
          setPaymentMode(data.mode);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPlans()
      .then((data) => {
        if (cancelled) return;
        setPlans(data.plans);
        setFootnote(data.footnote);
        setPromo(data.promo ?? null);
      })
      .catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const cleaned = phone.replace(/[\s\-\(\)]/g, '');
    const match = cleaned.match(/^(?:\+?91)?(\d{10})$/);
    if (!match) {
      setCreditBalance(0);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${WORKER_URL}/api/lookup-phone`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: match[1] }),
        });
        if (!res.ok) return;
        const data = await res.json();
        setCreditBalance(data.credit_balance ?? 0);
        if (data.user?.found) {
          if (data.user.name) setName((cur) => cur || data.user.name);
          if (data.user.email) setEmail((cur) => cur || data.user.email);
        }
      } catch {
        // ignore — display falls back to gross price
      }
    }, 300);
    return () => clearTimeout(t);
  }, [phone]);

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

  function selectTier(plan: Plan) {
    setSelectedTier(plan);
    setStep('form');
    setError(null);
    setNotice(null);
    setReceipt(null);
    setInstantActivated(false);
  }

  function closeModal() {
    setSelectedTier(null);
    setActiveOrder(null);
    setStep('idle');
    setError(null);
    setNotice(null);
  }

  async function verifyGuildPayment(order: ActiveGuildOrder, response: RazorpayPaymentSuccess) {
    setStep('verifying');
    setNotice(null);
    try {
      const res = await fetch(`${WORKER_URL}/api/payments/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(response),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setReceipt(data.receipt || null);
        setInstantActivated(true);
        setActiveOrder(null);
        setStep('success');
        return;
      }
      setNotice(data.error || 'Could not confirm payment yet. Tap "Already paid? Check status" below.');
      setStep('checkout_pending');
    } catch {
      setNotice('Connection interrupted while verifying payment. Tap "Already paid? Check status" below.');
      setStep('checkout_pending');
    }
  }

  async function launchCheckout(order: ActiveGuildOrder) {
    setStep('checkout_pending');
    setNotice(null);
    try {
      const outcome = await openRazorpayCheckout(order.razorpay, WORKER_URL);
      if (outcome.status === 'paid') {
        await verifyGuildPayment(order, outcome.response);
      } else if (outcome.status === 'failed') {
        setNotice(outcome.error.description || 'Payment did not go through. Tap Retry Payment below.');
      } else if (outcome.status === 'dismissed') {
        setNotice('Payment window closed — tap Pay with Razorpay to resume.');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not open Razorpay Checkout. Please retry.');
    }
  }

  async function createPurchaseAndPay(directSubmit: boolean) {
    if (!selectedTier) return;
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`${WORKER_URL}/api/guild-purchase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          phone,
          email,
          plan_id: selectedTier.id,
          expected_price_inr: selectedTier.price_inr,
          expected_starts_at: selectedTier.starts_at ?? null,
          source: getSource(),
          channel: 'web',
        }),
      });

      const data = await res.json();
      if (res.status === 409 && data.code === 'plan_changed') {
        if (data.plan) setSelectedTier(data.plan);
        if ('promo' in data) setPromo(data.promo ?? null);
        setError(
          directSubmit
            ? (data.error || 'This plan changed since the page loaded. Please check the updated price and try again.')
            : 'This plan changed while you were paying, so we couldn’t record your membership. Please don’t pay again — message us on WhatsApp with your payment reference and we’ll sort it out.',
        );
        setStep('form');
        setSubmitting(false);
        return;
      }
      if (!res.ok) {
        setError(data.error || 'Something went wrong');
        setStep('form');
        setSubmitting(false);
        return;
      }

      if (!data.payment_required) {
        setInstantActivated(true);
        setStep('success');
        setSubmitting(false);
        return;
      }

      if (directSubmit && data.payment_mode === 'razorpay' && data.razorpay) {
        const order: ActiveGuildOrder = {
          paymentOrderId: data.payment_order_id,
          purchaseId: data.purchase_id,
          expiresAt: data.payment_expires_at ?? data.expires_at,
          amount: data.amount ?? selectedTier.price_inr,
          razorpay: data.razorpay,
        };
        setActiveOrder(order);
        setSubmitting(false);
        await launchCheckout(order);
        return;
      }

      setInstantActivated(false);
      setStep('success');
    } catch {
      setError('Something went wrong. Please try again.');
      setStep('form');
    }
    setSubmitting(false);
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTier) return;
    setError(null);
    setChecking(true);
    let activePlan = selectedTier;
    try {
      const fresh = await fetchPlans();
      setPlans(fresh.plans);
      setFootnote(fresh.footnote);
      setPromo(fresh.promo ?? null);
      const current = fresh.plans.find((p) => p.tier === selectedTier.tier) ?? null;
      if (!current) {
        setError(`${selectedTier.name} isn't on sale any more. Close this and pick another plan.`);
        return;
      }
      if (
        current.id !== selectedTier.id
        || current.price_inr !== selectedTier.price_inr
        || (current.starts_at ?? null) !== (selectedTier.starts_at ?? null)
      ) {
        setSelectedTier(current);
        setNotice(
          `${current.name} has just changed — it's now ${current.price_label} for ${current.period_label}${current.starts_label ? ` (starts ${current.starts_label})` : ''}. Check the details, then continue.`,
        );
        return;
      }
      activePlan = current;
    } catch {
      // Couldn't re-check; the Worker still refuses a changed plan below.
    } finally {
      setChecking(false);
    }
    setNotice(null);

    const creditApplied = Math.min(creditBalance, activePlan.price_inr);
    const finalAmount = Math.max(0, activePlan.price_inr - creditApplied);

    // ₹0 credit-covered memberships confirm immediately without a payment modal.
    if (finalAmount === 0) {
      await createPurchaseAndPay(true);
      return;
    }

    if (paymentMode === 'razorpay') {
      await createPurchaseAndPay(true);
      return;
    }

    setStep('payment');
  }

  async function checkActiveOrder() {
    if (!activeOrder) return;
    setCheckingStatus(true);
    setNotice(null);
    try {
      const res = await fetch(`${WORKER_URL}/api/payments/order/${encodeURIComponent(activeOrder.paymentOrderId)}?check=1`);
      const data = await res.json();
      if (data?.order?.status === 'confirmed') {
        setReceipt(data.order.receipt || null);
        setInstantActivated(true);
        setActiveOrder(null);
        setStep('success');
      } else if (data?.order?.status === 'expired' || data?.order?.status === 'cancelled') {
        setActiveOrder(null);
        setError('Your checkout session expired. Submit again to retry.');
        setStep('form');
      } else {
        setNotice('No completed payment found yet. Tap Pay with Razorpay to retry.');
      }
    } catch {
      setNotice('Could not check status right now. Please try again.');
    }
    setCheckingStatus(false);
  }

  async function cancelActiveHold() {
    if (activeOrder) {
      try {
        await fetch(`${WORKER_URL}/api/payments/cancel-hold`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ payment_order_id: activeOrder.paymentOrderId }),
        });
      } catch {
        // best effort
      }
    }
    setActiveOrder(null);
    setNotice(null);
    setStep('form');
  }

  if (loadFailed) {
    return (
      <div className="card-brutal p-8 max-w-xl mx-auto text-center" style={{ background: '#FFF8E7' }}>
        <p className="font-heading font-bold text-lg mb-2">Couldn&rsquo;t load the plans</p>
        <p className="text-sm text-[#1A1A1A]/70 mb-4">Refresh the page, or message us and we&rsquo;ll help you join.</p>
        <a href={ADMIN_WHATSAPP} target="_blank" rel="noopener noreferrer" className="btn btn-black no-underline">
          Message us on WhatsApp
        </a>
      </div>
    );
  }

  const count = plans ? Math.max(1, Math.min(4, plans.length)) : 4;
  const anyBadge = !!plans?.some((p) => p.badge);

  return (
    <>
      {promo && (
        <div
          className="card-brutal max-w-4xl mx-auto mb-8 p-5 md:p-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4"
          style={{ background: '#1A1A1A', color: '#FFFFFF', boxShadow: '6px 6px 0 #F47B20' }}
          role="region"
          aria-label={promo.name}
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-block font-heading font-bold text-xs uppercase tracking-[0.14em] px-3 py-1 rounded-full"
                style={{ background: '#FFD166', color: '#1A1A1A' }}
              >
                {promo.name}
              </span>
              <span className="text-xs font-heading font-semibold uppercase tracking-wider text-white/70">
                Ends {promo.ends_label}
              </span>
            </div>
            <p className="font-heading font-bold text-lg md:text-xl text-white m-0 leading-snug">
              {promo.banner_text}
            </p>
            {promo.membership_starts_label && (
              <p className="text-xs md:text-sm text-white/75 m-0">
                Your validity clock starts on <strong className="text-[#FFD166]">{promo.membership_starts_label}</strong>, and you can already book upcoming events right after joining.
              </p>
            )}
          </div>
          <div
            className="shrink-0 self-start md:self-center text-xs font-heading font-bold uppercase tracking-wider px-3.5 py-2 rounded-xl"
            style={{ background: '#F47B20', color: '#FFFFFF', border: '2px solid #FFF8E7' }}
          >
            No code needed
          </div>
        </div>
      )}

      {/* Plan cards */}
      <div className={`grid grid-cols-1 md:grid-cols-2 ${LG_COLUMNS[count]} gap-6 mx-auto`} aria-busy={plans === null}>
        {plans === null &&
          [0, 1, 2, 3].map((i) => (
            <div key={i} className="card-brutal p-8 animate-pulse" style={{ background: '#FAFAF5', minHeight: 360 }} aria-hidden="true">
              <div className="h-6 w-28 rounded bg-[#1A1A1A]/10 mb-6" />
              <div className="h-10 w-36 rounded bg-[#1A1A1A]/10 mb-6" />
              <div className="space-y-3">
                <div className="h-4 rounded bg-[#1A1A1A]/10" />
                <div className="h-4 w-5/6 rounded bg-[#1A1A1A]/10" />
                <div className="h-4 w-4/6 rounded bg-[#1A1A1A]/10" />
              </div>
            </div>
          ))}
        {plans !== null && plans.length === 0 && (
          <p className="col-span-full text-center text-[#1A1A1A]/70">
            No plans are on sale right now. <a href={ADMIN_WHATSAPP} target="_blank" rel="noopener noreferrer">Message us</a> to join.
          </p>
        )}
        {plans?.map((plan) => (
          <div
            key={plan.id}
            className={`card-brutal flex flex-col relative overflow-hidden${!plan.badge && anyBadge ? ' md:mt-11' : ''}`}
            style={{ background: plan.color }}
          >
            {plan.badge && (
              <div className={BADGE_BAND} style={{ borderBottom: 'var(--border-thick)' }}>
                {plan.badge}
              </div>
            )}
            <div className="p-7 flex flex-col flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <span className="pill pill-black">{plan.name}</span>
                {plan.discount_label && (
                  <span
                    className="inline-block font-heading font-bold text-xs uppercase tracking-wider px-2.5 py-1 rounded-full"
                    style={{ background: '#1A1A1A', color: '#FFD166' }}
                  >
                    {plan.discount_label}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 mb-4">
                {plan.original_price_label && (
                  <span className="font-heading font-semibold text-lg line-through text-[#1A1A1A]/50">
                    {plan.original_price_label}
                  </span>
                )}
                <span className="font-heading font-bold text-4xl">{plan.price_label}</span>
                <span className="text-sm text-[#1A1A1A]/70">/ {plan.period_label}</span>
              </div>
              <p className="font-heading font-bold text-xs uppercase tracking-wide mb-3 text-[#1A1A1A]/60">
                Benefits
              </p>
              <ul className="flex-1 space-y-2 mb-6 list-none p-0">
                {plan.benefits.map((benefit, i) => (
                  <li key={i} className="flex gap-2 text-sm">
                    <span aria-hidden="true">✓</span>
                    <span>{benefit}</span>
                  </li>
                ))}
              </ul>
              <button
                onClick={() => selectTier(plan)}
                className="btn btn-black w-full"
                aria-label={`Select ${plan.name}`}
              >
                Select Plan
              </button>
            </div>
          </div>
        ))}
      </div>

      {footnote && (
        <p className="text-center text-[#1A1A1A]/50 text-sm mt-8 max-w-2xl mx-auto">{footnote}</p>
      )}

      {/* Form modal */}
      {step === 'form' && selectedTier && (
        <FormModal
          tier={selectedTier}
          name={name}
          phone={phone}
          email={email}
          creditBalance={creditBalance}
          error={error}
          submitting={submitting}
          paymentMode={paymentMode}
          notice={notice}
          checking={checking}
          onName={setName}
          onPhone={setPhone}
          onEmail={setEmail}
          onSubmit={handleFormSubmit}
          onClose={closeModal}
        />
      )}

      {/* Legacy manual UPI payment modal (fallback mode only) */}
      {step === 'payment' && selectedTier && (
        <PaymentSheet
          amount={Math.max(0, selectedTier.price_inr - Math.min(creditBalance, selectedTier.price_inr))}
          payerName={name}
          onConfirm={() => createPurchaseAndPay(false)}
          onClose={() => setStep('form')}
          submitting={submitting}
        />
      )}

      {/* Razorpay checkout pending / verifying modal */}
      {(step === 'checkout_pending' || step === 'verifying') && selectedTier && activeOrder && (
        <div
          className="fixed inset-0 z-[3000] flex items-center justify-center p-6 animate-fade-in"
          style={{ background: 'rgba(0,0,0,0.5)' }}
        >
          <div
            className="animate-modal card-brutal p-8 text-center w-full max-w-md"
            style={{ background: '#FFF8E7' }}
          >
            {step === 'verifying' ? (
              <>
                <div className="text-5xl mb-4">⏳</div>
                <h2 className="font-heading text-2xl font-bold mb-2">Verifying payment…</h2>
                <p className="text-sm text-[#1A1A1A]/70">
                  Activating your {selectedTier.name} membership right now.
                </p>
              </>
            ) : (
              <>
                <span className="pill pill-yellow inline-block mb-3">
                  {countdown ? `Held for ${countdown}` : selectedTier.name}
                </span>
                <h2 className="font-heading text-2xl font-bold mb-1">
                  Guild Path — {selectedTier.name}
                </h2>
                <p className="font-heading font-bold text-4xl my-3" style={{ color: '#F47B20' }}>
                  ₹{activeOrder.amount}
                </p>
                {notice && (
                  <div className="card-brutal p-3 mb-4 text-sm text-left" style={{ background: '#FFFFFF', boxShadow: '3px 3px 0 #1A1A1A' }}>
                    {notice}
                  </div>
                )}
                <div className="flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={() => launchCheckout(activeOrder)}
                    className="btn btn-primary w-full"
                  >
                    Pay ₹{activeOrder.amount} with Razorpay
                  </button>
                  <button
                    type="button"
                    disabled={checkingStatus}
                    onClick={checkActiveOrder}
                    className="btn btn-black w-full disabled:opacity-50"
                  >
                    {checkingStatus ? 'Checking…' : 'Already paid? Check status'}
                  </button>
                  <button
                    type="button"
                    onClick={cancelActiveHold}
                    className="text-sm underline text-[#1A1A1A]/70 bg-transparent border-0 cursor-pointer py-1"
                  >
                    Cancel &amp; go back
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Success modal */}
      {step === 'success' && (
        <SuccessModal
          tierName={selectedTier?.name || 'Guild Path'}
          startsLabel={selectedTier?.starts_label ?? null}
          expiresLabel={selectedTier?.expires_label_preview ?? null}
          instantActivated={instantActivated}
          receipt={receipt}
          onClose={closeModal}
        />
      )}
    </>
  );
}

function FormModal({
  tier, name, phone, email, creditBalance, error, notice, checking, submitting, paymentMode,
  onName, onPhone, onEmail, onSubmit, onClose,
}: {
  tier: Plan;
  name: string;
  phone: string;
  email: string;
  creditBalance: number;
  error: string | null;
  notice: string | null;
  checking: boolean;
  submitting: boolean;
  paymentMode: 'razorpay' | 'manual_upi';
  onName: (v: string) => void;
  onPhone: (v: string) => void;
  onEmail: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}) {
  const creditApplied = Math.min(creditBalance, tier.price_inr);
  const finalAmount = Math.max(0, tier.price_inr - creditApplied);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-center justify-center p-6 animate-fade-in"
      style={{ background: 'rgba(0,0,0,0.5)' }}
      onClick={onClose}
    >
      <div
        className="animate-modal relative rounded-2xl overflow-y-auto w-full max-w-md"
        style={{
          background: '#FFFFFF',
          border: '4px solid #1A1A1A',
          boxShadow: '12px 12px 0 #1A1A1A',
          maxHeight: '90vh',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-lg cursor-pointer font-bold z-10"
          style={{ background: '#FFF8E7', border: '2px solid #1A1A1A' }}
        >
          ✕
        </button>

        <div className="p-8">
          <div className="mb-6">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="pill pill-black">{tier.name}</span>
              {tier.discount_label && (
                <span
                  className="inline-block font-heading font-bold text-xs uppercase tracking-wider px-2.5 py-0.5 rounded-full"
                  style={{ background: '#FFD166', color: '#1A1A1A', border: '2px solid #1A1A1A' }}
                >
                  {tier.discount_label}
                </span>
              )}
            </div>
            <h2 className="font-heading font-bold text-2xl" style={{ letterSpacing: '-0.5px' }}>
              Join the Guild
            </h2>
            <p className="text-sm text-[#1A1A1A]/70 mt-1 flex flex-wrap items-baseline gap-1.5">
              {tier.original_price_label && (
                <span className="line-through text-[#1A1A1A]/45">{tier.original_price_label}</span>
              )}
              <span className="font-semibold text-[#1A1A1A]">{tier.price_label}</span>
              <span>/ {tier.period_label}</span>
            </p>
            {tier.starts_label && (
              <div
                className="mt-3 rounded-xl px-3.5 py-2.5 text-xs leading-snug"
                style={{ background: '#FFF8E7', border: '2px solid #1A1A1A' }}
              >
                <strong>Validity starts {tier.starts_label}</strong>
                {tier.expires_label_preview ? ` (valid until ${tier.expires_label_preview})` : ''}.
                {' '}You can already use your membership to book upcoming events.
              </div>
            )}
          </div>

          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <div>
              <label className="label-brutal">Phone *</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => onPhone(e.target.value)}
                placeholder="10-digit mobile number"
                required
                className="input-brutal w-full"
              />
            </div>
            <div>
              <label className="label-brutal">Name *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => onName(e.target.value)}
                placeholder="Your full name"
                required
                className="input-brutal w-full"
              />
            </div>
            <div>
              <label className="label-brutal">Email *</label>
              <input
                type="email"
                value={email}
                onChange={(e) => onEmail(e.target.value)}
                placeholder="your@email.com"
                required
                className="input-brutal w-full"
              />
            </div>

            {creditApplied > 0 && (
              <div className="text-sm flex justify-between">
                <span>Credits applied (you have ₹{creditBalance})</span>
                <span className="font-bold text-[#4A9B8E]">−₹{creditApplied}</span>
              </div>
            )}

            {notice && (
              <div className="card-brutal p-4" role="status" style={{ background: '#FFD166' }}>
                <p className="font-heading font-semibold">{notice}</p>
              </div>
            )}

            {error && (
              <div className="card-brutal p-4" role="alert" style={{ background: '#FF6B6B' }}>
                <p className="font-heading font-semibold">{error}</p>
                {error.includes('WhatsApp') && (
                  <a href={ADMIN_WHATSAPP} target="_blank" rel="noopener noreferrer" className="underline font-semibold text-sm">
                    Message us on WhatsApp
                  </a>
                )}
              </div>
            )}

            <button type="submit" disabled={checking || submitting} className="btn btn-primary w-full disabled:opacity-50">
              {checking
                ? 'Checking the plan…'
                : submitting
                  ? 'Please wait...'
                  : finalAmount === 0
                    ? 'Confirm membership'
                    : `Pay ₹${finalAmount}`}
            </button>
            {finalAmount > 0 && (
              <p className="text-center text-xs text-[#1A1A1A]/60 leading-relaxed m-0">
                {paymentMode === 'razorpay'
                  ? (tier.starts_label
                      ? `Secured by Razorpay · UPI, Cards & Netbanking. Confirmed on payment; validity starts ${tier.starts_label}.`
                      : 'Secured by Razorpay · UPI, Cards & Netbanking. Instant activation on payment.')
                  : 'Pay via UPI in the next step.'}{' '}
                See <a href="/terms" className="underline text-[#1A1A1A]/80">Terms</a> &amp;{' '}
                <a href="/refund-policy" className="underline text-[#1A1A1A]/80">Refund Policy</a>.
              </p>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}

function SuccessModal({
  tierName,
  startsLabel,
  expiresLabel,
  instantActivated,
  receipt,
  onClose,
}: {
  tierName: string;
  startsLabel: string | null;
  expiresLabel: string | null;
  instantActivated: boolean;
  receipt: VerifiedReceipt | null;
  onClose: () => void;
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-center justify-center p-6 animate-fade-in"
      style={{ background: 'rgba(0,0,0,0.5)' }}
      onClick={onClose}
    >
      <div
        className="animate-modal card-brutal p-8 text-center w-full max-w-md"
        style={{ background: '#A8E6CF' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-5xl mb-4">🎉</div>
        <h2 className="font-heading text-2xl font-bold mb-2">
          {instantActivated ? `Welcome to ${tierName}!` : 'Thanks!'}
        </h2>
        <p className="text-[#1A1A1A]/80 mb-5 text-sm leading-relaxed">
          {instantActivated
            ? startsLabel
              ? `Your Guild Path membership is confirmed! Validity runs from ${startsLabel}${expiresLabel ? ` to ${expiresLabel}` : ''}, and your benefits already apply when booking upcoming events.`
              : 'Your Guild Path membership is now active! Your benefits apply automatically next time you register for an event.'
            : startsLabel
              ? `We'll confirm your membership shortly. Validity runs from ${startsLabel}${expiresLabel ? ` to ${expiresLabel}` : ''}.`
              : "We'll confirm your membership shortly. You'll receive the benefits once your payment is verified."}
        </p>
        {receipt && (
          <div
            className="card-brutal p-3 mb-5 text-left text-xs"
            style={{ background: '#FFFFFF', boxShadow: '3px 3px 0 #1A1A1A' }}
          >
            <div className="font-heading font-bold text-[#166534]">
              Paid {receipt.amount_paid_display} via {receipt.method}
            </div>
            <div className="font-mono text-[#1A1A1A]/60 mt-0.5">Ref: {receipt.payment_id}</div>
          </div>
        )}
        <button onClick={onClose} className="btn btn-black w-full">
          Done
        </button>
      </div>
    </div>
  );
}
