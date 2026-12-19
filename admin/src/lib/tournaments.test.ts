import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KING_OF_THE_HILL_CONFIG,
  DEFAULT_KNOCKOUT_CONFIG,
  DEFAULT_OPEN_PLAY_CONFIG,
  DEFAULT_ROUND_ROBIN_CONFIG,
  DEFAULT_SINGLE_GAME_OPEN_CONFIG,
  DEFAULT_TABLETOP_TOUR_CONFIG,
  defaultConfigForFormat,
  describeLateSeating,
  formatFourPlayerBreakdown,
  formatRoundForWhatsApp,
  formatScore,
  formatStandingsForWhatsApp,
  isScheduleStale,
  lateSeatRoundOptions,
  normalizeConfigForFormat,
  parseGamePlayerBounds,
  previewTableScores,
  SCORING_TYPE_META,
  TOURNAMENT_FORMAT_META,
  TOURNAMENT_FORMAT_ORDER,
  TOURNAMENT_STATUS_META,
  validateConfigForFormat,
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

  describe('multi-format metadata, defaults, normalization, and validation', () => {
    it('exports all 6 formats in order with accurate capabilities', () => {
      expect(TOURNAMENT_FORMAT_ORDER).toEqual([
        'tabletop_tour',
        'single_game_open',
        'round_robin',
        'king_of_the_hill',
        'open_play',
        'knockout',
      ]);
      expect(TOURNAMENT_FORMAT_META.single_game_open.singleGameOnly).toBe(true);
      expect(TOURNAMENT_FORMAT_META.knockout.singleGameOnly).toBe(true);
      expect(TOURNAMENT_FORMAT_META.king_of_the_hill.supportsSeeding).toBe(true);
      expect(TOURNAMENT_FORMAT_META.knockout.supportsSeeding).toBe(true);
      expect(TOURNAMENT_FORMAT_META.open_play.schedulingMode).toBe('ad_hoc');
      expect(TOURNAMENT_FORMAT_META.open_play.allowsScheduleGeneration).toBe(false);
      expect(TOURNAMENT_FORMAT_META.king_of_the_hill.allowsNextRound).toBe(true);
    });

    it('provides valid defaults and normalizes partial configs for all 6 formats', () => {
      for (const format of TOURNAMENT_FORMAT_ORDER) {
        const def = defaultConfigForFormat(format);
        const res = validateConfigForFormat(format, def);
        expect(res.ok).toBe(true);
      }

      // Double elimination normalizes pod_size to 2 and advance_per_table to 1
      const deNorm = normalizeConfigForFormat('knockout', {
        bracket_type: 'double_elimination',
        pod_size: 4,
        advance_per_table: 2,
      });
      expect(deNorm.pod_size).toBe(2);
      expect(deNorm.advance_per_table).toBe(1);
    });

    it('rejects invalid format-specific configs with plain-English messages', () => {
      expect(
        validateConfigForFormat('single_game_open', {
          ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
          rounds: 20,
        }).ok,
      ).toBe(false);

      expect(
        validateConfigForFormat('round_robin', {
          ...DEFAULT_ROUND_ROBIN_CONFIG,
          win_points: 1,
          draw_points: 2,
          loss_points: 0,
        }).ok,
      ).toBe(false);

      expect(
        validateConfigForFormat('king_of_the_hill', {
          ...DEFAULT_KING_OF_THE_HILL_CONFIG,
          rounds: 1,
        }).ok,
      ).toBe(false);

      expect(
        validateConfigForFormat('open_play', {
          ...DEFAULT_OPEN_PLAY_CONFIG,
          win_points: 1,
          participation_points: 1,
        }).ok,
      ).toBe(false);

      expect(
        validateConfigForFormat('knockout', {
          ...DEFAULT_KNOCKOUT_CONFIG,
          bracket_type: 'single_elimination',
          pod_size: 4,
          advance_per_table: 4,
        }).ok,
      ).toBe(false);

      expect(
        validateConfigForFormat('knockout', {
          ...DEFAULT_KNOCKOUT_CONFIG,
          bracket_type: 'double_elimination',
          pod_size: 4,
          advance_per_table: 1,
        }).ok,
      ).toBe(false);
    });
  });

  describe('multi-format previewTableScores', () => {
    it('computes Round Robin Match Points for win/loss and draws without bonus', () => {
      const winRes = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 100 },
          { player_id: 'p2', raw_vp: 20 },
        ],
        { ...DEFAULT_ROUND_ROBIN_CONFIG, scoring_mode: 'match_points', win_points: 3, draw_points: 1, loss_points: 0 },
        { format: 'round_robin' },
      );
      expect(winRes.ok).toBe(true);
      if (!winRes.ok) return;
      expect(winRes.bonus_threshold).toBeNull();
      expect(winRes.results[0]).toMatchObject({ round_score: 3, bonus_awarded: false });
      expect(winRes.results[1]).toMatchObject({ round_score: 0, bonus_awarded: false });

      const drawRes = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 45 },
          { player_id: 'p2', raw_vp: 45 },
        ],
        { ...DEFAULT_ROUND_ROBIN_CONFIG, scoring_mode: 'match_points', win_points: 3, draw_points: 1, loss_points: 0 },
        { format: 'round_robin' },
      );
      expect(drawRes.ok).toBe(true);
      if (!drawRes.ok) return;
      expect(drawRes.results[0].round_score).toBe(1);
      expect(drawRes.results[1].round_score).toBe(1);
    });

    it('computes Open Play Win Points including tied 1st place without bonus', () => {
      const res = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 50 },
          { player_id: 'p2', raw_vp: 50 },
          { player_id: 'p3', raw_vp: 20 },
        ],
        { ...DEFAULT_OPEN_PLAY_CONFIG, scoring_mode: 'win_points', win_points: 3, participation_points: 1 },
        { format: 'open_play' },
      );
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.results.map((r) => r.round_score)).toEqual([3, 3, 1]);
      expect(res.results.every((r) => !r.bonus_awarded)).toBe(true);
    });

    it('detects Knockout 1v1 VP tie at cutoff and resolves it cleanly via is_winner', () => {
      const tied = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 50 },
          { player_id: 'p2', raw_vp: 50 },
        ],
        { ...DEFAULT_KNOCKOUT_CONFIG },
        { format: 'knockout', tableMeta: { advances_count: 1 } },
      );
      expect(tied.ok).toBe(false);
      if (tied.ok) return;
      expect(tied.code).toBe('knockout_cutoff_tie');
      expect(tied.tied_player_ids).toEqual(['p1', 'p2']);
      expect(tied.slots_needed).toBe(1);

      const resolved = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 50, is_winner: true },
          { player_id: 'p2', raw_vp: 50, is_winner: false },
        ],
        { ...DEFAULT_KNOCKOUT_CONFIG },
        { format: 'knockout', tableMeta: { advances_count: 1 } },
      );
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) return;
      expect(resolved.results[0]).toMatchObject({
        player_id: 'p1',
        raw_vp: 50,
        is_winner: true,
        table_rank: 1,
        round_score: 80,
      });
      expect(resolved.results[1]).toMatchObject({
        player_id: 'p2',
        raw_vp: 50,
        is_winner: false,
        table_rank: 2,
        round_score: 20,
      });
    });

    it('detects and resolves Knockout 4-player pod cutoff tie (top 2 advance, 2nd & 3rd tied)', () => {
      const podCfg = { ...DEFAULT_KNOCKOUT_CONFIG, pod_size: 4, advance_per_table: 2 };
      const tied = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 80 },
          { player_id: 'p2', raw_vp: 50 },
          { player_id: 'p3', raw_vp: 50 },
          { player_id: 'p4', raw_vp: 20 },
        ],
        podCfg,
        { format: 'knockout', tableMeta: { advances_count: 2 } },
      );
      expect(tied.ok).toBe(false);
      if (tied.ok) return;
      expect(tied.code).toBe('knockout_cutoff_tie');
      expect(tied.tied_player_ids).toEqual(['p2', 'p3']);
      expect(tied.slots_needed).toBe(1);

      const resolved = previewTableScores(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 80 },
          { player_id: 'p2', raw_vp: 50, is_winner: false },
          { player_id: 'p3', raw_vp: 50, is_winner: true },
          { player_id: 'p4', raw_vp: 20 },
        ],
        podCfg,
        { format: 'knockout', tableMeta: { advances_count: 2 } },
      );
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) return;
      expect(resolved.results[1]).toMatchObject({ raw_vp: 50, is_winner: false, table_rank: 3, round_score: 40 });
      expect(resolved.results[2]).toMatchObject({ raw_vp: 50, is_winner: true, table_rank: 2, round_score: 60 });
    });
  });

  describe('format-aware isScheduleStale & WhatsApp formatting', () => {
    it('handles open_play, knockout waves + byes, and round_robin wave groups in isScheduleStale', () => {
      const makePlayer = (id: string, name: string) => ({
        id,
        tournament_id: 't1',
        user_id: null,
        registration_id: null,
        seat_index: null,
        display_name: name,
        phone: null,
        source: 'walk_in',
        is_active: true,
        seed: null,
        created_at: '2026-01-01',
        updated_at: '2026-01-01',
        registration_status: null,
        is_community_host: false,
      });
      const makeTp = (pid: string, name: string, tableId: string, roundId: string) => ({
        id: `tp-${pid}-${tableId}`,
        table_id: tableId,
        round_id: roundId,
        player_id: pid,
        display_name: name,
        is_active: true,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        effective_vp: null,
        table_rank: null,
        bonus_awarded: false,
        round_score: null,
      });

      // Open Play is never stale
      const openPlayDetail: TournamentDetailPayload = {
        tournament: {
          id: 't-op', event_id: 'e1', name: 'Open', format: 'open_play',
          status: 'scheduled', config: { ...DEFAULT_OPEN_PLAY_CONFIG },
          schedule_seed: null, schedule_metrics: null, is_public: false, notes: null,
          created_by: null, updated_by: null, created_at: '2026-01-01', updated_at: '2026-01-01',
        },
        event: null,
        games: [],
        players: [makePlayer('p1', 'Asha'), makePlayer('p2', 'Dev')],
        rounds: [
          {
            id: 'r1', tournament_id: 't-op', round_number: 1, status: 'completed',
            tables_total: 1, tables_scored: 1, tables: [],
          },
        ],
        standings: [],
        feasibility: { ok: true, issues: [] },
      };
      expect(isScheduleStale(openPlayDetail)).toBe(false);

      // Knockout with 1 copy running 2 matches in waves (copy_number=2 > copies=1) + 1 bye is NOT stale
      const koDetail: TournamentDetailPayload = {
        tournament: {
          id: 't-ko', event_id: 'e1', name: 'KO', format: 'knockout',
          status: 'scheduled', config: { ...DEFAULT_KNOCKOUT_CONFIG },
          schedule_seed: 1, schedule_metrics: null, is_public: false, notes: null,
          created_by: null, updated_by: null, created_at: '2026-01-01', updated_at: '2026-01-01',
        },
        event: null,
        games: [
          {
            id: 'tg1', tournament_id: 't-ko', game_id: 'g1', copies: 1,
            min_players: 2, max_players: 2, scoring_type: 'individual_vp',
            display_order: 0, created_at: '2026-01-01',
            game: { id: 'g1', title: 'Patchwork', player_count: '2', max_players: 2, complexity: 'Light' },
            has_scored_tables: false,
          },
        ],
        players: [
          makePlayer('p1', 'Asha'),
          makePlayer('p2', 'Dev'),
          makePlayer('p3', 'Kiran'),
          makePlayer('p4', 'Meera'),
          makePlayer('p5', 'Rohan'),
        ],
        rounds: [
          {
            id: 'r1', tournament_id: 't-ko', round_number: 1, status: 'pending',
            meta: {
              label: 'Quarterfinals',
              byes: [{ player_id: 'p1', reason: 'First-round bye' }],
            },
            tables_total: 2, tables_scored: 0,
            tables: [
              {
                id: 'tbl1', tournament_id: 't-ko', round_id: 'r1', round_number: 1,
                tournament_game_id: 'tg1', game_id: 'g1', game_title: 'Patchwork',
                scoring_type: 'individual_vp', table_number: 1, copy_number: 1,
                scored_at: null, scored_by: null, notes: null,
                meta: { wave: 1, physical_table: 1 },
                players: [makeTp('p2', 'Dev', 'tbl1', 'r1'), makeTp('p3', 'Kiran', 'tbl1', 'r1')],
              },
              {
                id: 'tbl2', tournament_id: 't-ko', round_id: 'r1', round_number: 1,
                tournament_game_id: 'tg1', game_id: 'g1', game_title: 'Patchwork',
                scoring_type: 'individual_vp', table_number: 2, copy_number: 2,
                scored_at: null, scored_by: null, notes: null,
                meta: { wave: 2, physical_table: 1 },
                players: [makeTp('p4', 'Meera', 'tbl2', 'r1'), makeTp('p5', 'Rohan', 'tbl2', 'r1')],
              },
            ],
          },
        ],
        standings: [],
        feasibility: { ok: true, issues: [] },
      };
      expect(isScheduleStale(koDetail)).toBe(false);
    });

    it('formats WhatsApp round & standings with custom labels, hill crown, byes, and format stats', () => {
      const round: TournamentRoundRecord = {
        id: 'r1',
        tournament_id: 't1',
        round_number: 1,
        status: 'pending',
        meta: {
          label: 'Semifinals',
          byes: [{ player_id: 'p3', reason: 'First-round bye' }],
        },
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
            game_title: 'Azul',
            scoring_type: 'individual_vp',
            table_number: 1,
            copy_number: 1,
            scored_at: null,
            scored_by: null,
            notes: null,
            meta: { is_hill: true },
            players: [
              {
                id: 'tp1', table_id: 'tbl1', round_id: 'r1', player_id: 'p1',
                display_name: 'Asha', is_active: true, raw_vp: null, manual_rank: null,
                is_winner: null, team_label: null, effective_vp: null, table_rank: null,
                bonus_awarded: false, round_score: null,
              },
            ],
          },
        ],
      };

      const msg = formatRoundForWhatsApp('Hill Cup', round, {
        playersById: new Map([['p3', 'Kiran']]),
      });
      expect(msg).toContain('*Hill Cup — Semifinals*');
      expect(msg).toContain('*👑 Table 1 · Azul*');
      expect(msg).toContain('*Byes:* Kiran');

      const koStandings: StandingRow[] = [
        {
          rank: 1, player_id: 'p1', user_id: null, display_name: 'Asha', is_active: true,
          total_score: 160, rounds_played: 2, table_wins: 2, highest_round_score: 80,
          bonus_count: 0, round_scores: [], losses: 0,
          elimination_status: 'champion', eliminated_round_label: 'Champion',
        },
      ];
      const koMsg = formatStandingsForWhatsApp('Knockout Cup', koStandings, 2, 2, {
        format: 'knockout',
      });
      expect(koMsg).toContain('🥇 Asha — *Champion* (2W–0L)');

      const opStandings: StandingRow[] = [
        {
          rank: 1, player_id: 'p1', user_id: null, display_name: 'Asha', is_active: true,
          total_score: 9, rounds_played: 4, table_wins: 3, highest_round_score: 3,
          bonus_count: 0, round_scores: [], qualified: true, tiebreaker_label: 'Best 3 of 4',
        },
      ];
      const opMsg = formatStandingsForWhatsApp('Convention Open', opStandings, 0, 0, {
        format: 'open_play',
        tablesScored: 12,
      });
      expect(opMsg).toContain('(12 games logged)');
      expect(opMsg).toContain('Best 3 of 4');
    });
  });
});

