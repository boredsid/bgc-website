import { useCallback, useEffect, useState } from 'react';
import UpiPaymentBlock from './UpiPaymentBlock';
import {
  formatCountdown,
  openRazorpayCheckout,
  type RazorpayCheckoutPayload,
} from '../lib/razorpay-checkout';
import { BGC_GROUP, type BookingGroup } from '../lib/whatsapp-group';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL;
const RECIPIENT_NAME = 'Board Game Company';

interface OrderSummary {
  id: string;
  entity_type: 'registration' | 'guild' | 'manual';
  title: string;
  subtitle: string;
  first_name: string;
  seats: number | null;
  amount_inr: number;
  amount_paise: number;
  currency: string;
  status: 'pending' | 'confirmed' | 'under_review' | 'expired' | 'cancelled';
  expires_at: string | null;
  receipt: {
    payment_id: string;
    amount_paid_display: string;
    method: string;
  } | null;
  whatsapp_group?: BookingGroup | null;
  payment_link_url: string | null;
  razorpay: RazorpayCheckoutPayload | null;
}

type PageMode =
  | { kind: 'loading' }
  | { kind: 'order'; orderId: string; statusHint: string | null; reasonHint: string | null }
  | { kind: 'legacy_upi'; amount: number; label: string }
  | { kind: 'status_only'; status: string; reason: string | null }
  | { kind: 'invalid' };

function parseUrl(): PageMode {
  if (typeof window === 'undefined') return { kind: 'loading' };
  const params = new URLSearchParams(window.location.search);
  const orderId = params.get('order');
  const status = params.get('status');
  const reason = params.get('reason');
  if (orderId) {
    return { kind: 'order', orderId, statusHint: status, reasonHint: reason };
  }
  if (status) {
    return { kind: 'status_only', status, reason };
  }
  const amountRaw = params.get('amount');
  const label = params.get('for');
  if (amountRaw && label) {
    const amount = Number.parseInt(amountRaw, 10);
    if (Number.isFinite(amount) && amount > 0) {
      return { kind: 'legacy_upi', amount, label };
    }
  }
  return { kind: 'invalid' };
}

