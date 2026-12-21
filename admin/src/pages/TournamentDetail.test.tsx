import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TournamentDetail from './TournamentDetail';
import {
  DEFAULT_KING_OF_THE_HILL_CONFIG,
  DEFAULT_KNOCKOUT_CONFIG,
  DEFAULT_OPEN_PLAY_CONFIG,
  DEFAULT_TABLETOP_TOUR_CONFIG,
} from '@/lib/tournaments';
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

  it('supports Next Round CTA and Undo latest round for King of the Hill', async () => {
    const kothDetail = makeDetail('in_progress');
    kothDetail.tournament.format = 'king_of_the_hill';
    kothDetail.tournament.config = { ...DEFAULT_KING_OF_THE_HILL_CONFIG, seeding: 'manual' };
    kothDetail.rounds[0].tables[0].meta = { is_hill: true };
    kothDetail.next_round = { available: true, label: 'Round 2' };
    kothDetail.undo_last_round_available = true;

    const afterNext = makeDetail('in_progress');
    afterNext.tournament.format = 'king_of_the_hill';
    afterNext.tournament.config = { ...DEFAULT_KING_OF_THE_HILL_CONFIG, seeding: 'manual' };
    afterNext.rounds.push({
      ...afterNext.rounds[0],
      id: 'r2',
      round_number: 2,
      status: 'pending',
      meta: { label: 'Round 2' },
      tables_total: 1,
      tables_scored: 0,
      tables: [
        {
          ...afterNext.rounds[0].tables[0],
          id: 'tbl2',
          round_id: 'r2',
          round_number: 2,
          scored_at: null,
          scored_by: null,
          meta: { is_hill: true, movements: { p1: 'stayed', p2: 'promoted' } },
        },
      ],
    });
    afterNext.next_round = { available: false, label: 'Round 3', reason: 'Score all tables in Round 2 first.' };
    afterNext.undo_last_round_available = true;

    mockFetchAdmin
      .mockResolvedValueOnce(kothDetail)
      .mockResolvedValueOnce(afterNext);

    renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByText(/Table 1 · The Hill/)).toBeInTheDocument(),
    );

    const startNextBtn = screen.getByRole('button', { name: /start round 2/i });
    fireEvent.click(startNextBtn);

    await waitFor(() => expect(mockFetchAdmin).toHaveBeenCalledTimes(2));
    expect(mockFetchAdmin.mock.calls[1][0]).toBe('/api/admin/tournaments/t1/rounds/next');
    expect(screen.getByText('↑ Up')).toBeInTheDocument();

    // Switch to Setup tab and verify manual seeding badges & reorder
    mockFetchAdmin.mockResolvedValueOnce(afterNext);
    fireEvent.click(screen.getByRole('tab', { name: 'Setup' }));
    expect(screen.getByTitle('Seed #1')).toHaveTextContent('#1');
    expect(screen.getByTitle('Seed #2')).toHaveTextContent('#2');
    fireEvent.click(screen.getByRole('button', { name: /move asha seed down/i }));
    await waitFor(() => expect(mockFetchAdmin).toHaveBeenCalledTimes(3));
    expect(mockFetchAdmin.mock.calls[2][0]).toBe('/api/admin/tournaments/t1/players/seeds');
    expect(JSON.parse(mockFetchAdmin.mock.calls[2][1].body as string)).toEqual({
      player_ids: ['p2', 'p1'],
    });
  });

  it('renders Open Play Games Log and logs a finished game end-to-end', async () => {
    const opDetail = makeDetail('in_progress');
    opDetail.tournament.format = 'open_play';
    opDetail.tournament.config = { ...DEFAULT_OPEN_PLAY_CONFIG, min_games_to_qualify: 3 };
    opDetail.rounds = [];
    opDetail.standings[0].qualified = false;
    opDetail.standings[0].tiebreaker_label = 'Needs 2 more';

    const afterLog = makeDetail('in_progress');
    afterLog.tournament.format = 'open_play';
    afterLog.tournament.config = { ...DEFAULT_OPEN_PLAY_CONFIG, min_games_to_qualify: 3 };

    mockFetchAdmin
      .mockResolvedValueOnce(opDetail)
      .mockResolvedValueOnce(afterLog);

    renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /games log/i })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );

    // Open Log a Game modal
    fireEvent.click(screen.getByRole('button', { name: /log a game/i }));
    expect(screen.getByText('Log a finished game')).toBeInTheDocument();

    // Select both players
    fireEvent.click(screen.getByRole('button', { name: 'Asha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Asha +1' }));

    // Enter VPs and save
    fireEvent.change(screen.getByLabelText('Asha VP'), { target: { value: '75' } });
    fireEvent.change(screen.getByLabelText('Asha +1 VP'), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: /save game/i }));

    await waitFor(() => expect(mockFetchAdmin).toHaveBeenCalledTimes(2));
    expect(mockFetchAdmin.mock.calls[1][0]).toBe('/api/admin/tournaments/t1/open-play/tables');

    // Switch to Leaderboard tab and verify Open Play KPIs
    fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
    expect(screen.getByText('Games Logged')).toBeInTheDocument();
  });

  it('defaults Knockout tournaments to Bracket view and opens score sheet on match click', async () => {
    const koDetail = makeDetail('in_progress');
    koDetail.tournament.format = 'knockout';
    koDetail.tournament.config = { ...DEFAULT_KNOCKOUT_CONFIG };
    koDetail.rounds[0].meta = {
      label: 'Semifinals',
      bracket_size: 4,
      total_wb_rounds: 2,
      byes: [],
    };
    koDetail.rounds[0].tables[0].meta = {
      bracket: 'winners',
      match_id: 'W-R1-M1',
      match_index: 0,
      bracket_round: 1,
      advances_count: 1,
      slot_order: ['p1', 'p2'],
    };
    koDetail.standings[0].elimination_status = 'active';

    mockFetchAdmin.mockResolvedValue(koDetail);
    renderDetail('/tournaments/t1');

    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /bracket & matches/i })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );

    expect(screen.getByTestId('knockout-se-bracket')).toBeInTheDocument();
    const matchBtn = screen.getByTestId('bracket-match-W-R1-M1');
    fireEvent.click(matchBtn);

    // TableScoreSheet opens
    expect(screen.getByText(/top 1 advances/i)).toBeInTheDocument();
  });

  it('shows Host overlaps metric badge on Setup and Host badges on table cards when 2+ community hosts are active', async () => {
    const tourDetail = makeDetail('scheduled');
    tourDetail.tournament.schedule_metrics = {
      ...tourDetail.tournament.schedule_metrics!,
      host_co_seatings: 0,
    };
    tourDetail.players[0].is_community_host = true;
    tourDetail.players[1].is_community_host = true;
    tourDetail.rounds[0].tables[0].players[0].is_community_host = true;
    tourDetail.rounds[0].tables[0].players[1].is_community_host = true;

    mockFetchAdmin.mockResolvedValueOnce(tourDetail);
    renderDetail('/tournaments/t1');

    // Rounds tab renders Host badges on the table card
    await waitFor(() => expect(screen.getAllByText('Host')).toHaveLength(2));

    // Setup tab renders the Host overlaps metric badge
    fireEvent.click(screen.getByRole('tab', { name: 'Setup' }));
    expect(screen.getByText('Host overlaps: 0')).toBeInTheDocument();
  });
});
