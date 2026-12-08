import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TournamentDetail from './TournamentDetail';
import { DEFAULT_TABLETOP_TOUR_CONFIG } from '@/lib/tournaments';
import type { TournamentDetailPayload } from '@/lib/types';

const mockFetchAdmin = vi.fn();

vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    status: number;
    data: unknown;
    constructor(status: number, message: string, data?: unknown) {
      super(message);
      this.status = status;
      this.data = data;
    }
  },
  fetchAdmin: (...args: unknown[]) => mockFetchAdmin(...args),
  showApiError: vi.fn(),
}));
vi.mock('@/lib/revalidate', () => ({ useRevalidate: () => {} }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function makeDetail(
  status: TournamentDetailPayload['tournament']['status'] = 'in_progress',
): TournamentDetailPayload {
  return {
    tournament: {
      id: 't1',
      event_id: 'e1',
      name: 'Sunday Tabletop Tour',
      format: 'tabletop_tour',
      status,
      config: { ...DEFAULT_TABLETOP_TOUR_CONFIG },
      schedule_seed: 7,
      schedule_metrics: {
        total_tables_used: 2,
        total_copies_available: 2,
        total_table_sessions: 2,
        max_table_spread: 0,
        total_repeat_pairings: 0,
        max_pair_meetings: 1,
        solver_ms: 4,
      },
      is_public: false,
      notes: 'Prizes for top 3',
      created_by: null,
      updated_by: null,
      created_at: '2026-12-01T10:00:00Z',
      updated_at: '2026-12-01T10:00:00Z',
    },
    event: {
      id: 'e1',
      name: 'BGC Sunday Meetup',
      date: '2026-12-15T10:30:00Z',
      end_date: null,
      is_all_day: false,
      ends_at: '2026-12-15T14:30:00Z',
      venue_name: 'Indiranagar Club',
    },
    games: [
      {
        id: 'tg1',
        tournament_id: 't1',
        game_id: 'g1',
        copies: 2,
        min_players: 2,
        max_players: 4,
        scoring_type: 'individual_vp',
        display_order: 0,
        created_at: '2026-12-01T10:00:00Z',
        game: {
          id: 'g1',
          title: 'Catan',
          player_count: '3-4',
          max_players: 4,
          complexity: 'Medium',
        },
        has_scored_tables: true,
      },
    ],
    players: [
      {
        id: 'p1',
        tournament_id: 't1',
        user_id: 'u1',
        registration_id: 'reg1',
        seat_index: 1,
        display_name: 'Asha',
        phone: '9999999991',
        source: 'registration',
        is_active: true,
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
        registration_status: 'confirmed',
        is_community_host: false,
      },
      {
        id: 'p2',
        tournament_id: 't1',
        user_id: null,
        registration_id: 'reg1',
        seat_index: 2,
        display_name: 'Asha +1',
        phone: null,
        source: 'registration',
        is_active: true,
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
        registration_status: 'cancelled',
        is_community_host: false,
      },
    ],
    rounds: [
      {
        id: 'r1',
        tournament_id: 't1',
        round_number: 1,
        status: 'completed',
        tables_total: 1,
        tables_scored: 1,
        tables: [
          {
            id: 'tbl1',
            tournament_id: 't1',
            round_id: 'r1',
            round_number: 1,
            tournament_game_id: 'tg1',
            game_id: 'g1',
            game_title: 'Catan',
            scoring_type: 'individual_vp',
            table_number: 1,
            copy_number: 1,
            scored_at: '2026-12-01T12:00:00Z',
            scored_by: 'admin@bgc.in',
            notes: null,
            players: [
              {
                id: 'tp1',
                table_id: 'tbl1',
                round_id: 'r1',
                player_id: 'p1',
                display_name: 'Asha',
                is_active: true,
                raw_vp: 90,
                manual_rank: null,
                is_winner: null,
                team_label: null,
                effective_vp: 90,
                table_rank: 1,
                bonus_awarded: true,
                round_score: 90,
              },
              {
                id: 'tp2',
                table_id: 'tbl1',
                round_id: 'r1',
                player_id: 'p2',
                display_name: 'Asha +1',
                is_active: true,
                raw_vp: 30,
                manual_rank: null,
                is_winner: null,
                team_label: null,
                effective_vp: 30,
                table_rank: 2,
                bonus_awarded: false,
                round_score: 20,
              },
            ],
          },
        ],
      },
    ],
    standings: [
      {
        rank: 1,
        player_id: 'p1',
        user_id: 'u1',
        display_name: 'Asha',
        is_active: true,
        total_score: 90,
        rounds_played: 1,
        table_wins: 1,
        highest_round_score: 90,
        bonus_count: 1,
        round_scores: [
          {
            round_number: 1,
            table_id: 'tbl1',
            table_number: 1,
            tournament_game_id: 'tg1',
            game_title: 'Catan',
            scoring_type: 'individual_vp',
            table_rank: 1,
            round_score: 90,
            bonus_awarded: true,
            is_table_win: true,
            raw_vp: 90,
          },
        ],
      },
      {
        rank: 2,
        player_id: 'p2',
        user_id: null,
        display_name: 'Asha +1',
        is_active: true,
        total_score: 20,
        rounds_played: 1,
        table_wins: 0,
        highest_round_score: 20,
        bonus_count: 0,
        round_scores: [
          {
            round_number: 1,
            table_id: 'tbl1',
            table_number: 1,
            tournament_game_id: 'tg1',
            game_title: 'Catan',
            scoring_type: 'individual_vp',
            table_rank: 2,
            round_score: 20,
            bonus_awarded: false,
            is_table_win: false,
            raw_vp: 30,
          },
        ],
      },
    ],
    feasibility: {
      ok: true,
      issues: [],
      summary: { rounds: 1, active_players: 2, total_copies_available: 2 },
    },
  };
}

function renderDetail(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/tournaments/:id" element={<TournamentDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TournamentDetail', () => {
  beforeEach(() => {
    mockFetchAdmin.mockReset();
  });

  it('defaults to Rounds tab when in_progress and supports switching to Setup & Leaderboard', async () => {
    mockFetchAdmin.mockResolvedValue(makeDetail('in_progress'));
    renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByText('Sunday Tabletop Tour')).toBeInTheDocument(),
    );

    const roundsTab = screen.getByRole('tab', { name: /rounds & tables/i });
    expect(roundsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Table 1')).toBeInTheDocument();
    expect(screen.getByText('Catan')).toBeInTheDocument();

    // Toggle By Player view
    fireEvent.click(screen.getByRole('button', { name: 'By Player' }));
    expect(screen.getByLabelText('Search player schedule')).toBeInTheDocument();

    // Switch to Setup tab
    fireEvent.click(screen.getByRole('tab', { name: 'Setup' }));
    expect(screen.getByText('Ready to generate schedule')).toBeInTheDocument();
    expect(screen.getByText('Guest seat · rename')).toBeInTheDocument();
    expect(screen.getByText('Reg cancelled')).toBeInTheDocument();

    // Switch to Leaderboard tab
    fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
    expect(screen.getByText('Active Players')).toBeInTheDocument();
    expect(screen.getAllByText('Asha').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /export csv/i })).toHaveAttribute(
      'href',
      '/api/admin/tournaments/t1/export',
    );
  });

  it('defaults to Leaderboard tab when completed and Setup tab when draft', async () => {
    mockFetchAdmin.mockResolvedValueOnce(makeDetail('completed'));
    const { unmount } = renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Leaderboard' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
    unmount();

    mockFetchAdmin.mockResolvedValueOnce(makeDetail('draft'));
    renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Setup' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
  });

  it('shows Open public page and Copy link shortcuts when tournament is public', async () => {
    const publicDetail = makeDetail('completed');
    publicDetail.tournament.is_public = true;
    mockFetchAdmin.mockResolvedValue(publicDetail);
    renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByRole('link', { name: /open public page/i })).toBeInTheDocument(),
    );
    expect(screen.getByRole('link', { name: /open public page/i })).toHaveAttribute(
      'href',
      'https://boardgamecompany.in/leaderboard?tournament=t1',
    );
    expect(screen.getByRole('button', { name: /copy link/i })).toBeInTheDocument();
  });
});
