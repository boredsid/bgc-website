import { describe, expect, it } from 'vitest';
import type { StandingsScoreRecord } from '../scoring';
import type {
  GeneratedSchedule,
  RuntimeRound,
  RuntimeTable,
  SingleGameOpenConfig,
  TournamentGameInput,
  TournamentPlayerInput,
  TournamentRuntimeState,
} from '../types';
import {
  DEFAULT_SINGLE_GAME_OPEN_CONFIG,
  normalizeSingleGameOpenConfig,
  singleGameOpenPlugin,
  validateSingleGameOpenConfig,
} from './single-game-open';

function makePlayers(count: number, inactiveCount = 0): TournamentPlayerInput[] {
  const list: TournamentPlayerInput[] = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `p${String(i).padStart(2, '0')}`,
      display_name: `Player ${i}`,
      is_active: true,
    });
  }
  for (let j = 1; j <= inactiveCount; j++) {
    list.push({
      id: `inactive_${j}`,
      display_name: `Withdrawn ${j}`,
      is_active: false,
    });
  }
  return list;
}

function makeGame(
  overrides: Partial<TournamentGameInput> = {},
): TournamentGameInput {
  return {
    id: overrides.id ?? 'tg_1',
    game_id: overrides.game_id ?? 'game_1',
    title: overrides.title ?? 'Wingspan',
    copies: overrides.copies ?? 4,
    min_players: overrides.min_players ?? 3,
    max_players: overrides.max_players ?? 4,
    scoring_type: overrides.scoring_type ?? 'individual_vp',
    display_order: overrides.display_order ?? 1,
  };
}

function assertValidSingleGameOpenSchedule(
  schedule: GeneratedSchedule,
  game: TournamentGameInput,
  players: readonly TournamentPlayerInput[],
  config: SingleGameOpenConfig,
): void {
  const activePlayers = players.filter((p) => p.is_active);
  const activeIds = new Set(activePlayers.map((p) => p.id));

  // Exact rounds 1..config.rounds with expected labels
  expect(schedule.rounds.map((r) => r.round_number)).toEqual(
    Array.from({ length: config.rounds }, (_, i) => i + 1),
  );
  for (const r of schedule.rounds) {
    expect(r.meta?.label).toBe(
      config.include_final_table ? `Heat ${r.round_number}` : `Round ${r.round_number}`,
    );
  }

  // Group tables and assignments by round
  const pairMeetings = new Map<string, number>();
  let totalSessions = 0;
  let maxSpread = 0;

  for (let r = 1; r <= config.rounds; r++) {
    const rTables = schedule.tables.filter((t) => t.round_number === r);
    expect(rTables.length).toBeGreaterThanOrEqual(1);
    expect(rTables.length).toBeLessThanOrEqual(game.copies);
    totalSessions += rTables.length;

    // Sequential table_number === copy_number = 1..T
    expect(rTables.map((t) => t.table_number)).toEqual(
      Array.from({ length: rTables.length }, (_, idx) => idx + 1),
    );
    for (const t of rTables) {
      expect(t.copy_number).toBe(t.table_number);
      expect(t.tournament_game_id).toBe(game.id);
    }

    const rAssignments = schedule.assignments.filter((a) => a.round_number === r);
    const seenInRound = new Set<string>();
    const tableOccupants = new Map<number, string[]>();

    for (const a of rAssignments) {
      expect(activeIds.has(a.player_id)).toBe(true);
      expect(seenInRound.has(a.player_id)).toBe(false);
      seenInRound.add(a.player_id);
      const list = tableOccupants.get(a.table_number) ?? [];
      list.push(a.player_id);
      tableOccupants.set(a.table_number, list);
    }

    // Every active player plays once per round
    expect(seenInRound.size).toBe(activePlayers.length);

    const sizes: number[] = [];
    for (const t of rTables) {
      const occ = tableOccupants.get(t.table_number) ?? [];
      expect(occ.length).toBeGreaterThanOrEqual(game.min_players);
      expect(occ.length).toBeLessThanOrEqual(game.max_players);
      sizes.push(occ.length);

      for (let i = 0; i < occ.length; i++) {
        for (let j = i + 1; j < occ.length; j++) {
          const key = occ[i] < occ[j] ? `${occ[i]}|${occ[j]}` : `${occ[j]}|${occ[i]}`;
          pairMeetings.set(key, (pairMeetings.get(key) ?? 0) + 1);
        }
      }
    }

    const spread = Math.max(...sizes) - Math.min(...sizes);
    expect(spread).toBeLessThanOrEqual(1);
    if (spread > maxSpread) maxSpread = spread;
  }

  let repeatPairings = 0;
  let maxMeetings = 0;
  for (const count of pairMeetings.values()) {
    if (count > maxMeetings) maxMeetings = count;
    if (count > 1) repeatPairings += count - 1;
  }

  expect(schedule.metrics.total_table_sessions).toBe(totalSessions);
  expect(schedule.metrics.total_copies_available).toBe(game.copies);
  expect(schedule.metrics.max_table_spread).toBe(maxSpread);
  expect(schedule.metrics.total_repeat_pairings).toBe(repeatPairings);
  expect(schedule.metrics.max_pair_meetings).toBe(maxMeetings);
}