export default function PaymentPage() {
  const [mode, setMode] = useState<PageMode>({ kind: 'loading' });
  const [order, setOrder] = useState<OrderSummary | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [checking, setChecking] = useState(false);
  const [countdown, setCountdown] = useState<string | null>(null);

  useEffect(() => {
    setMode(parseUrl());
  }, []);

  const loadOrder = useCallback(async (orderId: string, check = false) => {
    if (check) setChecking(true);
    setOrderError(null);
    try {
      const qs = check ? '?check=1' : '';
      const res = await fetch(`${WORKER_URL}/api/payments/order/${encodeURIComponent(orderId)}${qs}`);
      const data = await res.json();
      if (!res.ok || !data.order) {
        setOrderError(data.error || 'Payment link not found');
        setOrder(null);
      } else {
        setOrder(data.order);
      }
    } catch {
      setOrderError('Could not load payment details. Please refresh and try again.');
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    if (mode.kind === 'order') {
      if (mode.reasonHint) setNotice(mode.reasonHint);
      loadOrder(mode.orderId, mode.statusHint === 'confirmed');
    }
  }, [mode, loadOrder]);

  useEffect(() => {
    if (!order || order.status !== 'pending' || !order.expires_at) {
      setCountdown(null);
      return;
    }
    const expiresAt = order.expires_at;
    const tick = () => setCountdown(formatCountdown(expiresAt));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [order]);

  async function handlePayWithRazorpay() {
    if (!order) return;
    if (order.payment_link_url && !order.razorpay) {
      window.location.href = order.payment_link_url;
      return;
    }
    if (!order.razorpay) return;
    setNotice(null);
    try {
      const outcome = await openRazorpayCheckout(order.razorpay, WORKER_URL);
      if (outcome.status === 'paid') {
        setVerifying(true);
        const res = await fetch(`${WORKER_URL}/api/payments/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(outcome.response),
        });
        setVerifying(false);
        if (res.ok) {
          await loadOrder(order.id, false);
        } else {
          const err = await res.json().catch(() => ({}));
          setNotice(err.message || err.error || 'Verifying payment — tap "Check status" below.');
          await loadOrder(order.id, true);
        }
      } else if (outcome.status === 'failed') {
        setNotice(outcome.error.description || 'Payment failed — please try again.');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not open Razorpay Checkout.');
    }
  }

  if (mode.kind === 'loading') {
    return <div className="text-center py-12 text-[#1A1A1A]/60 font-heading">Loading...</div>;
  }

  if (mode.kind === 'status_only') {
    const failed = mode.status === 'failed' || mode.status === 'error';
    return (
      <div className="card-brutal p-8 text-center" style={{ background: failed ? '#FFE5E5' : '#A8E6CF' }}>
        <div className="text-5xl mb-4">{failed ? '⚠️' : '✅'}</div>
        <h1 className="font-heading text-2xl font-bold mb-2">
          {failed ? 'Payment could not be completed' : 'Payment confirmed!'}
        </h1>
        <p className="text-sm text-[#1A1A1A]/75 mb-6">
          {mode.reason || (failed ? 'Please return to the event or Guild Path page to try again.' : 'Check your email for your confirmation.')}
        </p>
        <a href="/calendar" className="btn btn-black no-underline">Browse Events</a>
      </div>
    );
  }

  if (mode.kind === 'invalid') {
    return (
      <div className="card-brutal p-8 text-center" style={{ background: '#FFE5E5' }}>
        <div className="text-5xl mb-4">⚠️</div>
        <h1 className="font-heading text-2xl font-bold mb-2">Invalid payment link</h1>
        <p className="text-[#1A1A1A]/70 mb-6">
          The link you followed is missing payment details. Please check the URL or contact us on WhatsApp.
        </p>
        <a href="/" className="btn btn-black no-underline">Back home</a>
      </div>
    );
  }

  if (mode.kind === 'order') {
    if (orderError) {
      return (
        <div className="card-brutal p-8 text-center" style={{ background: '#FFE5E5' }}>
          <div className="text-5xl mb-4">⚠️</div>
          <h1 className="font-heading text-2xl font-bold mb-2">Link unavailable</h1>
          <p className="text-sm text-[#1A1A1A]/75 mb-6">{orderError}</p>
          <a href="/calendar" className="btn btn-black no-underline">View upcoming events</a>
        </div>
      );
    }

    if (!order || verifying) {
      return (
        <div className="text-center py-12 text-[#1A1A1A]/70 font-heading">
          {verifying ? 'Verifying your payment…' : 'Loading payment details…'}
        </div>
      );
    }

    if (order.status === 'confirmed') {
      return (
        <div className="card-brutal p-8 text-center" style={{ background: '#A8E6CF' }}>
          <div className="text-5xl mb-3">✅</div>
          <h1 className="font-heading text-3xl font-bold mb-2">Payment Confirmed!</h1>
          <p className="text-[#1A1A1A]/85 mb-1 font-heading font-semibold">{order.title}</p>
          {order.subtitle && <p className="text-sm text-[#1A1A1A]/70 mb-4">{order.subtitle}</p>}
          {order.receipt && (
            <div className="card-brutal p-4 max-w-sm mx-auto text-left text-sm mb-5" style={{ background: '#FFFFFF', boxShadow: '4px 4px 0 #1A1A1A' }}>
              <div className="font-heading font-bold text-[#166534]">
                Paid {order.receipt.amount_paid_display} via {order.receipt.method}
              </div>
              <div className="font-mono text-xs text-[#1A1A1A]/60 mt-1">
                Ref: {order.receipt.payment_id}
              </div>
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <a
              href={(order.whatsapp_group ?? BGC_GROUP).url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-black no-underline text-sm"
              style={{ background: '#25D366', color: '#1A1A1A', whiteSpace: 'normal' }}
            >
              {order.whatsapp_group?.for_event ? "Join the Event's WhatsApp Group" : 'Join BGC WhatsApp Group'}
            </a>
            <a href="/calendar" className="btn btn-black no-underline text-sm">Browse Events</a>
          </div>
        </div>
      );
    }

    if (order.status === 'under_review') {
      return (
        <div className="card-brutal p-8 text-center" style={{ background: '#FFD166' }}>
          <div className="text-5xl mb-3">🙌</div>
          <h1 className="font-heading text-2xl font-bold mb-2">Payment Received — Under Review</h1>
          <p className="text-sm text-[#1A1A1A]/85 mb-5">
            Your payment for <strong>{order.title}</strong> came through after the hold window closed. Our team has been notified and will confirm your spot or refund you shortly.
          </p>
          <a href="https://wa.me/919606598024" target="_blank" rel="noopener noreferrer" className="btn btn-black no-underline text-sm">
            Message us on WhatsApp →
          </a>
        </div>
      );
    }

    if (order.status === 'expired' || order.status === 'cancelled') {
      return (
        <div className="card-brutal p-8 text-center" style={{ background: '#FFF8E7' }}>
          <div className="text-5xl mb-3">⏰</div>
          <h1 className="font-heading text-2xl font-bold mb-2">Payment link expired</h1>
          <p className="text-sm text-[#1A1A1A]/75 mb-6">
            The reservation hold for <strong>{order.title}</strong> has ended. Please start a fresh booking — any credits or perks used were automatically restored.
          </p>
          <a href={order.entity_type === 'guild' ? '/guild-path' : '/calendar'} className="btn btn-primary no-underline">
            {order.entity_type === 'guild' ? 'View Guild Path Plans' : 'Browse Upcoming Events'}
          </a>
        </div>
      );
    }

    return (
      <div className="max-w-md mx-auto text-center">
        <span className="pill pill-yellow mb-3 inline-block">
          {countdown ? `Spot held for ${countdown}` : 'Awaiting Payment'}
        </span>
        <h1 className="font-heading font-bold text-2xl mt-1">{order.title}</h1>
        {order.subtitle && <p className="text-sm text-[#1A1A1A]/70 mt-1">{order.subtitle}</p>}
        <p className="font-heading font-bold text-5xl my-4" style={{ color: '#F47B20', letterSpacing: '-1px' }}>
          ₹{order.amount_inr}
        </p>
        <p className="text-xs text-[#1A1A1A]/60 mb-5">{RECIPIENT_NAME}</p>
        {notice && (
          <div className="card-brutal p-3 mb-5 text-sm text-left" style={{ background: '#FFE5E5', boxShadow: '3px 3px 0 #1A1A1A' }}>
            {notice}
          </div>
        )}
        <div className="flex flex-col gap-3">
          <button type="button" onClick={handlePayWithRazorpay} className="btn btn-primary w-full">
            Pay ₹{order.amount_inr} with Razorpay
          </button>
          <button
            type="button"
            disabled={checking}
            onClick={() => loadOrder(order.id, true)}
            className="btn btn-black w-full disabled:opacity-50"
          >
            {checking ? 'Checking…' : 'Already paid? Check status'}
          </button>
        </div>
        <p className="text-xs text-[#1A1A1A]/60 mt-4">
          UPI, Cards &amp; Netbanking · See <a href="/terms" className="underline">Terms</a> &amp; <a href="/refund-policy" className="underline">Refund Policy</a>.
        </p>
      </div>
    );
  }

  // Legacy /pay?amount=...&for=... fallback (manual UPI mode)
  return (
    <div className="max-w-md mx-auto">
      <div className="text-center mb-6">
        <span className="pill pill-black mb-3 inline-block">Complete Payment</span>
        <h1 className="font-heading font-bold text-2xl mt-2" style={{ letterSpacing: '-0.5px' }}>
          Pay for {mode.label}
        </h1>
        <p className="font-heading font-bold text-5xl mt-3" style={{ color: '#F47B20', letterSpacing: '-1px' }}>
          ₹{mode.amount}
        </p>
        <p className="text-sm text-[#1A1A1A]/70 mt-1">{RECIPIENT_NAME}</p>
      </div>

      <div
        className="rounded-2xl p-8"
        style={{
          background: '#FFF8E7',
          border: '4px solid #1A1A1A',
          boxShadow: '8px 8px 0 #1A1A1A',
        }}
      >
        <UpiPaymentBlock amount={mode.amount} note={mode.label} />
      </div>

      <div className="text-center mt-8">
        <a href="/" className="text-sm text-[#1A1A1A]/60 no-underline hover:underline">
          ← Done, back home
        </a>
      </div>
    </div>
  );
}
