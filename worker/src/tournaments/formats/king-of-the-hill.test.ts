import { describe, expect, it } from 'vitest';
import type { StandingsScoreRecord } from '../scoring';
import type {
  KingOfTheHillConfig,
  RuntimeRound,
  RuntimeTable,
  TournamentGameInput,
  TournamentPlayerInput,
  TournamentRuntimeState,
} from '../types';
import {
  DEFAULT_KING_OF_THE_HILL_CONFIG,
  kingOfTheHillPlugin,
  normalizeKingOfTheHillConfig,
  validateKingOfTheHillConfig,
} from './king-of-the-hill';

function makePlayers(
  count: number,
  opts: { withSeeds?: boolean; inactiveCount?: number } = {},
): TournamentPlayerInput[] {
  const list: TournamentPlayerInput[] = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `p${String(i).padStart(2, '0')}`,
      display_name: `Player ${String(i).padStart(2, '0')}`,
      is_active: true,
      seed: opts.withSeeds ? i : null,
    });
  }
  for (let j = 1; j <= (opts.inactiveCount ?? 0); j++) {
    list.push({
      id: `inactive_${j}`,
      display_name: `Dropped ${j}`,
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

function scoreRoundTables(
  roundNumber: number,
  tables: Array<{
    tableNumber: number;
    game: TournamentGameInput;
    entries: Array<{
      playerId: string;
      raw_vp?: number | null;
      manual_rank?: number | null;
      is_winner?: boolean | null;
    }>;
  }>,
  config: KingOfTheHillConfig,
): { runtimeRound: RuntimeRound; scoreRecords: StandingsScoreRecord[] } {
  const runtimeTables: RuntimeTable[] = [];
  const scoreRecords: StandingsScoreRecord[] = [];

  for (const t of tables) {
    const scored = kingOfTheHillPlugin.scoreTable(
      t.game.scoring_type,
      t.entries.map((e) => ({
        player_id: e.playerId,
        raw_vp: e.raw_vp,
        manual_rank: e.manual_rank,
        is_winner: e.is_winner,
      })),
      config,
    );
    if (!scored.ok) {
      throw new Error(`Unexpected scoring error: ${scored.error}`);
    }
    const tableId = `r${roundNumber}_t${t.tableNumber}`;
    runtimeTables.push({
      id: tableId,
      round_number: roundNumber,
      tournament_game_id: t.game.id,
      game_title: t.game.title,
      scoring_type: t.game.scoring_type,
      table_number: t.tableNumber,
      copy_number: t.tableNumber,
      scored: true,
      meta: t.tableNumber === 1 ? { is_hill: true } : null,
      players: scored.results.map((r) => ({ ...r })),
    });

    for (const r of scored.results) {
      scoreRecords.push({
        player_id: r.player_id,
        round_number: roundNumber,
        table_id: tableId,
        table_number: t.tableNumber,
        tournament_game_id: t.game.id,
        game_title: t.game.title,
        scoring_type: t.game.scoring_type,
        table_rank: r.table_rank,
        round_score: r.round_score,
        bonus_awarded: r.bonus_awarded,
        is_winner: r.is_winner,
        raw_vp: r.raw_vp,
        manual_rank: r.manual_rank,
      });
    }
  }

  return {
    runtimeRound: {
      id: `round_${roundNumber}`,
      round_number: roundNumber,
      status: 'completed',
      meta: { label: `Round ${roundNumber}` },
      tables: runtimeTables,
    },
    scoreRecords,
  };
}

describe('kingOfTheHillPlugin — metadata & config', () => {
  it('exposes exact plugin capabilities and default config', () => {
    expect(kingOfTheHillPlugin.format).toBe('king_of_the_hill');
    expect(kingOfTheHillPlugin.label).toBe('King of the Hill');
    expect(kingOfTheHillPlugin.schedulingMode).toBe('round_by_round');
    expect(kingOfTheHillPlugin.allowsScheduleGeneration).toBe(true);
    expect(kingOfTheHillPlugin.allowsNextRound).toBe(true);
    expect(kingOfTheHillPlugin.allowsPlayerSwap).toBe(true);
    expect(kingOfTheHillPlugin.supportsSeeding).toBe(true);

    const def = kingOfTheHillPlugin.defaultConfig();
    expect(def).toEqual(DEFAULT_KING_OF_THE_HILL_CONFIG);
    expect(def).not.toBe(DEFAULT_KING_OF_THE_HILL_CONFIG);
  });

  it('validates config bounds and rejects invalid values', () => {
    expect(validateKingOfTheHillConfig(undefined)).toEqual({
      ok: true,
      config: DEFAULT_KING_OF_THE_HILL_CONFIG,
    });
    expect(validateKingOfTheHillConfig(null)).toEqual({
      ok: true,
      config: DEFAULT_KING_OF_THE_HILL_CONFIG,
    });
    expect(validateKingOfTheHillConfig('bad').ok).toBe(false);
    expect(validateKingOfTheHillConfig([]).ok).toBe(false);

    expect(
      validateKingOfTheHillConfig({
        rounds: 2,
        promote_count: 1,
        relegate_count: 3,
        ranking_mode: 'cumulative_points',
        seeding: 'manual',
        min_score: 10,
        max_score: 100,
        bonus_multiplier: 1.25,
        bonus_points: 5,
      }),
    ).toEqual({
      ok: true,
      config: {
        rounds: 2,
        promote_count: 1,
        relegate_count: 3,
        ranking_mode: 'cumulative_points',
        seeding: 'manual',
        min_score: 10,
        max_score: 100,
        bonus_multiplier: 1.25,
        bonus_points: 5,
      },
    });

    expect(validateKingOfTheHillConfig({ rounds: 15 }).ok).toBe(true);
    expect(validateKingOfTheHillConfig({ rounds: 1 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ rounds: 16 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ rounds: 3.5 }).ok).toBe(false);

    expect(validateKingOfTheHillConfig({ promote_count: 0 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ promote_count: 4 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ promote_count: 1.5 }).ok).toBe(false);

    expect(validateKingOfTheHillConfig({ relegate_count: 0 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ relegate_count: 4 }).ok).toBe(false);

    expect(validateKingOfTheHillConfig({ ranking_mode: 'wins' }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ seeding: 'snake' }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ min_score: 80, max_score: 20 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ bonus_multiplier: 0 }).ok).toBe(false);
    expect(validateKingOfTheHillConfig({ bonus_points: -1 }).ok).toBe(false);
  });

  it('normalizes malformed configs back to safe defaults', () => {
    expect(
      normalizeKingOfTheHillConfig({
        rounds: 99,
        promote_count: 0,
        relegate_count: 2,
        ranking_mode: 'unknown',
        seeding: 'manual',
        min_score: Number.NaN,
        max_score: 90,
      }),
    ).toEqual({
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      relegate_count: 2,
      seeding: 'manual',
      max_score: 90,
    });
  });
});

describe('kingOfTheHillPlugin — feasibility', () => {
  it('accepts a feasible single-game tournament and reports summary', () => {
    const games = [makeGame(1, { min_players: 3, max_players: 4, copies: 4 })];
    const players = makePlayers(12, { inactiveCount: 2 });
    const res = kingOfTheHillPlugin.checkFeasibility(games, players);

    expect(res.ok).toBe(true);
    expect(res.issues).toEqual([]);
    expect(res.summary).toEqual({
      rounds: 4,
      active_players: 12,
      total_copies_available: 4,
      min_tables_needed: 3,
    });
  });

  it('checks all games used across rounds in multi-game rotation', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 4, copies: 3 });
    const g2 = makeGame(2, { min_players: 2, max_players: 3, copies: 4 });
    const players = makePlayers(12);

    const okRes = kingOfTheHillPlugin.checkFeasibility([g1, g2], players, {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      rounds: 4,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.summary?.min_tables_needed).toBe(4);

    // Round 2 game only has 2 copies for 12 players (needs 4 tables)
    const g2Short = makeGame(2, { min_players: 2, max_players: 3, copies: 2 });
    const failRes = kingOfTheHillPlugin.checkFeasibility([g1, g2Short], players, {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      rounds: 4,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.issues.some((i) => i.code === 'INSUFFICIENT_COPIES')).toBe(true);
  });

  it('rejects configurations forming fewer than 2 tables with TOO_FEW_TABLES_FOR_KOTH', () => {
    const games = [makeGame(1, { min_players: 2, max_players: 4, copies: 2 })];
    const players = makePlayers(4);
    const res = kingOfTheHillPlugin.checkFeasibility(games, players);

    expect(res.ok).toBe(false);
    expect(res.issues).toHaveLength(1);
    expect(res.issues[0].code).toBe('TOO_FEW_TABLES_FOR_KOTH');
    expect(res.issues[0].suggestion).toContain('Single-Game Open');
  });

  it('rejects when promote_count + relegate_count exceeds minimum table size', () => {
    const games = [makeGame(1, { min_players: 3, max_players: 4, copies: 2 })];
    const players = makePlayers(6); // sizes [3, 3], minTableSize = 3

    const failRes = kingOfTheHillPlugin.checkFeasibility(games, players, {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      promote_count: 2,
      relegate_count: 2,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.issues[0].code).toBe('PROMOTE_RELEGATE_EXCEEDS_TABLE_SIZE');

    const okRes = kingOfTheHillPlugin.checkFeasibility(games, players, {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      promote_count: 2,
      relegate_count: 1,
    });
    expect(okRes.ok).toBe(true);
  });

  it('reports NO_GAMES and TOO_FEW_PLAYERS cleanly', () => {
    const res = kingOfTheHillPlugin.checkFeasibility([], makePlayers(1));
    expect(res.ok).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual(['NO_GAMES', 'TOO_FEW_PLAYERS']);
  });
});

describe('kingOfTheHillPlugin — Round 1 generation & seeding', () => {
  it('generates Round 1 only with Table 1 marked as The Hill and larger tables first', () => {
    const games = [makeGame(1, { min_players: 3, max_players: 4, copies: 3 })];
    const players = makePlayers(10, { withSeeds: true, inactiveCount: 1 });
    const cfg: KingOfTheHillConfig = {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      seeding: 'manual',
    };

    const res = kingOfTheHillPlugin.generateSchedule(games, players, cfg, 123);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.schedule.rounds).toEqual([{ round_number: 1, meta: { label: 'Round 1' } }]);
    expect(res.schedule.tables).toHaveLength(3);
    expect(res.schedule.tables[0].meta).toEqual({ is_hill: true });
    expect(res.schedule.tables[1].meta).toBeNull();
    expect(res.schedule.tables[2].meta).toBeNull();

    const byTable = new Map<number, string[]>();
    for (const a of res.schedule.assignments) {
      expect(a.round_number).toBe(1);
      const list = byTable.get(a.table_number) ?? [];
      list.push(a.player_id);
      byTable.set(a.table_number, list);
    }

    // 10 players with max 4 -> sizes [4, 3, 3]; manual seeding puts seeds 1..4 on Table 1
    expect(byTable.get(1)).toEqual(['p01', 'p02', 'p03', 'p04']);
    expect(byTable.get(2)).toEqual(['p05', 'p06', 'p07']);
    expect(byTable.get(3)).toEqual(['p08', 'p09', 'p10']);
    expect(res.schedule.metrics.max_table_spread).toBe(1);
  });

  it('produces deterministic random seating for the same seed and varies across seeds', () => {
    const games = [makeGame(1, { min_players: 3, max_players: 4, copies: 3 })];
    const players = makePlayers(12);
    const cfg: KingOfTheHillConfig = {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      seeding: 'random',
    };

    const a = kingOfTheHillPlugin.generateSchedule(games, players, cfg, 42);
    const b = kingOfTheHillPlugin.generateSchedule(games, players, cfg, 42);
    const c = kingOfTheHillPlugin.generateSchedule(games, players, cfg, 999);

    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!a.ok || !b.ok || !c.ok) return;

    expect(a.schedule.assignments).toEqual(b.schedule.assignments);
    expect(a.schedule.assignments).not.toEqual(c.schedule.assignments);
  });
});