function buildScoredTable(
  roundNumber: number,
  tableNumber: number,
  game: TournamentGameInput,
  scoredPlayers: Array<{
    player_id: string;
    raw_vp: number;
    table_rank: number;
    round_score: number;
    bonus_awarded?: boolean;
  }>,
  scored = true,
): RuntimeTable {
  return {
    id: `tbl_r${roundNumber}_t${tableNumber}`,
    round_number: roundNumber,
    tournament_game_id: game.id,
    game_title: game.title,
    scoring_type: game.scoring_type,
    table_number: tableNumber,
    copy_number: tableNumber,
    scored,
    meta: null,
    players: scoredPlayers.map((p) => ({
      player_id: p.player_id,
      raw_vp: p.raw_vp,
      manual_rank: null,
      is_winner: null,
      team_label: null,
      effective_vp: p.raw_vp,
      table_rank: scored ? p.table_rank : null,
      bonus_awarded: scored ? Boolean(p.bonus_awarded) : false,
      round_score: scored ? p.round_score : null,
    })),
  };
}

function roundsToScoreRecords(rounds: readonly RuntimeRound[]): StandingsScoreRecord[] {
  const out: StandingsScoreRecord[] = [];
  for (const r of rounds) {
    for (const t of r.tables) {
      if (!t.scored) continue;
      for (const p of t.players) {
        if (p.table_rank === null || p.round_score === null) continue;
        out.push({
          player_id: p.player_id,
          round_number: r.round_number,
          round_label: r.meta?.label ?? null,
          table_id: t.id,
          table_number: t.table_number,
          tournament_game_id: t.tournament_game_id,
          game_title: t.game_title,
          scoring_type: t.scoring_type,
          table_rank: p.table_rank,
          round_score: p.round_score,
          bonus_awarded: p.bonus_awarded,
          is_winner: p.is_winner,
          raw_vp: p.raw_vp,
          manual_rank: p.manual_rank,
          team_label: p.team_label,
        });
      }
    }
  }
  return out;
}

