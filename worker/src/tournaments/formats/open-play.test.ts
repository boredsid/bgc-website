import { describe, expect, it } from 'vitest';
import type { StandingsScoreRecord } from '../scoring';
import type {
  OpenPlayConfig,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';
import {
  DEFAULT_OPEN_PLAY_CONFIG,
  normalizeOpenPlayConfig,
  openPlayPlugin,
  validateOpenPlayConfig,
} from './open-play';

function makePlayers(count: number, inactiveCount = 0): TournamentPlayerInput[] {
  const list: TournamentPlayerInput[] = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `p${String(i).padStart(2, '0')}`,
      display_name: `Player ${String(i).padStart(2, '0')}`,
      is_active: true,
    });
  }
  for (let j = 1; j <= inactiveCount; j++) {
    list.push({
      id: `inactive_${j}`,
      display_name: `Inactive ${j}`,
      is_active: false,
    });
  }
  return list;
}

function makeGame(
  idx: number,
  opts: Partial<TournamentGameInput> & {
    min_players: number;
    max_players: number;
    copies: number;
  },
): TournamentGameInput {
  return {
    id: opts.id ?? `tg_${idx}`,
    game_id: opts.game_id ?? `game_${idx}`,
    title: opts.title ?? `Game ${idx}`,
    copies: opts.copies,
    min_players: opts.min_players,
    max_players: opts.max_players,
    scoring_type: opts.scoring_type ?? 'individual_vp',
    display_order: opts.display_order ?? idx,
  };
}

describe('openPlayPlugin — metadata & config', () => {
  it('exposes ad-hoc capabilities and default config', () => {
    expect(openPlayPlugin.format).toBe('open_play');
    expect(openPlayPlugin.label).toBe('Open Play');
    expect(openPlayPlugin.schedulingMode).toBe('ad_hoc');
    expect(openPlayPlugin.allowsScheduleGeneration).toBe(false);
    expect(openPlayPlugin.allowsNextRound).toBe(false);
    expect(openPlayPlugin.allowsPlayerSwap).toBe(false);
    expect(openPlayPlugin.supportsSeeding).toBe(false);

    const def = openPlayPlugin.defaultConfig();
    expect(def).toEqual(DEFAULT_OPEN_PLAY_CONFIG);
    expect(def).not.toBe(DEFAULT_OPEN_PLAY_CONFIG);
  });

  it('validates config rules and rejects invalid inputs', () => {
    expect(validateOpenPlayConfig(undefined)).toEqual({
      ok: true,
      config: DEFAULT_OPEN_PLAY_CONFIG,
    });
    expect(validateOpenPlayConfig(null)).toEqual({
      ok: true,
      config: DEFAULT_OPEN_PLAY_CONFIG,
    });
    expect(validateOpenPlayConfig('nope').ok).toBe(false);
    expect(validateOpenPlayConfig([]).ok).toBe(false);

    expect(
      validateOpenPlayConfig({
        scoring_mode: 'win_points',
        win_points: 5,
        participation_points: 0,
        best_k_games: 3,
        min_games_to_qualify: 2,
        allow_repeat_games: false,
        min_score: 10,
        max_score: 90,
        bonus_multiplier: 1.5,
        bonus_points: 10,
      }),
    ).toEqual({
      ok: true,
      config: {
        scoring_mode: 'win_points',
        win_points: 5,
        participation_points: 0,
        best_k_games: 3,
        min_games_to_qualify: 2,
        allow_repeat_games: false,
        min_score: 10,
        max_score: 90,
        bonus_multiplier: 1.5,
        bonus_points: 10,
      },
    });

    expect(validateOpenPlayConfig({ scoring_mode: 'match_points' }).ok).toBe(false);
    expect(validateOpenPlayConfig({ win_points: 1, participation_points: 1 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ win_points: 1, participation_points: 2 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ win_points: 3, participation_points: -0.5 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ win_points: Number.NaN }).ok).toBe(false);

    expect(validateOpenPlayConfig({ best_k_games: null }).ok).toBe(true);
    expect(validateOpenPlayConfig({ best_k_games: 1 }).ok).toBe(true);
    expect(validateOpenPlayConfig({ best_k_games: 50 }).ok).toBe(true);
    expect(validateOpenPlayConfig({ best_k_games: 0 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ best_k_games: 51 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ best_k_games: 2.5 }).ok).toBe(false);

    expect(validateOpenPlayConfig({ min_games_to_qualify: 0 }).ok).toBe(true);
    expect(validateOpenPlayConfig({ min_games_to_qualify: 50 }).ok).toBe(true);
    expect(validateOpenPlayConfig({ min_games_to_qualify: -1 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ min_games_to_qualify: 51 }).ok).toBe(false);
    expect(validateOpenPlayConfig({ min_games_to_qualify: 1.5 }).ok).toBe(false);

    expect(validateOpenPlayConfig({ allow_repeat_games: 'yes' }).ok).toBe(false);
    expect(validateOpenPlayConfig({ min_score: 80, max_score: 80 }).ok).toBe(false);
  });

  it('normalizes malformed configs back to valid defaults', () => {
    expect(
      normalizeOpenPlayConfig({
        scoring_mode: 'win_points',
        win_points: 1,
        participation_points: 5, // invalid: win <= participation -> falls back to 3 / 1
        best_k_games: 0,
        min_games_to_qualify: 4,
        allow_repeat_games: false,
      }),
    ).toEqual({
      ...DEFAULT_OPEN_PLAY_CONFIG,
      scoring_mode: 'win_points',
      win_points: 3,
      participation_points: 1,
      best_k_games: null,
      min_games_to_qualify: 4,
      allow_repeat_games: false,
    });
  });
});

