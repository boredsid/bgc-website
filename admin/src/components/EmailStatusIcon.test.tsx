import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EmailStatusIcon, resolveEmailStatus, SENDING_TIMEOUT_MS } from './EmailStatusIcon';

describe('EmailStatusIcon', () => {
  const NOW = Date.parse('2026-12-13T10:00:00.000Z');

  it('renders sent state with formatted timestamp in tooltip', () => {
    render(
      <EmailStatusIcon
        status="sent"
        email="asha@example.com"
        sentAt="2026-12-13T09:15:00.000Z"
        createdAt="2026-12-13T09:14:55.000Z"
        now={NOW}
      />,
    );
    const el = screen.getByRole('img', { name: /registration email sent/i });
    expect(el).toHaveAttribute('data-email-status', 'sent');
    expect(el.getAttribute('title')).toMatch(/13 Dec/i);
  });

  it('renders sending state when recent', () => {
    render(
      <EmailStatusIcon
        status="sending"
        email="asha@example.com"
        createdAt={new Date(NOW - 5_000).toISOString()}
        now={NOW}
      />,
    );
    const el = screen.getByRole('img', { name: /sending registration email/i });
    expect(el).toHaveAttribute('data-email-status', 'sending');
  });

  it('marks stale sending state as failed after timeout threshold', () => {
    render(
      <EmailStatusIcon
        status="sending"
        email="asha@example.com"
        createdAt={new Date(NOW - SENDING_TIMEOUT_MS - 1_000).toISOString()}
        now={NOW}
      />,
    );
    const el = screen.getByRole('img', { name: /timed out before finishing/i });
    expect(el).toHaveAttribute('data-email-status', 'failed');
  });

  it('renders failed state with error detail', () => {
    render(
      <EmailStatusIcon
        status="failed"
        email="asha@example.com"
        error="validation_error: Invalid address"
        createdAt={new Date(NOW - 10_000).toISOString()}
        now={NOW}
      />,
    );
    const el = screen.getByRole('img', { name: /validation_error: Invalid address/i });
    expect(el).toHaveAttribute('data-email-status', 'failed');
  });

  it('distinguishes no-email registrations from pre-tracking registrations', () => {
    const { rerender } = render(<EmailStatusIcon status={null} email={null} now={NOW} />);
    expect(screen.getByRole('img', { name: /no email address/i })).toHaveAttribute('data-email-status', 'none');

    rerender(<EmailStatusIcon status={null} email="old@example.com" now={NOW} />);
    expect(screen.getByRole('img', { name: /not tracked/i })).toHaveAttribute('data-email-status', 'unknown');
  });

  it('sorts failed before sending before sent before none and unknown', () => {
    const ranks = [
      resolveEmailStatus({ email_status: 'failed', email: 'a@b.com' }, NOW).sortRank,
      resolveEmailStatus({ email_status: 'sending', email: 'a@b.com', created_at: new Date(NOW).toISOString() }, NOW).sortRank,
      resolveEmailStatus({ email_status: 'sent', email: 'a@b.com' }, NOW).sortRank,
      resolveEmailStatus({ email_status: null, email: null }, NOW).sortRank,
      resolveEmailStatus({ email_status: null, email: 'a@b.com' }, NOW).sortRank,
    ];
    expect(ranks).toEqual([0, 1, 2, 3, 4]);
  });
});
