import { describe, expect, it } from 'vitest';
import type { StandingsScoreRecord } from '../scoring';
import type {
  GeneratedNextRound,
  GeneratedSchedule,
  KnockoutConfig,
  RuntimeRound,
  RuntimeTable,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TournamentGameInput,
  TournamentPlayerInput,
  TournamentRuntimeState,
} from '../types';
import {
  canonicalSeedOrder,
  DEFAULT_KNOCKOUT_CONFIG,
  knockoutPlugin,
  singleElimRoundLabel,
} from './knockout';

// ---------------------------------------------------------------------------
// Test fixture helpers
// ---------------------------------------------------------------------------

function makePlayers(
  count: number,
  opts: { withManualSeeds?: boolean; inactiveCount?: number } = {},
): TournamentPlayerInput[] {
  const list: TournamentPlayerInput[] = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `p${String(i).padStart(3, '0')}`,
      display_name: `Player ${i}`,
      is_active: true,
      seed: opts.withManualSeeds ? i : null,
    });
  }
  const inactiveCount = opts.inactiveCount ?? 0;
  for (let j = 1; j <= inactiveCount; j++) {
    list.push({
      id: `inactive_${j}`,
      display_name: `Inactive ${j}`,
      is_active: false,
      seed: null,
    });
  }
  return list;
}

function makeGame(
  opts: Partial<TournamentGameInput> & {
    min_players?: number;
    max_players?: number;
    copies?: number;
    scoring_type?: ScoringType;
  } = {},
): TournamentGameInput {
  return {
    id: opts.id ?? 'tg_1',
    game_id: opts.game_id ?? 'game_1',
    title: opts.title ?? 'Duel Arena',
    copies: opts.copies ?? 8,
    min_players: opts.min_players ?? 2,
    max_players: opts.max_players ?? 2,
    scoring_type: opts.scoring_type ?? 'single_winner',
    display_order: opts.display_order ?? 1,
  };
}

function makeConfig(overrides: Partial<KnockoutConfig> = {}): KnockoutConfig {
  return {
    ...DEFAULT_KNOCKOUT_CONFIG,
    ...overrides,
  };
}

function buildRuntimeRoundFromSchedule(
  schedule: GeneratedSchedule,
  game: TournamentGameInput,
): RuntimeRound {
  const roundRow = schedule.rounds[0];
  const tables: RuntimeTable[] = schedule.tables.map((t) => {
    const tablePlayers = schedule.assignments
      .filter((a) => a.round_number === roundRow.round_number && a.table_number === t.table_number)
      .map((a) => ({
        player_id: a.player_id,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        effective_vp: null,
        table_rank: null,
        bonus_awarded: false,
        round_score: null,
      }));
    return {
      id: `r${roundRow.round_number}_t${t.table_number}`,
      round_number: roundRow.round_number,
      tournament_game_id: t.tournament_game_id,
      game_title: game.title,
      scoring_type: game.scoring_type,
      table_number: t.table_number,
      copy_number: t.copy_number,
      scored: false,
      meta: t.meta ?? null,
      players: tablePlayers,
    };
  });
  return {
    id: `round_${roundRow.round_number}`,
    round_number: roundRow.round_number,
    status: 'pending',
    meta: roundRow.meta ?? null,
    tables,
  };
}

function buildRuntimeRoundFromNext(
  nextRound: GeneratedNextRound,
  game: TournamentGameInput,
): RuntimeRound {
  const tables: RuntimeTable[] = nextRound.tables.map((t) => {
    const tablePlayers = nextRound.assignments
      .filter((a) => a.table_number === t.table_number)
      .map((a) => ({
        player_id: a.player_id,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        effective_vp: null,
        table_rank: null,
        bonus_awarded: false,
        round_score: null,
      }));
    return {
      id: `r${nextRound.round_number}_t${t.table_number}`,
      round_number: nextRound.round_number,
      tournament_game_id: t.tournament_game_id,
      game_title: game.title,
      scoring_type: game.scoring_type,
      table_number: t.table_number,
      copy_number: t.copy_number,
      scored: false,
      meta: t.meta ?? null,
      players: tablePlayers,
    };
  });
  return {
    id: `round_${nextRound.round_number}`,
    round_number: nextRound.round_number,
    status: 'pending',
    meta: nextRound.meta ?? null,
    tables,
  };
}

/**
 * Scores every table in `round` using `pickEntries` (which produces ScoreInputEntry[]
 * for a given table) through `knockoutPlugin.scoreTable`, mutating the round to scored
 * and appending StandingsScoreRecords.
 */
function scoreRound(
  round: RuntimeRound,
  config: KnockoutConfig,
  scoreRecords: StandingsScoreRecord[],
  pickEntries: (table: RuntimeTable, round: RuntimeRound) => ScoreInputEntry[],
): void {
  for (const tbl of round.tables) {
    const entries = pickEntries(tbl, round);
    const res = knockoutPlugin.scoreTable(tbl.scoring_type, entries, config, tbl.meta);
    if (!res.ok) {
      throw new Error(
        `scoreTable failed on R${round.round_number} T${tbl.table_number} (${tbl.meta?.match_id}): ${res.error}`,
      );
    }
    tbl.scored = true;
    tbl.players = res.results.map((r) => ({
      player_id: r.player_id,
      raw_vp: r.raw_vp,
      manual_rank: r.manual_rank,
      is_winner: r.is_winner,
      team_label: r.team_label,
      effective_vp: r.effective_vp,
      table_rank: r.table_rank,
      bonus_awarded: r.bonus_awarded,
      round_score: r.round_score,
    }));
    for (const r of res.results) {
      scoreRecords.push({
        player_id: r.player_id,
        round_number: round.round_number,
        round_label: round.meta?.label ?? null,
        table_id: tbl.id,
        table_number: tbl.table_number,
        tournament_game_id: tbl.tournament_game_id,
        game_title: tbl.game_title,
        scoring_type: tbl.scoring_type,
        table_rank: r.table_rank,
        round_score: r.round_score,
        bonus_awarded: r.bonus_awarded,
        is_winner: r.is_winner,
        raw_vp: r.raw_vp,
        manual_rank: r.manual_rank,
        team_label: r.team_label,
      });
    }
  }
  round.status = 'completed';
}

/** Default 1v1 picker: lowest player_id (higher seed) wins unless overridden. */
function default1v1HigherSeedWins(table: RuntimeTable): ScoreInputEntry[] {
  const ordered = [...table.players].sort((a, b) => a.player_id.localeCompare(b.player_id));
  if (table.scoring_type === 'individual_vp') {
    return ordered.map((p, idx) => ({
      player_id: p.player_id,
      raw_vp: idx === 0 ? 50 : 30,
    }));
  }
  return ordered.map((p, idx) => ({
    player_id: p.player_id,
    is_winner: idx === 0,
  }));
}

/** Default pod picker: lowest player_id finishes 1st, next 2nd, etc. via individual_vp. */
function defaultPodHigherSeedWins(table: RuntimeTable): ScoreInputEntry[] {
  const ordered = [...table.players].sort((a, b) => a.player_id.localeCompare(b.player_id));
  return ordered.map((p, idx) => ({
    player_id: p.player_id,
    raw_vp: 100 - idx * 15,
  }));
}

interface SimulationOutcome {
  rounds: RuntimeRound[];
  scoreRecords: StandingsScoreRecord[];
  standings: StandingRow[];
  totalMatches: number;
}

/**
 * Runs a full round-by-round Knockout tournament to completion while asserting
 * structural invariants at every round.
 */
