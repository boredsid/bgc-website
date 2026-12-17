import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import AskAI from './AskAI';
import { ApiError } from '@/lib/api';

const mockFetchAdmin = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    fetchAdmin: (...args: unknown[]) => mockFetchAdmin(...args),
  };
});

const DEFAULT_BUDGET = {
  model: '@cf/openai/gpt-oss-120b',
  reasoning_effort: 'medium',
  utc_day: '2026-12-17',
  neurons_used: 1500,
  daily_limit: 9500,
  remaining_neurons: 8000,
  request_count: 3,
  resets_at_utc: '2026-12-18T00:00:00.000Z',
  budget_exhausted: false,
};

function renderAskAI() {
  return render(
    <MemoryRouter initialEntries={['/ask']}>
      <Routes>
        <Route path="/ask" element={<AskAI />} />
        <Route path="/bookings/new" element={<div>New Booking Page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('AskAI page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads budget pill, renders starter prompts, and displays SQL & assumptions on analytics answer', async () => {
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === '/api/admin/analytics/budget') {
        return { budget: DEFAULT_BUDGET, ai_configured: true };
      }
      if (path === '/api/admin/analytics/ask') {
        return {
          kind: 'answer',
          answer: 'Asha is your top regular attendee with 12 distinct events.',
          assumptions: ['Counted distinct confirmed events only.'],
          suggested_actions: [],
          sql_queries: [
            {
              sql: 'SELECT u.name, COUNT(DISTINCT r.event_id) AS events_attended FROM registrations r JOIN users u ON u.id = r.user_id GROUP BY u.id, u.name',
              purpose: 'Count distinct events per attendee',
              row_count: 1,
              duration_ms: 19,
            },
          ],
          rows: [{ name: 'Asha', events_attended: 12 }],
          columns: ['name', 'events_attended'],
          row_count: 1,
          truncated: false,
          chart: {
            type: 'kpi',
            title: 'Top Regular',
            xKey: '',
            yKeys: [{ key: 'events_attended', label: 'Events Attended', format: 'int' }],
          },
          usage: { input_tokens: 3000, output_tokens: 400, neurons_used: 123, duration_ms: 2100 },
          budget: { ...DEFAULT_BUDGET, neurons_used: 1623, remaining_neurons: 7877 },
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderAskAI();

    await waitFor(() => expect(screen.getByText(/8,000 \/ 9,500 neurons/)).toBeInTheDocument());

    fireEvent.click(screen.getByText('Who are our top 15 most regular attendees?'));

    await waitFor(() =>
      expect(screen.getByText('Asha is your top regular attendee with 12 distinct events.')).toBeInTheDocument(),
    );
    expect(screen.getByText(/7,877 \/ 9,500 neurons/)).toBeInTheDocument();

    // Reveal SQL & assumptions disclosure
    fireEvent.click(screen.getByRole('button', { name: /SQL & assumptions/i }));
    expect(screen.getByText('Counted distinct confirmed events only.')).toBeInTheDocument();
    expect(screen.getByText(/COUNT\(DISTINCT r\.event_id\)/)).toBeInTheDocument();
  });

  it('shows read-only refusal and navigates via touch-friendly action button when user asks to make a change', async () => {
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === '/api/admin/analytics/budget') {
        return { budget: DEFAULT_BUDGET, ai_configured: true };
      }
      if (path === '/api/admin/analytics/ask') {
        return {
          kind: 'unsupported',
          answer: "I can only run read-only analytics and can't add registrations. You can add Priya's booking directly in Bookings.",
          assumptions: [],
          suggested_actions: [{ label: 'Add a booking', route: '/bookings/new' }],
          sql_queries: [],
          rows: [],
          columns: [],
          row_count: 0,
          truncated: false,
          chart: null,
          usage: { input_tokens: 2800, output_tokens: 180, neurons_used: 102, duration_ms: 1400 },
          budget: { ...DEFAULT_BUDGET, neurons_used: 1602, remaining_neurons: 7898 },
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderAskAI();
    await waitFor(() => expect(screen.getByText(/8,000 \/ 9,500 neurons/)).toBeInTheDocument());

    const input = screen.getByLabelText('Ask an analytics question');
    fireEvent.change(input, { target: { value: 'Add a registration for Priya for Saturday' } });
    fireEvent.click(screen.getByLabelText('Send question'));

    await waitFor(() => expect(screen.getByText('Read-only analytics')).toBeInTheDocument());
    const actionBtn = screen.getByRole('button', { name: /Add a booking/i });
    expect(actionBtn).toBeInTheDocument();

    fireEvent.click(actionBtn);
    await waitFor(() => expect(screen.getByText('New Booking Page')).toBeInTheDocument());
  });

  it('disables composer when daily neuron budget is exhausted (429)', async () => {
    const exhaustedBudget = { ...DEFAULT_BUDGET, neurons_used: 9300, remaining_neurons: 200, budget_exhausted: true };
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === '/api/admin/analytics/budget') {
        return { budget: DEFAULT_BUDGET, ai_configured: true };
      }
      if (path === '/api/admin/analytics/ask') {
        throw new ApiError(429, 'Daily Ask AI limit reached (resets at 5:30 AM IST / 00:00 UTC).', {
          code: 'daily_budget_exceeded',
          budget: exhaustedBudget,
        });
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderAskAI();
    await waitFor(() => expect(screen.getByText(/8,000 \/ 9,500 neurons/)).toBeInTheDocument());

    const input = screen.getByLabelText('Ask an analytics question');
    fireEvent.change(input, { target: { value: 'Monthly revenue?' } });
    fireEvent.click(screen.getByLabelText('Send question'));

    await waitFor(() =>
      expect(screen.getByText(/Daily Ask AI limit reached/i)).toBeInTheDocument(),
    );
    expect(screen.getByLabelText('Ask an analytics question')).toBeDisabled();
  });
});
