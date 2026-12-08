import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TABLETOP_TOUR_CONFIG,
  formatFourPlayerBreakdown,
  formatRoundForWhatsApp,
  formatScore,
  formatStandingsForWhatsApp,
  isScheduleStale,
  parseGamePlayerBounds,
  previewTableScores,
  SCORING_TYPE_META,
  TOURNAMENT_FORMAT_META,
  TOURNAMENT_STATUS_META,
} from './tournaments';
import type { StandingRow, TournamentDetailPayload, TournamentRoundRecord } from './types';

describe('tournaments helpers', () => {
  it('defines metadata for all 5 scoring types, format, and statuses', () => {
    expect(Object.keys(SCORING_TYPE_META)).toEqual([
      'individual_vp',
      'individual_rank',
      'single_winner',
      'team_vp',
      'team_win_loss',
    ]);
    expect(TOURNAMENT_FORMAT_META.tabletop_tour.label).toBe('Tabletop Tour');
    expect(TOURNAMENT_STATUS_META.in_progress.label).toBe('In Progress');
  });

  it('formats scores trimming trailing zeroes and handles nullish', () => {
    expect(formatScore(80)).toBe('80');
    expect(formatScore(42.5)).toBe('42.5');
    expect(formatScore(33.3333)).toBe('33.33');
    expect(formatScore(-0)).toBe('0');
    expect(formatScore(null)).toBe('—');
    expect(formatScore(undefined)).toBe('—');
    expect(formatScore(Number.NaN)).toBe('—');
  });

  it('formats live 4-player scoring breakdown preview', () => {
    expect(formatFourPlayerBreakdown(DEFAULT_TABLETOP_TOUR_CONFIG)).toBe(
      '1st: 80 · 2nd: 60 · 3rd: 40 · 4th: 20 · Bonus: +10 at ≥ 1.5× avg',
    );
  });

  it('parses library game player bounds cleanly with min >= 2', () => {
    expect(parseGamePlayerBounds('3-4', 4)).toEqual({ min: 3, max: 4 });
    expect(parseGamePlayerBounds('1-5', 5)).toEqual({ min: 2, max: 5 });
    expect(parseGamePlayerBounds('2–6', null)).toEqual({ min: 2, max: 6 });
    expect(parseGamePlayerBounds('2 to 5', 5)).toEqual({ min: 2, max: 5 });
    expect(parseGamePlayerBounds('4', 4)).toEqual({ min: 4, max: 4 });
    expect(parseGamePlayerBounds('2+', 8)).toEqual({ min: 2, max: 8 });
    expect(parseGamePlayerBounds(null, 5)).toEqual({ min: 2, max: 5 });
    expect(parseGamePlayerBounds(null, null)).toEqual({ min: 2, max: 4 });
  });

  describe('previewTableScores', () => {
    it('mirrors individual_vp scoring with ties and 1.5x average bonus', () => {
      const res = previewTableScores('individual_vp', [
        { player_id: 'p1', raw_vp: 90 },
        { player_id: 'p2', raw_vp: 40 },
        { player_id: 'p3', raw_vp: 40 },
        { player_id: 'p4', raw_vp: 30 },
      ]);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // sum = 200, avg = 50, threshold = 75 -> p1 (90) earns +10 bonus
      expect(res.average_vp).toBe(50);
      expect(res.bonus_threshold).toBe(75);
      expect(res.results[0]).toMatchObject({
        player_id: 'p1',
        table_rank: 1,
        bonus_awarded: true,
        round_score: 90,
      });
      // p2 and p3 tie for 2.5 -> 20 + (2.5 - 4)*60 / -3 = 50
      expect(res.results[1]).toMatchObject({
        player_id: 'p2',
        table_rank: 2.5,
        bonus_awarded: false,
        round_score: 50,
      });
      expect(res.results[2]).toMatchObject({
        player_id: 'p3',
        table_rank: 2.5,
        round_score: 50,
      });
      expect(res.results[3]).toMatchObject({
        player_id: 'p4',
        table_rank: 4,
        round_score: 20,
      });
    });

    it('mirrors individual_rank with ties and synthetic VP bonus check', () => {
      const res = previewTableScores('individual_rank', [
        { player_id: 'p1', manual_rank: 1 },
        { player_id: 'p2', manual_rank: 2 },
        { player_id: 'p3', manual_rank: 2 },
        { player_id: 'p4', manual_rank: 4 },
      ]);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // n=4 -> synthetic VPs: [4, 2.5, 2.5, 1], avg = 2.5, 1.5*2.5 = 3.75 -> p1 gets bonus!
      expect(res.average_vp).toBe(2.5);
      expect(res.bonus_threshold).toBe(3.75);
      expect(res.results[0]).toMatchObject({
        table_rank: 1,
        effective_vp: 4,
        bonus_awarded: true,
        round_score: 90,
      });
      expect(res.results[1]).toMatchObject({
        table_rank: 2.5,
        effective_vp: 2.5,
        bonus_awarded: false,
        round_score: 50,
      });
    });

    it('mirrors single_winner scoring (4 players: winner 80, losers 40)', () => {
      const res = previewTableScores('single_winner', [
        { player_id: 'p1', is_winner: true },
        { player_id: 'p2', is_winner: false },
        { player_id: 'p3', is_winner: false },
        { player_id: 'p4', is_winner: false },
      ]);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.average_vp).toBeNull();
      expect(res.results[0]).toMatchObject({ table_rank: 1, round_score: 80, bonus_awarded: false });
      expect(res.results[1]).toMatchObject({ table_rank: 3, round_score: 40, bonus_awarded: false });
    });

    it('mirrors team_vp with team labels and fractional ranks', () => {
      const res = previewTableScores('team_vp', [
        { player_id: 'p1', raw_vp: 60, team_label: 'Team 1' },
        { player_id: 'p2', raw_vp: 60, team_label: 'Team 1' },
        { player_id: 'p3', raw_vp: 30, team_label: 'Team 2' },
        { player_id: 'p4', raw_vp: 30, team_label: 'Team 2' },
      ]);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      // ranks: 1.5, 1.5, 3.5, 3.5 -> base scores 70, 70, 30, 30
      expect(res.results[0]).toMatchObject({
        team_label: 'Team 1',
        table_rank: 1.5,
        round_score: 70,
        bonus_awarded: false,
      });
      expect(res.results[2]).toMatchObject({
        team_label: 'Team 2',
        table_rank: 3.5,
        round_score: 30,
      });
    });

    it('mirrors team_win_loss scoring (2v2: winners 80, losers 20)', () => {
      const res = previewTableScores('team_win_loss', [
        { player_id: 'p1', is_winner: true },
        { player_id: 'p2', is_winner: true },
        { player_id: 'p3', is_winner: false },
        { player_id: 'p4', is_winner: false },
      ]);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.results[0]).toMatchObject({ table_rank: 1.5, round_score: 80 });
      expect(res.results[2]).toMatchObject({ table_rank: 3.5, round_score: 20 });
    });

    it('rejects incomplete or invalid inputs with clear messages', () => {
      expect(
        previewTableScores('single_winner', [
          { player_id: 'p1', is_winner: false },
          { player_id: 'p2', is_winner: false },
        ]).ok,
      ).toBe(false);
      expect(
        previewTableScores('team_win_loss', [
          { player_id: 'p1', is_winner: true },
          { player_id: 'p2', is_winner: true },
        ]).ok,
      ).toBe(false);
    });
  });

  it('formats round and standings text cleanly for WhatsApp', () => {
    const round: TournamentRoundRecord = {
      id: 'r1',
      tournament_id: 't1',
      round_number: 1,
      status: 'scheduled',
      tables_total: 1,
      tables_scored: 0,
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
          scored_at: null,
          scored_by: null,
          notes: null,
          players: [
            {
              id: 'tp1', table_id: 'tbl1', round_id: 'r1', player_id: 'p1',
              display_name: 'Asha', is_active: true, raw_vp: null, manual_rank: null,
              is_winner: null, team_label: null, effective_vp: null, table_rank: null,
              bonus_awarded: false, round_score: null,
            },
            {
              id: 'tp2', table_id: 'tbl1', round_id: 'r1', player_id: 'p2',
              display_name: 'Dev', is_active: true, raw_vp: null, manual_rank: null,
              is_winner: null, team_label: null, effective_vp: null, table_rank: null,
              bonus_awarded: false, round_score: null,
            },
          ],
        },
      ],
    };

    const roundMsg = formatRoundForWhatsApp('Sunday Tour', round);
    expect(roundMsg).toContain('*Sunday Tour — Round 1*');
    expect(roundMsg).toContain('*Table 1 · Catan*');
    expect(roundMsg).toContain('• Asha');
    expect(roundMsg).toContain('• Dev');

    const standings: StandingRow[] = [
      {
        rank: 1, player_id: 'p1', user_id: null, display_name: 'Asha', is_active: true,
        total_score: 170, rounds_played: 2, table_wins: 2, highest_round_score: 90,
        bonus_count: 1, round_scores: [],
      },
      {
        rank: 2, player_id: 'p2', user_id: null, display_name: 'Dev', is_active: true,
        total_score: 100.5, rounds_played: 2, table_wins: 0, highest_round_score: 60.5,
        bonus_count: 0, round_scores: [],
      },
    ];
    const standingsMsg = formatStandingsForWhatsApp('Sunday Tour', standings, 2, 3);
    expect(standingsMsg).toContain('Standings (2/3 rounds)');
    expect(standingsMsg).toContain('🥇 Asha — *170 pts* (2W, 1★)');
    expect(standingsMsg).toContain('🥈 Dev — *100.5 pts*');
  });

  it('detects stale schedules only when status is scheduled and roster/games diverge', () => {
    const baseDetail: TournamentDetailPayload = {
      tournament: {
        id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour',
        status: 'scheduled', config: { ...DEFAULT_TABLETOP_TOUR_CONFIG },
        schedule_seed: 42, schedule_metrics: null, is_public: false, notes: null,
        created_by: null, updated_by: null, created_at: '2026-01-01', updated_at: '2026-01-01',
      },
      event: null,
      games: [
        {
          id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1,
          min_players: 2, max_players: 4, scoring_type: 'individual_vp',
          display_order: 0, created_at: '2026-01-01',
          game: { id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4, complexity: 'Light' },
          has_scored_tables: false,
        },
      ],
      players: [
        {
          id: 'p1', tournament_id: 't1', user_id: null, registration_id: null, seat_index: null,
          display_name: 'Asha', phone: null, source: 'manual', is_active: true,
          created_at: '2026-01-01', updated_at: '2026-01-01',
          registration_status: null, is_community_host: false,
        },
        {
          id: 'p2', tournament_id: 't1', user_id: null, registration_id: null, seat_index: null,
          display_name: 'Dev', phone: null, source: 'manual', is_active: true,
          created_at: '2026-01-01', updated_at: '2026-01-01',
          registration_status: null, is_community_host: false,
        },
      ],
      rounds: [
        {
          id: 'r1', tournament_id: 't1', round_number: 1, status: 'scheduled',
          tables_total: 1, tables_scored: 0,
          tables: [
            {
              id: 'tbl1', tournament_id: 't1', round_id: 'r1', round_number: 1,
              tournament_game_id: 'tg1', game_id: 'g1', game_title: 'Azul',
              scoring_type: 'individual_vp', table_number: 1, copy_number: 1,
              scored_at: null, scored_by: null, notes: null,
              players: [
                {
                  id: 'tp1', table_id: 'tbl1', round_id: 'r1', player_id: 'p1',
                  display_name: 'Asha', is_active: true, raw_vp: null, manual_rank: null,
                  is_winner: null, team_label: null, effective_vp: null, table_rank: null,
                  bonus_awarded: false, round_score: null,
                },
                {
                  id: 'tp2', table_id: 'tbl1', round_id: 'r1', player_id: 'p2',
                  display_name: 'Dev', is_active: true, raw_vp: null, manual_rank: null,
                  is_winner: null, team_label: null, effective_vp: null, table_rank: null,
                  bonus_awarded: false, round_score: null,
                },
              ],
            },
          ],
        },
      ],
      standings: [],
      feasibility: { ok: true, issues: [] },
    };

    expect(isScheduleStale(baseDetail)).toBe(false);

    // Adding a third active player makes the schedule stale
    const withNewPlayer: TournamentDetailPayload = {
      ...baseDetail,
      players: [
        ...baseDetail.players,
        { ...baseDetail.players[0], id: 'p3', display_name: 'Kiran' },
      ],
    };
    expect(isScheduleStale(withNewPlayer)).toBe(true);

    // In-progress tournaments are not flagged as stale
    const inProgress: TournamentDetailPayload = {
      ...withNewPlayer,
      tournament: { ...baseDetail.tournament, status: 'in_progress' },
    };
    expect(isScheduleStale(inProgress)).toBe(false);
  });
});