describe('singleGameOpenPlugin', () => {
  describe('plugin metadata & config defaults/validation', () => {
    it('exposes exact plugin metadata', () => {
      expect(singleGameOpenPlugin.format).toBe('single_game_open');
      expect(singleGameOpenPlugin.label).toBe('Single-Game Open');
      expect(singleGameOpenPlugin.schedulingMode).toBe('upfront');
      expect(singleGameOpenPlugin.allowsScheduleGeneration).toBe(true);
      expect(singleGameOpenPlugin.allowsNextRound).toBe(true);
      expect(singleGameOpenPlugin.allowsPlayerSwap).toBe(true);
      expect(singleGameOpenPlugin.supportsSeeding).toBe(false);
      expect(singleGameOpenPlugin.defaultConfig()).toEqual(DEFAULT_SINGLE_GAME_OPEN_CONFIG);
      expect(singleGameOpenPlugin.defaultConfig()).not.toBe(DEFAULT_SINGLE_GAME_OPEN_CONFIG);
    });

    it('validates default, null, undefined, and partial configs', () => {
      expect(validateSingleGameOpenConfig(undefined)).toEqual({
        ok: true,
        config: DEFAULT_SINGLE_GAME_OPEN_CONFIG,
      });
      expect(validateSingleGameOpenConfig(null)).toEqual({
        ok: true,
        config: DEFAULT_SINGLE_GAME_OPEN_CONFIG,
      });
      expect(
        validateSingleGameOpenConfig({
          rounds: 5,
          include_final_table: true,
          final_table_size: 4,
          min_score: 10,
          max_score: 100,
        }),
      ).toEqual({
        ok: true,
        config: {
          rounds: 5,
          include_final_table: true,
          final_table_size: 4,
          min_score: 10,
          max_score: 100,
          bonus_multiplier: 1.5,
          bonus_points: 10,
        },
      });
    });

    it('rejects invalid config values', () => {
      expect(validateSingleGameOpenConfig('bad').ok).toBe(false);
      expect(validateSingleGameOpenConfig([]).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ rounds: 0 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ rounds: 13 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ rounds: 2.5 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ include_final_table: 'yes' }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ final_table_size: 1 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ final_table_size: 21 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ final_table_size: 3.5 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ min_score: 80, max_score: 20 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ bonus_multiplier: 0 }).ok).toBe(false);
      expect(validateSingleGameOpenConfig({ bonus_points: -1 }).ok).toBe(false);
    });

    it('normalizes malformed configs back to safe defaults', () => {
      expect(normalizeSingleGameOpenConfig(null)).toEqual(DEFAULT_SINGLE_GAME_OPEN_CONFIG);
      expect(
        normalizeSingleGameOpenConfig({
          rounds: 99,
          include_final_table: 'nope',
          final_table_size: 1,
          min_score: Number.NaN,
        }),
      ).toEqual(DEFAULT_SINGLE_GAME_OPEN_CONFIG);
    });
  });

  describe('checkFeasibility', () => {
    it('requires exactly 1 game (rejects 0 or >1 games with clear suggestions)', () => {
      const players = makePlayers(8);
      const noGames = singleGameOpenPlugin.checkFeasibility([], players);
      expect(noGames.ok).toBe(false);
      expect(noGames.issues[0].code).toBe('NO_GAMES');
      expect(noGames.issues[0].suggestion.length).toBeGreaterThan(0);

      const twoGames = singleGameOpenPlugin.checkFeasibility(
        [makeGame({ id: 'g1', title: 'Azul' }), makeGame({ id: 'g2', title: 'Catan' })],
        players,
      );
      expect(twoGames.ok).toBe(false);
      expect(twoGames.issues[0].code).toBe('MULTIPLE_GAMES_NOT_ALLOWED');
      expect(twoGames.issues[0].suggestion).toContain('Tabletop Tour');
    });

    it('rejects insufficient copies and uneven table splits', () => {
      const game = makeGame({ copies: 2, min_players: 3, max_players: 4 });
      const tooManyPlayers = singleGameOpenPlugin.checkFeasibility([game], makePlayers(10));
      expect(tooManyPlayers.ok).toBe(false);
      expect(tooManyPlayers.issues.some((i) => i.code === 'INSUFFICIENT_COPIES')).toBe(true);

      // 5 players with min 3, max 4 -> ceil(5/4) = 2 tables -> needs >= 6 players
      const uneven = singleGameOpenPlugin.checkFeasibility([game], makePlayers(5));
      expect(uneven.ok).toBe(false);
      expect(uneven.issues.some((i) => i.code === 'UNEVEN_TABLE_SPLIT')).toBe(true);
    });

    it('validates Final Table size bounds and reports summary note', () => {
      const game = makeGame({ copies: 4, min_players: 3, max_players: 5 });
      const players = makePlayers(12);

      // Too small (< min_players)
      const tooSmall = singleGameOpenPlugin.checkFeasibility([game], players, {
        ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
        include_final_table: true,
        final_table_size: 2,
      });
      expect(tooSmall.ok).toBe(false);
      expect(tooSmall.issues.some((i) => i.code === 'INVALID_FINAL_TABLE_SIZE')).toBe(true);

      // Too large (> max_players)
      const tooLarge = singleGameOpenPlugin.checkFeasibility([game], players, {
        ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
        include_final_table: true,
        final_table_size: 6,
      });
      expect(tooLarge.ok).toBe(false);
      expect(tooLarge.issues.some((i) => i.code === 'INVALID_FINAL_TABLE_SIZE')).toBe(true);

      // Exceeds active player count (4 players, game allows up to 5, final_table_size = 5)
      const exceedsPlayers = singleGameOpenPlugin.checkFeasibility(
        [makeGame({ copies: 2, min_players: 2, max_players: 6 })],
        makePlayers(4),
        {
          ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
          include_final_table: true,
          final_table_size: 5,
        },
      );
      expect(exceedsPlayers.ok).toBe(false);
      expect(exceedsPlayers.issues.some((i) => i.code === 'INVALID_FINAL_TABLE_SIZE')).toBe(true);

      // Valid auto-sized Final Table (final_table_size: null -> min(12, 5) = 5)
      const validAuto = singleGameOpenPlugin.checkFeasibility([game], players, {
        ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
        rounds: 3,
        include_final_table: true,
        final_table_size: null,
      });
      expect(validAuto.ok).toBe(true);
      expect(validAuto.summary).toEqual({
        rounds: 4,
        active_players: 12,
        total_copies_available: 4,
        min_tables_needed: 3,
        note: '3 heats + Final Table (top 5)',
      });

      // Valid without Final Table -> no note, rounds = 3
      const noFinal = singleGameOpenPlugin.checkFeasibility([game], players, {
        ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
        rounds: 3,
        include_final_table: false,
      });
      expect(noFinal.ok).toBe(true);
      expect(noFinal.summary?.rounds).toBe(3);
      expect(noFinal.summary?.note).toBeUndefined();
    });
  });

  describe('generateSchedule', () => {
    it('satisfies all invariants for even & odd player counts and excludes inactive players', () => {
      const game = makeGame({ copies: 5, min_players: 3, max_players: 4 });

      for (const count of [6, 7, 10, 11, 16]) {
        const players = makePlayers(count, 2);
        const cfg: SingleGameOpenConfig = {
          ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
          rounds: 3,
          include_final_table: count % 2 === 0,
        };
        const res = singleGameOpenPlugin.generateSchedule([game], players, cfg, 12345);
        expect(res.ok).toBe(true);
        if (res.ok) {
          assertValidSingleGameOpenSchedule(res.schedule, game, players, cfg);
        }
      }
    });

    it('minimizes repeat opponents cleanly and runs well under 5 ms', () => {
      // 16 players, 3 rounds of 4x4 tables: naive sequential seating yields 3 * 24 - 24 = 48 repeats;
      // optimizer should achieve 0 or near-0 repeats!
      const game = makeGame({ copies: 4, min_players: 4, max_players: 4 });
      const players = makePlayers(16);
      const cfg: SingleGameOpenConfig = { ...DEFAULT_SINGLE_GAME_OPEN_CONFIG, rounds: 3 };

      const res = singleGameOpenPlugin.generateSchedule([game], players, cfg, 42);
      expect(res.ok).toBe(true);
      if (res.ok) {
        assertValidSingleGameOpenSchedule(res.schedule, game, players, cfg);
        expect(res.schedule.metrics.total_repeat_pairings).toBeLessThanOrEqual(2);
        expect(res.schedule.metrics.max_pair_meetings).toBeLessThanOrEqual(2);
        expect(res.schedule.metrics.solver_ms).toBeLessThan(5);
      }

      // Larger turnout: 32 players, 4 rounds of 8x4 tables
      const bigGame = makeGame({ copies: 8, min_players: 3, max_players: 4 });
      const bigPlayers = makePlayers(32);
      const bigCfg: SingleGameOpenConfig = { ...DEFAULT_SINGLE_GAME_OPEN_CONFIG, rounds: 4 };
      const bigRes = singleGameOpenPlugin.generateSchedule([bigGame], bigPlayers, bigCfg, 99);
      expect(bigRes.ok).toBe(true);
      if (bigRes.ok) {
        assertValidSingleGameOpenSchedule(bigRes.schedule, bigGame, bigPlayers, bigCfg);
        expect(bigRes.schedule.metrics.solver_ms).toBeLessThan(5);
      }
    });

    it('is deterministic for a given seed and varies across seeds', () => {
      const game = makeGame({ copies: 4, min_players: 3, max_players: 4 });
      const players = makePlayers(12);
      const cfg = DEFAULT_SINGLE_GAME_OPEN_CONFIG;

      const a = singleGameOpenPlugin.generateSchedule([game], players, cfg, 777);
      const b = singleGameOpenPlugin.generateSchedule([game], players, cfg, 777);
      const c = singleGameOpenPlugin.generateSchedule([game], players, cfg, 888);

      expect(a.ok && b.ok && c.ok).toBe(true);
      if (a.ok && b.ok && c.ok) {
        expect(a.schedule.assignments).toEqual(b.schedule.assignments);
        expect(a.schedule.tables).toEqual(b.schedule.tables);
        expect(a.schedule.assignments).not.toEqual(c.schedule.assignments);
      }
    });
  });

  describe('scoreTable', () => {
    it('delegates to normalized scoring with breakaway bonus', () => {
      const res = singleGameOpenPlugin.scoreTable(
        'individual_vp',
        [
          { player_id: 'p01', raw_vp: 90 },
          { player_id: 'p02', raw_vp: 30 },
          { player_id: 'p03', raw_vp: 20 },
          { player_id: 'p04', raw_vp: 20 },
        ],
        DEFAULT_SINGLE_GAME_OPEN_CONFIG,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        // avg VP = 40; 1.5 * 40 = 60; p01 has 90 >= 60 -> 80 + 10 = 90
        expect(res.results[0].table_rank).toBe(1);
        expect(res.results[0].bonus_awarded).toBe(true);
        expect(res.results[0].round_score).toBe(90);
        // p03 and p04 tie for 3rd/4th -> rank 3.5 -> score 30
        expect(res.results[2].table_rank).toBe(3.5);
        expect(res.results[2].round_score).toBe(30);
      }
    });
  });

  describe('Final Table progression, modification guard & standings', () => {
    const game = makeGame({ copies: 2, min_players: 3, max_players: 4 });
    const cfgWithFinal: SingleGameOpenConfig = {
      ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
      rounds: 2,
      include_final_table: true,
      final_table_size: 4,
    };

    function makeTwoHeatRounds(allScored = true): RuntimeRound[] {
      // 6 players across 2 heats of 3p tables:
      // Heat totals: p01=160, p02=130, p03=110, p04=100, p05=70, p06=30
      return [
        {
          id: 'r1',
          round_number: 1,
          status: 'completed',
          meta: { label: 'Heat 1' },
          tables: [
            buildScoredTable(1, 1, game, [
              { player_id: 'p01', raw_vp: 60, table_rank: 1, round_score: 80 },
              { player_id: 'p02', raw_vp: 45, table_rank: 2, round_score: 50 },
              { player_id: 'p05', raw_vp: 30, table_rank: 3, round_score: 20 },
            ]),
            buildScoredTable(1, 2, game, [
              { player_id: 'p03', raw_vp: 55, table_rank: 1, round_score: 80 },
              { player_id: 'p04', raw_vp: 40, table_rank: 2, round_score: 50 },
              { player_id: 'p06', raw_vp: 25, table_rank: 3, round_score: 20 },
            ]),
          ],
        },
        {
          id: 'r2',
          round_number: 2,
          status: allScored ? 'completed' : 'in_progress',
          meta: { label: 'Heat 2' },
          tables: [
            buildScoredTable(2, 1, game, [
              { player_id: 'p01', raw_vp: 65, table_rank: 1, round_score: 80 },
              { player_id: 'p04', raw_vp: 45, table_rank: 2, round_score: 50 },
              { player_id: 'p06', raw_vp: 20, table_rank: 3, round_score: 10 },
            ]),
            buildScoredTable(
              2,
              2,
              game,
              [
                { player_id: 'p02', raw_vp: 62, table_rank: 1, round_score: 80 },
                { player_id: 'p05', raw_vp: 42, table_rank: 2, round_score: 50 },
                { player_id: 'p03', raw_vp: 28, table_rank: 3, round_score: 30 },
              ],
              allScored,
            ),
          ],
        },
      ];
    }

    it('gates Final Table availability properly across lifecycle states', () => {
      const players = makePlayers(6);

      // Disabled when include_final_table = false
      const disabled = singleGameOpenPlugin.canGenerateNextRound!({
        games: [game],
        players,
        rounds: makeTwoHeatRounds(true),
        config: { ...cfgWithFinal, include_final_table: false },
      });
      expect(disabled.available).toBe(false);
      expect(disabled.label).toBeNull();

      // Blocked when heats not generated yet
      const noHeats = singleGameOpenPlugin.canGenerateNextRound!({
        games: [game],
        players,
        rounds: [],
        config: cfgWithFinal,
      });
      expect(noHeats.available).toBe(false);
      expect(noHeats.label).toBe('Final Table');

      // Blocked when a heat table is unscored
      const unscored = singleGameOpenPlugin.canGenerateNextRound!({
        games: [game],
        players,
        rounds: makeTwoHeatRounds(false),
        config: cfgWithFinal,
      });
      expect(unscored.available).toBe(false);
      expect(unscored.reason).toContain('Score all heat tables');

      // Available when all heat tables are scored
      const ready = singleGameOpenPlugin.canGenerateNextRound!({
        games: [game],
        players,
        rounds: makeTwoHeatRounds(true),
        config: cfgWithFinal,
      });
      expect(ready).toEqual({ available: true, label: 'Final Table', is_final: true });

      // Blocked once Final Table already exists
      const alreadyExists = singleGameOpenPlugin.canGenerateNextRound!({
        games: [game],
        players,
        rounds: [
          ...makeTwoHeatRounds(true),
          {
            id: 'r3',
            round_number: 3,
            status: 'pending',
            meta: { label: 'Final Table', is_final: true },
            tables: [],
          },
        ],
        config: cfgWithFinal,
      });
      expect(alreadyExists.available).toBe(false);
      expect(alreadyExists.reason).toContain('already been generated');
    });

    it('generates Final Table from top active heat standings and skips withdrawn players', () => {
      const players = makePlayers(6);
      // Withdraw #1 seed p01 -> p05 should be promoted into top 4!
      players[0].is_active = false;

      const state: TournamentRuntimeState<SingleGameOpenConfig> = {
        games: [game],
        players,
        rounds: makeTwoHeatRounds(true),
        config: cfgWithFinal,
      };

      const next = singleGameOpenPlugin.generateNextRound!(state);
      expect(next.ok).toBe(true);
      if (next.ok) {
        expect(next.round.round_number).toBe(3);
        expect(next.round.meta).toEqual({ label: 'Final Table', is_final: true });
        expect(next.round.tables).toEqual([
          { tournament_game_id: game.id, table_number: 1, copy_number: 1 },
        ]);
        expect(next.round.assignments.map((a) => a.player_id)).toEqual([
          'p02',
          'p03',
          'p04',
          'p05',
        ]);
      }

      // If too many players withdraw (only 3 active left, final_table_size = 4) -> clear error
      players[1].is_active = false;
      players[2].is_active = false;
      const tooFew = singleGameOpenPlugin.generateNextRound!(state);
      expect(tooFew.ok).toBe(false);
    });

    it('guards heat score modifications once Final Table exists while allowing Final Table edits', () => {
      const players = makePlayers(6);
      const heatRounds = makeTwoHeatRounds(true);

      // Before Final Table: editing Heat 1 or Heat 2 is allowed
      expect(
        singleGameOpenPlugin.canModifyRoundScores!(1, {
          games: [game],
          players,
          rounds: heatRounds,
          config: cfgWithFinal,
        }),
      ).toEqual({ ok: true });

      // After Final Table exists: editing Heat 1 or Heat 2 is blocked with message naming Final Table
      const withFinal: RuntimeRound[] = [
        ...heatRounds,
        {
          id: 'r3',
          round_number: 3,
          status: 'pending',
          meta: { label: 'Final Table', is_final: true },
          tables: [],
        },
      ];
      const modHeat1 = singleGameOpenPlugin.canModifyRoundScores!(1, {
        games: [game],
        players,
        rounds: withFinal,
        config: cfgWithFinal,
      });
      expect(modHeat1.ok).toBe(false);
      if (!modHeat1.ok) {
        expect(modHeat1.error).toContain('Final Table');
      }

      const modHeat2 = singleGameOpenPlugin.canModifyRoundScores!(2, {
        games: [game],
        players,
        rounds: withFinal,
        config: cfgWithFinal,
      });
      expect(modHeat2.ok).toBe(false);

      // Editing Final Table itself (round 3) is allowed!
      expect(
        singleGameOpenPlugin.canModifyRoundScores!(3, {
          games: [game],
          players,
          rounds: withFinal,
          config: cfgWithFinal,
        }),
      ).toEqual({ ok: true });
    });

    it('prioritizes Final Table finish over heat totals and breaks Final Table ties via heat score', () => {
      const players = makePlayers(6);
      const heatRounds = makeTwoHeatRounds(true);

      // Unscored Final Table -> falls back to standard cumulative standings
      const unscoredFinalRounds: RuntimeRound[] = [
        ...heatRounds,
        {
          id: 'r3',
          round_number: 3,
          status: 'pending',
          meta: { label: 'Final Table', is_final: true },
          tables: [
            buildScoredTable(
              3,
              1,
              game,
              [
                { player_id: 'p01', raw_vp: 0, table_rank: 1, round_score: 0 },
                { player_id: 'p02', raw_vp: 0, table_rank: 2, round_score: 0 },
                { player_id: 'p03', raw_vp: 0, table_rank: 3, round_score: 0 },
                { player_id: 'p04', raw_vp: 0, table_rank: 4, round_score: 0 },
              ],
              false,
            ),
          ],
        },
      ];
      const beforeFinal = singleGameOpenPlugin.computeStandings({
        games: [game],
        players,
        rounds: unscoredFinalRounds,
        config: cfgWithFinal,
        scoreRecords: roundsToScoreRecords(unscoredFinalRounds),
      });
      expect(beforeFinal.map((r) => r.player_id)).toEqual(['p01', 'p02', 'p03', 'p04', 'p05', 'p06']);
      expect(beforeFinal[0].tiebreaker_label).toBeUndefined();

      // Scored Final Table:
      // p04 (4th in heats, 100 pts) wins Final Table outright (80) -> #1 overall despite lower total (180) than p01 (180)
      // p02 (130 heat) and p03 (110 heat) TIE for 2nd at Final Table (table_rank 2.5, round_score 50) -> p02 ranks #2, p03 ranks #3
      // p01 (160 heat, 1st in heats) finishes 4th at Final Table (20) -> #4 overall
      const scoredFinalRounds: RuntimeRound[] = [
        ...heatRounds,
        {
          id: 'r3',
          round_number: 3,
          status: 'completed',
          meta: { label: 'Final Table', is_final: true },
          tables: [
            buildScoredTable(3, 1, game, [
              { player_id: 'p04', raw_vp: 75, table_rank: 1, round_score: 80 },
              { player_id: 'p02', raw_vp: 55, table_rank: 2.5, round_score: 50 },
              { player_id: 'p03', raw_vp: 55, table_rank: 2.5, round_score: 50 },
              { player_id: 'p01', raw_vp: 35, table_rank: 4, round_score: 20 },
            ]),
          ],
        },
      ];

      const standings = singleGameOpenPlugin.computeStandings({
        games: [game],
        players,
        rounds: scoredFinalRounds,
        config: cfgWithFinal,
        scoreRecords: roundsToScoreRecords(scoredFinalRounds),
      });

      expect(standings.map((r) => r.player_id)).toEqual(['p04', 'p02', 'p03', 'p01', 'p05', 'p06']);
      expect(standings.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(standings[0].tiebreaker_label).toBe('Final Table · 1st');
      expect(standings[1].tiebreaker_label).toBe('Final Table · T-2nd');
      expect(standings[2].tiebreaker_label).toBe('Final Table · T-2nd');
      expect(standings[3].tiebreaker_label).toBe('Final Table · 4th');
      expect(standings[4].tiebreaker_label).toBeUndefined();
      // round_scores includes all 3 rounds for finalists
      expect(standings[0].round_scores).toHaveLength(3);
      expect(standings[4].round_scores).toHaveLength(2);
    });

    it('never ties a finalist with a non-finalist even when heat scores match or exceed', () => {
      // Suppose p01 withdrew after scoring 160 in heats and skipped the Final Table,
      // while p05 played Final Table and finished 4th (total 70 + 20 = 90 < 160).
      // p05 (Final Table 4th) MUST still outrank non-finalist p01!
      const players = makePlayers(6);
      players[0].is_active = false;
      const heatRounds = makeTwoHeatRounds(true);
      const withFinal: RuntimeRound[] = [
        ...heatRounds,
        {
          id: 'r3',
          round_number: 3,
          status: 'completed',
          meta: { label: 'Final Table', is_final: true },
          tables: [
            buildScoredTable(3, 1, game, [
              { player_id: 'p02', raw_vp: 70, table_rank: 1, round_score: 80 },
              { player_id: 'p03', raw_vp: 60, table_rank: 2, round_score: 60 },
              { player_id: 'p04', raw_vp: 50, table_rank: 3, round_score: 40 },
              { player_id: 'p05', raw_vp: 40, table_rank: 4, round_score: 20 },
            ]),
          ],
        },
      ];

      const standings = singleGameOpenPlugin.computeStandings({
        games: [game],
        players,
        rounds: withFinal,
        config: cfgWithFinal,
        scoreRecords: roundsToScoreRecords(withFinal),
      });

      expect(standings.map((r) => r.player_id)).toEqual(['p02', 'p03', 'p04', 'p05', 'p01', 'p06']);
      expect(standings[3].rank).toBe(4);
      expect(standings[4].rank).toBe(5);
    });

    it('assigns shared competition rank and T-1st label when two finalists tie on all tiebreakers', () => {
      const players = makePlayers(4);
      const singleHeatCfg: SingleGameOpenConfig = {
        ...DEFAULT_SINGLE_GAME_OPEN_CONFIG,
        rounds: 1,
        include_final_table: true,
        final_table_size: 4,
      };
      const rounds: RuntimeRound[] = [
        {
          id: 'r1',
          round_number: 1,
          status: 'completed',
          meta: { label: 'Heat 1' },
          tables: [
            buildScoredTable(1, 1, game, [
              { player_id: 'p01', raw_vp: 50, table_rank: 1.5, round_score: 70 },
              { player_id: 'p02', raw_vp: 50, table_rank: 1.5, round_score: 70 },
              { player_id: 'p03', raw_vp: 40, table_rank: 3, round_score: 40 },
              { player_id: 'p04', raw_vp: 30, table_rank: 4, round_score: 20 },
            ]),
          ],
        },
        {
          id: 'r2',
          round_number: 2,
          status: 'completed',
          meta: { label: 'Final Table', is_final: true },
          tables: [
            buildScoredTable(2, 1, game, [
              { player_id: 'p01', raw_vp: 60, table_rank: 1.5, round_score: 70 },
              { player_id: 'p02', raw_vp: 60, table_rank: 1.5, round_score: 70 },
              { player_id: 'p03', raw_vp: 45, table_rank: 3, round_score: 40 },
              { player_id: 'p04', raw_vp: 25, table_rank: 4, round_score: 20 },
            ]),
          ],
        },
      ];

      const standings = singleGameOpenPlugin.computeStandings({
        games: [game],
        players,
        rounds,
        config: singleHeatCfg,
        scoreRecords: roundsToScoreRecords(rounds),
      });

      expect(standings.map((r) => r.rank)).toEqual([1, 1, 3, 4]);
      expect(standings[0].tiebreaker_label).toBe('Final Table · T-1st');
      expect(standings[1].tiebreaker_label).toBe('Final Table · T-1st');
      expect(standings[2].tiebreaker_label).toBe('Final Table · 3rd');
      expect(standings[3].tiebreaker_label).toBe('Final Table · 4th');
    });
  });
});
