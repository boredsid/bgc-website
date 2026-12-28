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

function renderAskAI(initialEntry = '/ask') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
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

  it('reopens a saved multi-turn thread from Recent chats without re-querying AI and passes thread_id on follow-up', async () => {
    const threadId = '11111111-1111-4111-8111-111111111111';
    const askBodies: Array<Record<string, unknown>> = [];

    mockFetchAdmin.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/admin/analytics/budget') {
        return { budget: DEFAULT_BUDGET, ai_configured: true };
      }
      if (path.startsWith('/api/admin/analytics/threads?')) {
        return {
          threads: [
            {
              id: threadId,
              admin_email: 'admin@boardgamecompany.in',
              title: 'Monthly income vs expenses',
              message_count: 2,
              total_neurons: 410,
              created_at: '2026-12-17T10:00:00Z',
              updated_at: '2026-12-17T10:05:00Z',
            },
          ],
        };
      }
      if (path === `/api/admin/analytics/threads/${threadId}`) {
        return {
          thread: {
            id: threadId,
            admin_email: 'admin@boardgamecompany.in',
            title: 'Monthly income vs expenses',
            message_count: 2,
            total_neurons: 410,
            created_at: '2026-12-17T10:00:00Z',
            updated_at: '2026-12-17T10:05:00Z',
          },
          messages: [
            {
              id: 'm1',
              thread_id: threadId,
              turn_index: 1,
              admin_email: 'admin@boardgamecompany.in',
              question: 'Monthly income vs expenses',
              kind: 'answer',
              answer: 'November net profit was ₹45,000.',
              assumptions: ['Excluded transfers'],
              suggested_actions: [],
              sql_queries: [],
              columns: [],
              rows: [],
              row_count: 0,
              truncated: false,
              chart: null,
              input_tokens: 2000,
              output_tokens: 300,
              neurons_used: 200,
              duration_ms: 1500,
              created_at: '2026-12-17T10:00:00Z',
            },
            {
              id: 'm2',
              thread_id: threadId,
              turn_index: 2,
              admin_email: 'admin@boardgamecompany.in',
              question: 'Break expenses down by category',
              kind: 'answer',
              answer: 'Venue rent was the largest expense category.',
              assumptions: [],
              suggested_actions: [],
              sql_queries: [],
              columns: [],
              rows: [],
              row_count: 0,
              truncated: false,
              chart: null,
              input_tokens: 2100,
              output_tokens: 300,
              neurons_used: 210,
              duration_ms: 1600,
              created_at: '2026-12-17T10:05:00Z',
            },
          ],
        };
      }
      if (path === '/api/admin/analytics/ask') {
        askBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return {
          thread_id: threadId,
          message_id: 'm3',
          kind: 'answer',
          answer: 'December rent was ₹12,000.',
          assumptions: [],
          suggested_actions: [],
          sql_queries: [],
          rows: [],
          columns: [],
          row_count: 0,
          truncated: false,
          chart: null,
          usage: { input_tokens: 1800, output_tokens: 200, neurons_used: 72, duration_ms: 1100 },
          budget: DEFAULT_BUDGET,
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderAskAI();
    await waitFor(() => expect(screen.getByText(/8,000 \/ 9,500 neurons/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Recent chats/i }));
    const savedThreadBtn = await screen.findByText('Monthly income vs expenses');
    fireEvent.click(savedThreadBtn);

    // Both saved turns render with zero calls to /ask
    await waitFor(() => expect(screen.getByText('November net profit was ₹45,000.')).toBeInTheDocument());
    expect(screen.getByText('Venue rent was the largest expense category.')).toBeInTheDocument();
    expect(askBodies).toHaveLength(0);

    // Asking a follow-up sends the reopened thread_id
    const input = screen.getByLabelText('Ask an analytics question');
    fireEvent.change(input, { target: { value: 'What about December rent?' } });
    fireEvent.click(screen.getByLabelText('Send question'));

    await waitFor(() => expect(screen.getByText('December rent was ₹12,000.')).toBeInTheDocument());
    expect(askBodies).toHaveLength(1);
    expect(askBodies[0].thread_id).toBe(threadId);
  });

  it('mirrors placeholder and multi-line input so the composer resizes to fit its text', async () => {
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === '/api/admin/analytics/budget') {
        return { budget: DEFAULT_BUDGET, ai_configured: true };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderAskAI();
    await waitFor(() => expect(screen.getByText(/8,000 \/ 9,500 neurons/)).toBeInTheDocument());

    const mirror = screen.getByTestId('ask-ai-composer-mirror');
    const textarea = screen.getByLabelText('Ask an analytics question');

    // Empty composer mirrors the placeholder so wrapped placeholders are never clipped
    expect(mirror.textContent).toBe('Ask about events, turnout, Guild, or revenue…\u200b');

    // Typing multi-line text updates the mirror immediately to grow the composer
    const multiLine = 'Line 1: compare turnout\nLine 2: by Bangalore area\n';
    fireEvent.change(textarea, { target: { value: multiLine } });
    expect(mirror.textContent).toBe(`${multiLine}\u200b`);
  });

  it('shares an answer as text or as an admin link, and opens a shared link at that answer', async () => {
    const threadId = '22222222-2222-4222-8222-222222222222';
    const message = (id: string, turn: number, answer: string) => ({
      id,
      thread_id: threadId,
      turn_index: turn,
      admin_email: 'admin@boardgamecompany.in',
      question: `Question ${turn}`,
      kind: 'answer',
      answer,
      assumptions: [],
      suggested_actions: [],
      sql_queries: [],
      columns: [],
      rows: [],
      row_count: 0,
      truncated: false,
      chart: null,
      input_tokens: 0,
      output_tokens: 0,
      neurons_used: 0,
      duration_ms: 0,
      created_at: '2026-12-17T10:00:00Z',
    });
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === '/api/admin/analytics/budget') return { budget: DEFAULT_BUDGET, ai_configured: true };
      if (path === `/api/admin/analytics/threads/${threadId}`) {
        return {
          thread: { id: threadId, title: 'Question 1', message_count: 2 },
          messages: [message('m1', 1, 'First answer.'), message('m2', 2, 'Second answer.')],
        };
      }
      throw new Error(`Unexpected path: ${path}`);
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const scrollTo = vi.fn();
    const original = Element.prototype.scrollTo;
    Element.prototype.scrollTo = scrollTo as never;

    try {
      renderAskAI(`/ask?thread=${threadId}&answer=m1`);
      await screen.findByText('First answer.');
      // Jumps to the shared answer rather than gliding to the end of the chat.
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(scrollTo.mock.calls[0][0]).not.toHaveProperty('behavior');

      fireEvent.click(screen.getAllByRole('button', { name: 'Share' })[1]);
      fireEvent.click(await screen.findByRole('button', { name: 'Copy as text' }));
      expect(writeText).toHaveBeenLastCalledWith('Question 2\n\nSecond answer.\n\nBGC data as of 17 Dec 2026');

      await waitFor(() => expect(screen.queryByText('Share this analysis')).not.toBeInTheDocument());
      fireEvent.click(screen.getAllByRole('button', { name: 'Share' })[1]);
      fireEvent.click(await screen.findByRole('button', { name: /Copy link/ }));
      expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/ask?thread=${threadId}&answer=m2`);
    } finally {
      Element.prototype.scrollTo = original;
      vi.unstubAllGlobals();
    }
  });
});
