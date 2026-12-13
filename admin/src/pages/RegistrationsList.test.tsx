import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RegistrationsList from './RegistrationsList';
import { fetchAdmin } from '@/lib/api';

vi.mock('@/lib/api', () => ({
  fetchAdmin: vi.fn(),
  showApiError: vi.fn(),
}));
vi.mock('@/lib/revalidate', () => ({ useRevalidate: () => {} }));
vi.mock('@/lib/whoami', () => ({
  useWhoAmI: () => ({ email: 'admin@boardgamecompany.in', role: 'admin' }),
}));

const EVENTS = [{
  id: 'e1',
  name: 'Saturday Board Games',
  description: null,
  date: '2026-12-20T10:00:00Z',
  end_date: null,
  is_all_day: false,
  ends_at: '2026-12-20T14:00:00Z',
  venue_name: 'Cafe',
  venue_area: 'HSR',
  price: 500,
  capacity: 20,
  custom_questions: [],
  price_includes: null,
  llm_notes: null,
  is_published: true,
  guild_path_exclusive: false,
  replay_pass_free: false,
  is_collaboration: false,
  externally_managed: false,
  external_registration_url: null,
  google_photos_url: null,
  created_at: '2026-12-01T00:00:00Z',
}];

function makeReg(overrides: Record<string, unknown>) {
  return {
    id: 'r1',
    event_id: 'e1',
    user_id: 'u1',
    name: 'Asha',
    phone: '9876543210',
    email: 'asha@example.com',
    seats: 1,
    total_amount: 500,
    discount_applied: null,
    custom_answers: {},
    payment_status: 'confirmed',
    plus_ones_consumed: 0,
    credits_applied: 0,
    is_community_host: false,
    source: null,
    payment_account_id: null,
    paid_at: null,
    payment_method: null,
    payment_recorded_by: null,
    email_status: 'sent',
    email_sent_at: '2026-12-13T09:00:00Z',
    email_error: null,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('RegistrationsList email status', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('shows sent, sending, and failed email status icons for registrations', async () => {
    const nowIso = new Date().toISOString();
    vi.mocked(fetchAdmin).mockImplementation(async (path: string) => {
      if (path.startsWith('/api/admin/events')) return { events: EVENTS };
      return {
        registrations: [
          makeReg({ id: 'r1', name: 'Asha', email_status: 'sent', created_at: nowIso }),
          makeReg({ id: 'r2', name: 'Rohan', email_status: 'sending', email_sent_at: null, created_at: nowIso }),
          makeReg({ id: 'r3', name: 'Meera', email_status: 'failed', email_sent_at: null, email_error: 'Bounce', created_at: nowIso }),
        ],
      };
    });

    render(<MemoryRouter><RegistrationsList /></MemoryRouter>);

    await waitFor(() => expect(screen.getAllByText('Asha').length).toBeGreaterThan(0));
    expect(screen.getAllByRole('img', { name: /registration email sent/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('img', { name: /sending registration email/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('img', { name: /registration email failed: Bounce/i }).length).toBeGreaterThan(0);
  });

  it('polls silently while an email is sending and stops once settled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const nowIso = new Date().toISOString();
    let regCalls = 0;

    vi.mocked(fetchAdmin).mockImplementation(async (path: string) => {
      if (path.startsWith('/api/admin/events')) return { events: EVENTS };
      regCalls += 1;
      return {
        registrations: [
          makeReg({
            id: 'r2',
            name: 'Rohan',
            email_status: regCalls === 1 ? 'sending' : 'sent',
            email_sent_at: regCalls === 1 ? null : nowIso,
            created_at: nowIso,
          }),
        ],
      };
    });

    render(<MemoryRouter><RegistrationsList /></MemoryRouter>);

    await waitFor(() => expect(screen.getAllByRole('img', { name: /sending registration email/i }).length).toBeGreaterThan(0));
    expect(regCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });

    await waitFor(() => expect(screen.getAllByRole('img', { name: /registration email sent/i }).length).toBeGreaterThan(0));
    expect(regCalls).toBe(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    expect(regCalls).toBe(2);
  });
});
