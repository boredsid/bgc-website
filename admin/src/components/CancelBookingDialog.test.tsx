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
});
