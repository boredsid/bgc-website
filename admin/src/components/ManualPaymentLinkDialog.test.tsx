import { describe, expect, it } from 'vitest';
import { buildWhatsAppShareUrl } from './ManualPaymentLinkDialog';

describe('buildWhatsAppShareUrl', () => {
  it('prefixes 10-digit Indian phone numbers with 91 and includes formatted amount & URL', () => {
    const url = buildWhatsAppShareUrl({
      title: 'Acme Corp Game Night',
      amount_paise: 125050,
      customer_name: 'Priya',
      customer_phone: '9876543210',
      razorpay_payment_link_url: 'https://rzp.io/i/abc',
    });
    expect(url).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    const decoded = decodeURIComponent(url.split('?text=')[1]);
    expect(decoded).toContain('Hi Priya,');
    expect(decoded).toContain('Acme Corp Game Night');
    expect(decoded).toContain('1,250.50');
    expect(decoded).toContain('https://rzp.io/i/abc');
  });

  it('builds a contact-picker WhatsApp link when no phone number is provided', () => {
    const url = buildWhatsAppShareUrl({
      title: 'Catan 3D',
      amount_paise: 450000,
      customer_name: null,
      customer_phone: null,
      razorpay_payment_link_url: 'https://rzp.io/i/xyz',
    });
    expect(url).toMatch(/^https:\/\/wa\.me\/\?text=/);
    const decoded = decodeURIComponent(url.split('?text=')[1]);
    expect(decoded).toContain('Hi!');
    expect(decoded).toContain('Catan 3D');
  });
});
