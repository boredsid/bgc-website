import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/lib/api', () => ({
  fetchAdmin: vi.fn().mockResolvedValue({ success: true }),
  showApiError: vi.fn(),
}));

import { fetchAdmin } from '@/lib/api';
import { CancelBookingDialog } from './CancelBookingDialog';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CancelBookingDialog', () => {
  it('defaults to BGC Store Credit while showing Razorpay refund option for full admins', async () => {
    const onCancelled = vi.fn();
    const onClose = vi.fn();
    render(
      <CancelBookingDialog
        open
        entityType="registration"
        entityId="reg_1"
        customerName="Asha"
        itemLabel="Catan Night"
        isPaid
        baseAmountInr={500}
        creditsAppliedInr={100}
        convenienceFeePaise={1209}
        razorpayPaymentId="pay_123"
        capturedAmountPaise={51209}
        allowRazorpayRefund
        onClose={onClose}
        onCancelled={onCancelled}
      />,
    );

    expect(screen.getByText(/Issue BGC Store Credit \(₹600\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Refund via Razorpay \(up to ₹512\.09\)/i)).toBeInTheDocument();

    // Confirm with default (BGC credit)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    await waitFor(() => {
      expect(fetchAdmin).toHaveBeenCalledWith(
        '/api/admin/cancel-registration',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ registration_id: 'reg_1', refund_mode: 'credit' }),
        }),
      );
    });
    expect(onCancelled).toHaveBeenCalled();
  });

  it('hides the Razorpay refund option for guest admins', () => {
    render(
      <CancelBookingDialog
        open
        entityType="registration"
        entityId="reg_2"
        customerName="Rohan"
        itemLabel="Collab Night"
        isPaid
        baseAmountInr={500}
        creditsAppliedInr={0}
        razorpayPaymentId="pay_456"
        allowRazorpayRefund={false}
        onClose={() => {}}
        onCancelled={() => {}}
      />,
    );

    expect(screen.getByText(/Issue BGC Store Credit \(₹500\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/Refund via Razorpay/i)).not.toBeInTheDocument();
  });

  it('submits Razorpay refund payload when admin selects Razorpay refund', async () => {
    render(
      <CancelBookingDialog
        open
        entityType="registration"
        entityId="reg_3"
        customerName="Maya"
        itemLabel="Wingspan Night"
        isPaid
        baseAmountInr={500}
        creditsAppliedInr={0}
        razorpayPaymentId="pay_789"
        capturedAmountPaise={50000}
        allowRazorpayRefund
        onClose={() => {}}
        onCancelled={() => {}}
      />,
    );

    fireEvent.click(screen.getByText(/Refund via Razorpay/i));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel & Refund' }));

    await waitFor(() => {
      expect(fetchAdmin).toHaveBeenCalledWith(
        '/api/admin/cancel-registration',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            registration_id: 'reg_3',
            refund_mode: 'razorpay_refund',
            refund_speed: 'normal',
          }),
        }),
      );
    });
  });

  it('supports cancelling partial seats with live preview and store credit submit', async () => {
    (fetchAdmin as any).mockImplementation(async (url: string) => {
      if (url.includes('/partial-cancel-preview')) {
        return {
          preview: {
            seats_before: 3,
            seats_to_cancel: 2,
            seats_after: 1,
            pricing_source: 'snapshot',
            suggested_refund_paise: 100000,
            remaining_seats_cost_paise: 50000,
            refund_summary: {
              original_value_paise: 150000,
              credited_amount_inr: 0,
              forfeited_amount_paise: 0,
              manual_refunded_paise: 0,
              razorpay_active_refunds_paise: 0,
              razorpay_unrefunded_paise: 150000,
              remaining_ticket_value_paise: 150000,
              max_partial_razorpay_paise: 150000,
              max_full_razorpay_paise: 150000,
              max_manual_cash_paise: 0,
              max_credit_inr: 1500,
              remaining_credits_on_cash_full_cancel_inr: 0,
            },
            plus_ones_to_restore: 0,
            promo_uses_to_restore: 0,
            replay_claims: [],
            min_replay_claims_to_release: 0,
            replay_selection_valid: true,
            default_splits: {
              razorpay_refund: { cash_refund_paise: 100000, credit_overflow_inr: 0 },
              manual_refund: { cash_refund_paise: 0, credit_overflow_inr: 0 },
            },
          },
        };
      }
      return { success: true };
    });

    const onCancelled = vi.fn();
    render(
      <CancelBookingDialog
        open
        entityType="registration"
        entityId="reg_multi"
        customerName="Priya Sharma"
        customerEmail="priya@example.com"
        itemLabel="Catan Night · 3 seats"
        isPaid
        seats={3}
        initialScope="partial"
        baseAmountInr={1500}
        creditsAppliedInr={0}
        paymentProvider="razorpay"
        razorpayPaymentId="pay_multi"
        capturedAmountPaise={150000}
        allowRazorpayRefund
        onClose={() => {}}
        onCancelled={onCancelled}
      />,
    );

    // Pick "2 seats" pill
    fireEvent.click(screen.getByRole('button', { name: '2 seats' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Cancel 2 seats & credit ₹1,000/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Cancel 2 seats & credit ₹1,000/i }));

    await waitFor(() => {
      expect(fetchAdmin).toHaveBeenCalledWith(
        '/api/admin/registrations/reg_multi/cancel-seats',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            expected_seats: 3,
            seats_to_cancel: 2,
            refund_mode: 'credit',
            release_replay_claim_ids: [],
            refund_amount_paise: 100000,
          }),
        }),
      );
    });
    expect(onCancelled).toHaveBeenCalled();
  });

  it('hides the Some seats tab for guest admins even on multi-seat bookings', () => {
    render(
      <CancelBookingDialog
        open
        entityType="registration"
        entityId="reg_guest_multi"
        customerName="Rohan"
        itemLabel="Collab Night · 3 seats"
        isPaid
        seats={3}
        initialScope="partial"
        baseAmountInr={1500}
        creditsAppliedInr={0}
        allowRazorpayRefund={false}
        onClose={() => {}}
        onCancelled={() => {}}
      />,
    );

    expect(screen.queryByRole('tab', { name: /Some seats/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Issue BGC Store Credit \(₹1,500\)/i)).toBeInTheDocument();
  });
});
