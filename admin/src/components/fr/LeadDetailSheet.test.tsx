import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LeadDetailSheet, type LeadDetailItem } from './LeadDetailSheet';

const waitlistLead: LeadDetailItem = {
  id: 'wl-1',
  phone: '9845012345',
  name: 'Ananya Rao',
  email: 'ananya@example.com',
  seats: 2,
  event_id: 'ev-1',
  waitlist_at: '2026-12-19T10:00:00Z',
  created_at: '2026-12-19T10:00:00Z',
  source: { utm_source: 'instagram' },
  events: { name: 'Sunday Strategy', date: '2026-12-27T10:00:00+05:30' },
  matched_user: {
    id: 'user-42',
    name: 'Ananya Rao',
    email: 'ananya@example.com',
    is_community_host: true,
  },
};

const dropOffLead: LeadDetailItem = {
  id: 'do-1',
  phone: '9845099999',
  name: 'Rohan',
  email: 'rohan@example.com',
  seats: 1,
  event_id: 'ev-2',
  last_step: 'payment_failed',
  checkout_amount_inr: 450,
  payment_error: 'UPI collect request expired before bank confirmation',
  waitlist_at: null,
  created_at: '2026-12-19T11:00:00Z',
  events: { name: 'Friday Social', date: '2026-12-25T18:00:00+05:30' },
  matched_user: null,
};

describe('LeadDetailSheet', () => {
  it('shows waitlist details, call/WhatsApp links, returning player link, and fires actions', () => {
    const onClose = vi.fn();
    const onBookIn = vi.fn();
    const onRemove = vi.fn();

    render(
      <MemoryRouter>
        <LeadDetailSheet
          lead={waitlistLead}
          kind="waitlist"
          queuePosition={1}
          spotsOpen={2}
          onClose={onClose}
          onBookIn={onBookIn}
          onRemove={onRemove}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Ananya Rao')).toBeInTheDocument();
    expect(screen.getByText(/Waitlist · #1 in line/i)).toBeInTheDocument();
    expect(screen.getByText('2 spots open')).toBeInTheDocument();
    expect(screen.getByText('ananya@example.com')).toBeInTheDocument();
    expect(screen.getByText('2 seats')).toBeInTheDocument();
    expect(screen.getByText('instagram')).toBeInTheDocument();

    const callLink = screen.getByRole('link', { name: /call/i });
    expect(callLink.getAttribute('href')).toBe('tel:+919845012345');

    const waLink = screen.getByRole('link', { name: /whatsapp/i });
    expect(waLink.getAttribute('href')).toContain('https://wa.me/919845012345');

    const profileLink = screen.getByRole('link', { name: /returning player/i });
    expect(profileLink.getAttribute('href')).toBe('/people/user-42');

    fireEvent.click(screen.getByRole('button', { name: /book ananya in/i }));
    expect(onBookIn).toHaveBeenCalledWith(waitlistLead);
  });

  it('shows full payment error, checkout amount, and mark-as-junk for drop-offs', () => {
    const onClose = vi.fn();
    const onRemove = vi.fn();

    render(
      <MemoryRouter>
        <LeadDetailSheet
          lead={dropOffLead}
          kind="drop-off"
          onClose={onClose}
          onRemove={onRemove}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Rohan')).toBeInTheDocument();
    expect(screen.getByText('Payment failed')).toBeInTheDocument();
    expect(screen.getByText('UPI collect request expired before bank confirmation')).toBeInTheDocument();
    expect(screen.getByText('₹450')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /returning player/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /mark as junk/i }));
    expect(onRemove).toHaveBeenCalledWith(dropOffLead);
  });
});