describe('kingOfTheHillPlugin — Round 2+ progression, movements & guards', () => {
  it('gates next-round availability accurately across tournament lifecycle', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 4, copies: 3 });
    const players = makePlayers(8);
    const cfg: KingOfTheHillConfig = { ...DEFAULT_KING_OF_THE_HILL_CONFIG, rounds: 2 };

    // 0 rounds
    expect(
      kingOfTheHillPlugin.canGenerateNextRound!({
        games: [g1],
        players,
        rounds: [],
        config: cfg,
      }),
    ).toEqual({
      available: false,
      label: 'Round 1',
      reason: 'Generate Round 1 from Setup first.',
    });

    // Round 1 unscored
    const unscoredR1: RuntimeRound = {
      id: 'r1',
      round_number: 1,
      status: 'pending',
      meta: { label: 'Round 1' },
      tables: [
        {
          id: 't1',
          round_number: 1,
          tournament_game_id: g1.id,
          game_title: g1.title,
          scoring_type: 'individual_vp',
          table_number: 1,
          copy_number: 1,
          scored: false,
          meta: { is_hill: true },
          players: [],
        },
      ],
    };
    expect(
      kingOfTheHillPlugin.canGenerateNextRound!({
        games: [g1],
        players,
        rounds: [unscoredR1],
        config: cfg,
      }),
    ).toEqual({
      available: false,
      label: 'Round 2',
      reason: 'Score all tables in Round 1 before starting Round 2.',
    });

    // Round 1 scored -> Round 2 available & final
    const scoredR1 = { ...unscoredR1, tables: [{ ...unscoredR1.tables[0], scored: true }] };
    expect(
      kingOfTheHillPlugin.canGenerateNextRound!({
        games: [g1],
        players,
        rounds: [scoredR1],
        config: cfg,
      }),
    ).toEqual({
      available: true,
      label: 'Round 2',
      is_final: true,
    });

    // All 2 rounds generated -> complete
    const scoredR2: RuntimeRound = { ...scoredR1, id: 'r2', round_number: 2 };
    expect(
      kingOfTheHillPlugin.canGenerateNextRound!({
        games: [g1],
        players,
        rounds: [scoredR1, scoredR2],
        config: cfg,
      }),
    ).toEqual({
      available: false,
      label: null,
      reason: 'All 2 rounds have been generated.',
    });
  });

  it('promotes winners up and relegates last place down with exact movement labels across 3 tables', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 4, copies: 3 });
    const g2 = makeGame(2, { min_players: 3, max_players: 4, copies: 3 });
    const players = makePlayers(12, { withSeeds: true });
    const cfg: KingOfTheHillConfig = {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      rounds: 3,
      promote_count: 1,
      relegate_count: 1,
    };

    const { runtimeRound: r1 } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p01', raw_vp: 50 },
            { playerId: 'p02', raw_vp: 40 },
            { playerId: 'p03', raw_vp: 30 },
            { playerId: 'p04', raw_vp: 20 }, // relegated -> T2
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 55 }, // promoted -> T1
            { playerId: 'p06', raw_vp: 45 },
            { playerId: 'p07', raw_vp: 35 },
            { playerId: 'p08', raw_vp: 15 }, // relegated -> T3
          ],
        },
        {
          tableNumber: 3,
          game: g1,
          entries: [
            { playerId: 'p09', raw_vp: 60 }, // promoted -> T2
            { playerId: 'p10', raw_vp: 40 },
            { playerId: 'p11', raw_vp: 30 },
            { playerId: 'p12', raw_vp: 10 },
          ],
        },
      ],
      cfg,
    );

    const state: TournamentRuntimeState<KingOfTheHillConfig> = {
      games: [g1, g2],
      players,
      rounds: [r1],
      config: cfg,
      schedule_seed: 7,
    };

    const next = kingOfTheHillPlugin.generateNextRound!(state, 7);
    expect(next.ok).toBe(true);
    if (!next.ok) return;

    expect(next.round.round_number).toBe(2);
    expect(next.round.meta).toEqual({ label: 'Round 2', is_final: false });
    // Rotates to Game 2 for Round 2
    expect(next.round.tables.every((t) => t.tournament_game_id === g2.id)).toBe(true);
    expect(next.round.tables[0].meta?.is_hill).toBe(true);
    expect(next.round.tables[1].meta?.is_hill).toBeUndefined();
    expect(next.round.tables[2].meta?.is_hill).toBeUndefined();

    const seated = (tableNum: number) =>
      next.round.assignments.filter((a) => a.table_number === tableNum).map((a) => a.player_id);

    expect(seated(1)).toEqual(['p01', 'p02', 'p03', 'p05']);
    expect(seated(2)).toEqual(['p04', 'p06', 'p07', 'p09']);
    expect(seated(3)).toEqual(['p08', 'p10', 'p11', 'p12']);

    expect(next.round.tables[0].meta?.movements).toEqual({
      p01: 'stayed',
      p02: 'stayed',
      p03: 'stayed',
      p05: 'promoted',
    });
    expect(next.round.tables[1].meta?.movements).toEqual({
      p04: 'relegated',
      p06: 'stayed',
      p07: 'stayed',
      p09: 'promoted',
    });
    expect(next.round.tables[2].meta?.movements).toEqual({
      p08: 'relegated',
      p10: 'stayed',
      p11: 'stayed',
      p12: 'stayed',
    });

    // Score Round 2 and advance to Round 3 (Final) -> wraps back to Game 1
    const { runtimeRound: r2 } = scoreRoundTables(
      2,
      [
        {
          tableNumber: 1,
          game: g2,
          entries: [
            { playerId: 'p05', raw_vp: 60 },
            { playerId: 'p01', raw_vp: 50 },
            { playerId: 'p02', raw_vp: 40 },
            { playerId: 'p03', raw_vp: 30 },
          ],
        },
        {
          tableNumber: 2,
          game: g2,
          entries: [
            { playerId: 'p09', raw_vp: 60 },
            { playerId: 'p04', raw_vp: 50 },
            { playerId: 'p06', raw_vp: 40 },
            { playerId: 'p07', raw_vp: 30 },
          ],
        },
        {
          tableNumber: 3,
          game: g2,
          entries: [
            { playerId: 'p08', raw_vp: 60 },
            { playerId: 'p10', raw_vp: 50 },
            { playerId: 'p11', raw_vp: 40 },
            { playerId: 'p12', raw_vp: 30 },
          ],
        },
      ],
      cfg,
    );

    const r3 = kingOfTheHillPlugin.generateNextRound!(
      { ...state, rounds: [r1, r2] },
      11,
    );
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.round.round_number).toBe(3);
    expect(r3.round.meta).toEqual({ label: 'Round 3 (Final)', is_final: true });
    expect(r3.round.tables.every((t) => t.tournament_game_id === g1.id)).toBe(true);
  });

  it('supports promote_count = 2 and relegate_count = 2 without double-moving anyone', () => {
    const g1 = makeGame(1, { min_players: 4, max_players: 4, copies: 3 });
    const players = makePlayers(12);
    const cfg: KingOfTheHillConfig = {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      promote_count: 2,
      relegate_count: 2,
    };

    const { runtimeRound: r1 } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p01', raw_vp: 40 },
            { playerId: 'p02', raw_vp: 30 },
            { playerId: 'p03', raw_vp: 20 },
            { playerId: 'p04', raw_vp: 10 },
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 40 },
            { playerId: 'p06', raw_vp: 30 },
            { playerId: 'p07', raw_vp: 20 },
            { playerId: 'p08', raw_vp: 10 },
          ],
        },
        {
          tableNumber: 3,
          game: g1,
          entries: [
            { playerId: 'p09', raw_vp: 40 },
            { playerId: 'p10', raw_vp: 30 },
            { playerId: 'p11', raw_vp: 20 },
            { playerId: 'p12', raw_vp: 10 },
          ],
        },
      ],
      cfg,
    );

    const next = kingOfTheHillPlugin.generateNextRound!(
      { games: [g1], players, rounds: [r1], config: cfg },
      5,
    );
    expect(next.ok).toBe(true);
    if (!next.ok) return;

    const seated = (t: number) =>
      next.round.assignments.filter((a) => a.table_number === t).map((a) => a.player_id);

    expect(seated(1)).toEqual(['p01', 'p02', 'p05', 'p06']);
    expect(seated(2)).toEqual(['p03', 'p04', 'p09', 'p10']);
    expect(seated(3)).toEqual(['p07', 'p08', 'p11', 'p12']);
  });

  it('breaks promotion/relegation cutoff ties by cumulative score across prior rounds', () => {
    const g1 = makeGame(1, {
      min_players: 3,
      max_players: 4,
      copies: 2,
      scoring_type: 'individual_vp',
    });
    const gRank = makeGame(2, {
      min_players: 3,
      max_players: 4,
      copies: 2,
      scoring_type: 'individual_rank',
    });
    const players = makePlayers(8);
    const cfg: KingOfTheHillConfig = {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      rounds: 4,
      promote_count: 1,
      relegate_count: 1,
    };

    // Round 1 gives p03 a higher cumulative score (80) than p04 (20)
    const { runtimeRound: r1 } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p03', raw_vp: 50 }, // 80 pts
            { playerId: 'p01', raw_vp: 40 }, // 60 pts
            { playerId: 'p02', raw_vp: 30 }, // 40 pts
            { playerId: 'p04', raw_vp: 20 }, // 20 pts
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 50 },
            { playerId: 'p06', raw_vp: 40 },
            { playerId: 'p07', raw_vp: 30 },
            { playerId: 'p08', raw_vp: 20 },
          ],
        },
      ],
      cfg,
    );

    // Round 2 on Table 1: p03 and p04 TIE for 3rd/4th (table_rank 3.5, raw_vp null).
    // p03 has higher cumulative score, so p04 must be relegated instead of p03!
    const { runtimeRound: r2 } = scoreRoundTables(
      2,
      [
        {
          tableNumber: 1,
          game: gRank,
          entries: [
            { playerId: 'p01', manual_rank: 1 },
            { playerId: 'p02', manual_rank: 2 },
            { playerId: 'p03', manual_rank: 3 },
            { playerId: 'p04', manual_rank: 3 },
          ],
        },
        {
          tableNumber: 2,
          game: gRank,
          entries: [
            { playerId: 'p05', manual_rank: 1 },
            { playerId: 'p06', manual_rank: 2 },
            { playerId: 'p07', manual_rank: 3 },
            { playerId: 'p08', manual_rank: 4 },
          ],
        },
      ],
      cfg,
    );

    const next = kingOfTheHillPlugin.generateNextRound!(
      { games: [g1, gRank], players, rounds: [r1, r2], config: cfg },
      99,
    );
    expect(next.ok).toBe(true);
    if (!next.ok) return;

    const table1Players = next.round.assignments
      .filter((a) => a.table_number === 1)
      .map((a) => a.player_id);
    const table2Players = next.round.assignments
      .filter((a) => a.table_number === 2)
      .map((a) => a.player_id);

    expect(table1Players).toContain('p03');
    expect(table1Players).not.toContain('p04');
    expect(table2Players).toContain('p04');
  });

  it('handles mid-event player drop and late walk-in cleanly with accurate movements', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 4, copies: 3 });
    const cfg: KingOfTheHillConfig = { ...DEFAULT_KING_OF_THE_HILL_CONFIG, rounds: 3 };
    const initialPlayers = makePlayers(8);

    const { runtimeRound: r1 } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p01', raw_vp: 50 },
            { playerId: 'p02', raw_vp: 40 },
            { playerId: 'p03', raw_vp: 30 }, // drops before Round 2
            { playerId: 'p04', raw_vp: 20 },
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 50 },
            { playerId: 'p06', raw_vp: 40 },
            { playerId: 'p07', raw_vp: 30 },
            { playerId: 'p08', raw_vp: 20 },
          ],
        },
      ],
      cfg,
    );

    // p03 drops, p09 joins late as a walk-in (still 8 active -> [4, 4])
    const updatedPlayers: TournamentPlayerInput[] = [
      ...initialPlayers.map((p) => (p.id === 'p03' ? { ...p, is_active: false } : p)),
      { id: 'p09', display_name: 'Walk-in 9', is_active: true },
    ];

    const next = kingOfTheHillPlugin.generateNextRound!(
      { games: [g1], players: updatedPlayers, rounds: [r1], config: cfg },
      12,
    );
    expect(next.ok).toBe(true);
    if (!next.ok) return;

    const seated = (t: number) =>
      next.round.assignments.filter((a) => a.table_number === t).map((a) => a.player_id);

    // Because p03 dropped from Table 1, p04 stays on Table 1 instead of dropping
    expect(seated(1)).toEqual(['p01', 'p02', 'p05', 'p04']);
    expect(seated(2)).toEqual(['p06', 'p07', 'p08', 'p09']);
    expect(next.round.tables[0].meta?.movements?.p04).toBe('stayed');
    expect(next.round.tables[0].meta?.movements?.p05).toBe('promoted');
    expect(next.round.tables[1].meta?.movements?.p09).toBe('new');
  });

  it('fails generateNextRound gracefully when mid-event drops leave fewer than 2 tables', () => {
    const g1 = makeGame(1, { min_players: 2, max_players: 4, copies: 2 });
    const cfg: KingOfTheHillConfig = { ...DEFAULT_KING_OF_THE_HILL_CONFIG, rounds: 3 };
    const players = makePlayers(8);
    const { runtimeRound: r1 } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p01', raw_vp: 40 },
            { playerId: 'p02', raw_vp: 30 },
            { playerId: 'p03', raw_vp: 20 },
            { playerId: 'p04', raw_vp: 10 },
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 40 },
            { playerId: 'p06', raw_vp: 30 },
            { playerId: 'p07', raw_vp: 20 },
            { playerId: 'p08', raw_vp: 10 },
          ],
        },
      ],
      cfg,
    );

    // 4 players drop, leaving only 4 active -> only 1 table forms for max_players=4
    const shrunk = players.map((p, idx) => (idx >= 4 ? { ...p, is_active: false } : p));
    const next = kingOfTheHillPlugin.generateNextRound!(
      { games: [g1], players: shrunk, rounds: [r1], config: cfg },
      1,
    );
    expect(next.ok).toBe(false);
    if (next.ok) return;
    expect(next.issues?.[0]?.code).toBe('TOO_FEW_TABLES_FOR_KOTH');
  });

  it('enforces canModifyRoundScores downstream guard', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 4, copies: 2 });
    const cfg = DEFAULT_KING_OF_THE_HILL_CONFIG;
    const players = makePlayers(8);
    const r1: RuntimeRound = {
      id: 'r1',
      round_number: 1,
      status: 'completed',
      meta: { label: 'Round 1' },
      tables: [],
    };
    const r2: RuntimeRound = {
      id: 'r2',
      round_number: 2,
      status: 'pending',
      meta: { label: 'Round 2' },
      tables: [],
    };

    const state: TournamentRuntimeState<KingOfTheHillConfig> = {
      games: [g1],
      players,
      rounds: [r1, r2],
      config: cfg,
    };

    expect(kingOfTheHillPlugin.canModifyRoundScores!(2, state)).toEqual({ ok: true });
    const blocked = kingOfTheHillPlugin.canModifyRoundScores!(1, state);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error).toContain('Round 2');
    }
  });
});

