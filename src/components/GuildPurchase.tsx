import { useEffect, useState } from 'react';
import PaymentSheet from './PaymentSheet';
import { getSource } from '../lib/source';
import { TIERS, type Tier } from '../lib/guild-tiers';
import {
  formatCountdown,
  openRazorpayCheckout,
  type RazorpayCheckoutPayload,
  type RazorpayPaymentSuccess,
} from '../lib/razorpay-checkout';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL;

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

export default function GuildPurchase() {
  const [step, setStep] = useState<Step>('idle');
  const [paymentMode, setPaymentMode] = useState<'razorpay' | 'manual_upi'>('manual_upi');
  const [selectedTier, setSelectedTier] = useState<Tier | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [creditBalance, setCreditBalance] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  function selectTier(tier: Tier) {
    setSelectedTier(tier);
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
          tier: selectedTier.key,
          source: getSource(),
          channel: 'web',
        }),
      });

      const data = await res.json();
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
          expiresAt: data.expires_at,
          amount: data.amount ?? selectedTier.price,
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
    const creditApplied = Math.min(creditBalance, selectedTier.price);
    const finalAmount = Math.max(0, selectedTier.price - creditApplied);

    // Fix: ₹0 credit-covered memberships confirm immediately without a payment modal.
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

  return (
    <>
      {/* Tier Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
        {TIERS.map((tier) => (
          <div
            key={tier.key}
            className="card-brutal p-8 flex flex-col relative"
            style={{ background: tier.color }}
          >
            {tier.badge && (
              <span className="pill pill-black absolute top-4 right-4">
                {tier.badge}
              </span>
            )}
            <span className="pill pill-black mb-4 self-start">{tier.name}</span>
            <div className="flex items-baseline gap-1 mb-4">
              <span className="font-heading font-bold text-4xl">{tier.priceLabel}</span>
              <span className="text-sm text-[#1A1A1A]/70">/ {tier.period}</span>
            </div>
            <p className="font-heading font-bold text-xs uppercase tracking-wide mb-3 text-[#1A1A1A]/60">
              Benefits
            </p>
            <ul className="flex-1 space-y-2 mb-6 list-none p-0">
              {tier.benefits.map((benefit, i) => (
                <li key={i} className="flex gap-2 text-sm">
                  <span>✓</span>
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
            {tier.note && (
              <div
                className="card-brutal px-3 py-2 text-xs mb-4"
                style={{ background: 'rgba(255,255,255,0.6)', boxShadow: '3px 3px 0 #1A1A1A' }}
              >
                {tier.note}
              </div>
            )}
            <button
              onClick={() => selectTier(tier)}
              className="btn btn-black w-full"
            >
              Select Plan
            </button>
          </div>
        ))}
      </div>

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
          amount={Math.max(0, selectedTier.price - Math.min(creditBalance, selectedTier.price))}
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
          instantActivated={instantActivated}
          receipt={receipt}
          onClose={closeModal}
        />
      )}
    </>
  );
}

function FormModal({
  tier, name, phone, email, creditBalance, error, submitting, paymentMode,
  onName, onPhone, onEmail, onSubmit, onClose,
}: {
  tier: Tier;
  name: string;
  phone: string;
  email: string;
  creditBalance: number;
  error: string | null;
  submitting: boolean;
  paymentMode: 'razorpay' | 'manual_upi';
  onName: (v: string) => void;
  onPhone: (v: string) => void;
  onEmail: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}) {
  const creditApplied = Math.min(creditBalance, tier.price);
  const finalAmount = Math.max(0, tier.price - creditApplied);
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
            <span className="pill pill-black inline-block mb-2">{tier.name}</span>
            <h2 className="font-heading font-bold text-2xl" style={{ letterSpacing: '-0.5px' }}>
              Join the Guild
            </h2>
            <p className="text-sm text-[#1A1A1A]/60 mt-1">
              {tier.priceLabel} / {tier.period}
            </p>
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

            {error && (
              <div className="card-brutal p-4" style={{ background: '#FF6B6B' }}>
                <p className="font-heading font-semibold">{error}</p>
              </div>
            )}

            <button type="submit" disabled={submitting} className="btn btn-primary w-full disabled:opacity-50">
              {submitting
                ? 'Please wait...'
                : finalAmount === 0
                  ? 'Confirm membership'
                  : `Pay ₹${finalAmount}`}
            </button>
            {finalAmount > 0 && (
              <p className="text-center text-xs text-[#1A1A1A]/60 leading-relaxed m-0">
                {paymentMode === 'razorpay'
                  ? 'Secured by Razorpay · UPI, Cards & Netbanking. Instant activation on payment.'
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
  instantActivated,
  receipt,
  onClose,
}: {
  tierName: string;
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
            ? 'Your Guild Path membership is now active! Your benefits apply automatically next time you register for an event.'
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
