import {
  computeStandings as computeNormalizedStandings,
  scoreTable as scoreTableNormalized,
  type ScoreTableResult,
  type StandingsScoreRecord,
} from '../scoring';
import type {
  FeasibilityIssue,
  FeasibilityResult,
  GeneratedAssignmentRow,
  GeneratedNextRound,
  GeneratedRoundRow,
  GeneratedTableRow,
  NextRoundAvailability,
  RuntimeRound,
  ScheduleMetrics,
  ScoreInputEntry,
  ScoringType,
  SingleGameOpenConfig,
  StandingRow,
  TournamentGameInput,
  TournamentPlayerInput,
  TournamentRuntimeState,
} from '../types';
import {
  computeBalancedTableSizes,
  createMulberry32,
  extractNormalizedScoring,
  guardDownstreamRounds,
  isPlainObject,
  optimizeIntraRoundSeating,
  pickSeed,
  sortActivePlayers,
  sortGames,
  validateNormalizedScoring,
} from './shared';
import type {
  NextRoundGenerationResult,
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
} from './types';

export const DEFAULT_SINGLE_GAME_OPEN_CONFIG: Readonly<SingleGameOpenConfig> = {
  rounds: 3,
  include_final_table: false,
  final_table_size: null,
  min_score: 20,
  max_score: 80,
  bonus_multiplier: 1.5,
  bonus_points: 10,
};

const MIN_ROUNDS = 1;
const MAX_ROUNDS = 12;
const MIN_FINAL_TABLE_SIZE = 2;
const MAX_FINAL_TABLE_SIZE = 20;

const STANDINGS_TIE_EPS = 1e-4;
const STANDINGS_TIE_FLOAT_TOL = 1e-12;
const RANK_EQ_EPS = 1e-6;

function withinTieEpsilon(a: number, b: number): boolean {
  return Math.abs(a - b) <= STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL;
}

function compareDescWithTieEps(a: number, b: number): number {
  if (withinTieEpsilon(a, b)) return 0;
  return b - a;
}

function compareAscWithTieEps(a: number, b: number): number {
  if (withinTieEpsilon(a, b)) return 0;
  return a - b;
}

function formatOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function normalizeSingleGameOpenConfig(raw: unknown): SingleGameOpenConfig {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_SINGLE_GAME_OPEN_CONFIG };
  }
  const scoring = extractNormalizedScoring(raw);
  const rounds =
    typeof raw.rounds === 'number' &&
    Number.isInteger(raw.rounds) &&
    raw.rounds >= MIN_ROUNDS &&
    raw.rounds <= MAX_ROUNDS
      ? raw.rounds
      : DEFAULT_SINGLE_GAME_OPEN_CONFIG.rounds;
  const include_final_table =
    typeof raw.include_final_table === 'boolean'
      ? raw.include_final_table
      : DEFAULT_SINGLE_GAME_OPEN_CONFIG.include_final_table;

  let final_table_size: number | null = DEFAULT_SINGLE_GAME_OPEN_CONFIG.final_table_size;
  if (raw.final_table_size === null || raw.final_table_size === undefined) {
    final_table_size = null;
  } else if (
    typeof raw.final_table_size === 'number' &&
    Number.isInteger(raw.final_table_size) &&
    raw.final_table_size >= MIN_FINAL_TABLE_SIZE &&
    raw.final_table_size <= MAX_FINAL_TABLE_SIZE
  ) {
    final_table_size = raw.final_table_size;
  }

  return {
    ...scoring,
    rounds,
    include_final_table,
    final_table_size,
  };
}

