import type { Env } from './index';

const RAZORPAY_API_BASE = 'https://api.razorpay.com/v1';
const REQUEST_TIMEOUT_MS = 10_000;

export type FinancePaymentMethod = 'upi' | 'cash' | 'bank_transfer' | 'card' | 'other';

export interface RazorpayOrderResponse {
  id: string;
  entity: 'order';
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string | null;
  status: 'created' | 'attempted' | 'paid';
  attempts: number;
  notes: Record<string, string> | unknown[];
  created_at: number;
}

export interface RazorpayPaymentEntity {
  id: string;
  entity: 'payment';
  amount: number;
  currency: string;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  order_id: string | null;
  method: string | null;
  amount_refunded: number;
  refund_status: 'null' | 'partial' | 'full' | null;
  captured: boolean;
  description?: string | null;
  card_id?: string | null;
  card?: { last4?: string; network?: string; type?: string } | null;
  bank?: string | null;
  wallet?: string | null;
  vpa?: string | null;
  upi?: { vpa?: string; payer_account_type?: string } | null;
  email?: string | null;
  contact?: string | null;
  fee?: number | null;
  tax?: number | null;
  error_code?: string | null;
  error_description?: string | null;
  error_source?: string | null;
  error_step?: string | null;
  error_reason?: string | null;
  acquirer_data?: {
    rrn?: string | null;
    upi_transaction_id?: string | null;
    bank_transaction_id?: string | null;
    auth_code?: string | null;
  } | null;
  notes?: Record<string, string> | unknown[];
  created_at: number;
}

export interface RazorpayPaymentLinkResponse {
  id: string;
  short_url: string;
  amount: number;
  amount_paid: number;
  currency: string;
  description: string;
  reference_id?: string | null;
  status: 'created' | 'partially_paid' | 'expired' | 'cancelled' | 'paid';
  expire_by?: number;
  expired_at?: number;
  order_id?: string | null;
  payments?: Array<{ payment_id?: string; status?: string; amount?: number }>;
  notes?: Record<string, string> | unknown[];
  created_at: number;
}

export interface RazorpayRefundEntity {
  id: string;
  entity: 'refund';
  amount: number;
  currency: string;
  payment_id: string;
  status: 'pending' | 'processed' | 'failed';
  speed_requested: 'normal' | 'optimum';
  speed_processed?: string | null;
  receipt?: string | null;
  notes?: Record<string, string> | unknown[];
  created_at: number;
}

export interface RazorpaySettlementEntity {
  id: string;
  entity: 'settlement';
  amount: number; // net amount settled to bank in paise
  status: 'created' | 'processed' | 'failed';
  fees: number; // total processing fees (excluding tax) in paise
  tax: number; // total GST on fees in paise
  utr: string | null;
  created_at: number;
}

export interface RazorpayReconItem {
  entity_id: string;
  type: 'payment' | 'refund' | 'transfer' | 'adjustment';
  debit: number;
  credit: number;
  amount: number;
  currency: string;
  fee: number;
  tax: number;
  on_hold: boolean;
  settled: boolean;
  created_at: number;
  settled_at: number | null;
  settlement_id: string | null;
  order_id: string | null;
  method: string | null;
  settlement_utr: string | null;
}

export interface RazorpayDisputeEntity {
  id: string;
  entity: 'dispute';
  payment_id: string;
  amount: number;
  currency: string;
  status: string;
  reason_code?: string | null;
  phase?: string | null;
  respond_by?: number | null;
  created_at: number;
}

export class RazorpayApiError extends Error {
  status: number;
  code: string;
  source?: string;
  reason?: string;

  constructor(status: number, message: string, code = 'RAZORPAY_ERROR', source?: string, reason?: string) {
    super(message);
    this.name = 'RazorpayApiError';
    this.status = status;
    this.code = code;
    this.source = source;
    this.reason = reason;
  }
}

export function isRazorpayEnabled(env: Pick<Env, 'PAYMENT_MODE' | 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>): boolean {
  const mode = (env.PAYMENT_MODE ?? '').trim().toLowerCase();
  return mode === 'razorpay'
    && Boolean((env.RAZORPAY_KEY_ID ?? '').trim())
    && Boolean((env.RAZORPAY_KEY_SECRET ?? '').trim());
}