function simulateFullKnockout(
  players: TournamentPlayerInput[],
  game: TournamentGameInput,
  config: KnockoutConfig,
  opts: {
    seed?: number;
    pickEntries?: (table: RuntimeTable, round: RuntimeRound) => ScoreInputEntry[];
    onRoundGenerated?: (round: RuntimeRound, allRounds: RuntimeRound[]) => void;
    onRoundScored?: (
      round: RuntimeRound,
      allRounds: RuntimeRound[],
      scoreRecords: StandingsScoreRecord[],
    ) => void;
  } = {},
): SimulationOutcome {
  const schedRes = knockoutPlugin.generateSchedule([game], players, config, opts.seed ?? 42);
  if (!schedRes.ok) {
    throw new Error(`generateSchedule failed: ${schedRes.error}`);
  }

  const rounds: RuntimeRound[] = [buildRuntimeRoundFromSchedule(schedRes.schedule, game)];
  const scoreRecords: StandingsScoreRecord[] = [];
  const picker =
    opts.pickEntries ??
    (config.pod_size >= 3 ? defaultPodHigherSeedWins : default1v1HigherSeedWins);

  const assertRoundInvariants = (round: RuntimeRound): void => {
    // Every generated round must have at least 1 real playable table.
    expect(round.tables.length).toBeGreaterThanOrEqual(1);

    // No duplicate players across tables within the same round.
    const seenPlayers = new Set<string>();
    const seenCopyNumbers = new Set<number>();
    const seenTableNumbers = new Set<number>();

    for (const tbl of round.tables) {
      expect(seenTableNumbers.has(tbl.table_number)).toBe(false);
      seenTableNumbers.add(tbl.table_number);
      expect(seenCopyNumbers.has(tbl.copy_number)).toBe(false);
      seenCopyNumbers.add(tbl.copy_number);

      expect(tbl.players.length).toBeGreaterThanOrEqual(game.min_players);
      expect(tbl.players.length).toBeLessThanOrEqual(game.max_players);

      for (const tp of tbl.players) {
        expect(seenPlayers.has(tp.player_id)).toBe(false);
        seenPlayers.add(tp.player_id);
      }
    }

    // Bye players in this round must not ALSO be seated at a table in this round.
    for (const bye of round.meta?.byes ?? []) {
      expect(seenPlayers.has(bye.player_id)).toBe(false);
    }
  };

  for (let iter = 0; iter < 50; iter++) {
    const currentRound = rounds[rounds.length - 1];
    assertRoundInvariants(currentRound);
    opts.onRoundGenerated?.(currentRound, rounds);

    // Before scoring currentRound, next round must NOT be available.
    const preAvail = knockoutPlugin.canGenerateNextRound!({
      games: [game],
      players,
      rounds,
      config,
    });
    expect(preAvail.available).toBe(false);

    // Score currentRound.
    scoreRound(currentRound, config, scoreRecords, picker);
    opts.onRoundScored?.(currentRound, rounds, scoreRecords);

    // Earlier rounds (if any) must be blocked by canModifyRoundScores; latest round allowed.
    expect(
      knockoutPlugin.canModifyRoundScores!(currentRound.round_number, {
        games: [game],
        players,
        rounds,
        config,
      }).ok,
    ).toBe(true);
    if (rounds.length >= 2) {
      expect(
        knockoutPlugin.canModifyRoundScores!(currentRound.round_number - 1, {
          games: [game],
          players,
          rounds,
          config,
        }).ok,
      ).toBe(false);
    }

    const state: TournamentRuntimeState<KnockoutConfig> = {
      games: [game],
      players,
      rounds,
      config,
    };
    const avail = knockoutPlugin.canGenerateNextRound!(state);
    if (!avail.available) {
      // Calling generateNextRound now must fail cleanly.
      const failNext = knockoutPlugin.generateNextRound!(state);
      expect(failNext.ok).toBe(false);
      break;
    }

    const nextRes = knockoutPlugin.generateNextRound!(state);
    if (!nextRes.ok) {
      throw new Error(`generateNextRound failed after R${currentRound.round_number}: ${nextRes.error}`);
    }
    expect(nextRes.round.round_number).toBe(currentRound.round_number + 1);
    rounds.push(buildRuntimeRoundFromNext(nextRes.round, game));
  }

  const standings = knockoutPlugin.computeStandings({
    games: [game],
    players,
    rounds,
    config,
    scoreRecords,
  });

  const totalMatches = rounds.reduce((sum, r) => sum + r.tables.length, 0);
  return { rounds, scoreRecords, standings, totalMatches };
}

// ---------------------------------------------------------------------------
// 1. Metadata & Config Validation
// ---------------------------------------------------------------------------

