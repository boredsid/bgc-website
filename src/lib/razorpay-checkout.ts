export interface RazorpayCheckoutPayload {
  key_id: string;
  order_id: string;
  amount_paise: number;
  currency: string;
  name: string;
  description: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
}

export interface RazorpayPaymentSuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayPaymentFailure {
  code?: string;
  description?: string;
  source?: string;
  step?: string;
  reason?: string;
}

export type RazorpayCheckoutOutcome =
  | { status: 'paid'; response: RazorpayPaymentSuccess }
  | { status: 'dismissed' }
  | { status: 'failed'; error: RazorpayPaymentFailure }
  | { status: 'redirecting' };

interface RazorpayInstance {
  open(): void;
  on(event: 'payment.failed', cb: (resp: { error?: RazorpayPaymentFailure }) => void): void;
}

type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let scriptPromise: Promise<RazorpayConstructor> | null = null;

/**
 * Lazily loads Razorpay's official checkout.js script on demand so pages that
 * never initiate payment pay zero third-party JS overhead.
 */
export function loadRazorpayScript(): Promise<RazorpayConstructor> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout is only available in the browser.'));
  }
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<RazorpayConstructor>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing && window.Razorpay) {
      resolve(window.Razorpay);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;

    const timeout = window.setTimeout(() => {
      scriptPromise = null;
      reject(new Error('Payment gateway took too long to load. Please check your connection and try again.'));
    }, 10_000);

    script.onload = () => {
      window.clearTimeout(timeout);
      if (window.Razorpay) {
        resolve(window.Razorpay);
      } else {
        scriptPromise = null;
        reject(new Error('Payment gateway failed to initialize. Please disable any script blocker and retry.'));
      }
    };

    script.onerror = () => {
      window.clearTimeout(timeout);
      scriptPromise = null;
      reject(new Error('Could not load Razorpay Checkout. Please check your internet connection or ad blocker.'));
    };

    document.head.appendChild(script);
  });

  return scriptPromise;
}

/**
 * Detects restricted social-media in-app WebViews (Instagram, Facebook, etc.)
 * where popup callbacks can be dropped during UPI/3DS app handoffs. In those
 * containers we enable Razorpay's server-side `callback_url` redirect flow.
 */
export function isConstrainedInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Instagram|FBAN|FBAV|FB_IAB|Line\//i.test(ua);
}

/**
 * Opens Razorpay Standard Checkout branded for Board Game Company.
 * Resolves when the customer completes payment, dismisses the modal, or fails.
 */
export async function openRazorpayCheckout(
  payload: RazorpayCheckoutPayload,
  workerUrl: string,
): Promise<RazorpayCheckoutOutcome> {
  const Razorpay = await loadRazorpayScript();
  const useRedirect = isConstrainedInAppBrowser();
  const cleanWorker = workerUrl.replace(/\/$/, '');

  return new Promise<RazorpayCheckoutOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: RazorpayCheckoutOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    const options: Record<string, unknown> = {
      key: payload.key_id,
      amount: payload.amount_paise,
      currency: payload.currency || 'INR',
      name: payload.name || 'Board Game Company',
      description: payload.description,
      image: 'https://boardgamecompany.in/bgc-logo.png',
      order_id: payload.order_id,
      prefill: {
        ...(payload.prefill?.name ? { name: payload.prefill.name } : {}),
        ...(payload.prefill?.email ? { email: payload.prefill.email } : {}),
        ...(payload.prefill?.contact ? { contact: payload.prefill.contact } : {}),
      },
      theme: {
        color: '#F47B20',
      },
      retry: {
        enabled: true,
        max_count: 3,
      },
      // Close checkout just under the 15-minute server hold window.
      timeout: 840,
      config: {
        display: {
          sequence: ['upi', 'card', 'netbanking', 'wallet'],
          preferences: {
            show_default_blocks: true,
          },
        },
      },
      modal: {
        escape: true,
        backdropclose: false,
        confirm_close: true,
        ondismiss: () => finish({ status: 'dismissed' }),
      },
    };

    if (useRedirect && cleanWorker.startsWith('https://')) {
      options.callback_url = `${cleanWorker}/api/payments/callback`;
      options.redirect = true;
    } else {
      options.handler = (response: RazorpayPaymentSuccess) => {
        finish({ status: 'paid', response });
      };
    }

    const rzp = new Razorpay(options);
    rzp.on('payment.failed', (resp) => {
      finish({ status: 'failed', error: resp?.error ?? { description: 'Payment failed' } });
    });

    rzp.open();
    if (useRedirect && cleanWorker.startsWith('https://')) {
      // Redirect mode hands navigation over to Razorpay -> callback_url -> /pay
      // Keep the caller aware that a redirect flow is active while modal stays open.
    }
  });
}

export function formatCountdown(expiresAtIso: string, nowMs = Date.now()): string | null {
  const remainingSec = Math.max(0, Math.floor((new Date(expiresAtIso).getTime() - nowMs) / 1000));
  if (!Number.isFinite(remainingSec)) return null;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
