import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import EventDrawer from './EventDrawer';
import type { Event, TournamentListItem } from '@/lib/types';

const mockFetchAdmin = vi.fn();

vi.mock('@/lib/api', () => ({
  fetchAdmin: (...args: unknown[]) => mockFetchAdmin(...args),
  showApiError: vi.fn(),
}));

const SAMPLE_EVENT: Event = {
  id: '11cb9e3c-fdbd-414c-88f3-925d4e0bb919',
  name: 'Sunday Board Game Meetup',
  description: 'Weekly board gaming session',
  date: '2026-12-20T10:30:00Z',
  end_date: null,
  is_all_day: false,
  ends_at: '2026-12-20T14:30:00Z',
  venue_name: 'Indiranagar Club',
  venue_area: 'Indiranagar',
  price: 300,
  capacity: 40,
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
  created_at: '2026-12-01T10:00:00Z',
};

function makeTournament(overrides: Partial<TournamentListItem> = {}): TournamentListItem {
  return {
    id: 'tour-1',
    event_id: SAMPLE_EVENT.id,
    name: 'Sunday Tabletop Tour',
    format: 'tabletop_tour',
    status: 'in_progress',
    config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 },
    schedule_seed: 42,
    schedule_metrics: null,
    is_public: true,
    notes: null,
    created_by: null,
    updated_by: null,
    created_at: '2026-12-10T10:00:00Z',
    updated_at: '2026-12-10T10:00:00Z',
    event: null,
    game_count: 4,
    active_player_count: 16,
    rounds_total: 4,
    rounds_completed: 2,
    tables_total: 16,
    tables_scored: 8,
    ...overrides,
  };
}

function renderEditDrawer(eventId = SAMPLE_EVENT.id) {
  return render(
    <MemoryRouter initialEntries={[`/events/${eventId}`]}>
      <Routes>
        <Route path="/events/:id" element={<EventDrawer mode="edit" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('EventDrawer tournament section', () => {
  beforeEach(() => {
    mockFetchAdmin.mockReset();
  });

  it('shows Create tournament link when the event has no tournaments', async () => {
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === `/api/admin/events/${SAMPLE_EVENT.id}`) {
        return { event: SAMPLE_EVENT };
      }
      if (path === `/api/admin/tournaments?event_id=${SAMPLE_EVENT.id}`) {
        return { tournaments: [] };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderEditDrawer();

    const createLink = await screen.findByRole('link', { name: 'Create tournament' });
    expect(createLink).toHaveAttribute('href', `/tournaments/new?event=${SAMPLE_EVENT.id}`);
  });

  it('links to the existing tournament instead of showing Create tournament', async () => {
    const tournament = makeTournament({
      id: 'tour-abc',
      name: 'BGC Catan Open',
      format: 'single_game_open',
      status: 'scheduled',
    });

    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === `/api/admin/events/${SAMPLE_EVENT.id}`) {
        return { event: SAMPLE_EVENT };
      }
      if (path === `/api/admin/tournaments?event_id=${SAMPLE_EVENT.id}`) {
        return { tournaments: [tournament] };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderEditDrawer();

    const openLink = await screen.findByRole('link', { name: 'Open tournament' });
    expect(openLink).toHaveAttribute('href', '/tournaments/tour-abc');
    expect(screen.getByText('BGC Catan Open')).toBeInTheDocument();
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByText('Single-Game Open')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create tournament' })).not.toBeInTheDocument();
  });

  it('links to every tournament when multiple are attached to an event', async () => {
    const t1 = makeTournament({ id: 'tour-1', name: 'Morning Tour', status: 'completed' });
    const t2 = makeTournament({ id: 'tour-2', name: 'Evening Knockout', format: 'knockout', status: 'draft' });

    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === `/api/admin/events/${SAMPLE_EVENT.id}`) {
        return { event: SAMPLE_EVENT };
      }
      if (path === `/api/admin/tournaments?event_id=${SAMPLE_EVENT.id}`) {
        return { tournaments: [t1, t2] };
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderEditDrawer();

    await screen.findByText('Tournaments (2)');
    expect(screen.getByText('Morning Tour')).toBeInTheDocument();
    expect(screen.getByText('Evening Knockout')).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: 'Open' });
    expect(links.map((el) => el.getAttribute('href'))).toEqual([
      '/tournaments/tour-1',
      '/tournaments/tour-2',
    ]);
    expect(screen.queryByRole('link', { name: 'Create tournament' })).not.toBeInTheDocument();
  });

  it('still loads the event form and hides Create tournament if the tournament lookup fails', async () => {
    mockFetchAdmin.mockImplementation(async (path: string) => {
      if (path === `/api/admin/events/${SAMPLE_EVENT.id}`) {
        return { event: SAMPLE_EVENT };
      }
      if (path === `/api/admin/tournaments?event_id=${SAMPLE_EVENT.id}`) {
        throw new Error('Network error');
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderEditDrawer();

    await waitFor(() => {
      expect(screen.getByDisplayValue('Sunday Board Game Meetup')).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: 'Create tournament' })).not.toBeInTheDocument();
  });
});

describe('EventDrawer WhatsApp group', () => {
  const GROUP = 'https://chat.whatsapp.com/HerMove123';
  const saves = () => mockFetchAdmin.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(init.body));
  const open = async (event: Partial<Event> = {}) => {
    mockFetchAdmin.mockReset();
    mockFetchAdmin.mockImplementation(async (path: string) =>
      path.includes('/tournaments') ? { tournaments: [] } : { event: { ...SAMPLE_EVENT, whatsapp_group_url: null, ...event } });
    renderEditDrawer();
    await screen.findByDisplayValue('Sunday Board Game Meetup');
  };
  const save = () => fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);

  it('saves a pasted link', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('WhatsApp group link'), { target: { value: `Join my WhatsApp group: ${GROUP}` } });
    save();
    // The worker picks the link out of the sentence.
    await waitFor(() => expect(saves()).toMatchObject([{ whatsapp_group_url: `Join my WhatsApp group: ${GROUP}` }]));
  });

  it('shows the saved link and can clear it', async () => {
    await open({ whatsapp_group_url: GROUP });
    expect(screen.getByLabelText('WhatsApp group link')).toHaveValue(GROUP);
    fireEvent.change(screen.getByLabelText('WhatsApp group link'), { target: { value: '' } });
    save();
    await waitFor(() => expect(saves()).toMatchObject([{ whatsapp_group_url: '' }]));
  });

  it('explains a link that is not a group, and does not save', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('WhatsApp group link'), { target: { value: 'https://wa.me/919606598024' } });
    save();
    expect(await screen.findByText(/Use the group’s invite link/)).toBeInTheDocument();
    expect(saves()).toEqual([]);
  });

  it('is hidden when a partner takes the bookings', async () => {
    await open({ externally_managed: true, external_registration_url: 'https://partner.example/register' });
    expect(screen.queryByLabelText('WhatsApp group link')).not.toBeInTheDocument();
  });
});