describe('knockoutPlugin metadata and config validation', () => {
  it('exposes exact plugin metadata and capabilities', () => {
    expect(knockoutPlugin.format).toBe('knockout');
    expect(knockoutPlugin.label).toBe('Knockout Brackets');
    expect(knockoutPlugin.description).toContain('Single or Double Elimination');
    expect(knockoutPlugin.schedulingMode).toBe('round_by_round');
    expect(knockoutPlugin.allowsScheduleGeneration).toBe(true);
    expect(knockoutPlugin.allowsNextRound).toBe(true);
    expect(knockoutPlugin.allowsPlayerSwap).toBe(true);
    expect(knockoutPlugin.supportsSeeding).toBe(true);

    const def = knockoutPlugin.defaultConfig();
    expect(def).toEqual(DEFAULT_KNOCKOUT_CONFIG);
    expect(def).not.toBe(DEFAULT_KNOCKOUT_CONFIG);
  });

  it('validates valid configs and applies defaults for missing fields', () => {
    expect(knockoutPlugin.validateConfig(undefined)).toEqual({
      ok: true,
      config: DEFAULT_KNOCKOUT_CONFIG,
    });
    expect(knockoutPlugin.validateConfig(null)).toEqual({
      ok: true,
      config: DEFAULT_KNOCKOUT_CONFIG,
    });
    expect(knockoutPlugin.validateConfig({})).toEqual({
      ok: true,
      config: DEFAULT_KNOCKOUT_CONFIG,
    });

    const de = knockoutPlugin.validateConfig({
      bracket_type: 'double_elimination',
      bracket_reset: false,
      seeding: 'manual',
    });
    expect(de.ok).toBe(true);
    if (de.ok) {
      expect(de.config.bracket_type).toBe('double_elimination');
      expect(de.config.pod_size).toBe(2);
      expect(de.config.advance_per_table).toBe(1);
      expect(de.config.bracket_reset).toBe(false);
      expect(de.config.seeding).toBe('manual');
    }

    const pods = knockoutPlugin.validateConfig({
      bracket_type: 'single_elimination',
      pod_size: 4,
      advance_per_table: 2,
      seeding: 'manual',
    });
    expect(pods.ok).toBe(true);
    if (pods.ok) {
      expect(pods.config.pod_size).toBe(4);
      expect(pods.config.advance_per_table).toBe(2);
    }
  });

  it('rejects invalid configs including Double Elimination pod_size/advance mismatches', () => {
    expect(knockoutPlugin.validateConfig('bad').ok).toBe(false);
    expect(knockoutPlugin.validateConfig([]).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ bracket_type: 'triple_elim' }).ok).toBe(false);

    // pod_size bounds
    expect(knockoutPlugin.validateConfig({ pod_size: 1 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ pod_size: 7 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ pod_size: 3.5 }).ok).toBe(false);

    // advance_per_table bounds and < pod_size
    expect(knockoutPlugin.validateConfig({ advance_per_table: 0 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ advance_per_table: 6 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ pod_size: 4, advance_per_table: 4 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ pod_size: 3, advance_per_table: 4 }).ok).toBe(false);

    // Double Elimination 1v1 restriction with exact plain-English error
    const dePod = knockoutPlugin.validateConfig({
      bracket_type: 'double_elimination',
      pod_size: 4,
      advance_per_table: 1,
    });
    expect(dePod).toEqual({
      ok: false,
      error: 'Double Elimination currently supports 1v1 matches (pod size 2, top 1 advances).',
    });

    const deAdv = knockoutPlugin.validateConfig({
      bracket_type: 'double_elimination',
      pod_size: 2,
      advance_per_table: 2,
    });
    expect(deAdv).toEqual({
      ok: false,
      error: 'Double Elimination currently supports 1v1 matches (pod size 2, top 1 advances).',
    });

    // Booleans, seeding, normalized scoring
    expect(knockoutPlugin.validateConfig({ third_place_match: 'yes' }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ bracket_reset: 1 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ seeding: 'snake' }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ min_score: 80, max_score: 20 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ bonus_multiplier: 0 }).ok).toBe(false);
    expect(knockoutPlugin.validateConfig({ bonus_points: -5 }).ok).toBe(false);
  });

  it('normalizes malformed configs safely without throwing', () => {
    expect(knockoutPlugin.normalizeConfig(null)).toEqual(DEFAULT_KNOCKOUT_CONFIG);
    const repairedDe = knockoutPlugin.normalizeConfig({
      bracket_type: 'double_elimination',
      pod_size: 5,
      advance_per_table: 3,
      seeding: 'manual',
    });
    expect(repairedDe.bracket_type).toBe('double_elimination');
    expect(repairedDe.pod_size).toBe(2);
    expect(repairedDe.advance_per_table).toBe(1);
    expect(repairedDe.seeding).toBe('manual');

    const repairedPod = knockoutPlugin.normalizeConfig({
      pod_size: 3,
      advance_per_table: 5,
    });
    expect(repairedPod.pod_size).toBe(3);
    expect(repairedPod.advance_per_table).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 2. Canonical Seeding & Round Labeling
// ---------------------------------------------------------------------------

describe('canonicalSeedOrder and singleElimRoundLabel', () => {
  it('generates standard recursive 1v1 seeding orders', () => {
    expect(canonicalSeedOrder(2)).toEqual([0, 1]);
    expect(canonicalSeedOrder(4)).toEqual([0, 3, 1, 2]);
    expect(canonicalSeedOrder(8)).toEqual([0, 7, 3, 4, 1, 6, 2, 5]);

    const s16 = canonicalSeedOrder(16);
    expect(s16).toHaveLength(16);
    expect(new Set(s16).size).toBe(16);
    // Every R1 pair sums to 15 (1v16, 8v9, 4v13, 5v12, 2v15, 7v10, 3v14, 6v11)
    for (let m = 0; m < 8; m++) {
      expect(s16[2 * m] + s16[2 * m + 1]).toBe(15);
    }
    // Seed 0 (1) in top half, Seed 1 (2) in bottom half
    expect(s16.slice(0, 8)).toContain(0);
    expect(s16.slice(8, 16)).toContain(1);
  });

  it('names single-elimination rounds accurately', () => {
    expect(singleElimRoundLabel(2, 1)).toBe('Final');
    expect(singleElimRoundLabel(4, 1)).toBe('Semifinals');
    expect(singleElimRoundLabel(4, 2)).toBe('Final');
    expect(singleElimRoundLabel(8, 1)).toBe('Quarterfinals');
    expect(singleElimRoundLabel(8, 2)).toBe('Semifinals');
    expect(singleElimRoundLabel(8, 3)).toBe('Final');
    expect(singleElimRoundLabel(16, 1)).toBe('Round of 16');
    expect(singleElimRoundLabel(32, 1)).toBe('Round of 32');
    expect(singleElimRoundLabel(64, 1)).toBe('Round of 64');
  });
});

// ---------------------------------------------------------------------------
// 3. Feasibility Checks
// ---------------------------------------------------------------------------

describe('knockoutPlugin.checkFeasibility', () => {
  it('enforces single game and game player bounds', () => {
    const players = makePlayers(8);
    expect(knockoutPlugin.checkFeasibility([], players, makeConfig()).ok).toBe(false);
    expect(
      knockoutPlugin.checkFeasibility([makeGame({ id: 'g1' }), makeGame({ id: 'g2' })], players, makeConfig()).ok,
    ).toBe(false);

    // 3-4 player game cannot run 1v1
    const res = knockoutPlugin.checkFeasibility(
      [makeGame({ min_players: 3, max_players: 4 })],
      players,
      makeConfig({ pod_size: 2 }),
    );
    expect(res.ok).toBe(false);
    expect(res.issues[0].code).toBe('POD_SIZE_OUT_OF_BOUNDS');

    // Invalid config rejected in feasibility
    const badCfg = knockoutPlugin.checkFeasibility(
      [makeGame({ min_players: 2, max_players: 4 })],
      players,
      makeConfig({ bracket_type: 'double_elimination', pod_size: 4 }),
    );
    expect(badCfg.ok).toBe(false);
    expect(badCfg.issues[0].code).toBe('INVALID_CONFIG');
  });

  it('validates 1v1 Single Elimination across player counts 2..64 and wave notes', () => {
    const game = makeGame({ copies: 2, min_players: 2, max_players: 2 });
    const cfg = makeConfig({ bracket_type: 'single_elimination', pod_size: 2 });

    expect(knockoutPlugin.checkFeasibility([game], makePlayers(1), cfg).ok).toBe(false);
    expect(knockoutPlugin.checkFeasibility([game], makePlayers(65), cfg).ok).toBe(false);

    const cases: Array<[number, number, number]> = [
      [2, 1, 1],
      [3, 2, 1],
      [4, 2, 2],
      [5, 3, 1],
      [8, 3, 2], // 4 R1 matches capped to 2 copies -> waves!
      [16, 4, 2],
      [64, 6, 2],
    ];
    for (const [x, expectedRounds, expectedMinTables] of cases) {
      const res = knockoutPlugin.checkFeasibility([game], makePlayers(x, { inactiveCount: 2 }), cfg);
      expect(res.ok).toBe(true);
      expect(res.summary?.rounds).toBe(expectedRounds);
      expect(res.summary?.active_players).toBe(x);
      expect(res.summary?.min_tables_needed).toBe(expectedMinTables);
      if (x === 8) {
        expect(res.summary?.note).toContain('2 waves');
      }
    }
  });

  it('validates 1v1 Double Elimination (rejects < 4 and > 64, accepts 4..64)', () => {
    const game = makeGame({ copies: 4, min_players: 2, max_players: 2 });
    const cfg = makeConfig({ bracket_type: 'double_elimination', pod_size: 2, advance_per_table: 1 });

    const tooFew = knockoutPlugin.checkFeasibility([game], makePlayers(3), cfg);
    expect(tooFew.ok).toBe(false);
    expect(tooFew.issues[0].code).toBe('TOO_FEW_PLAYERS');
    expect(tooFew.issues[0].suggestion).toContain('Single Elimination');

    expect(knockoutPlugin.checkFeasibility([game], makePlayers(65), cfg).ok).toBe(false);

    const cases: Array<[number, number]> = [
      [4, 4],
      [5, 6],
      [6, 6],
      [7, 6],
      [8, 6],
      [12, 8],
      [16, 8],
      [64, 12],
    ];
    for (const [x, expectedStages] of cases) {
      const res = knockoutPlugin.checkFeasibility([game], makePlayers(x), cfg);
      expect(res.ok).toBe(true);
      expect(res.summary?.rounds).toBe(expectedStages);
    }
  });

  it('pre-simulates Multiplayer Pod Elimination trees and catches infeasible trees', () => {
    const game = makeGame({ copies: 6, min_players: 3, max_players: 4, scoring_type: 'individual_vp' });

    // Valid trees
    const pod16to4 = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(16),
      makeConfig({ pod_size: 4, advance_per_table: 1 }),
    );
    expect(pod16to4.ok).toBe(true);
    expect(pod16to4.summary?.rounds).toBe(2);
    expect(pod16to4.summary?.note).toContain('16 → 4 (2 rounds)');

    const pod16to8to4 = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(16),
      makeConfig({ pod_size: 4, advance_per_table: 2 }),
    );
    expect(pod16to8to4.ok).toBe(true);
    expect(pod16to8to4.summary?.rounds).toBe(3);
    expect(pod16to8to4.summary?.note).toContain('16 → 8 → 4 (3 rounds)');

    const pod12to6to4 = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(12),
      makeConfig({ pod_size: 4, advance_per_table: 2 }),
    );
    expect(pod12to6to4.ok).toBe(true);
    expect(pod12to6to4.summary?.rounds).toBe(3);
    expect(pod12to6to4.summary?.note).toContain('12 → 6 → 4 (3 rounds)');

    const pod15to4 = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(15),
      makeConfig({ pod_size: 4, advance_per_table: 1 }),
    );
    expect(pod15to4.ok).toBe(true);
    expect(pod15to4.summary?.rounds).toBe(2);
    expect(pod15to4.summary?.note).toContain('15 → 4 (2 rounds)');

    // Infeasible tree: 20 -> 5 with pod_size=4, advance=1, min_players=3
    const pod20to5 = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(20),
      makeConfig({ pod_size: 4, advance_per_table: 1 }),
    );
    expect(pod20to5.ok).toBe(false);
    expect(pod20to5.issues[0].code).toBe('POD_TREE_INFEASIBLE');
    expect(pod20to5.issues[0].message).toContain('Round 2');
    expect(pod20to5.issues[0].message).toContain('5 players');
    expect(pod20to5.issues[0].suggestion).toContain('advance_per_table');

    // Infeasible tree: advance_per_table >= minTableSize (10 players -> pods [4,3,3], advance 3 doesn't shrink!)
    const nonShrinking = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(10),
      makeConfig({ pod_size: 4, advance_per_table: 3 }),
    );
    expect(nonShrinking.ok).toBe(false);
    expect(nonShrinking.issues[0].code).toBe('POD_TREE_INFEASIBLE');

    // Infeasible tree: final table too small (8 players -> 2 pods -> 2 advance, min_players=3)
    const smallFinal = knockoutPlugin.checkFeasibility(
      [game],
      makePlayers(8),
      makeConfig({ pod_size: 4, advance_per_table: 1 }),
    );
    expect(smallFinal.ok).toBe(false);
    expect(smallFinal.issues[0].code).toBe('POD_TREE_INFEASIBLE');
    expect(smallFinal.issues[0].message).toContain('Final round reaches 2 players');

    // > 128 players rejected
    expect(
      knockoutPlugin.checkFeasibility(
        [game],
        makePlayers(129),
        makeConfig({ pod_size: 4, advance_per_table: 1 }),
      ).ok,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. Wave & Physical Table Metadata
// ---------------------------------------------------------------------------

describe('wave and physical table metadata', () => {
  it('assigns unique copy_numbers plus wave and physical_table when matches exceed copies', () => {
    const game = makeGame({ copies: 2, min_players: 2, max_players: 2 });
    const players = makePlayers(8, { withManualSeeds: true });
    const cfg = makeConfig({ seeding: 'manual' });

    const res = knockoutPlugin.generateSchedule([game], players, cfg, 1);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.schedule.tables).toHaveLength(4);
    expect(res.schedule.tables.map((t) => t.table_number)).toEqual([1, 2, 3, 4]);
    expect(res.schedule.tables.map((t) => t.copy_number)).toEqual([1, 2, 3, 4]);
    expect(res.schedule.tables.map((t) => t.meta?.physical_table)).toEqual([1, 2, 1, 2]);
    expect(res.schedule.tables.map((t) => t.meta?.wave)).toEqual([1, 1, 2, 2]);
    expect(res.schedule.metrics.total_tables_used).toBe(2);
    expect(res.schedule.metrics.total_table_sessions).toBe(4);
  });

  it('omits wave metadata when copies cover all matches in the round', () => {
    const game = makeGame({ copies: 4, min_players: 2, max_players: 2 });
    const players = makePlayers(8, { withManualSeeds: true });
    const res = knockoutPlugin.generateSchedule([game], players, makeConfig({ seeding: 'manual' }), 1);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    for (const t of res.schedule.tables) {
      expect(t.meta?.wave).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. End-to-End 1v1 Single Elimination Simulations
// ---------------------------------------------------------------------------

describe('1v1 Single Elimination end-to-end simulations', () => {
  it('handles 2-player single-round Final directly', () => {
    const players = makePlayers(2, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual' });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(1);
    expect(out.rounds[0].meta?.label).toBe('Final');
    expect(out.rounds[0].meta?.is_final).toBe(true);
    expect(out.totalMatches).toBe(1);
    expect(out.standings[0]).toMatchObject({
      player_id: 'p001',
      rank: 1,
      elimination_status: 'champion',
      eliminated_round_label: 'Champion',
    });
    expect(out.standings[1]).toMatchObject({
      player_id: 'p002',
      rank: 2,
      elimination_status: 'runner_up',
      eliminated_round_label: 'Runner-Up',
    });
  });

  it('runs 4-player SE cleanly without 3rd-place match', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual', third_place_match: false });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(2);
    expect(out.rounds.map((r) => r.meta?.label)).toEqual(['Semifinals', 'Final']);
    expect(out.totalMatches).toBe(3);

    // Seed 1 beats Seed 4, Seed 2 beats Seed 3, Seed 1 beats Seed 2
    expect(out.standings.map((s) => [s.player_id, s.rank, s.elimination_status])).toEqual([
      ['p001', 1, 'champion'],
      ['p002', 2, 'runner_up'],
      ['p003', 3, 'eliminated'],
      ['p004', 3, 'eliminated'],
    ]);
  });

  it('runs 5-player SE with 3 first-round byes to top 3 seeds', () => {
    const players = makePlayers(5, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual' });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(3);
    expect(out.rounds.map((r) => r.meta?.label)).toEqual(['Quarterfinals', 'Semifinals', 'Final']);
    expect(out.totalMatches).toBe(4); // x - 1 = 4

    // Round 1: only 4v5 played; Seeds 1, 2, 3 receive byes!
    expect(out.rounds[0].tables).toHaveLength(1);
    expect(out.rounds[0].tables[0].players.map((p) => p.player_id).sort()).toEqual(['p004', 'p005']);
    expect(out.rounds[0].meta?.byes?.map((b) => b.player_id).sort()).toEqual([
      'p001',
      'p002',
      'p003',
    ]);

    // Round 2 (Semifinals): Seed 1 vs Seed 4 (winner of 4v5), Seed 2 vs Seed 3
    expect(out.rounds[1].tables).toHaveLength(2);
    expect(out.rounds[1].tables[0].players.map((p) => p.player_id)).toEqual(['p001', 'p004']);
    expect(out.rounds[1].tables[1].players.map((p) => p.player_id)).toEqual(['p002', 'p003']);

    // Final: Seed 1 vs Seed 2
    expect(out.rounds[2].tables[0].players.map((p) => p.player_id)).toEqual(['p001', 'p002']);
    expect(out.standings[0].player_id).toBe('p001');
    expect(out.standings[0].elimination_status).toBe('champion');
    expect(out.standings[1].player_id).toBe('p002');
    expect(out.standings[1].elimination_status).toBe('runner_up');
    // p004 won 1 match (QF) before losing SF, while p003 had a bye (0 wins) before losing SF!
    expect(out.standings[2].player_id).toBe('p004');
    expect(out.standings[3].player_id).toBe('p003');
    expect(out.standings[4].player_id).toBe('p005');
    expect(out.standings[4].eliminated_round_label).toBe('Quarterfinals');
  });

  it('runs 6-player SE with 2 byes and a 3rd-place match', () => {
    const players = makePlayers(6, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual', third_place_match: true });

    const out = simulateFullKnockout(players, game, cfg, {
      pickEntries: (tbl) => {
        // In TP-1 let higher player_id (p004) beat p003 to confirm winner gets 3rd Place!
        const ordered = [...tbl.players].sort((a, b) => a.player_id.localeCompare(b.player_id));
        if (tbl.meta?.match_id === 'TP-1') {
          return ordered.map((p, idx) => ({ player_id: p.player_id, is_winner: idx === 1 }));
        }
        return ordered.map((p, idx) => ({ player_id: p.player_id, is_winner: idx === 0 }));
      },
    });

    expect(out.rounds).toHaveLength(3);
    expect(out.totalMatches).toBe(6); // x - 1 + 1 third-place = 6
    expect(out.rounds[0].meta?.byes?.map((b) => b.player_id).sort()).toEqual(['p001', 'p002']);

    // Final round has Final + TP-1
    expect(out.rounds[2].tables).toHaveLength(2);
    expect(out.rounds[2].tables[0].meta?.bracket).toBe('winners');
    expect(out.rounds[2].tables[1].meta?.bracket).toBe('third_place');
    expect(out.rounds[2].tables[1].meta?.match_id).toBe('TP-1');

    expect(
      out.standings.map((s) => [s.player_id, s.rank, s.eliminated_round_label]),
    ).toEqual([
      ['p001', 1, 'Champion'],
      ['p002', 2, 'Runner-Up'],
      ['p004', 3, '3rd Place'],
      ['p003', 4, '4th Place'],
      ['p005', 5, 'Quarterfinals'],
      ['p006', 5, 'Quarterfinals'],
    ]);
  });

  it('does not emit a broken 3rd-place match for 3-player SE even when third_place_match is true', () => {
    const players = makePlayers(3, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual', third_place_match: true });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(2);
    expect(out.rounds[1].tables).toHaveLength(1);
    expect(out.rounds[1].tables[0].meta?.bracket).toBe('winners');
    expect(out.standings.map((s) => [s.player_id, s.rank])).toEqual([
      ['p001', 1],
      ['p002', 2],
      ['p003', 3],
    ]);
  });

  it('runs 8-player manual-seeded SE where Seed 1 and Seed 2 only meet in the Final', () => {
    const players = makePlayers(8, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual' });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(3);
    expect(out.totalMatches).toBe(7);

    // R1 pairs: 1v8, 4v5, 2v7, 3v6
    expect(out.rounds[0].tables.map((t) => t.players.map((p) => p.player_id))).toEqual([
      ['p001', 'p008'],
      ['p004', 'p005'],
      ['p002', 'p007'],
      ['p003', 'p006'],
    ]);
    // SF pairs: 1v4, 2v3
    expect(out.rounds[1].tables.map((t) => t.players.map((p) => p.player_id))).toEqual([
      ['p001', 'p004'],
      ['p002', 'p003'],
    ]);
    // Final: 1v2
    expect(out.rounds[2].tables.map((t) => t.players.map((p) => p.player_id))).toEqual([
      ['p001', 'p002'],
    ]);

    // Standings: Champion (1), Runner-Up (2), 2 SF losers tied 3rd, 4 QF losers tied 5th
    expect(out.standings.map((s) => s.rank)).toEqual([1, 2, 3, 3, 5, 5, 5, 5]);
    expect(out.standings.slice(2, 4).every((s) => s.eliminated_round_label === 'Semifinals')).toBe(true);
    expect(out.standings.slice(4, 8).every((s) => s.eliminated_round_label === 'Quarterfinals')).toBe(true);
  });

  it('handles player swap on unscored Round 1 tables gracefully', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual' });

    const out = simulateFullKnockout(players, game, cfg, {
      onRoundGenerated: (round) => {
        if (round.round_number === 1) {
          // Swap p004 (table 1) with p003 (table 2) before scoring
          const t1p = round.tables[0].players;
          const t2p = round.tables[1].players;
          const tmp = t1p[1];
          t1p[1] = t2p[1];
          t2p[1] = tmp;
        }
      },
      pickEntries: (tbl) => {
        // Let second player (p003 at T1, p004 at T2) upset!
        if (tbl.round_number === 1) {
          return [
            { player_id: tbl.players[0].player_id, is_winner: false },
            { player_id: tbl.players[1].player_id, is_winner: true },
          ];
        }
        return default1v1HigherSeedWins(tbl);
      },
    });

    // Final should be p003 vs p004!
    expect(out.rounds[1].tables[0].players.map((p) => p.player_id)).toEqual(['p003', 'p004']);
    expect(out.standings[0].player_id).toBe('p003');
    expect(out.standings[1].player_id).toBe('p004');
  });
});

// ---------------------------------------------------------------------------
// 6. End-to-End Multiplayer Pod Simulations
// ---------------------------------------------------------------------------

describe('Multiplayer Pod Elimination end-to-end simulations', () => {
  it('simulates 12p pods (pod_size=4, top 2 advance -> 12 -> 6 -> 4 Final) and separates same-table advancers', () => {
    const players = makePlayers(12, { withManualSeeds: true });
    const game = makeGame({ copies: 4, min_players: 3, max_players: 4, scoring_type: 'individual_vp' });
    const cfg = makeConfig({
      bracket_type: 'single_elimination',
      pod_size: 4,
      advance_per_table: 2,
      seeding: 'manual',
    });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(3);
    expect(out.rounds.map((r) => r.meta?.label)).toEqual(['Round 1', 'Semifinals', 'Final Table']);

    // R1: 3 pods of 4, snake-drafted so Seeds 1, 2, 3 are in 3 distinct pods!
    expect(out.rounds[0].tables).toHaveLength(3);
    const r1Pods = out.rounds[0].tables.map((t) => t.players.map((p) => p.player_id));
    expect(r1Pods.map((p) => p.length)).toEqual([4, 4, 4]);
    expect(r1Pods[0]).toContain('p001');
    expect(r1Pods[1]).toContain('p002');
    expect(r1Pods[2]).toContain('p003');

    // R2: 2 pods of 3 (6 advancers), and NO two players from the same R1 pod are paired together!
    expect(out.rounds[1].tables).toHaveLength(2);
    const r1Origin = new Map<string, number>();
    r1Pods.forEach((pod, idx) => pod.forEach((pid) => r1Origin.set(pid, idx)));
    for (const tbl of out.rounds[1].tables) {
      expect(tbl.players).toHaveLength(3);
      const origins = tbl.players.map((p) => r1Origin.get(p.player_id));
      expect(new Set(origins).size).toBe(3);
    }

    // R3: Final Table of 4 players, advances_count=1, is_final=true
    expect(out.rounds[2].tables).toHaveLength(1);
    expect(out.rounds[2].tables[0].players).toHaveLength(4);
    expect(out.rounds[2].tables[0].meta?.advances_count).toBe(1);
    expect(out.rounds[2].meta?.is_final).toBe(true);

    // Standings: Final Table (1st, 2nd, 3rd, 4th) > Semifinals (2 players) > Round 1 (6 players)
    expect(out.standings[0].rank).toBe(1);
    expect(out.standings[0].elimination_status).toBe('champion');
    expect(out.standings[1].rank).toBe(2);
    expect(out.standings[1].elimination_status).toBe('runner_up');
    expect(out.standings[2].eliminated_round_label).toBe('3rd Place');
    expect(out.standings[3].eliminated_round_label).toBe('4th Place');
    expect(out.standings.slice(4, 6).every((s) => s.eliminated_round_label === 'Semifinals')).toBe(true);
    expect(out.standings.slice(6, 12).every((s) => s.eliminated_round_label === 'Round 1')).toBe(true);
  });

  it('simulates 15p pods (pod_size=4, top 1 advance -> 15 -> 4 Final)', () => {
    const players = makePlayers(15, { withManualSeeds: true });
    const game = makeGame({ copies: 4, min_players: 3, max_players: 4, scoring_type: 'individual_vp' });
    const cfg = makeConfig({
      bracket_type: 'single_elimination',
      pod_size: 4,
      advance_per_table: 1,
      seeding: 'manual',
    });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(2);
    expect(out.rounds.map((r) => r.meta?.label)).toEqual(['Semifinals', 'Final Table']);

    // R1 balanced sizes [4, 4, 4, 3]
    expect(out.rounds[0].tables.map((t) => t.players.length)).toEqual([4, 4, 4, 3]);
    // R2 Final Table has 4 table winners
    expect(out.rounds[1].tables).toHaveLength(1);
    expect(out.rounds[1].tables[0].players).toHaveLength(4);
    expect(out.standings[0].elimination_status).toBe('champion');
    expect(out.standings[1].elimination_status).toBe('runner_up');
    expect(out.standings.slice(4).every((s) => s.eliminated_round_label === 'Semifinals')).toBe(true);
  });

  it('handles single-table pod tournament directly as Final Table', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame({ copies: 2, min_players: 3, max_players: 4, scoring_type: 'individual_vp' });
    const cfg = makeConfig({ pod_size: 4, advance_per_table: 1, seeding: 'manual' });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(1);
    expect(out.rounds[0].meta?.label).toBe('Final Table');
    expect(out.rounds[0].meta?.is_final).toBe(true);
    expect(out.rounds[0].tables[0].meta?.advances_count).toBe(1);
    expect(out.standings[0].player_id).toBe('p001');
    expect(out.standings[1].player_id).toBe('p002');
  });
});

// ---------------------------------------------------------------------------
// 7. End-to-End 1v1 Double Elimination Simulations
// ---------------------------------------------------------------------------

describe('1v1 Double Elimination end-to-end simulations', () => {
  it('4p DE: WB Champion wins GF-1 -> no Bracket Reset offered', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: true,
      seeding: 'manual',
    });

    const out = simulateFullKnockout(players, game, cfg);
    // Stages: WB R1 (2), WB R2 + LB R1 (2), LB R2 (1), GF-1 (1) -> 4 rounds, 6 matches
    expect(out.rounds).toHaveLength(4);
    expect(out.totalMatches).toBe(6);
    expect(out.rounds[3].tables[0].meta?.match_id).toBe('GF-1');

    expect(
      out.standings.map((s) => [s.player_id, s.rank, s.elimination_status, s.eliminated_round_label]),
    ).toEqual([
      ['p001', 1, 'champion', 'Champion'],
      ['p002', 2, 'runner_up', 'Runner-Up'],
      ['p003', 3, 'eliminated', '3rd Place'],
      ['p004', 4, 'eliminated', 'Losers Semifinal'],
    ]);
  });

  it('4p DE: LB Champion wins GF-1 -> GF-2 Reset offered & LB Champion wins title', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: true,
      seeding: 'manual',
    });

    let liveStandingsAfterGf1: StandingRow[] = [];

    const out = simulateFullKnockout(players, game, cfg, {
      pickEntries: (tbl) => {
        if (tbl.meta?.match_id === 'GF-1' || tbl.meta?.match_id === 'GF-2') {
          // Slot 1 (LB Champion) wins both GF-1 and GF-2!
          const lbChamp = tbl.meta.slot_order![1];
          return tbl.players.map((p) => ({
            player_id: p.player_id,
            is_winner: p.player_id === lbChamp,
          }));
        }
        return default1v1HigherSeedWins(tbl);
      },
      onRoundScored: (round, allRounds, records) => {
        if (round.tables.some((t) => t.meta?.match_id === 'GF-1')) {
          // After GF-1 upset, Grand Final Reset must be available!
          const avail = knockoutPlugin.canGenerateNextRound!({
            games: [game],
            players,
            rounds: allRounds,
            config: cfg,
          });
          expect(avail).toEqual({
            available: true,
            label: 'Grand Final Reset',
            is_final: true,
          });
          // Neither player should be crowned Champion yet!
          liveStandingsAfterGf1 = knockoutPlugin.computeStandings({
            games: [game],
            players,
            rounds: allRounds,
            config: cfg,
            scoreRecords: records,
          });
        }
      },
    });

    expect(liveStandingsAfterGf1.slice(0, 2).every((s) => s.elimination_status === 'active')).toBe(true);
    expect(liveStandingsAfterGf1[2].eliminated_round_label).toBe('3rd Place');

    // 5 rounds total including GF-2, 2*4 - 1 = 7 matches!
    expect(out.rounds).toHaveLength(5);
    expect(out.totalMatches).toBe(7);
    expect(out.rounds[4].meta?.label).toBe('Grand Final Reset');
    expect(out.rounds[4].tables[0].meta?.match_id).toBe('GF-2');
    expect(out.rounds[4].tables[0].meta?.bracket).toBe('grand_final_reset');

    // LB Champion (p002) is Champion, WB Champion (p001) is Runner-Up!
    expect(out.standings[0]).toMatchObject({
      player_id: 'p002',
      rank: 1,
      elimination_status: 'champion',
      eliminated_round_label: 'Champion',
    });
    expect(out.standings[1]).toMatchObject({
      player_id: 'p001',
      rank: 2,
      elimination_status: 'runner_up',
      eliminated_round_label: 'Runner-Up',
    });
  });

  it('4p DE with bracket_reset=false: LB Champion wins GF-1 -> immediate Champion without reset', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: false,
      seeding: 'manual',
    });

    const out = simulateFullKnockout(players, game, cfg, {
      pickEntries: (tbl) => {
        if (tbl.meta?.match_id === 'GF-1') {
          const lbChamp = tbl.meta.slot_order![1];
          return tbl.players.map((p) => ({
            player_id: p.player_id,
            is_winner: p.player_id === lbChamp,
          }));
        }
        return default1v1HigherSeedWins(tbl);
      },
    });

    expect(out.rounds).toHaveLength(4);
    expect(out.totalMatches).toBe(6);
    expect(out.standings[0]).toMatchObject({ player_id: 'p002', rank: 1, elimination_status: 'champion' });
    expect(out.standings[1]).toMatchObject({ player_id: 'p001', rank: 2, elimination_status: 'runner_up' });
  });

  it('5p, 6p, and 7p DE propagate odd byes cleanly into LB with zero duplicate players and zero empty rounds', () => {
    const game = makeGame({ copies: 8 });
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: true,
      seeding: 'manual',
    });

    for (const x of [5, 6, 7]) {
      const players = makePlayers(x, { withManualSeeds: true });

      // Scenario A: WB Champ wins GF-1 -> exact 2x - 2 matches
      const outA = simulateFullKnockout(players, game, cfg);
      expect(outA.totalMatches).toBe(2 * x - 2);
      expect(outA.standings[0].elimination_status).toBe('champion');
      expect(outA.standings[1].elimination_status).toBe('runner_up');
      expect(outA.standings[2].eliminated_round_label).toBe('3rd Place');

      // Verify loss counts: champion has 0 losses, everyone else has exactly 2 losses!
      const lossesA = new Map<string, number>();
      for (const p of players) lossesA.set(p.id, 0);
      for (const r of outA.rounds) {
        for (const t of r.tables) {
          const loser = t.players.find((p) => p.is_winner === false)!;
          lossesA.set(loser.player_id, (lossesA.get(loser.player_id) ?? 0) + 1);
        }
      }
      expect(lossesA.get(outA.standings[0].player_id)).toBe(0);
      for (const s of outA.standings.slice(1)) {
        expect(lossesA.get(s.player_id)).toBe(2);
      }

      // Scenario B: LB Champ wins GF-1 & GF-2 -> exact 2x - 1 matches
      const outB = simulateFullKnockout(players, game, cfg, {
        pickEntries: (tbl) => {
          if (tbl.meta?.match_id === 'GF-1' || tbl.meta?.match_id === 'GF-2') {
            const lbChamp = tbl.meta.slot_order![1];
            return tbl.players.map((p) => ({
              player_id: p.player_id,
              is_winner: p.player_id === lbChamp,
            }));
          }
          return default1v1HigherSeedWins(tbl);
        },
      });
      expect(outB.totalMatches).toBe(2 * x - 1);
      expect(outB.standings[0].elimination_status).toBe('champion');
      expect(outB.standings[1].elimination_status).toBe('runner_up');
    }
  });

  it('8p DE cross-seeding avoids immediate WB R1/R2 rematches in Losers Bracket', () => {
    const players = makePlayers(8, { withManualSeeds: true });
    const game = makeGame({ copies: 8 });
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: true,
      seeding: 'manual',
    });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(6);
    expect(out.totalMatches).toBe(14); // 2*8 - 2 = 14

    // Track WB R1 and WB R2 pairs
    const wbR1Tables = out.rounds[0].tables;
    expect(wbR1Tables.map((t) => t.meta?.match_id)).toEqual([
      'W-R1-M1',
      'W-R1-M2',
      'W-R1-M3',
      'W-R1-M4',
    ]);
    // Top half WB R1 losers (p008 from 1v8, p005 from 4v5) play L-R1-M1 -> p005 wins
    // Bottom half WB R1 losers (p007 from 2v7, p006 from 3v6) play L-R1-M2 -> p006 wins
    // Top half WB R2 (1v4) loser is p004 -> cross-seeded (reverse) into L-R2-M2 to face p006 (bottom half)!
    // Bottom half WB R2 (2v3) loser is p003 -> cross-seeded (reverse) into L-R2-M1 to face p005 (top half)!
    const lbR2Tables = out.rounds[2].tables;
    expect(lbR2Tables.map((t) => t.meta?.match_id)).toEqual(['L-R2-M1', 'L-R2-M2']);
    expect(lbR2Tables[0].meta?.slot_order).toEqual(['p005', 'p003']);
    expect(lbR2Tables[1].meta?.slot_order).toEqual(['p006', 'p004']);

    // Confirm neither L-R2 match is a rematch of any prior WB match!
    const wbPairs = new Set<string>();
    for (const r of out.rounds.slice(0, 2)) {
      for (const t of r.tables) {
        if (t.meta?.bracket === 'winners') {
          const key = t.players.map((p) => p.player_id).sort().join(':');
          wbPairs.add(key);
        }
      }
    }
    for (const t of lbR2Tables) {
      const key = t.players.map((p) => p.player_id).sort().join(':');
      expect(wbPairs.has(key)).toBe(false);
    }

    // Verify standings 1..8
    expect(out.standings[0]).toMatchObject({ player_id: 'p001', rank: 1, elimination_status: 'champion' });
    expect(out.standings[1]).toMatchObject({ player_id: 'p002', rank: 2, elimination_status: 'runner_up' });
    expect(out.standings[2]).toMatchObject({ rank: 3, eliminated_round_label: '3rd Place' });
    expect(out.standings[3]).toMatchObject({ rank: 4, eliminated_round_label: 'Losers Semifinal' });
    expect(out.standings.slice(4, 6).every((s) => s.eliminated_round_label === 'Losers Round 2')).toBe(true);
    expect(out.standings.slice(6, 8).every((s) => s.eliminated_round_label === 'Losers Round 1')).toBe(true);
  });

  it('verifies 16p DE cross-seeding (even reverse for WB R2, odd half-rotate for WB R3)', () => {
    const players = makePlayers(16, { withManualSeeds: true });
    const game = makeGame({ copies: 8 });
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: true,
      seeding: 'manual',
    });

    const out = simulateFullKnockout(players, game, cfg);
    expect(out.rounds).toHaveLength(8); // 2 * log2(16) = 8 stages
    expect(out.totalMatches).toBe(30); // 2*16 - 2

    // WB R2 (stage 2, w=2 even, M=4): losers drop reversed to L-R2-M4, M3, M2, M1 slot 1
    const wbR2 = out.rounds[1].tables.filter((t) => t.meta?.bracket === 'winners');
    expect(wbR2.map((t) => t.meta?.feeds_loser_to)).toEqual([
      { match_id: 'L-R2-M4', slot: 1 },
      { match_id: 'L-R2-M3', slot: 1 },
      { match_id: 'L-R2-M2', slot: 1 },
      { match_id: 'L-R2-M1', slot: 1 },
    ]);

    // WB R3 (stage 4, w=3 odd, M=2): losers rotate by half -> M1->L-R4-M2, M2->L-R4-M1 slot 1
    const wbR3 = out.rounds[3].tables.filter((t) => t.meta?.bracket === 'winners');
    expect(wbR3.map((t) => t.meta?.feeds_loser_to)).toEqual([
      { match_id: 'L-R4-M2', slot: 1 },
      { match_id: 'L-R4-M1', slot: 1 },
    ]);
  });

  it('satisfies full Double Elimination invariants for every player count 4..16, 17, 32, 33, and 64', () => {
    const game = makeGame({ copies: 4 }); // Also tests multi-wave generation!
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      bracket_reset: true,
      seeding: 'random',
    });

    const counts = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 32, 33, 64];
    for (const x of counts) {
      const players = makePlayers(x);
      const out = simulateFullKnockout(players, game, cfg, { seed: 100 + x });
      expect(out.totalMatches).toBe(2 * x - 2);
      expect(out.standings).toHaveLength(x);
      expect(out.standings[0].rank).toBe(1);
      expect(out.standings[0].elimination_status).toBe('champion');
      expect(out.standings[1].rank).toBe(2);
      expect(out.standings[1].elimination_status).toBe('runner_up');
      expect(out.standings[2].rank).toBe(3);
      expect(out.standings[2].eliminated_round_label).toBe('3rd Place');

      // Every non-champion lost exactly twice; champion lost 0 times.
      const losses = new Map<string, number>();
      for (const p of players) losses.set(p.id, 0);
      for (const r of out.rounds) {
        for (const t of r.tables) {
          const loser = t.players.find((p) => p.is_winner === false)!;
          losses.set(loser.player_id, (losses.get(loser.player_id) ?? 0) + 1);
        }
      }
      expect(losses.get(out.standings[0].player_id)).toBe(0);
      for (const s of out.standings.slice(1)) {
        expect(losses.get(s.player_id)).toBe(2);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Cutoff Tie Validation & Inline VP Tiebreaker Override
// ---------------------------------------------------------------------------

describe('knockoutPlugin.scoreTable cutoff tie validation & VP tiebreaker', () => {
  const cfg1v1 = makeConfig({ pod_size: 2, advance_per_table: 1 });
  const cfgPod2 = makeConfig({ pod_size: 4, advance_per_table: 2 });

  it('rejects tied 1v1 VP match without tiebreaker and accepts valid is_winner override preserving raw_vp', () => {
    const tiedEntries: ScoreInputEntry[] = [
      { player_id: 'p1', raw_vp: 42 },
      { player_id: 'p2', raw_vp: 42 },
    ];
    const rejected = knockoutPlugin.scoreTable('individual_vp', tiedEntries, cfg1v1, {
      advances_count: 1,
    });
    expect(rejected).toEqual({
      ok: false,
      error:
        'Knockout match cannot end in a tie for advancement. Select the tiebreaker winner to continue.',
    });

    // Both marked winner -> still rejected
    const bothWinners = knockoutPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p1', raw_vp: 42, is_winner: true },
        { player_id: 'p2', raw_vp: 42, is_winner: true },
      ],
      cfg1v1,
      { advances_count: 1 },
    );
    expect(bothWinners.ok).toBe(false);

    // Valid inline tiebreaker override
    const broken = knockoutPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p1', raw_vp: 42, is_winner: false },
        { player_id: 'p2', raw_vp: 42, is_winner: true },
      ],
      cfg1v1,
      { advances_count: 1 },
    );
    expect(broken.ok).toBe(true);
    if (!broken.ok) return;

    expect(broken.average_vp).toBe(42);
    expect(broken.results[0]).toMatchObject({
      player_id: 'p1',
      raw_vp: 42,
      effective_vp: 42,
      is_winner: false,
      table_rank: 2,
      round_score: 20,
    });
    expect(broken.results[1]).toMatchObject({
      player_id: 'p2',
      raw_vp: 42,
      effective_vp: 42,
      is_winner: true,
      table_rank: 1,
      round_score: 80,
    });
  });

  it('handles 4-player pod VP ties at cutoff and permits non-cutoff ties', () => {
    // Tie at cutoff (positions 2 and 3 tied at 30 VP when top 2 advance)
    const cutoffTie: ScoreInputEntry[] = [
      { player_id: 'p1', raw_vp: 50 },
      { player_id: 'p2', raw_vp: 30 },
      { player_id: 'p3', raw_vp: 30 },
      { player_id: 'p4', raw_vp: 10 },
    ];
    expect(
      knockoutPlugin.scoreTable('individual_vp', cutoffTie, cfgPod2, { advances_count: 2 }).ok,
    ).toBe(false);

    // Break tie in favor of p3 -> ranks [1, 3, 2, 4], real raw_vp preserved!
    const resolved = knockoutPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p1', raw_vp: 50 },
        { player_id: 'p2', raw_vp: 30, is_winner: false },
        { player_id: 'p3', raw_vp: 30, is_winner: true },
        { player_id: 'p4', raw_vp: 10 },
      ],
      cfgPod2,
      { advances_count: 2 },
    );
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.results.map((r) => [r.player_id, r.raw_vp, r.table_rank, r.is_winner])).toEqual([
        ['p1', 50, 1, null],
        ['p2', 30, 3, false],
        ['p3', 30, 2, true],
        ['p4', 10, 4, null],
      ]);
      // Linear base scores for n=4 (20..80): rank 1=80, rank 2=60, rank 3=40, rank 4=20
      // (p1 has 50 vs avg 30 -> 50*4=200 >= 1.5*120=180 -> bonus +10 => 90)
      expect(resolved.results.map((r) => r.round_score)).toEqual([90, 40, 60, 20]);
    }

    // 3-way tie for top 2 slots (needs EXACTLY 2 winners in tied group)
    const threeWayFail = knockoutPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p1', raw_vp: 30, is_winner: true },
        { player_id: 'p2', raw_vp: 30, is_winner: false },
        { player_id: 'p3', raw_vp: 30, is_winner: false },
        { player_id: 'p4', raw_vp: 10 },
      ],
      cfgPod2,
      { advances_count: 2 },
    );
    expect(threeWayFail.ok).toBe(false);

    const threeWayOk = knockoutPlugin.scoreTable(
      'individual_vp',
      [
        { player_id: 'p1', raw_vp: 30, is_winner: true },
        { player_id: 'p2', raw_vp: 30, is_winner: true },
        { player_id: 'p3', raw_vp: 30, is_winner: false },
        { player_id: 'p4', raw_vp: 10 },
      ],
      cfgPod2,
      { advances_count: 2 },
    );
    expect(threeWayOk.ok).toBe(true);
    if (threeWayOk.ok) {
      expect(threeWayOk.results.map((r) => r.table_rank)).toEqual([1.5, 1.5, 3, 4]);
    }

    // Non-cutoff ties (1st/2nd tied when top 2 advance; 3rd/4th tied when top 2 advance) are allowed!
    expect(
      knockoutPlugin.scoreTable(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 50 },
          { player_id: 'p2', raw_vp: 50 },
          { player_id: 'p3', raw_vp: 20 },
          { player_id: 'p4', raw_vp: 20 },
        ],
        cfgPod2,
        { advances_count: 2 },
      ).ok,
    ).toBe(true);
  });

  it('preserves team_label during team_vp tiebreaker resolution', () => {
    const res = knockoutPlugin.scoreTable(
      'team_vp',
      [
        { player_id: 'p1', raw_vp: 25, team_label: 'Red', is_winner: true },
        { player_id: 'p2', raw_vp: 25, team_label: 'Blue', is_winner: false },
      ],
      cfg1v1,
      { advances_count: 1 },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.results[0]).toMatchObject({ team_label: 'Red', raw_vp: 25, table_rank: 1, is_winner: true });
      expect(res.results[1]).toMatchObject({ team_label: 'Blue', raw_vp: 25, table_rank: 2, is_winner: false });
    }
  });

  it('validates cutoff ties for individual_rank, single_winner, and team_win_loss', () => {
    // individual_rank cutoff tie rejected
    const rankTie = knockoutPlugin.scoreTable(
      'individual_rank',
      [
        { player_id: 'p1', manual_rank: 1 },
        { player_id: 'p2', manual_rank: 2 },
        { player_id: 'p3', manual_rank: 2 },
        { player_id: 'p4', manual_rank: 4 },
      ],
      cfgPod2,
      { advances_count: 2 },
    );
    expect(rankTie).toEqual({
      ok: false,
      error:
        'Knockout match cannot end in a tie for advancement. Break the tie so a clear advancing set exists.',
    });

    // individual_rank non-cutoff tie accepted
    expect(
      knockoutPlugin.scoreTable(
        'individual_rank',
        [
          { player_id: 'p1', manual_rank: 1 },
          { player_id: 'p2', manual_rank: 1 },
          { player_id: 'p3', manual_rank: 3 },
          { player_id: 'p4', manual_rank: 4 },
        ],
        cfgPod2,
        { advances_count: 2 },
      ).ok,
    ).toBe(true);

    // single_winner with advances_count=2 on 4p pod rejected (3 losers tied for 2nd)
    expect(
      knockoutPlugin.scoreTable(
        'single_winner',
        [
          { player_id: 'p1', is_winner: true },
          { player_id: 'p2', is_winner: false },
          { player_id: 'p3', is_winner: false },
          { player_id: 'p4', is_winner: false },
        ],
        cfgPod2,
        { advances_count: 2 },
      ).ok,
    ).toBe(false);

    // team_win_loss 2v2: advances_count=2 accepted, advances_count=1 rejected
    const twlEntries: ScoreInputEntry[] = [
      { player_id: 'p1', is_winner: true, team_label: 'A' },
      { player_id: 'p2', is_winner: true, team_label: 'A' },
      { player_id: 'p3', is_winner: false, team_label: 'B' },
      { player_id: 'p4', is_winner: false, team_label: 'B' },
    ];
    expect(
      knockoutPlugin.scoreTable('team_win_loss', twlEntries, cfgPod2, { advances_count: 2 }).ok,
    ).toBe(true);
    expect(
      knockoutPlugin.scoreTable('team_win_loss', twlEntries, cfgPod2, { advances_count: 1 }).ok,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 9. canModifyRoundScores Guard & Live Standings Ordering
// ---------------------------------------------------------------------------

describe('canModifyRoundScores and live standings ordering', () => {
  it('blocks edits to earlier rounds once downstream rounds exist', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual' });
    const out = simulateFullKnockout(players, game, cfg);

    const state: TournamentRuntimeState<KnockoutConfig> = {
      games: [game],
      players,
      rounds: out.rounds,
      config: cfg,
    };

    const r1Check = knockoutPlugin.canModifyRoundScores!(1, state);
    expect(r1Check.ok).toBe(false);
    if (!r1Check.ok) {
      expect(r1Check.error).toContain('Final');
    }

    const r2Check = knockoutPlugin.canModifyRoundScores!(2, state);
    expect(r2Check.ok).toBe(true);
  });

  it('orders live Double Elimination standings: WB active > LB active > eliminated, with wins/score/seed tiebreaks', () => {
    const players = makePlayers(8, { withManualSeeds: true });
    const game = makeGame({ copies: 8, scoring_type: 'individual_vp' });
    const cfg = makeConfig({
      bracket_type: 'double_elimination',
      seeding: 'manual',
    });

    let liveAfterStage2: StandingRow[] = [];

    simulateFullKnockout(players, game, cfg, {
      onRoundScored: (round, allRounds, records) => {
        if (round.round_number === 2) {
          // After Stage 2 (WB R2 + LB R1):
          // - 2 players undefeated in WB (p001, p002): 'active' (2 wins)
          // - 2 players dropped from WB R2 to LB (p003, p004): 'losers_bracket' (1 win)
          // - 2 players won LB R1 (p005, p006): 'losers_bracket' (1 win)
          // - 2 players lost LB R1 (p007, p008): 'eliminated' ('Losers Round 1')
          liveAfterStage2 = knockoutPlugin.computeStandings({
            games: [game],
            players,
            rounds: allRounds,
            config: cfg,
            scoreRecords: records,
          });
        }
      },
    });

    expect(liveAfterStage2).toHaveLength(8);
    // Top 2: WB undefeated ('active')
    expect(liveAfterStage2.slice(0, 2).map((s) => s.player_id)).toEqual(['p001', 'p002']);
    expect(liveAfterStage2.slice(0, 2).every((s) => s.elimination_status === 'active')).toBe(true);

    // Next 4: LB alive ('losers_bracket'), ranked strictly below WB active and above eliminated
    expect(liveAfterStage2.slice(2, 6).every((s) => s.elimination_status === 'losers_bracket')).toBe(true);
    expect(new Set(liveAfterStage2.slice(2, 6).map((s) => s.player_id))).toEqual(
      new Set(['p003', 'p004', 'p005', 'p006']),
    );
    // All 4 have identical wins (1) & score (100), so display order follows seed ASC (p003..p006)
    expect(liveAfterStage2.slice(2, 6).map((s) => s.player_id)).toEqual([
      'p003',
      'p004',
      'p005',
      'p006',
    ]);

    // Bottom 2: eliminated in LB R1
    expect(liveAfterStage2.slice(6, 8).map((s) => s.player_id)).toEqual(['p007', 'p008']);
    expect(liveAfterStage2.slice(6, 8).every((s) => s.elimination_status === 'eliminated')).toBe(true);
    expect(liveAfterStage2.slice(6, 8).every((s) => s.eliminated_round_label === 'Losers Round 1')).toBe(true);
  });

  it('breaks ties within the same elimination stage by table_wins DESC then total_score DESC', () => {
    const players = makePlayers(4, { withManualSeeds: true });
    const game = makeGame({ scoring_type: 'individual_vp' });
    const cfg = makeConfig({ seeding: 'manual', third_place_match: false });

    const out = simulateFullKnockout(players, game, cfg, {
      pickEntries: (tbl) => {
        // Semifinal 1 (p001 vs p004): p001 scores 90, p004 scores 20 (base 20)
        // Semifinal 2 (p002 vs p003): p002 scores 40, p003 scores 39 -> wait both losers get min_score=20!
        // To differentiate total_score on same elimination stage, award breakaway bonus or custom config!
        // Wait: in 4p SE with 1v1, both losers get min_score=20 unless bonus triggered (impossible for loser).
        // Let's test 8p SE below for distinct total_score! Here verify both tie at rank 3.
        return default1v1HigherSeedWins(tbl);
      },
    });
    expect(out.standings[2].rank).toBe(3);
    expect(out.standings[3].rank).toBe(3);

    // 8p SE with VP scoring: p004 gets a breakaway bonus (+10) in QF while p003 does not ->
    // Both lose SF (same stage, both 1 win), p004 has total_score 110 > p003's 100 -> p004 ranks 3rd, p003 ranks 4th!
    const players8 = makePlayers(8, { withManualSeeds: true });
    const out8 = simulateFullKnockout(players8, game, cfg, {
      pickEntries: (tbl) => {
        const ordered = [...tbl.players].sort((a, b) => a.player_id.localeCompare(b.player_id));
        if (tbl.round_number === 1 && tbl.meta?.match_id === 'W-R1-M2') {
          // p004 vs p005: p004 gets 90 vs 10 (90*2=180 >= 1.5*100=150 -> +10 bonus -> 90 pts)
          return [
            { player_id: ordered[0].player_id, raw_vp: 90 },
            { player_id: ordered[1].player_id, raw_vp: 10 },
          ];
        }
        return [
          { player_id: ordered[0].player_id, raw_vp: 50 },
          { player_id: ordered[1].player_id, raw_vp: 45 },
        ];
      },
    });

    expect(out8.standings[2]).toMatchObject({
      player_id: 'p004',
      rank: 3,
      table_wins: 1,
      total_score: 110,
      eliminated_round_label: 'Semifinals',
    });
    expect(out8.standings[3]).toMatchObject({
      player_id: 'p003',
      rank: 4,
      table_wins: 1,
      total_score: 100,
      eliminated_round_label: 'Semifinals',
    });
  });

  it('returns clean active standings in draft state (before Round 1 is generated)', () => {
    const players = makePlayers(4, { withManualSeeds: true, inactiveCount: 1 });
    const game = makeGame();
    const cfg = makeConfig({ seeding: 'manual' });

    const standings = knockoutPlugin.computeStandings({
      games: [game],
      players,
      rounds: [],
      config: cfg,
      scoreRecords: [],
    });

    expect(standings).toHaveLength(5);
    expect(standings.slice(0, 4).every((s) => s.elimination_status === 'active' && s.rank === 1)).toBe(true);
    expect(standings.slice(0, 4).map((s) => s.player_id)).toEqual(['p001', 'p002', 'p003', 'p004']);
    expect(standings[4]).toMatchObject({
      player_id: 'inactive_1',
      rank: 5,
      elimination_status: 'eliminated',
    });
  });
});