describe('openPlayPlugin — feasibility & generateSchedule rejection', () => {
  it('succeeds when at least 1 game is playable with active players and returns ad-hoc summary', () => {
    const games = [
      makeGame(1, { min_players: 4, max_players: 6, copies: 1 }),
      makeGame(2, { min_players: 2, max_players: 4, copies: 2 }),
    ];
    const players = makePlayers(3, 1);
    const res = openPlayPlugin.checkFeasibility(games, players);

    expect(res.ok).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.summary).toEqual({
      rounds: 0,
      active_players: 3,
      total_copies_available: 3,
      note: 'Ad-hoc format — log games anytime from Games Log',
    });
  });

  it('fails feasibility when no game can start with the active player count', () => {
    const games = [makeGame(1, { min_players: 4, max_players: 6, copies: 1 })];
    const players = makePlayers(3);
    const res = openPlayPlugin.checkFeasibility(games, players);

    expect(res.ok).toBe(false);
    expect(res.issues[0].code).toBe('NO_PLAYABLE_GAME');
  });

  it('fails feasibility when games are empty or fewer than 2 active players exist', () => {
    const res = openPlayPlugin.checkFeasibility([], makePlayers(1));
    expect(res.ok).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual(['NO_GAMES', 'TOO_FEW_PLAYERS']);
  });

  it('rejects generateSchedule with clear guidance to use Games Log', () => {
    const games = [makeGame(1, { min_players: 2, max_players: 4, copies: 2 })];
    const players = makePlayers(6);
    const res = openPlayPlugin.generateSchedule(games, players, DEFAULT_OPEN_PLAY_CONFIG);

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe(
      'Open Play tournaments do not use a preset schedule — log finished games from the Games Log tab instead.',
    );
    expect(res.feasibility.ok).toBe(true);
  });
});