export function validateSingleGameOpenConfig(
  raw: unknown,
): { ok: true; config: SingleGameOpenConfig } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, config: { ...DEFAULT_SINGLE_GAME_OPEN_CONFIG } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Tournament configuration must be an object' };
  }

  let rounds = DEFAULT_SINGLE_GAME_OPEN_CONFIG.rounds;
  if (raw.rounds !== undefined) {
    if (
      typeof raw.rounds !== 'number' ||
      !Number.isInteger(raw.rounds) ||
      raw.rounds < MIN_ROUNDS ||
      raw.rounds > MAX_ROUNDS
    ) {
      return {
        ok: false,
        error: `rounds must be a whole number between ${MIN_ROUNDS} and ${MAX_ROUNDS}`,
      };
    }
    rounds = raw.rounds;
  }

  let include_final_table = DEFAULT_SINGLE_GAME_OPEN_CONFIG.include_final_table;
  if (raw.include_final_table !== undefined) {
    if (typeof raw.include_final_table !== 'boolean') {
      return { ok: false, error: 'include_final_table must be a boolean' };
    }
    include_final_table = raw.include_final_table;
  }

  let final_table_size: number | null = DEFAULT_SINGLE_GAME_OPEN_CONFIG.final_table_size;
  if (raw.final_table_size !== undefined && raw.final_table_size !== null) {
    if (
      typeof raw.final_table_size !== 'number' ||
      !Number.isInteger(raw.final_table_size) ||
      raw.final_table_size < MIN_FINAL_TABLE_SIZE ||
      raw.final_table_size > MAX_FINAL_TABLE_SIZE
    ) {
      return {
        ok: false,
        error: `final_table_size must be null or a whole number between ${MIN_FINAL_TABLE_SIZE} and ${MAX_FINAL_TABLE_SIZE}`,
      };
    }
    final_table_size = raw.final_table_size;
  }

  const scoringRes = validateNormalizedScoring(raw);
  if (!scoringRes.ok) {
    return scoringRes;
  }

  return {
    ok: true,
    config: {
      ...scoringRes.scoring,
      rounds,
      include_final_table,
      final_table_size,
    },
  };
}

function validateGameSpecs(
  games: readonly TournamentGameInput[],
  issues: FeasibilityIssue[],
): boolean {
  let hasInvalid = false;
  for (const g of games) {
    if (!Number.isInteger(g.min_players) || g.min_players < 2) {
      hasInvalid = true;
      issues.push({
        code: 'INVALID_GAME_MIN_PLAYERS',
        tournament_game_id: g.id,
        message: `"${g.title}" must have a minimum player count of at least 2 (currently ${g.min_players}).`,
        suggestion: `Set minimum players for "${g.title}" to a whole number of at least 2.`,
      });
    }
    if (!Number.isInteger(g.max_players) || g.max_players < g.min_players) {
      hasInvalid = true;
      issues.push({
        code: 'INVALID_GAME_MAX_PLAYERS',
        tournament_game_id: g.id,
        message: `"${g.title}" max players (${g.max_players}) cannot be less than min players (${g.min_players}).`,
        suggestion: `Set maximum players for "${g.title}" to at least ${Math.max(2, g.min_players)}.`,
      });
    }
    if (!Number.isInteger(g.copies) || g.copies < 1) {
      hasInvalid = true;
      issues.push({
        code: 'INVALID_GAME_COPIES',
        tournament_game_id: g.id,
        message: `"${g.title}" must have at least 1 copy available (currently ${g.copies}).`,
        suggestion: `Set available copies for "${g.title}" to 1 or more.`,
      });
    }
  }
  return !hasInvalid;
}

