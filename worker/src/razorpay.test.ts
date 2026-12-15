import { describe, expect, it } from 'vitest';
import {
  buildReceipt,
  extractPaymentFields,
  formatInrFromPaise,
  formatRazorpayMethodLabel,
  isRazorpayEnabled,
  mapRazorpayMethodToFinance,
  razorpayAuthHeader,
  sanitizeNotes,
  verifyCheckoutSignature,
  verifyPaymentLinkSignature,
  verifyWebhookSignature,
  type RazorpayPaymentEntity,
} from './razorpay';

async function signHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('isRazorpayEnabled', () => {
  it('returns true only when PAYMENT_MODE=razorpay and both keys are non-empty', () => {
    expect(isRazorpayEnabled({ PAYMENT_MODE: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 'sec' })).toBe(true);
    expect(isRazorpayEnabled({ PAYMENT_MODE: 'RAZORPAY ', RAZORPAY_KEY_ID: 'rzp_live_1', RAZORPAY_KEY_SECRET: 'sec' })).toBe(true);
    expect(isRazorpayEnabled({ PAYMENT_MODE: 'manual_upi', RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 'sec' })).toBe(false);
    expect(isRazorpayEnabled({ PAYMENT_MODE: undefined, RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 'sec' })).toBe(false);
    expect(isRazorpayEnabled({ PAYMENT_MODE: 'razorpay', RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: 'sec' })).toBe(false);
    expect(isRazorpayEnabled({ PAYMENT_MODE: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: '  ' })).toBe(false);
  });
});

describe('razorpayAuthHeader', () => {
  it('encodes key_id:key_secret as HTTP Basic auth', () => {
    const header = razorpayAuthHeader('rzp_test_abc', 'my_secret');
    expect(header).toBe(`Basic ${btoa('rzp_test_abc:my_secret')}`);
  });
});

describe('HMAC-SHA256 verification', () => {
  const secret = 'test_key_secret_12345';

  it('verifies valid Standard Checkout signatures and rejects tampered payloads', async () => {
    const sig = await signHex(secret, 'order_ABC123|pay_XYZ789');
    expect(await verifyCheckoutSignature('order_ABC123', 'pay_XYZ789', sig, secret)).toBe(true);
    expect(await verifyCheckoutSignature('order_ABC123', 'pay_XYZ789', sig.toUpperCase(), secret)).toBe(true);
    expect(await verifyCheckoutSignature('order_ABC123', 'pay_OTHER', sig, secret)).toBe(false);
    expect(await verifyCheckoutSignature('order_ABC123', 'pay_XYZ789', sig, 'wrong_secret')).toBe(false);
    expect(await verifyCheckoutSignature('', 'pay_XYZ789', sig, secret)).toBe(false);
  });

  it('verifies valid Payment Link signatures', async () => {
    const payload = 'plink_123|reg_abc_xyz|paid|pay_999';
    const sig = await signHex(secret, payload);
    expect(await verifyPaymentLinkSignature('plink_123', 'reg_abc_xyz', 'paid', 'pay_999', sig, secret)).toBe(true);
    expect(await verifyPaymentLinkSignature('plink_123', 'reg_abc_xyz', 'expired', 'pay_999', sig, secret)).toBe(false);
  });

  it('verifies webhook signatures strictly against exact raw body bytes', async () => {
    const raw = '{"entity":"event","event":"order.paid","payload":{"payment":{"entity":{"id":"pay_1"}}}}';
    const sig = await signHex('whsec_bgc_999', raw);
    expect(await verifyWebhookSignature(raw, sig, 'whsec_bgc_999')).toBe(true);
    // Changing whitespace (e.g., re-stringified JSON) MUST fail verification.
    const spaced = raw.replace(':', ': ');
    expect(await verifyWebhookSignature(spaced, sig, 'whsec_bgc_999')).toBe(false);
    expect(await verifyWebhookSignature(raw, null, 'whsec_bgc_999')).toBe(false);
  });
});

describe('helpers and mappers', () => {
  it('caps sanitizeNotes to 15 keys and 256-char values', () => {
    const input: Record<string, string> = {};
    for (let i = 0; i < 20; i++) input[`k${i}`] = 'x'.repeat(300);
    const out = sanitizeNotes(input);
    expect(Object.keys(out)).toHaveLength(15);
    expect(out.k0).toHaveLength(256);
  });

  it('keeps buildReceipt within Razorpay 40-char limit', () => {
    const receipt = buildReceipt('reg', '550e8400-e29b-41d4-a716-446655440000');
    expect(receipt.length).toBeLessThanOrEqual(40);
    expect(receipt.startsWith('reg_')).toBe(true);
  });

  it('maps Razorpay methods to Finance payment methods and labels', () => {
    expect(mapRazorpayMethodToFinance('upi')).toBe('upi');
    expect(mapRazorpayMethodToFinance('card')).toBe('card');
    expect(mapRazorpayMethodToFinance('netbanking')).toBe('bank_transfer');
    expect(mapRazorpayMethodToFinance('wallet')).toBe('other');
    expect(formatRazorpayMethodLabel('upi')).toBe('UPI');
    expect(formatRazorpayMethodLabel('netbanking')).toBe('Netbanking');
    expect(formatRazorpayMethodLabel(null)).toBe('Razorpay');
  });

  it('formats paise cleanly without trailing .00 on whole rupees', () => {
    expect(formatInrFromPaise(50000)).toBe('₹500');
    expect(formatInrFromPaise(51209)).toBe('₹512.09');
    expect(formatInrFromPaise(125050)).toBe('₹1,250.50');
  });

  it('extracts UPI, card, RRN, and fee/tax fields from Razorpay payment entity', () => {
    const payment: RazorpayPaymentEntity = {
      id: 'pay_123',
      entity: 'payment',
      amount: 51209,
      currency: 'INR',
      status: 'captured',
      order_id: 'order_123',
      method: 'upi',
      amount_refunded: 0,
      refund_status: null,
      captured: true,
      vpa: 'fallback@upi',
      upi: { vpa: 'alice@okaxis' },
      card: { last4: '4242', network: 'Visa' },
      acquirer_data: { rrn: '612345678901', upi_transaction_id: 'UTR999' },
      fee: 1209,
      tax: 184,
      created_at: 1700000000,
    };
    const extracted = extractPaymentFields(payment);
    expect(extracted.vpa).toBe('alice@okaxis');
    expect(extracted.financeMethod).toBe('upi');
    expect(extracted.acquirerRrn).toBe('612345678901');
    expect(extracted.acquirerUpiTxnId).toBe('UTR999');
    expect(extracted.cardLast4).toBe('4242');
    expect(extracted.cardNetwork).toBe('Visa');
    expect(extracted.feePaise).toBe(1209);
    expect(extracted.taxPaise).toBe(184);
    expect(extracted.capturedAtIso).toBe(new Date(1700000000 * 1000).toISOString());
  });
});