describe('openPlayPlugin — table scoring (normalized vs win_points)', () => {
  it('scores identically to standard normalized scoring when scoring_mode is normalized', () => {
    const res = openPlayPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p01', raw_vp: 90 }, // breakaway bonus (avg 45, 90 >= 1.5*45 = 67.5)
        { player_id: 'p02', raw_vp: 40 },
        { player_id: 'p03', raw_vp: 30 },
        { player_id: 'p04', raw_vp: 20 },
      ],
      DEFAULT_OPEN_PLAY_CONFIG,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.results.map((r) => ({ id: r.player_id, score: r.round_score, bonus: r.bonus_awarded }))).toEqual([
      { id: 'p01', score: 90, bonus: true },
      { id: 'p02', score: 60, bonus: false },
      { id: 'p03', score: 40, bonus: false },
      { id: 'p04', score: 20, bonus: false },
    ]);
  });

  it('awards win_points to tied 1st-place winners and participation_points to others without bonuses', () => {
    const cfg: OpenPlayConfig = {
      ...DEFAULT_OPEN_PLAY_CONFIG,
      scoring_mode: 'win_points',
      win_points: 3,
      participation_points: 1,
    };

    const vpTie = openPlayPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p01', raw_vp: 50 },
        { player_id: 'p02', raw_vp: 50 },
        { player_id: 'p03', raw_vp: 25 },
        { player_id: 'p04', raw_vp: 10 },
      ],
      cfg,
    );
    expect(vpTie.ok).toBe(true);
    if (!vpTie.ok) return;

    expect(
      vpTie.results.map((r) => ({
        id: r.player_id,
        rank: r.table_rank,
        score: r.round_score,
        bonus: r.bonus_awarded,
      })),
    ).toEqual([
      { id: 'p01', rank: 1.5, score: 3, bonus: false },
      { id: 'p02', rank: 1.5, score: 3, bonus: false },
      { id: 'p03', rank: 3, score: 1, bonus: false },
      { id: 'p04', rank: 4, score: 1, bonus: false },
    ]);

    const rankTie = openPlayPlugin.scoreTable(
      'individual_rank',
      [
        { player_id: 'p01', manual_rank: 1 },
        { player_id: 'p02', manual_rank: 1 },
        { player_id: 'p03', manual_rank: 3 },
      ],
      cfg,
    );
    expect(rankTie.ok).toBe(true);
    if (!rankTie.ok) return;
    expect(rankTie.results.map((r) => r.round_score)).toEqual([3, 3, 1]);
  });

  it('handles single_winner and team_win_loss accurately under win_points mode', () => {
    const cfg: OpenPlayConfig = {
      ...DEFAULT_OPEN_PLAY_CONFIG,
      scoring_mode: 'win_points',
      win_points: 2.5,
      participation_points: 0.5,
    };

    const single = openPlayPlugin.scoreTable(
      'single_winner',
      [
        { player_id: 'p01', is_winner: false },
        { player_id: 'p02', is_winner: true },
        { player_id: 'p03', is_winner: false },
      ],
      cfg,
    );
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    expect(single.results.map((r) => r.round_score)).toEqual([0.5, 2.5, 0.5]);

    const team = openPlayPlugin.scoreTable(
      'team_win_loss',
      [
        { player_id: 'p01', is_winner: true, team_label: 'Red' },
        { player_id: 'p02', is_winner: true, team_label: 'Red' },
        { player_id: 'p03', is_winner: false, team_label: 'Blue' },
        { player_id: 'p04', is_winner: false, team_label: 'Blue' },
      ],
      cfg,
    );
    expect(team.ok).toBe(true);
    if (!team.ok) return;
    expect(team.results.map((r) => r.round_score)).toEqual([2.5, 2.5, 0.5, 0.5]);
  });
});

