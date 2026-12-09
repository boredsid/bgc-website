import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TableScoreSheet } from './TableScoreSheet';
import {
  DEFAULT_KNOCKOUT_CONFIG,
  DEFAULT_ROUND_ROBIN_CONFIG,
  DEFAULT_TABLETOP_TOUR_CONFIG,
} from '@/lib/tournaments';
import type { ScoringType, TournamentTableRecord } from '@/lib/types';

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

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

function makeTable(scoringType: ScoringType, scored = false): TournamentTableRecord {
  return {
    id: 'tbl-1',
    tournament_id: 'tour-1',
    round_id: 'r-1',
    round_number: 1,
    tournament_game_id: 'tg-1',
    game_id: 'g-1',
    game_title: 'Catan',
    scoring_type: scoringType,
    table_number: 2,
    copy_number: 1,
    scored_at: scored ? '2026-12-01T10:00:00Z' : null,
    scored_by: scored ? 'admin@bgc.in' : null,
    notes: null,
    players: [
      {
        id: 'row-1', table_id: 'tbl-1', round_id: 'r-1', player_id: 'p1',
        display_name: 'Asha', is_active: true, raw_vp: null, manual_rank: null,
        is_winner: null, team_label: null, effective_vp: null, table_rank: null,
        bonus_awarded: false, round_score: null,
      },
      {
        id: 'row-2', table_id: 'tbl-1', round_id: 'r-1', player_id: 'p2',
        display_name: 'Dev', is_active: true, raw_vp: null, manual_rank: null,
        is_winner: null, team_label: null, effective_vp: null, table_rank: null,
        bonus_awarded: false, round_score: null,
      },
      {
        id: 'row-3', table_id: 'tbl-1', round_id: 'r-1', player_id: 'p3',
        display_name: 'Kiran', is_active: true, raw_vp: null, manual_rank: null,
        is_winner: null, team_label: null, effective_vp: null, table_rank: null,
        bonus_awarded: false, round_score: null,
      },
      {
        id: 'row-4', table_id: 'tbl-1', round_id: 'r-1', player_id: 'p4',
        display_name: 'Meera', is_active: true, raw_vp: null, manual_rank: null,
        is_winner: null, team_label: null, effective_vp: null, table_rank: null,
        bonus_awarded: false, round_score: null,
      },
    ],
  };
}

