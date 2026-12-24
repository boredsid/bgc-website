import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { NeedsYouSection } from './NeedsYouSection';
import type { AdminSummaryResponse, NeedsYouDropOffGroup, NeedsYouWaitlistGroup } from '@/lib/types';

const fullWaitlistGroup: NeedsYouWaitlistGroup = {
  event_id: 'ev-1',
  event_name: 'Sunday Strategy',
  event_date: '2026-12-27T10:00:00+05:30',
  is_full: true,
  spots_open: 0,
  count: 2,
  total_seats: 3,
  entries: [
    { id: 'w1', name: 'Ananya Rao', phone: '9845011111', email: 'a@x.com', seats: 2, waitlist_at: '2026-12-18T10:00:00Z', created_at: '2026-12-18T10:00:00Z' },
    { id: 'w2', name: 'Rohan', phone: '9845022222', email: 'r@x.com', seats: 1, waitlist_at: '2026-12-19T10:00:00Z', created_at: '2026-12-19T10:00:00Z' },
  ],
  suggested_event: null,
};

const openSpotWaitlistGroup: NeedsYouWaitlistGroup = {
  event_id: 'ev-2',
  event_name: 'Friday Board Games',
  event_date: '2026-12-25T18:00:00+05:30',
  is_full: false,
  spots_open: 1,
  count: 1,
  total_seats: 1,
  entries: [
    { id: 'w3', name: 'Meera', phone: '9845033333', email: 'm@x.com', seats: 1, waitlist_at: '2026-12-19T12:00:00Z', created_at: '2026-12-19T12:00:00Z' },
  ],
  suggested_event: null,
};

const dropOffGroup: NeedsYouDropOffGroup = {
  event_id: 'ev-3',
  event_name: 'Saturday Social',
  event_date: '2026-12-26T16:00:00+05:30',
  is_full: false,
  count: 2,
  checkout_count: 1,
  leads: [
    { id: 'd1', name: 'Kabir', phone: '9845044444', seats: 1, last_step: 'checkout_started', created_at: '2026-12-19T11:00:00Z' },
    { id: 'd2', name: null, phone: '9845055555', seats: 1, last_step: 'phone_entered', created_at: '2026-12-19T10:00:00Z' },
  ],
  suggested_event: null,
};

describe('NeedsYouSection', () => {
  it('renders waitlist groups alongside drop-offs and includes them in the Needs you badge count', () => {
    render(
      <MemoryRouter>
        <NeedsYouSection
          waitlistGroups={[openSpotWaitlistGroup, fullWaitlistGroup]}
          dropOffGroups={[dropOffGroup]}
          showRoomPrefix
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('Needs you')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText(/1 person on the waitlist for Friday Board Games/i)).toBeInTheDocument();
    expect(screen.getByText(/2 people on the waitlist for Sunday Strategy/i)).toBeInTheDocument();
    expect(screen.getByText(/2 people stopped booking Saturday Social/i)).toBeInTheDocument();

    const seatLink = screen.getByRole('link', { name: /seat from waitlist/i });
    expect(seatLink.getAttribute('href')).toBe('/people/waitlist?event_id=ev-2');

    const openLink = screen.getByRole('link', { name: /open waitlist/i });
    expect(openLink.getAttribute('href')).toBe('/people/waitlist?event_id=ev-1');
  });

  it('respects scope=people and scope=money when reading from summary', () => {
    const summary: AdminSummaryResponse = {
      upcoming: [],
      past: [],
      needs_you: {
        total: 2,
        late_payments: [],
        disputes: [],
        waitlist_groups: [fullWaitlistGroup],
        drop_off_groups: [dropOffGroup],
        rooms: { events: 0, people: 2, money: 0 },
      },
    };

    const { rerender } = render(
      <MemoryRouter>
        <NeedsYouSection summary={summary} scope="people" />
      </MemoryRouter>,
    );
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText(/2 people on the waitlist for Sunday Strategy/i)).toBeInTheDocument();
    expect(screen.getByText(/2 people stopped booking Saturday Social/i)).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <NeedsYouSection summary={summary} scope="money" />
      </MemoryRouter>,
    );
    expect(screen.queryByText('Needs you')).toBeNull();
  });

  it('shows waiting Instagram chats as one row, but not in Money', () => {
    const instagram_chats = { count: 4, oldest_since: new Date(Date.now() - 3 * 3_600_000).toISOString(), names: ['asha', 'ravi', 'meera'] };
    const summary = {
      upcoming: [], past: [],
      needs_you: { total: 1, late_payments: [], disputes: [], drop_off_groups: [], instagram_chats, rooms: { events: 0, people: 1, money: 0 } },
    } as AdminSummaryResponse;
    const { unmount } = render(<MemoryRouter><NeedsYouSection summary={summary} scope="people" /></MemoryRouter>);
    expect(screen.getByText('4 Instagram chats need a reply')).toBeInTheDocument();
    expect(screen.getByText(/@asha, @ravi, @meera \+1 · Waiting 3 hours/)).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Instagram chats' })).toHaveAttribute('href', '/people/instagram');
    unmount();
    const { container } = render(<MemoryRouter><NeedsYouSection summary={summary} scope="money" /></MemoryRouter>);
    expect(container).toBeEmptyDOMElement();
  });
});