describe('openPlayPlugin — standings (Best-K, allow_repeat_games, qualification)', () => {
  it('selects top Best-K games, marks counted flags & counted_round_numbers, and sets Best K of N label', () => {
    const players = makePlayers(2);
    const cfg: OpenPlayConfig = {
      ...DEFAULT_OPEN_PLAY_CONFIG,
      best_k_games: 2,
    };

    // p01 plays 4 games: R1=50 (loss), R2=80 (win), R3=30 (loss), R4=80 (win + bonus? let's make R4=70 win)
    // p02 plays 4 games: R1=80 (win), R2=60 (loss), R3=60 (win), R4=60 (loss, bonus)
    // For p02: R1=80 is #1; R2/R3/R4 all 60 -> R3 (win) beats R4 (bonus, loss) and R2 (loss)!
    const scoreRecords: StandingsScoreRecord[] = [
      // Round 1 (table t1)
      {
        player_id: 'p01',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'individual_vp',
        table_rank: 2,
        round_score: 50,
        bonus_awarded: false,
      },
      {
        player_id: 'p02',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'individual_vp',
        table_rank: 1,
        round_score: 80,
        bonus_awarded: false,
      },
      // Round 2 (table t2)
      {
        player_id: 'p01',
        round_number: 2,
        table_id: 't2',
        tournament_game_id: 'g2',
        scoring_type: 'individual_vp',
        table_rank: 1,
        round_score: 80,
        bonus_awarded: false,
      },
      {
        player_id: 'p02',
        round_number: 2,
        table_id: 't2',
        tournament_game_id: 'g2',
        scoring_type: 'individual_vp',
        table_rank: 2,
        round_score: 60,
        bonus_awarded: false,
      },
      // Round 3 (table t3)
      {
        player_id: 'p01',
        round_number: 3,
        table_id: 't3',
        tournament_game_id: 'g3',
        scoring_type: 'individual_vp',
        table_rank: 2,
        round_score: 30,
        bonus_awarded: false,
      },
      {
        player_id: 'p02',
        round_number: 3,
        table_id: 't3',
        tournament_game_id: 'g3',
        scoring_type: 'individual_vp',
        table_rank: 1,
        round_score: 60,
        bonus_awarded: false,
      },
      // Round 4 (table t4)
      {
        player_id: 'p01',
        round_number: 4,
        table_id: 't4',
        tournament_game_id: 'g4',
        scoring_type: 'individual_vp',
        table_rank: 1,
        round_score: 70,
        bonus_awarded: false,
      },
      {
        player_id: 'p02',
        round_number: 4,
        table_id: 't4',
        tournament_game_id: 'g4',
        scoring_type: 'individual_vp',
        table_rank: 2,
        round_score: 60,
        bonus_awarded: true,
      },
    ];

    const standings = openPlayPlugin.computeStandings({
      games: [],
      players,
      rounds: [],
      config: cfg,
      scoreRecords,
    });

    const row1 = standings.find((r) => r.player_id === 'p01')!;
    const row2 = standings.find((r) => r.player_id === 'p02')!;

    expect(row1.rank).toBe(1);
    expect(row1.total_score).toBe(150); // 80 (R2) + 70 (R4)
    expect(row1.rounds_played).toBe(4);
    expect(row1.counted_round_numbers).toEqual([2, 4]);
    expect(row1.round_scores.map((rs) => rs.counted)).toEqual([false, true, false, true]);
    expect(row1.qualified).toBe(true);
    expect(row1.tiebreaker_label).toBe('Best 2 of 4');

    expect(row2.rank).toBe(2);
    expect(row2.total_score).toBe(140); // 80 (R1) + 60 (R3 win beats R2/R4 loss)
    expect(row2.counted_round_numbers).toEqual([1, 3]);
    expect(row2.table_wins).toBe(2);
    expect(row2.tiebreaker_label).toBe('Best 2 of 4');
  });

  it('deduplicates repeat plays of the same game when allow_repeat_games is false', () => {
    const players = makePlayers(2);
    const cfg: OpenPlayConfig = {
      ...DEFAULT_OPEN_PLAY_CONFIG,
      allow_repeat_games: false,
      best_k_games: null,
    };

    const scoreRecords: StandingsScoreRecord[] = [
      // p01 plays g1 three times: R1 (40, loss), R2 (80, win), R3 (80, loss)
      {
        player_id: 'p01',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 2,
        round_score: 40,
        bonus_awarded: false,
        is_winner: false,
      },
      {
        player_id: 'p01',
        round_number: 2,
        table_id: 't2',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 80,
        bonus_awarded: false,
        is_winner: true,
      },
      {
        player_id: 'p01',
        round_number: 3,
        table_id: 't3',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 2,
        round_score: 80,
        bonus_awarded: false,
        is_winner: false,
      },
      // p01 plays g2 once: R4 (60, win)
      {
        player_id: 'p01',
        round_number: 4,
        table_id: 't4',
        tournament_game_id: 'g2',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 60,
        bonus_awarded: false,
        is_winner: true,
      },
      // p02 plays g1 once (80, win) and g2 once (50, loss)
      {
        player_id: 'p02',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 80,
        bonus_awarded: false,
        is_winner: true,
      },
      {
        player_id: 'p02',
        round_number: 4,
        table_id: 't4',
        tournament_game_id: 'g2',
        scoring_type: 'single_winner',
        table_rank: 2,
        round_score: 50,
        bonus_awarded: false,
        is_winner: false,
      },
    ];

    const standings = openPlayPlugin.computeStandings({
      games: [],
      players,
      rounds: [],
      config: cfg,
      scoreRecords,
    });

    const row1 = standings[0];
    expect(row1.player_id).toBe('p01');
    expect(row1.total_score).toBe(140); // R2 (80, best of g1) + R4 (60, g2)
    expect(row1.rounds_played).toBe(4);
    expect(row1.table_wins).toBe(2);
    expect(row1.counted_round_numbers).toEqual([2, 4]);
    expect(row1.round_scores.map((rs) => rs.counted)).toEqual([false, true, false, true]);
    expect(row1.tiebreaker_label).toBeNull();
  });

  it('enforces min_games_to_qualify ordering, separate ranks, and Needs N more labels', () => {
    const players = makePlayers(4);
    const cfg: OpenPlayConfig = {
      ...DEFAULT_OPEN_PLAY_CONFIG,
      scoring_mode: 'win_points',
      win_points: 3,
      participation_points: 0,
      min_games_to_qualify: 3,
      allow_repeat_games: false,
    };

    const scoreRecords: StandingsScoreRecord[] = [
      // p01: 3 distinct games, all losses -> 0 pts, QUALIFIED
      {
        player_id: 'p01',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 2,
        round_score: 0,
        bonus_awarded: false,
        is_winner: false,
      },
      {
        player_id: 'p01',
        round_number: 2,
        table_id: 't2',
        tournament_game_id: 'g2',
        scoring_type: 'single_winner',
        table_rank: 2,
        round_score: 0,
        bonus_awarded: false,
        is_winner: false,
      },
      {
        player_id: 'p01',
        round_number: 3,
        table_id: 't3',
        tournament_game_id: 'g3',
        scoring_type: 'single_winner',
        table_rank: 2,
        round_score: 0,
        bonus_awarded: false,
        is_winner: false,
      },
      // p02: 2 distinct games, 2 wins -> 6 pts, UNQUALIFIED (needs 1 more)
      {
        player_id: 'p02',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 3,
        bonus_awarded: false,
        is_winner: true,
      },
      {
        player_id: 'p02',
        round_number: 2,
        table_id: 't2',
        tournament_game_id: 'g2',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 3,
        bonus_awarded: false,
        is_winner: true,
      },
      // p03: 3 plays of the SAME game g1 (only 1 distinct game!) -> 3 pts, UNQUALIFIED (needs 2 more)
      {
        player_id: 'p03',
        round_number: 1,
        table_id: 't4',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 3,
        bonus_awarded: false,
        is_winner: true,
      },
      {
        player_id: 'p03',
        round_number: 2,
        table_id: 't5',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 3,
        bonus_awarded: false,
        is_winner: true,
      },
      {
        player_id: 'p03',
        round_number: 3,
        table_id: 't6',
        tournament_game_id: 'g1',
        scoring_type: 'single_winner',
        table_rank: 1,
        round_score: 3,
        bonus_awarded: false,
        is_winner: true,
      },
      // p04: 0 games -> 0 pts, UNQUALIFIED (needs 3 more) — must NOT tie rank with p01 even though both have 0 pts!
    ];

    const standings = openPlayPlugin.computeStandings({
      games: [],
      players,
      rounds: [],
      config: cfg,
      scoreRecords,
    });

    expect(
      standings.map((s) => ({
        id: s.player_id,
        rank: s.rank,
        qualified: s.qualified,
        score: s.total_score,
        label: s.tiebreaker_label,
      })),
    ).toEqual([
      { id: 'p01', rank: 1, qualified: true, score: 0, label: null },
      { id: 'p02', rank: 2, qualified: false, score: 6, label: 'Needs 1 more' },
      { id: 'p03', rank: 3, qualified: false, score: 3, label: 'Needs 2 more' },
      { id: 'p04', rank: 4, qualified: false, score: 0, label: 'Needs 3 more' },
    ]);
  });

  it('assigns competition ranks (1, 1, 3) when players tie within the same qualification bucket', () => {
    const players = makePlayers(3);
    const scoreRecords: StandingsScoreRecord[] = [
      {
        player_id: 'p01',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'individual_vp',
        table_rank: 1.5,
        round_score: 70,
        bonus_awarded: false,
      },
      {
        player_id: 'p02',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'individual_vp',
        table_rank: 1.5,
        round_score: 70,
        bonus_awarded: false,
      },
      {
        player_id: 'p03',
        round_number: 1,
        table_id: 't1',
        tournament_game_id: 'g1',
        scoring_type: 'individual_vp',
        table_rank: 3,
        round_score: 20,
        bonus_awarded: false,
      },
    ];

    const standings = openPlayPlugin.computeStandings({
      games: [],
      players,
      rounds: [],
      config: DEFAULT_OPEN_PLAY_CONFIG,
      scoreRecords,
    });

    expect(standings.map((s) => ({ id: s.player_id, rank: s.rank }))).toEqual([
      { id: 'p01', rank: 1 },
      { id: 'p02', rank: 1 },
      { id: 'p03', rank: 3 },
    ]);
  });
});