export function razorpayAuthHeader(keyId: string, keySecret: string): string {
  const creds = `${keyId.trim()}:${keySecret.trim()}`;
  const bytes = new TextEncoder().encode(creds);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return `Basic ${btoa(binary)}`;
}

async function razorpayRequest<T>(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<T> {
  const keyId = (env.RAZORPAY_KEY_ID ?? '').trim();
  const keySecret = (env.RAZORPAY_KEY_SECRET ?? '').trim();
  if (!keyId || !keySecret) {
    throw new RazorpayApiError(500, 'Razorpay credentials are not configured', 'NOT_CONFIGURED');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(`${RAZORPAY_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: razorpayAuthHeader(keyId, keySecret),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });

    const parsed = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (!res.ok) {
      const errObj = (parsed?.error ?? {}) as Record<string, unknown>;
      const description = typeof errObj.description === 'string'
        ? errObj.description
        : `Razorpay API error (${res.status})`;
      const code = typeof errObj.code === 'string' ? errObj.code : 'RAZORPAY_ERROR';
      const source = typeof errObj.source === 'string' ? errObj.source : undefined;
      const reason = typeof errObj.reason === 'string' ? errObj.reason : undefined;
      throw new RazorpayApiError(res.status, description, code, source, reason);
    }

    return parsed as T;
  } catch (err) {
    if (err instanceof RazorpayApiError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new RazorpayApiError(502, `Razorpay request failed: ${msg}`, 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
  }
}

export async function createRazorpayOrder(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  params: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  },
): Promise<RazorpayOrderResponse> {
  return razorpayRequest<RazorpayOrderResponse>(env, 'POST', '/orders', {
    amount: params.amountPaise,
    currency: 'INR',
    receipt: params.receipt.slice(0, 40),
    partial_payment: false,
    notes: sanitizeNotes(params.notes),
    payment: {
      capture: 'automatic',
      capture_options: {
        automatic_expiry_period: 12,
        manual_expiry_period: 7200,
        refund_speed: 'normal',
      },
    },
  });
}

export async function fetchRazorpayOrder(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  orderId: string,
): Promise<RazorpayOrderResponse> {
  return razorpayRequest<RazorpayOrderResponse>(env, 'GET', `/orders/${encodeURIComponent(orderId)}`);
}

export async function fetchRazorpayOrderPayments(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  orderId: string,
): Promise<RazorpayPaymentEntity[]> {
  const res = await razorpayRequest<{ items?: RazorpayPaymentEntity[] }>(
    env,
    'GET',
    `/orders/${encodeURIComponent(orderId)}/payments`,
  );
  return res.items || [];
}

export async function fetchRazorpayPayment(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  paymentId: string,
): Promise<RazorpayPaymentEntity> {
  return razorpayRequest<RazorpayPaymentEntity>(env, 'GET', `/payments/${encodeURIComponent(paymentId)}`);
}

export async function captureRazorpayPayment(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  paymentId: string,
  amountPaise: number,
): Promise<RazorpayPaymentEntity> {
  return razorpayRequest<RazorpayPaymentEntity>(
    env,
    'POST',
    `/payments/${encodeURIComponent(paymentId)}/capture`,
    { amount: amountPaise, currency: 'INR' },
  );
}

export async function createRazorpayPaymentLink(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  params: {
    amountPaise: number;
    description: string;
    referenceId: string;
    expireByUnix?: number | null;
    customer?: { name?: string | null; email?: string | null; contact?: string | null };
    callbackUrl?: string;
    notes: Record<string, string>;
    notifySms?: boolean;
    notifyEmail?: boolean;
  },
): Promise<RazorpayPaymentLinkResponse> {
  // Razorpay requires expire_by (when provided) to be at least 15 minutes (900s) in the future.
  let expireBy: number | undefined;
  if (typeof params.expireByUnix === 'number' && Number.isFinite(params.expireByUnix)) {
    const minExpireBy = Math.floor(Date.now() / 1000) + 960;
    expireBy = Math.max(Math.floor(params.expireByUnix), minExpireBy);
  }

  const customer: Record<string, string> = {};
  if (params.customer?.name?.trim()) customer.name = params.customer.name.trim().slice(0, 100);
  if (params.customer?.email?.trim()) customer.email = params.customer.email.trim().slice(0, 100);
  if (params.customer?.contact?.trim()) {
    const digits = params.customer.contact.replace(/\D/g, '');
    if (digits.length > 0) {
      customer.contact = digits.length === 10 ? `+91${digits}` : `+${digits}`;
    }
  }
  const hasCustomer = Object.keys(customer).length > 0;

  return razorpayRequest<RazorpayPaymentLinkResponse>(env, 'POST', '/payment_links', {
    amount: params.amountPaise,
    currency: 'INR',
    accept_partial: false,
    upi_link: false, // Standard Payment Link supports UPI + Cards + Netbanking in both Test and Live modes.
    ...(expireBy !== undefined ? { expire_by: expireBy } : {}),
    reference_id: params.referenceId.slice(0, 40),
    description: params.description.slice(0, 200),
    ...(hasCustomer ? { customer } : {}),
    notify: {
      sms: Boolean(params.notifySms && customer.contact),
      email: Boolean(params.notifyEmail && customer.email),
    },
    reminder_enable: false,
    notes: sanitizeNotes(params.notes),
    ...(params.callbackUrl
      ? { callback_url: params.callbackUrl, callback_method: 'get' }
      : {}),
  });
}

export async function fetchRazorpayPaymentLink(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  paymentLinkId: string,
): Promise<RazorpayPaymentLinkResponse> {
  return razorpayRequest<RazorpayPaymentLinkResponse>(
    env,
    'GET',
    `/payment_links/${encodeURIComponent(paymentLinkId)}`,
  );
}

export async function cancelRazorpayPaymentLink(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  paymentLinkId: string,
): Promise<RazorpayPaymentLinkResponse | null> {
  try {
    return await razorpayRequest<RazorpayPaymentLinkResponse>(
      env,
      'POST',
      `/payment_links/${encodeURIComponent(paymentLinkId)}/cancel`,
      {},
    );
  } catch (err) {
    console.warn('[razorpay] cancelPaymentLink ignored error:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function createRazorpayRefund(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  paymentId: string,
  params: {
    amountPaise?: number;
    speed?: 'normal' | 'optimum';
    receipt?: string;
    notes?: Record<string, string>;
  },
): Promise<RazorpayRefundEntity> {
  const payload: Record<string, unknown> = {
    speed: params.speed ?? 'normal',
  };
  if (params.amountPaise !== undefined) payload.amount = params.amountPaise;
  if (params.receipt) payload.receipt = params.receipt.slice(0, 40);
  if (params.notes) payload.notes = sanitizeNotes(params.notes);

  return razorpayRequest<RazorpayRefundEntity>(
    env,
    'POST',
    `/payments/${encodeURIComponent(paymentId)}/refund`,
    payload,
  );
}

export async function fetchRazorpaySettlements(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  count = 25,
): Promise<RazorpaySettlementEntity[]> {
  const res = await razorpayRequest<{ items?: RazorpaySettlementEntity[] }>(
    env,
    'GET',
    `/settlements?count=${Math.min(Math.max(count, 1), 100)}`,
  );
  return res.items || [];
}

export async function fetchRazorpaySettlementRecon(
  env: Pick<Env, 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET'>,
  year: number,
  month: number,
  day?: number,
): Promise<RazorpayReconItem[]> {
  const params = new URLSearchParams({
    year: String(year),
    month: String(month),
    count: '100',
  });
  if (day !== undefined) params.set('day', String(day));
  const res = await razorpayRequest<{ items?: RazorpayReconItem[] }>(
    env,
    'GET',
    `/settlements/recon/combined?${params.toString()}`,
  );
  return res.items || [];
}

// ============================================================================
// CRYPTOGRAPHIC SIGNATURE VERIFICATION (WEB CRYPTO, TIMING-SAFE)
// ============================================================================

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  const bytes = new Uint8Array(sigBuffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Constant-time string comparison. Hashes both inputs with SHA-256 first so
 * length differences cannot leak via timing, then uses Workers'
 * `crypto.subtle.timingSafeEqual` when available (with a constant-time XOR
 * fallback for Node Vitest).
 */
export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(hashA, hashB);
  }
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

export async function verifyCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): Promise<boolean> {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = await hmacSha256Hex(keySecret.trim(), `${orderId}|${paymentId}`);
  return timingSafeEqualString(expected, signature.trim().toLowerCase());
}

export async function verifyPaymentLinkSignature(
  paymentLinkId: string,
  referenceId: string,
  status: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): Promise<boolean> {
  if (!paymentLinkId || !status || !paymentId || !signature || !keySecret) return false;
  const payload = `${paymentLinkId}|${referenceId}|${status}|${paymentId}`;
  const expected = await hmacSha256Hex(keySecret.trim(), payload);
  return timingSafeEqualString(expected, signature.trim().toLowerCase());
}

export async function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!rawBody || !signatureHeader || !webhookSecret) return false;
  const expected = await hmacSha256Hex(webhookSecret.trim(), rawBody);
  return timingSafeEqualString(expected, signatureHeader.trim().toLowerCase());
}

// ============================================================================
// HELPERS & MAPPERS
// ============================================================================

export function sanitizeNotes(notes: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(notes).slice(0, 15);
  for (const [key, val] of entries) {
    if (val === undefined || val === null) continue;
    out[key.slice(0, 64)] = String(val).slice(0, 256);
  }
  return out;
}

export function buildReceipt(prefix: 'reg' | 'gld' | 'ref' | 'lnk', entityId: string): string {
  const compact = entityId.replace(/-/g, '').slice(0, 24);
  const suffix = Math.floor(Date.now() / 1000).toString(36).slice(-6);
  return `${prefix}_${compact}_${suffix}`.slice(0, 40);
}

export function mapRazorpayMethodToFinance(method: string | null | undefined): FinancePaymentMethod {
  switch ((method ?? '').toLowerCase()) {
    case 'upi':
      return 'upi';
    case 'card':
      return 'card';
    case 'netbanking':
      return 'bank_transfer';
    default:
      return 'other';
  }
}

export function formatRazorpayMethodLabel(method: string | null | undefined): string {
  switch ((method ?? '').toLowerCase()) {
    case 'upi':
      return 'UPI';
    case 'card':
      return 'Card';
    case 'netbanking':
      return 'Netbanking';
    case 'wallet':
      return 'Wallet';
    case 'emi':
      return 'EMI';
    case 'paylater':
      return 'Pay Later';
    default:
      return 'Razorpay';
  }
}

export function formatInrFromPaise(paise: number): string {
  const rupees = paise / 100;
  const hasFraction = Math.abs(paise % 100) !== 0;
  return `₹${rupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

export interface ExtractedPaymentFields {
  razorpayPaymentId: string;
  razorpayOrderId: string | null;
  amountPaise: number;
  financeMethod: FinancePaymentMethod;
  rawMethod: string | null;
  vpa: string | null;
  bank: string | null;
  wallet: string | null;
  cardLast4: string | null;
  cardNetwork: string | null;
  acquirerRrn: string | null;
  acquirerUpiTxnId: string | null;
  /** Note: on Razorpay payment entities, `fee` INCLUDES `tax` (GST). */
  feePaise: number | null;
  taxPaise: number | null;
  capturedAtIso: string;
}

export function extractPaymentFields(payment: RazorpayPaymentEntity): ExtractedPaymentFields {
  const vpa = payment.upi?.vpa || payment.vpa || null;
  const acquirerRrn = payment.acquirer_data?.rrn || payment.acquirer_data?.bank_transaction_id || null;
  const acquirerUpiTxnId = payment.acquirer_data?.upi_transaction_id || null;
  const capturedAtIso = payment.created_at
    ? new Date(payment.created_at * 1000).toISOString()
    : new Date().toISOString();

  return {
    razorpayPaymentId: payment.id,
    razorpayOrderId: payment.order_id ?? null,
    amountPaise: payment.amount,
    financeMethod: mapRazorpayMethodToFinance(payment.method),
    rawMethod: payment.method ?? null,
    vpa,
    bank: payment.bank ?? null,
    wallet: payment.wallet ?? null,
    cardLast4: payment.card?.last4 ?? null,
    cardNetwork: payment.card?.network ?? null,
    acquirerRrn,
    acquirerUpiTxnId,
    feePaise: typeof payment.fee === 'number' ? payment.fee : null,
    taxPaise: typeof payment.tax === 'number' ? payment.tax : null,
    capturedAtIso,
  };
}
