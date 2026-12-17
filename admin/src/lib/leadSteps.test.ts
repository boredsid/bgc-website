import { describe, expect, it } from 'vitest';
import {
  dropOffWhatsappMessage,
  isCheckoutDropOff,
  leadDetailParts,
  leadStepMeta,
  sortLeadsByStageThenRecency,
} from './leadSteps';

describe('leadSteps', () => {
  it('maps each funnel stage to the right badge label and tone', () => {
    expect(leadStepMeta('payment_failed')).toMatchObject({ label: 'Payment failed', tone: 'cancelled', isCheckout: true });
    expect(leadStepMeta('checkout_started')).toMatchObject({ label: 'Reached checkout', tone: 'pending', isCheckout: true });
    expect(leadStepMeta('details_entered')).toMatchObject({ label: 'Filled form', tone: 'neutral', isCheckout: false });
    expect(leadStepMeta('name_entered')).toMatchObject({ label: 'Started form', tone: 'neutral', isCheckout: false });
    expect(leadStepMeta('phone_entered')).toMatchObject({ label: 'Phone only', tone: 'neutral', isCheckout: false });
    expect(isCheckoutDropOff('checkout_started')).toBe(true);
    expect(isCheckoutDropOff('payment_failed')).toBe(true);
    expect(isCheckoutDropOff('details_entered')).toBe(false);
  });

  it('sorts payment_failed and checkout_started ahead of form drop-offs', () => {
    const items = [
      { id: 'form-new', last_step: 'details_entered', created_at: '2026-12-17T12:00:00Z' },
      { id: 'checkout-old', last_step: 'checkout_started', created_at: '2026-12-16T10:00:00Z' },
      { id: 'failed-mid', last_step: 'payment_failed', created_at: '2026-12-16T09:00:00Z' },
      { id: 'form-old', last_step: 'phone_entered', created_at: '2026-12-16T08:00:00Z' },
    ];
    expect(sortLeadsByStageThenRecency(items).map((i) => i.id)).toEqual([
      'failed-mid',
      'checkout-old',
      'form-new',
      'form-old',
    ]);
  });

  it('formats seats, checkout amount, and payment error cleanly', () => {
    expect(
      leadDetailParts({
        last_step: 'payment_failed',
        seats: 2,
        checkout_amount_inr: 800,
        payment_error: 'UPI declined by bank',
      }),
    ).toEqual(['2 seats', '₹800', 'UPI declined by bank']);

    expect(
      leadDetailParts({
        last_step: 'checkout_started',
        seats: 1,
        checkout_amount_inr: 400,
        payment_error: 'ignored unless payment_failed',
      }),
    ).toEqual(['1 seat', '₹400']);
  });

  it('tailors WhatsApp messages by stage', () => {
    expect(
      dropOffWhatsappMessage({ name: 'Anchal Somani', last_step: 'checkout_started', seats: 2 }, 'Tabletop Tour'),
    ).toContain('Hi Anchal! Saw you reached checkout for Tabletop Tour (2 seats)');

    expect(
      dropOffWhatsappMessage({ name: 'Rohan', last_step: 'payment_failed', seats: 1 }, 'Tabletop Tour'),
    ).toContain("Hi Rohan! Saw your payment didn't go through for Tabletop Tour (1 seat)");

    expect(
      dropOffWhatsappMessage({ name: null, last_step: 'phone_entered', seats: null }, 'Tabletop Tour'),
    ).toContain('Hi! Saw you started signing up for Tabletop Tour');
  });
});