describe('kingOfTheHillPlugin — standings', () => {
  it('ranks by final_table_position ahead of cumulative points, and places dropped players after active finalists', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 4, copies: 2 });
    const players = makePlayers(8);
    const cfg: KingOfTheHillConfig = {
      ...DEFAULT_KING_OF_THE_HILL_CONFIG,
      rounds: 2,
      ranking_mode: 'final_table_position',
    };

    // Round 1: p08 wins Table 2 with breakaway bonus (90 pts); p04 is 3rd on Table 1 (40 pts)
    const { runtimeRound: r1, scoreRecords: rec1 } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p01', raw_vp: 50 }, // 80
            { playerId: 'p02', raw_vp: 45 }, // 60
            { playerId: 'p04', raw_vp: 40 }, // 40
            { playerId: 'p03', raw_vp: 35 }, // 20 (will drop after R1)
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 100 }, // 90 (bonus)
            { playerId: 'p06', raw_vp: 30 }, // 60
            { playerId: 'p07', raw_vp: 25 }, // 40
            { playerId: 'p08', raw_vp: 20 }, // 20
          ],
        },
      ],
      cfg,
    );

    // Round 2: p03 dropped! p04 finishes 4th on Table 1 (20 pts -> total 60),
    // while p06 wins Table 2 with breakaway bonus (90 pts -> total 150!).
    // Under final_table_position, Table 1's 4th place (p04) MUST rank above Table 2's 1st (p06).
    const { runtimeRound: r2, scoreRecords: rec2 } = scoreRoundTables(
      2,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p05', raw_vp: 60 }, // Table 1 · 1st 👑
            { playerId: 'p01', raw_vp: 50 }, // Table 1 · 2nd
            { playerId: 'p02', raw_vp: 40 }, // Table 1 · 3rd
            { playerId: 'p04', raw_vp: 30 }, // Table 1 · 4th (total 60)
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p06', raw_vp: 100 }, // Table 2 · 1st (total 150)
            { playerId: 'p07', raw_vp: 20 }, // Table 2 · 2nd
            { playerId: 'p08', raw_vp: 10 }, // Table 2 · 3rd
          ],
        },
      ],
      cfg,
    );

    const standings = kingOfTheHillPlugin.computeStandings({
      games: [g1],
      players: players.map((p) => (p.id === 'p03' ? { ...p, is_active: false } : p)),
      rounds: [r1, r2],
      config: cfg,
      scoreRecords: [...rec1, ...rec2],
    });

    expect(standings.map((s) => s.player_id)).toEqual([
      'p05',
      'p01',
      'p02',
      'p04',
      'p06',
      'p07',
      'p08',
      'p03',
    ]);
    expect(standings[0].rank).toBe(1);
    expect(standings[0].tiebreaker_label).toBe('Table 1 · 1st 👑');
    expect(standings[0].current_table_number).toBe(1);
    expect(standings[1].tiebreaker_label).toBe('Table 1 · 2nd');
    expect(standings[4].player_id).toBe('p06');
    expect(standings[4].tiebreaker_label).toBe('Table 2 · 1st');
    expect(standings[4].current_table_number).toBe(2);
    // Dropped player p03 is last, below all Round 2 finishers
    expect(standings[7].player_id).toBe('p03');
    expect(standings[7].rank).toBe(8);
    expect(standings[7].tiebreaker_label).toBe('R1 · Table 1 · 4th');

    // Switch to cumulative_points mode: p06 (150 pts) jumps ahead of p04 (60 pts)!
    const cumulativeStandings = kingOfTheHillPlugin.computeStandings({
      games: [g1],
      players: players.map((p) => (p.id === 'p03' ? { ...p, is_active: false } : p)),
      rounds: [r1, r2],
      config: { ...cfg, ranking_mode: 'cumulative_points' },
      scoreRecords: [...rec1, ...rec2],
    });

    const p06Rank = cumulativeStandings.find((s) => s.player_id === 'p06')!.rank;
    const p04Rank = cumulativeStandings.find((s) => s.player_id === 'p04')!.rank;
    expect(p06Rank).toBeLessThan(p04Rank);
    expect(cumulativeStandings.find((s) => s.player_id === 'p05')?.tiebreaker_label).toBe(
      'Table 1 👑',
    );
    expect(cumulativeStandings.find((s) => s.player_id === 'p06')?.tiebreaker_label).toBe(
      'Table 2',
    );
  });

  it('orders unscored Round 1 players by table seeding in final_table_position mode', () => {
    const g1 = makeGame(1, { min_players: 2, max_players: 2, copies: 2 });
    const players = makePlayers(4);
    const r1: RuntimeRound = {
      id: 'r1',
      round_number: 1,
      status: 'pending',
      meta: { label: 'Round 1' },
      tables: [
        {
          id: 't1',
          round_number: 1,
          tournament_game_id: g1.id,
          game_title: g1.title,
          scoring_type: 'individual_vp',
          table_number: 1,
          copy_number: 1,
          scored: false,
          meta: { is_hill: true },
          players: [
            {
              player_id: 'p04',
              raw_vp: null,
              manual_rank: null,
              is_winner: null,
              team_label: null,
              effective_vp: null,
              table_rank: null,
              bonus_awarded: false,
              round_score: null,
            },
            {
              player_id: 'p03',
              raw_vp: null,
              manual_rank: null,
              is_winner: null,
              team_label: null,
              effective_vp: null,
              table_rank: null,
              bonus_awarded: false,
              round_score: null,
            },
          ],
        },
        {
          id: 't2',
          round_number: 1,
          tournament_game_id: g1.id,
          game_title: g1.title,
          scoring_type: 'individual_vp',
          table_number: 2,
          copy_number: 2,
          scored: false,
          meta: null,
          players: [
            {
              player_id: 'p01',
              raw_vp: null,
              manual_rank: null,
              is_winner: null,
              team_label: null,
              effective_vp: null,
              table_rank: null,
              bonus_awarded: false,
              round_score: null,
            },
            {
              player_id: 'p02',
              raw_vp: null,
              manual_rank: null,
              is_winner: null,
              team_label: null,
              effective_vp: null,
              table_rank: null,
              bonus_awarded: false,
              round_score: null,
            },
          ],
        },
      ],
    };

    const standings = kingOfTheHillPlugin.computeStandings({
      games: [g1],
      players,
      rounds: [r1],
      config: DEFAULT_KING_OF_THE_HILL_CONFIG,
      scoreRecords: [],
    });

    expect(standings.map((s) => s.player_id)).toEqual(['p03', 'p04', 'p01', 'p02']);
    expect(standings[0].tiebreaker_label).toBe('Table 1 👑');
    expect(standings[2].tiebreaker_label).toBe('Table 2');
  });

  it('assigns competition ranks (1, 1, 3) for exact ties on Table 1', () => {
    const g1 = makeGame(1, { min_players: 3, max_players: 3, copies: 2 });
    const players = makePlayers(6);
    const { runtimeRound: r1, scoreRecords } = scoreRoundTables(
      1,
      [
        {
          tableNumber: 1,
          game: g1,
          entries: [
            { playerId: 'p01', raw_vp: 50 },
            { playerId: 'p02', raw_vp: 50 },
            { playerId: 'p03', raw_vp: 20 },
          ],
        },
        {
          tableNumber: 2,
          game: g1,
          entries: [
            { playerId: 'p04', raw_vp: 50 },
            { playerId: 'p05', raw_vp: 40 },
            { playerId: 'p06', raw_vp: 30 },
          ],
        },
      ],
      DEFAULT_KING_OF_THE_HILL_CONFIG,
    );

    const standings = kingOfTheHillPlugin.computeStandings({
      games: [g1],
      players,
      rounds: [r1],
      config: DEFAULT_KING_OF_THE_HILL_CONFIG,
      scoreRecords,
    });

    expect(standings.slice(0, 3).map((s) => ({ id: s.player_id, rank: s.rank }))).toEqual([
      { id: 'p01', rank: 1 },
      { id: 'p02', rank: 1 },
      { id: 'p03', rank: 3 },
    ]);
    expect(standings[0].tiebreaker_label).toBe('Table 1 · T-1st 👑');
  });
});