describe('TableScoreSheet', () => {
  beforeEach(() => {
    mockFetchAdmin.mockReset();
    mockFetchAdmin.mockResolvedValue({ tournament: { id: 'tour-1' } });
  });

  it('previews live average, bonus threshold, and round scores for individual_vp and saves', async () => {
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={makeTable('individual_vp')}
        config={{ ...DEFAULT_TABLETOP_TOUR_CONFIG }}
        onOpenChange={onOpenChange}
        onSaved={onSaved}
      />,
    );

    const saveBtn = screen.getByRole('button', { name: /save scores/i });
    expect(saveBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Asha VP'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Dev VP'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Kiran VP'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Meera VP'), { target: { value: '30' } });

    expect(screen.getByTestId('live-summary-bar')).toHaveTextContent('50');
    expect(screen.getByTestId('live-summary-bar')).toHaveTextContent('75');
    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('90');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('50');
    expect(screen.getByTestId('preview-score-p4')).toHaveTextContent('20');
    expect(saveBtn).not.toBeDisabled();

    fireEvent.click(saveBtn);
    await waitFor(() => expect(mockFetchAdmin).toHaveBeenCalledTimes(1));
    expect(mockFetchAdmin.mock.calls[0][0]).toBe(
      '/api/admin/tournaments/tour-1/tables/tbl-1/scores',
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('supports single-tap winner selection for single_winner scoring', () => {
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={makeTable('single_winner')}
        config={{ ...DEFAULT_TABLETOP_TOUR_CONFIG }}
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /save scores/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /asha/i }));
    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('80 pts');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('40 pts');
    expect(screen.getByRole('button', { name: /save scores/i })).not.toBeDisabled();
  });

  it('supports ties and live fractional-rank notice for individual_rank', () => {
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={makeTable('individual_rank')}
        config={{ ...DEFAULT_TABLETOP_TOUR_CONFIG }}
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const pickRank = (name: string, rank: string) => {
      const group = screen.getByRole('group', { name: `Rank for ${name}` });
      const btns = Array.from(group.querySelectorAll('button'));
      const target = btns.find((b) => b.textContent === rank);
      expect(target).toBeTruthy();
      fireEvent.click(target!);
    };

    pickRank('Asha', '1');
    pickRank('Dev', '2');
    pickRank('Kiran', '2');
    pickRank('Meera', '4');

    expect(screen.getByText(/tie detected/i)).toBeInTheDocument();
    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('90');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('50');
    expect(screen.getByTestId('preview-score-p4')).toHaveTextContent('20');
  });

  it('syncs team VPs across teammates in By Team mode for team_vp', () => {
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={makeTable('team_vp')}
        config={{ ...DEFAULT_TABLETOP_TOUR_CONFIG }}
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText('Team 1 VP'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Team 2 VP'), { target: { value: '30' } });

    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('70');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('70');
    expect(screen.getByTestId('preview-score-p3')).toHaveTextContent('30');
    expect(screen.getByTestId('preview-score-p4')).toHaveTextContent('30');
  });

  it('validates 1..n-1 winners in team_win_loss mode', () => {
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={makeTable('team_win_loss')}
        config={{ ...DEFAULT_TABLETOP_TOUR_CONFIG }}
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const saveBtn = screen.getByRole('button', { name: /save scores/i });
    expect(saveBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: /asha/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /dev/i }));

    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('80 pts');
    expect(screen.getByTestId('preview-score-p3')).toHaveTextContent('20 pts');
    expect(saveBtn).not.toBeDisabled();

    // Selecting all 4 players disables Save
    fireEvent.click(screen.getByRole('checkbox', { name: /kiran/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /meera/i }));
    expect(saveBtn).toBeDisabled();
  });

  it('shows inline Knockout VP tiebreaker picker and saves resolved tiebreaker preserving raw_vp', async () => {
    const twoPlayerTable: TournamentTableRecord = {
      ...makeTable('individual_vp'),
      players: makeTable('individual_vp').players.slice(0, 2),
      meta: { advances_count: 1, bracket: 'winners', match_id: 'W-R1-M1' },
    };
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={twoPlayerTable}
        config={{ ...DEFAULT_KNOCKOUT_CONFIG }}
        format="knockout"
        roundLabel="Semifinals"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const saveBtn = screen.getByRole('button', { name: /save scores/i });
    fireEvent.change(screen.getByLabelText('Asha VP'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Dev VP'), { target: { value: '50' } });

    // Cutoff tie disables Save and renders tiebreaker picker
    expect(screen.getByTestId('knockout-tiebreaker-box')).toBeInTheDocument();
    expect(saveBtn).toBeDisabled();

    // Tap Asha as tiebreaker winner -> enables Save and resolves scores
    const tbGroup = screen.getByRole('group', { name: /pick tiebreaker winner/i });
    const ashaBtn = Array.from(tbGroup.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Asha'),
    );
    expect(ashaBtn).toBeTruthy();
    fireEvent.click(ashaBtn!);

    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('80');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('20');
    expect(saveBtn).not.toBeDisabled();

    fireEvent.click(saveBtn);
    await waitFor(() => expect(mockFetchAdmin).toHaveBeenCalledTimes(1));
    const payload = JSON.parse(mockFetchAdmin.mock.calls[0][1].body as string);
    expect(payload.entries).toEqual([
      { player_id: 'p1', raw_vp: 50, is_winner: true },
      { player_id: 'p2', raw_vp: 50, is_winner: false },
    ]);
  });

  it('previews Round Robin Match Points for win/loss and draw', () => {
    const twoPlayerTable: TournamentTableRecord = {
      ...makeTable('individual_vp'),
      players: makeTable('individual_vp').players.slice(0, 2),
    };
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={twoPlayerTable}
        config={{
          ...DEFAULT_ROUND_ROBIN_CONFIG,
          scoring_mode: 'match_points',
          win_points: 3,
          draw_points: 1,
          loss_points: 0,
        }}
        format="round_robin"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    expect(screen.getByTestId('live-summary-bar')).toHaveTextContent('Match Points');
    fireEvent.change(screen.getByLabelText('Asha VP'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Dev VP'), { target: { value: '40' } });
    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('3');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('0');

    // Change Dev to 60 -> draw -> 1 each
    fireEvent.change(screen.getByLabelText('Dev VP'), { target: { value: '60' } });
    expect(screen.getByTestId('preview-score-p1')).toHaveTextContent('1');
    expect(screen.getByTestId('preview-score-p2')).toHaveTextContent('1');
  });

  it('displays an inline alert when saving is blocked by downstream_round_exists (409)', async () => {
    const { ApiError } = await import('@/lib/api');
    mockFetchAdmin.mockRejectedValueOnce(
      new ApiError(409, 'Undo Round 2 first to edit Round 1 scores.', {
        code: 'downstream_round_exists',
        error: 'Undo Round 2 first to edit Round 1 scores.',
      }),
    );

    const twoPlayerTable: TournamentTableRecord = {
      ...makeTable('single_winner', true),
      players: makeTable('single_winner', true).players.slice(0, 2),
    };
    render(
      <TableScoreSheet
        open
        tournamentId="tour-1"
        table={twoPlayerTable}
        config={{ ...DEFAULT_KNOCKOUT_CONFIG }}
        format="knockout"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: /asha/i }));
    fireEvent.click(screen.getByRole('button', { name: /save scores/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Undo Round 2 first to edit Round 1 scores.',
      ),
    );
  });
});
