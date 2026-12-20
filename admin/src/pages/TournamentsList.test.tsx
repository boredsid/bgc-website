import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import TournamentsList from './TournamentsList';
import type { TournamentListItem } from '@/lib/types';

const SAMPLE_TOURNAMENTS: TournamentListItem[] = [
  {
    id: 't1',
    event_id: 'e1',
    name: 'Sunday Tabletop Tour',
    format: 'tabletop_tour',
    status: 'in_progress',
    config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 },
    schedule_seed: 123,
    schedule_metrics: null,
    is_public: true,
    notes: null,
    created_by: null,
    updated_by: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    event: {
      id: 'e1',
      name: 'BGC Sunday Meetup',
      date: '2026-12-15T10:30:00Z',
      end_date: null,
      is_all_day: false,
      ends_at: '2026-12-15T14:30:00Z',
      venue_name: 'Indiranagar Club',
    },
    game_count: 4,
    active_player_count: 16,
    rounds_total: 4,
    rounds_completed: 2,
    tables_total: 16,
    tables_scored: 8,
  },
  {
    id: 't2',
    event_id: 'e2',
    name: 'November Open',
    format: 'tabletop_tour',
    status: 'completed',
    config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 },
    schedule_seed: 456,
    schedule_metrics: null,
    is_public: false,
    notes: null,
    created_by: null,
    updated_by: null,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    event: {
      id: 'e2',
      name: 'November Game Day',
      date: '2026-11-10T10:30:00Z',
      end_date: null,
      is_all_day: false,
      ends_at: '2026-11-10T14:30:00Z',
      venue_name: 'Koramangala',
    },
    game_count: 3,
    active_player_count: 12,
    rounds_total: 3,
    rounds_completed: 3,
    tables_total: 9,
    tables_scored: 9,
  },
  {
    id: 't3',
    event_id: 'e3',
    name: 'New Year Draft',
    format: 'tabletop_tour',
    status: 'draft',
    config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 },
    schedule_seed: null,
    schedule_metrics: null,
    is_public: false,
    notes: null,
    created_by: null,
    updated_by: null,
    created_at: '2026-12-05T10:00:00Z',
    updated_at: '2026-12-05T10:00:00Z',
    event: null,
    game_count: 0,
    active_player_count: 8,
    rounds_total: 0,
    rounds_completed: 0,
    tables_total: 0,
    tables_scored: 0,
  },
  {
    id: 't4',
    event_id: 'e4',
    name: 'Convention Ladder',
    format: 'open_play',
    status: 'in_progress',
    config: {
      scoring_mode: 'normalized',
      win_points: 3,
      participation_points: 1,
      best_k_games: 3,
      min_games_to_qualify: 2,
      allow_repeat_games: true,
      min_score: 20,
      max_score: 80,
      bonus_multiplier: 1.5,
      bonus_points: 10,
    },
    schedule_seed: null,
    schedule_metrics: null,
    is_public: false,
    notes: null,
    created_by: null,
    updated_by: null,
    created_at: '2026-12-06T10:00:00Z',
    updated_at: '2026-12-06T10:00:00Z',
    event: null,
    game_count: 5,
    active_player_count: 20,
    rounds_total: 5,
    rounds_completed: 5,
    tables_total: 5,
    tables_scored: 5,
  },
];

vi.mock('@/lib/api', () => ({
  fetchAdmin: vi.fn(async () => ({ tournaments: SAMPLE_TOURNAMENTS })),
  showApiError: vi.fn(),
}));
vi.mock('@/lib/revalidate', () => ({ useRevalidate: () => {} }));

describe('TournamentsList', () => {
  it('renders tournaments with status, rounds progress, and public badge', async () => {
    render(
      <MemoryRouter>
        <TournamentsList />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getAllByText('Sunday Tabletop Tour').length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText('November Open').length).toBeGreaterThan(0);
    expect(screen.getAllByText('New Year Draft').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2 \/ 4 rounds/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/5 games logged/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Public').length).toBeGreaterThan(0);
  });

  it('filters by status pill and search query', async () => {
    render(
      <MemoryRouter>
        <TournamentsList />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getAllByText('Sunday Tabletop Tour').length).toBeGreaterThan(0),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Completed' }));
    expect(screen.getAllByText('November Open').length).toBeGreaterThan(0);
    expect(screen.queryByText('Sunday Tabletop Tour')).toBeNull();
    expect(screen.queryByText('New Year Draft')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByText('Sunday Tabletop Tour').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('Search tournaments'), {
      target: { value: 'draft' },
    });
    expect(screen.getAllByText('New Year Draft').length).toBeGreaterThan(0);
    expect(screen.queryByText('November Open')).toBeNull();
  });

  it('stacks public leaderboard card cleanly on narrow screens to prevent button overflow', async () => {
    render(
      <MemoryRouter>
        <TournamentsList />
      </MemoryRouter>,
    );

    const copyBtn = screen.getByRole('button', { name: 'Copy leaderboard link' });
    const card = copyBtn.closest('.fr-card');
    expect(card).not.toBeNull();
    expect(card?.className).toContain('flex-col');
    expect(card?.className).toContain('sm:flex-row');
    expect(copyBtn.className).toContain('shrink-0');
    expect(screen.getByText('Live at boardgamecompany.in/leaderboard').className).toContain('break-words');
  });
});