describe('late joiners in a running Tabletop Tour', () => {
  function detailWith(format: string, scoredPerRound: number[]): TournamentDetailPayload {
    return {
      tournament: { format },
      rounds: scoredPerRound.map((scored, i) => ({
        id: `r${i + 1}`,
        round_number: i + 1,
        tables_total: 2,
        tables_scored: scored,
        tables: [],
      })),
    } as unknown as TournamentDetailPayload;
  }

  it('offers the rounds after the last one with any score', () => {
    expect(lateSeatRoundOptions(detailWith('tabletop_tour', [2, 1, 0, 0]))).toEqual([3, 4]);
    expect(lateSeatRoundOptions(detailWith('tabletop_tour', [2, 2, 2]))).toEqual([]);
  });

  it('offers nothing before the start or for other formats', () => {
    expect(lateSeatRoundOptions(detailWith('tabletop_tour', [0, 0]))).toEqual([]);
    expect(lateSeatRoundOptions(detailWith('king_of_the_hill', [2, 0]))).toEqual([]);
  });

  it('describes where a single late joiner sits and which rounds count as 0', () => {
    const { summary, warnings } = describeLateSeating({
      from_round: 3,
      players: [
        {
          player_id: 'p9',
          display_name: 'Priya',
          seats: [
            { round_number: 3, table_id: 't3', table_number: 2, tournament_game_id: 'g', game_title: 'Azul' },
          ],
          full_rounds: [4],
        },
      ],
    });
    expect(summary).toBe('Added Priya · seated R3 T2. Rounds 1–2 count as 0.');
    expect(warnings).toEqual([
      'No open seat for Priya in Round 4 — every table was full, so that round counts as 0.',
    ]);
  });

  it('warns when every round has already started', () => {
    const { warnings } = describeLateSeating({
      from_round: null,
      players: [{ player_id: 'p9', display_name: 'Priya', seats: [], full_rounds: [] }],
    });
    expect(warnings[0]).toMatch(/Every round has already started/);
  });
});