function extractScoreRecordsFromRounds(rounds: readonly RuntimeRound[]): StandingsScoreRecord[] {
  const records: StandingsScoreRecord[] = [];
  for (const round of rounds) {
    for (const table of round.tables) {
      if (!table.scored) continue;
      for (const p of table.players) {
        if (p.table_rank === null || p.round_score === null) continue;
        records.push({
          player_id: p.player_id,
          round_number: round.round_number,
          round_label: round.meta?.label ?? null,
          table_id: table.id,
          table_number: table.table_number,
          tournament_game_id: table.tournament_game_id,
          game_title: table.game_title,
          scoring_type: table.scoring_type,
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
  return records;
}

function evaluateFeasibility(
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
  config?: SingleGameOpenConfig,
): {
  feasibility: FeasibilityResult;
  cfg: SingleGameOpenConfig | null;
  game: TournamentGameInput | null;
  activePlayers: TournamentPlayerInput[];
  balanced: Extract<ReturnType<typeof computeBalancedTableSizes>, { ok: true }> | null;
} {
  const cfgRes = validateSingleGameOpenConfig(config);
  if (!cfgRes.ok) {
    return {
      feasibility: {
        ok: false,
        issues: [
          {
            code: 'INVALID_CONFIG',
            message: cfgRes.error,
            suggestion: 'Fix the Single-Game Open configuration settings and try again.',
          },
        ],
      },
      cfg: null,
      game: null,
      activePlayers: [],
      balanced: null,
    };
  }

  const cfg = cfgRes.config;
  const sortedGames = sortGames(games);
  const activePlayers = sortActivePlayers(players);
  const x = activePlayers.length;
  const totalCopiesAvailable = sortedGames.reduce(
    (sum, g) => sum + (Number.isInteger(g.copies) && g.copies > 0 ? g.copies : 0),
    0,
  );
  const totalRounds = cfg.rounds + (cfg.include_final_table ? 1 : 0);

  const issues: FeasibilityIssue[] = [];

  if (sortedGames.length === 0) {
    issues.push({
      code: 'NO_GAMES',
      message: 'Single-Game Open requires exactly 1 game, but no game has been added.',
      suggestion: 'Add 1 game with its min/max player counts and available copies.',
    });
  } else if (sortedGames.length > 1) {
    issues.push({
      code: 'MULTIPLE_GAMES_NOT_ALLOWED',
      message: `Single-Game Open supports exactly 1 game, but ${sortedGames.length} games are configured.`,
      suggestion:
        'Remove extra games so only 1 game remains, or switch to Tabletop Tour for a multi-game tournament.',
    });
  }

  const specsValid = validateGameSpecs(sortedGames, issues);

  if (x < 2) {
    issues.push({
      code: 'TOO_FEW_PLAYERS',
      message: `At least 2 active players are required to generate a schedule (currently ${x}).`,
      suggestion: 'Add or activate players so at least 2 players are active.',
    });
  }

  if (issues.length > 0 || !specsValid) {
    return {
      feasibility: {
        ok: false,
        issues,
        summary: {
          rounds: totalRounds,
          active_players: x,
          total_copies_available: totalCopiesAvailable,
        },
      },
      cfg,
      game: null,
      activePlayers,
      balanced: null,
    };
  }

  const game = sortedGames[0];
  const balanced = computeBalancedTableSizes(x, game);
  if (!balanced.ok) {
    issues.push(balanced.issue);
  }

  const finalSize = cfg.final_table_size ?? Math.min(x, game.max_players);
  if (cfg.include_final_table) {
    if (finalSize < game.min_players && (cfg.final_table_size !== null || balanced.ok)) {
      issues.push({
        code: 'INVALID_FINAL_TABLE_SIZE',
        tournament_game_id: game.id,
        message: `Final Table size (${finalSize}) is smaller than "${game.title}"'s minimum of ${game.min_players} players per table.`,
        suggestion: `Set Final Table size to at least ${game.min_players} (up to ${Math.min(x, game.max_players)}) or leave it automatic.`,
      });
    } else if (finalSize > game.max_players) {
      issues.push({
        code: 'INVALID_FINAL_TABLE_SIZE',
        tournament_game_id: game.id,
        message: `Final Table size (${finalSize}) exceeds "${game.title}"'s maximum of ${game.max_players} players per table.`,
        suggestion: `Lower Final Table size to at most ${Math.min(x, game.max_players)} or leave it automatic.`,
      });
    } else if (finalSize > x) {
      issues.push({
        code: 'INVALID_FINAL_TABLE_SIZE',
        tournament_game_id: game.id,
        message: `Final Table size (${finalSize}) exceeds the ${x} active players in the tournament.`,
        suggestion: `Lower Final Table size to at most ${Math.min(x, game.max_players)}, add more players, or leave it automatic.`,
      });
    }
  }

  if (issues.length > 0 || !balanced.ok) {
    return {
      feasibility: {
        ok: false,
        issues,
        summary: {
          rounds: totalRounds,
          active_players: x,
          total_copies_available: game.copies,
          ...(balanced.ok ? { min_tables_needed: balanced.tablesCount } : {}),
        },
      },
      cfg,
      game,
      activePlayers,
      balanced: null,
    };
  }

  const note = cfg.include_final_table
    ? `${cfg.rounds} heat${cfg.rounds === 1 ? '' : 's'} + Final Table (top ${finalSize})`
    : undefined;

  return {
    feasibility: {
      ok: true,
      issues: [],
      summary: {
        rounds: totalRounds,
        active_players: x,
        total_copies_available: game.copies,
        min_tables_needed: balanced.tablesCount,
        ...(note !== undefined ? { note } : {}),
      },
    },
    cfg,
    game,
    activePlayers,
    balanced,
  };
}

export const singleGameOpenPlugin: TournamentFormatPlugin<SingleGameOpenConfig> = {
  format: 'single_game_open',
  label: 'Single-Game Open',
  description:
    'Everyone plays the same game across multiple heats with balanced tables and minimal repeat opponents, with an optional championship Final Table.',
  schedulingMode: 'upfront',
  allowsScheduleGeneration: true,
  allowsNextRound: true,
  allowsPlayerSwap: true,
  supportsSeeding: false,

  defaultConfig(): SingleGameOpenConfig {
    return { ...DEFAULT_SINGLE_GAME_OPEN_CONFIG };
  },

  normalizeConfig(raw: unknown): SingleGameOpenConfig {
    return normalizeSingleGameOpenConfig(raw);
  },

  validateConfig(raw: unknown) {
    return validateSingleGameOpenConfig(raw);
  },

  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config?: SingleGameOpenConfig,
  ): FeasibilityResult {
    return evaluateFeasibility(games, players, config).feasibility;
  },

  scoreTable(
    scoringType: ScoringType,
    entries: readonly ScoreInputEntry[],
    config: SingleGameOpenConfig,
  ): ScoreTableResult {
    return scoreTableNormalized(scoringType, entries, {
      min_score: config.min_score,
      max_score: config.max_score,
      bonus_multiplier: config.bonus_multiplier,
      bonus_points: config.bonus_points,
    });
  },

  generateSchedule(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config: SingleGameOpenConfig,
    seed?: number,
  ): ScheduleGenerationResult {
    const startMs = performance.now();
    const prep = evaluateFeasibility(games, players, config);
    if (!prep.feasibility.ok || !prep.cfg || !prep.game || !prep.balanced) {
      const error =
        prep.feasibility.issues[0]?.message ?? 'Tournament configuration is not feasible.';
      return { ok: false, error, feasibility: prep.feasibility };
    }

    const { cfg, game, activePlayers, balanced } = prep;
    const x = activePlayers.length;
    const resolvedSeed = pickSeed(seed);
    const rng = createMulberry32(resolvedSeed);

    const roundTableSizes = Array.from({ length: cfg.rounds }, () => balanced.sizes);
    const optimized = optimizeIntraRoundSeating(x, roundTableSizes, rng);

    const rounds: GeneratedRoundRow[] = [];
    const tables: GeneratedTableRow[] = [];
    const assignments: GeneratedAssignmentRow[] = [];

    for (let r = 1; r <= cfg.rounds; r++) {
      rounds.push({
        round_number: r,
        meta: {
          label: cfg.include_final_table ? `Heat ${r}` : `Round ${r}`,
        },
      });

      const roundTables = optimized.roundTables[r - 1];
      for (let t = 0; t < roundTables.length; t++) {
        const tableNumber = t + 1;
        tables.push({
          round_number: r,
          tournament_game_id: game.id,
          table_number: tableNumber,
          copy_number: tableNumber,
        });

        const occupants = roundTables[t];
        for (let i = 0; i < occupants.length; i++) {
          assignments.push({
            round_number: r,
            table_number: tableNumber,
            player_id: activePlayers[occupants[i]].id,
          });
        }
      }
    }

    const solverMs = Math.max(0, Math.round((performance.now() - startMs) * 100) / 100);
    const metrics: ScheduleMetrics = {
      total_tables_used: balanced.tablesCount,
      total_copies_available: game.copies,
      total_table_sessions: cfg.rounds * balanced.tablesCount,
      max_table_spread: balanced.spread,
      total_repeat_pairings: optimized.totalRepeatPairings,
      max_pair_meetings: optimized.maxPairMeetings,
      solver_ms: solverMs,
    };

    return {
      ok: true,
      schedule: {
        seed: resolvedSeed,
        rounds,
        tables,
        assignments,
        metrics,
      },
    };
  },

  canGenerateNextRound(state: TournamentRuntimeState<SingleGameOpenConfig>): NextRoundAvailability {
    const cfg = normalizeSingleGameOpenConfig(state.config);
    if (!cfg.include_final_table) {
      return {
        available: false,
        label: null,
        reason: 'Final Table is not enabled for this tournament.',
      };
    }

    if (state.rounds.length < cfg.rounds) {
      return {
        available: false,
        label: 'Final Table',
        reason: 'Generate the preliminary heats first.',
      };
    }

    if (state.rounds.some((r) => r.meta?.is_final) || state.rounds.length > cfg.rounds) {
      return {
        available: false,
        label: null,
        reason: 'Final Table has already been generated.',
      };
    }

    const heats = state.rounds.filter((r) => !r.meta?.is_final);
    const allScored =
      heats.length === cfg.rounds &&
      heats.every((r) => r.tables.length > 0 && r.tables.every((t) => t.scored));
    if (!allScored) {
      return {
        available: false,
        label: 'Final Table',
        reason: 'Score all heat tables before generating the Final Table.',
      };
    }

    return {
      available: true,
      label: 'Final Table',
      is_final: true,
    };
  },

  generateNextRound(
    state: TournamentRuntimeState<SingleGameOpenConfig>,
  ): NextRoundGenerationResult {
    const availability = singleGameOpenPlugin.canGenerateNextRound!(state);
    if (!availability.available) {
      return {
        ok: false,
        error: availability.reason ?? 'Final Table cannot be generated right now.',
      };
    }

    const cfgRes = validateSingleGameOpenConfig(state.config);
    if (!cfgRes.ok) {
      return { ok: false, error: cfgRes.error };
    }
    const cfg = cfgRes.config;

    const sortedGames = sortGames(state.games);
    if (sortedGames.length !== 1) {
      const issue: FeasibilityIssue = {
        code: sortedGames.length === 0 ? 'NO_GAMES' : 'MULTIPLE_GAMES_NOT_ALLOWED',
        message: 'Single-Game Open requires exactly 1 game to generate the Final Table.',
        suggestion: 'Ensure exactly 1 game is configured for the tournament.',
      };
      return { ok: false, error: issue.message, issues: [issue] };
    }

    const game = sortedGames[0];
    const heatRecords = extractScoreRecordsFromRounds(state.rounds);
    const heatStandings = computeNormalizedStandings(state.players, heatRecords);
    const activeRanked = heatStandings.filter((row) => row.is_active);
    const finalSize = cfg.final_table_size ?? Math.min(activeRanked.length, game.max_players);

    if (finalSize < game.min_players) {
      const issue: FeasibilityIssue = {
        code: 'INVALID_FINAL_TABLE_SIZE',
        tournament_game_id: game.id,
        message: `Final Table requires at least ${game.min_players} active players for "${game.title}", but Final Table size resolved to ${finalSize}.`,
        suggestion: `Ensure at least ${game.min_players} players remain active and set Final Table size to at least ${game.min_players}.`,
      };
      return { ok: false, error: issue.message, issues: [issue] };
    }

    if (finalSize > game.max_players) {
      const issue: FeasibilityIssue = {
        code: 'INVALID_FINAL_TABLE_SIZE',
        tournament_game_id: game.id,
        message: `Final Table size (${finalSize}) exceeds "${game.title}"'s maximum of ${game.max_players} players.`,
        suggestion: `Lower Final Table size to at most ${Math.min(activeRanked.length, game.max_players)}.`,
      };
      return { ok: false, error: issue.message, issues: [issue] };
    }

    if (activeRanked.length < finalSize) {
      const issue: FeasibilityIssue = {
        code: 'TOO_FEW_ACTIVE_FINALISTS',
        tournament_game_id: game.id,
        message: `Final Table requires ${finalSize} active players, but only ${activeRanked.length} active player${activeRanked.length === 1 ? ' remains' : 's remain'}.`,
        suggestion: `Reactivate withdrawn players or lower Final Table size to ${Math.max(game.min_players, activeRanked.length)}.`,
      };
      return { ok: false, error: issue.message, issues: [issue] };
    }

    const finalists = activeRanked.slice(0, finalSize);
    const nextRoundNumber = state.rounds.length + 1;

    const round: GeneratedNextRound = {
      round_number: nextRoundNumber,
      meta: {
        label: 'Final Table',
        is_final: true,
      },
      tables: [
        {
          tournament_game_id: game.id,
          table_number: 1,
          copy_number: 1,
        },
      ],
      assignments: finalists.map((f) => ({
        table_number: 1,
        player_id: f.player_id,
      })),
    };

    return { ok: true, round };
  },

  canModifyRoundScores(
    roundNumber: number,
    state: TournamentRuntimeState<SingleGameOpenConfig>,
  ): { ok: true } | { ok: false; error: string } {
    const finalRounds = state.rounds.filter(
      (r) => r.meta?.is_final === true && r.round_number > roundNumber,
    );
    if (finalRounds.length > 0) {
      return guardDownstreamRounds(roundNumber, finalRounds);
    }
    return { ok: true };
  },

  computeStandings(input: StandingsComputationInput<SingleGameOpenConfig>): StandingRow[] {
    const finalRound = input.rounds.find(
      (r) => r.meta?.is_final === true && r.tables.some((t) => t.scored),
    );
    if (!finalRound) {
      return computeNormalizedStandings(input.players, input.scoreRecords);
    }

    const finalRecords = input.scoreRecords.filter(
      (rec) => rec.round_number === finalRound.round_number,
    );
    if (finalRecords.length === 0) {
      return computeNormalizedStandings(input.players, input.scoreRecords);
    }

    const allStandings = computeNormalizedStandings(input.players, input.scoreRecords);
    const heatRecords = input.scoreRecords.filter(
      (rec) => rec.round_number !== finalRound.round_number,
    );
    const heatStandings = computeNormalizedStandings(input.players, heatRecords);
    const heatScoreByPlayer = new Map<string, number>(
      heatStandings.map((row) => [row.player_id, row.total_score]),
    );
    const finalRecordByPlayer = new Map<string, StandingsScoreRecord>(
      finalRecords.map((rec) => [rec.player_id, rec]),
    );

    const finalistRows: StandingRow[] = [];
    const nonFinalistRows: StandingRow[] = [];
    for (const row of allStandings) {
      if (finalRecordByPlayer.has(row.player_id)) {
        finalistRows.push({ ...row });
      } else {
        nonFinalistRows.push({ ...row });
      }
    }

    // Build Final Table position labels ("Final Table · 1st" / "Final Table · T-1st").
    const finalRanks = finalRecords.map((r) => r.table_rank);
    const buildFinalLabel = (tableRank: number): string => {
      let strictlyBetter = 0;
      let sameCount = 0;
      for (const r of finalRanks) {
        if (r < tableRank - RANK_EQ_EPS) strictlyBetter++;
        else if (Math.abs(r - tableRank) <= RANK_EQ_EPS) sameCount++;
      }
      const isTied = sameCount > 1 || !Number.isInteger(tableRank);
      const pos = sameCount > 1 ? strictlyBetter + 1 : Math.floor(tableRank);
      return isTied
        ? `Final Table · T-${formatOrdinal(pos)}`
        : `Final Table · ${formatOrdinal(pos)}`;
    };

    finalistRows.sort((a, b) => {
      const fa = finalRecordByPlayer.get(a.player_id)!;
      const fb = finalRecordByPlayer.get(b.player_id)!;

      const rankCmp = compareAscWithTieEps(fa.table_rank, fb.table_rank);
      if (rankCmp !== 0) return rankCmp;

      const finalScoreCmp = compareDescWithTieEps(fa.round_score, fb.round_score);
      if (finalScoreCmp !== 0) return finalScoreCmp;

      const heatA = heatScoreByPlayer.get(a.player_id) ?? 0;
      const heatB = heatScoreByPlayer.get(b.player_id) ?? 0;
      const heatCmp = compareDescWithTieEps(heatA, heatB);
      if (heatCmp !== 0) return heatCmp;

      if (a.table_wins !== b.table_wins) return b.table_wins - a.table_wins;

      const highCmp = compareDescWithTieEps(a.highest_round_score, b.highest_round_score);
      if (highCmp !== 0) return highCmp;

      const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
        sensitivity: 'base',
      });
      if (nameCmp !== 0) return nameCmp;
      const exactNameCmp = a.display_name.localeCompare(b.display_name);
      if (exactNameCmp !== 0) return exactNameCmp;
      return a.player_id.localeCompare(b.player_id);
    });

    for (const row of finalistRows) {
      const rec = finalRecordByPlayer.get(row.player_id)!;
      row.tiebreaker_label = buildFinalLabel(rec.table_rank);
    }

    const combined: StandingRow[] = [...finalistRows, ...nonFinalistRows];

    for (let i = 0; i < combined.length; i++) {
      if (i === 0) {
        combined[i].rank = 1;
        continue;
      }
      const prev = combined[i - 1];
      const cur = combined[i];

      if (i < finalistRows.length) {
        const fPrev = finalRecordByPlayer.get(prev.player_id)!;
        const fCur = finalRecordByPlayer.get(cur.player_id)!;
        const heatPrev = heatScoreByPlayer.get(prev.player_id) ?? 0;
        const heatCur = heatScoreByPlayer.get(cur.player_id) ?? 0;
        const tied =
          withinTieEpsilon(fCur.table_rank, fPrev.table_rank) &&
          withinTieEpsilon(fCur.round_score, fPrev.round_score) &&
          withinTieEpsilon(heatCur, heatPrev) &&
          cur.table_wins === prev.table_wins &&
          withinTieEpsilon(cur.highest_round_score, prev.highest_round_score);
        cur.rank = tied ? prev.rank : i + 1;
      } else if (i === finalistRows.length) {
        // Finalists never tie with non-finalists.
        cur.rank = i + 1;
      } else {
        const tied =
          withinTieEpsilon(cur.total_score, prev.total_score) &&
          cur.table_wins === prev.table_wins &&
          withinTieEpsilon(cur.highest_round_score, prev.highest_round_score) &&
          cur.bonus_count === prev.bonus_count;
        cur.rank = tied ? prev.rank : i + 1;
      }
    }

    return combined;
  },
};
