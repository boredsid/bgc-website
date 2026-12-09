import {
  computeStandings as computeBaseStandings,
  DEFAULT_TABLETOP_TOUR_CONFIG,
  scoreTable as scoreTableNormalized,
} from '../scoring';
import type {
  FeasibilityIssue,
  FeasibilityResult,
  GeneratedAssignmentRow,
  GeneratedNextRound,
  GeneratedRoundRow,
  GeneratedTableRow,
  KingOfTheHillConfig,
  NextRoundAvailability,
  PlayerMovement,
  RoundMeta,
  RuntimeRound,
  ScheduleMetrics,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TableMeta,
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
  pickSeed,
  sortActivePlayers,
  sortGames,
  sortSeededPlayers,
  validateNormalizedScoring,
} from './shared';
import type {
  NextRoundGenerationResult,
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
} from './types';

export const DEFAULT_KING_OF_THE_HILL_CONFIG: Readonly<KingOfTheHillConfig> = {
  rounds: 4,
  promote_count: 1,
  relegate_count: 1,
  ranking_mode: 'final_table_position',
  seeding: 'random',
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

const MIN_ROUNDS = 2;
const MAX_ROUNDS = 15;
const MIN_MOVE_COUNT = 1;
const MAX_MOVE_COUNT = 3;
const RANK_EPS = 1e-6;
const STANDINGS_TIE_EPS = 1e-4;
const STANDINGS_TIE_FLOAT_TOL = 1e-12;

export function normalizeKingOfTheHillConfig(raw: unknown): KingOfTheHillConfig {
  const scoring = extractNormalizedScoring(raw);
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_KING_OF_THE_HILL_CONFIG, ...scoring };
  }

  const rounds =
    typeof raw.rounds === 'number' &&
    Number.isInteger(raw.rounds) &&
    raw.rounds >= MIN_ROUNDS &&
    raw.rounds <= MAX_ROUNDS
      ? raw.rounds
      : DEFAULT_KING_OF_THE_HILL_CONFIG.rounds;

  const promote_count =
    typeof raw.promote_count === 'number' &&
    Number.isInteger(raw.promote_count) &&
    raw.promote_count >= MIN_MOVE_COUNT &&
    raw.promote_count <= MAX_MOVE_COUNT
      ? raw.promote_count
      : DEFAULT_KING_OF_THE_HILL_CONFIG.promote_count;

  const relegate_count =
    typeof raw.relegate_count === 'number' &&
    Number.isInteger(raw.relegate_count) &&
    raw.relegate_count >= MIN_MOVE_COUNT &&
    raw.relegate_count <= MAX_MOVE_COUNT
      ? raw.relegate_count
      : DEFAULT_KING_OF_THE_HILL_CONFIG.relegate_count;

  const ranking_mode =
    raw.ranking_mode === 'final_table_position' || raw.ranking_mode === 'cumulative_points'
      ? raw.ranking_mode
      : DEFAULT_KING_OF_THE_HILL_CONFIG.ranking_mode;

  const seeding =
    raw.seeding === 'random' || raw.seeding === 'manual'
      ? raw.seeding
      : DEFAULT_KING_OF_THE_HILL_CONFIG.seeding;

  return {
    rounds,
    promote_count,
    relegate_count,
    ranking_mode,
    seeding,
    ...scoring,
  };
}

export function validateKingOfTheHillConfig(
  raw: unknown,
): { ok: true; config: KingOfTheHillConfig } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, config: { ...DEFAULT_KING_OF_THE_HILL_CONFIG } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'King of the Hill configuration must be an object' };
  }

  const scoringCheck = validateNormalizedScoring(raw);
  if (!scoringCheck.ok) {
    return scoringCheck;
  }

  let rounds = DEFAULT_KING_OF_THE_HILL_CONFIG.rounds;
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

  let promote_count = DEFAULT_KING_OF_THE_HILL_CONFIG.promote_count;
  if (raw.promote_count !== undefined) {
    if (
      typeof raw.promote_count !== 'number' ||
      !Number.isInteger(raw.promote_count) ||
      raw.promote_count < MIN_MOVE_COUNT ||
      raw.promote_count > MAX_MOVE_COUNT
    ) {
      return {
        ok: false,
        error: `promote_count must be a whole number between ${MIN_MOVE_COUNT} and ${MAX_MOVE_COUNT}`,
      };
    }
    promote_count = raw.promote_count;
  }

  let relegate_count = DEFAULT_KING_OF_THE_HILL_CONFIG.relegate_count;
  if (raw.relegate_count !== undefined) {
    if (
      typeof raw.relegate_count !== 'number' ||
      !Number.isInteger(raw.relegate_count) ||
      raw.relegate_count < MIN_MOVE_COUNT ||
      raw.relegate_count > MAX_MOVE_COUNT
    ) {
      return {
        ok: false,
        error: `relegate_count must be a whole number between ${MIN_MOVE_COUNT} and ${MAX_MOVE_COUNT}`,
      };
    }
    relegate_count = raw.relegate_count;
  }

  let ranking_mode = DEFAULT_KING_OF_THE_HILL_CONFIG.ranking_mode;
  if (raw.ranking_mode !== undefined) {
    if (raw.ranking_mode !== 'final_table_position' && raw.ranking_mode !== 'cumulative_points') {
      return {
        ok: false,
        error: 'ranking_mode must be either "final_table_position" or "cumulative_points"',
      };
    }
    ranking_mode = raw.ranking_mode;
  }

  let seeding = DEFAULT_KING_OF_THE_HILL_CONFIG.seeding;
  if (raw.seeding !== undefined) {
    if (raw.seeding !== 'random' && raw.seeding !== 'manual') {
      return {
        ok: false,
        error: 'seeding must be either "random" or "manual"',
      };
    }
    seeding = raw.seeding;
  }

  return {
    ok: true,
    config: {
      rounds,
      promote_count,
      relegate_count,
      ranking_mode,
      seeding,
      ...scoringCheck.scoring,
    },
  };
}

function getLatestRound(rounds: readonly RuntimeRound[]): RuntimeRound | null {
  if (rounds.length === 0) return null;
  let latest = rounds[0];
  for (let i = 1; i < rounds.length; i++) {
    if (rounds[i].round_number > latest.round_number) {
      latest = rounds[i];
    }
  }
  return latest;
}

function tooFewTablesIssue(game: TournamentGameInput, playerCount: number): FeasibilityIssue {
  return {
    code: 'TOO_FEW_TABLES_FOR_KOTH',
    tournament_game_id: game.id,
    message: `King of the Hill needs at least 2 tables for promotion and relegation, but "${game.title}" only forms 1 table for ${playerCount} active players (max ${game.max_players}/table).`,
    suggestion: `Add more active players (at least ${game.max_players + 1}), lower "${game.title}"'s max players so at least 2 tables form, or use Single-Game Open instead.`,
  };
}

function withinTieEpsilon(a: number, b: number): boolean {
  return Math.abs(a - b) <= STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL;
}

function compareDescWithTieEps(a: number, b: number): number {
  if (withinTieEpsilon(a, b)) return 0;
  return b - a;
}

function compareNamesAndId(
  a: { display_name: string; player_id: string },
  b: { display_name: string; player_id: string },
): number {
  const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
    sensitivity: 'base',
  });
  if (nameCmp !== 0) return nameCmp;
  const exactNameCmp = a.display_name.localeCompare(b.display_name);
  if (exactNameCmp !== 0) return exactNameCmp;
  return a.player_id.localeCompare(b.player_id);
}

function formatOrdinal(n: number): string {
  const abs = Math.abs(Math.trunc(n));
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${abs}th`;
  switch (abs % 10) {
    case 1:
      return `${abs}st`;
    case 2:
      return `${abs}nd`;
    case 3:
      return `${abs}rd`;
    default:
      return `${abs}th`;
  }
}

function formatTableRank(rank: number): string {
  if (Math.abs(rank - Math.round(rank)) <= RANK_EPS) {
    return formatOrdinal(Math.round(rank));
  }
  return `T-${formatOrdinal(Math.floor(rank))}`;
}

function formatCurrentTableLabel(tableNumber: number | null): string | null {
  if (tableNumber === null) return null;
  return tableNumber === 1 ? 'Table 1 👑' : `Table ${tableNumber}`;
}

export const kingOfTheHillPlugin: TournamentFormatPlugin<KingOfTheHillConfig> = {
  format: 'king_of_the_hill',
  label: 'King of the Hill',
  description:
    'Ordered tables with Table 1 as The Hill — winners climb up a table each round while last place drops down.',
  schedulingMode: 'round_by_round',
  allowsScheduleGeneration: true,
  allowsNextRound: true,
  allowsPlayerSwap: true,
  supportsSeeding: true,

  defaultConfig(): KingOfTheHillConfig {
    return { ...DEFAULT_KING_OF_THE_HILL_CONFIG };
  },

  normalizeConfig(raw: unknown): KingOfTheHillConfig {
    return normalizeKingOfTheHillConfig(raw);
  },

  validateConfig(raw: unknown) {
    return validateKingOfTheHillConfig(raw);
  },

  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config?: KingOfTheHillConfig,
  ): FeasibilityResult {
    const cfgCheck =
      config === undefined
        ? { ok: true as const, config: { ...DEFAULT_KING_OF_THE_HILL_CONFIG } }
        : validateKingOfTheHillConfig(config);
    if (!cfgCheck.ok) {
      return {
        ok: false,
        issues: [
          {
            code: 'INVALID_CONFIG',
            message: cfgCheck.error,
            suggestion:
              'Provide valid rounds (2–15), promote/relegate counts (1–3), ranking mode, seeding, and scoring settings.',
          },
        ],
      };
    }
    const cfg = cfgCheck.config;

    const sortedGames = sortGames(games);
    const activePlayers = sortActivePlayers(players);
    const x = activePlayers.length;
    const totalCopiesAvailable = sortedGames.reduce(
      (sum, g) => sum + Math.max(0, Math.trunc(g.copies)),
      0,
    );

    const baseSummary = {
      rounds: cfg.rounds,
      active_players: x,
      total_copies_available: totalCopiesAvailable,
    };

    const issues: FeasibilityIssue[] = [];

    if (sortedGames.length === 0) {
      issues.push({
        code: 'NO_GAMES',
        message: 'Add at least 1 game to run a King of the Hill tournament.',
        suggestion: 'Add one or more games with min/max player counts and enough copies for at least 2 tables.',
      });
    }

    let hasInvalidGameSpec = false;
    for (const g of sortedGames) {
      if (!Number.isInteger(g.min_players) || g.min_players < 2) {
        hasInvalidGameSpec = true;
        issues.push({
          code: 'INVALID_GAME_MIN_PLAYERS',
          tournament_game_id: g.id,
          message: `"${g.title}" must have a minimum player count of at least 2 (currently ${g.min_players}).`,
          suggestion: `Set minimum players for "${g.title}" to a whole number of at least 2.`,
        });
      }
      if (!Number.isInteger(g.max_players) || g.max_players < g.min_players) {
        hasInvalidGameSpec = true;
        issues.push({
          code: 'INVALID_GAME_MAX_PLAYERS',
          tournament_game_id: g.id,
          message: `"${g.title}" max players (${g.max_players}) cannot be less than min players (${g.min_players}).`,
          suggestion: `Set maximum players for "${g.title}" to at least ${Math.max(2, g.min_players)}.`,
        });
      }
      if (!Number.isInteger(g.copies) || g.copies < 1) {
        hasInvalidGameSpec = true;
        issues.push({
          code: 'INVALID_GAME_COPIES',
          tournament_game_id: g.id,
          message: `"${g.title}" must have at least 1 copy available (currently ${g.copies}).`,
          suggestion: `Set available copies for "${g.title}" to 1 or more, or remove it from the tournament.`,
        });
      }
    }

    if (x < 2) {
      issues.push({
        code: 'TOO_FEW_PLAYERS',
        message: `At least 2 active players are required (currently ${x}), and King of the Hill requires enough players to form at least 2 tables.`,
        suggestion: 'Add or activate players so at least 2 tables can be formed.',
      });
    }

    if (issues.length > 0 || hasInvalidGameSpec) {
      return { ok: false, issues, summary: baseSummary };
    }

    // Round r (1..cfg.rounds) plays sortedGames[(r - 1) % sortedGames.length].
    const usedGames = sortedGames.slice(0, Math.min(cfg.rounds, sortedGames.length));
    let minTablesNeeded = 0;

    for (const game of usedGames) {
      const balanced = computeBalancedTableSizes(x, game);
      if (!balanced.ok) {
        issues.push(balanced.issue);
        continue;
      }

      if (balanced.tablesCount < 2) {
        issues.push(tooFewTablesIssue(game, x));
        continue;
      }

      const minTableSize = Math.min(...balanced.sizes);
      if (cfg.promote_count + cfg.relegate_count > minTableSize) {
        issues.push({
          code: 'PROMOTE_RELEGATE_EXCEEDS_TABLE_SIZE',
          tournament_game_id: game.id,
          message: `"${game.title}" forms tables as small as ${minTableSize} players, which cannot fit promote (${cfg.promote_count}) + relegate (${cfg.relegate_count}) = ${cfg.promote_count + cfg.relegate_count} movement slots.`,
          suggestion: `Lower promote_count and/or relegate_count so their sum is at most ${minTableSize}, or adjust the active player count / table sizes.`,
        });
        continue;
      }

      if (balanced.tablesCount > minTablesNeeded) {
        minTablesNeeded = balanced.tablesCount;
      }
    }

    if (issues.length > 0) {
      return { ok: false, issues, summary: baseSummary };
    }

    return {
      ok: true,
      issues: [],
      summary: {
        ...baseSummary,
        min_tables_needed: minTablesNeeded,
      },
    };
  },

  scoreTable(
    scoringType: ScoringType,
    entries: readonly ScoreInputEntry[],
    config: KingOfTheHillConfig,
  ) {
    return scoreTableNormalized(scoringType, entries, config);
  },

  generateSchedule(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config: KingOfTheHillConfig,
    seed?: number,
  ): ScheduleGenerationResult {
    const cfgCheck = validateKingOfTheHillConfig(config);
    if (!cfgCheck.ok) {
      const feasibility: FeasibilityResult = {
        ok: false,
        issues: [
          {
            code: 'INVALID_CONFIG',
            message: cfgCheck.error,
            suggestion:
              'Provide valid rounds (2–15), promote/relegate counts (1–3), ranking mode, seeding, and scoring settings.',
          },
        ],
      };
      return { ok: false, error: cfgCheck.error, feasibility };
    }
    const cfg = cfgCheck.config;

    const startMs = performance.now();
    const feasibility = kingOfTheHillPlugin.checkFeasibility(games, players, cfg);
    if (!feasibility.ok) {
      const message =
        feasibility.issues[0]?.message ?? 'Tournament configuration is not feasible.';
      return { ok: false, error: message, feasibility };
    }

    const sortedGames = sortGames(games);
    const round1Game = sortedGames[0];
    const resolvedSeed = pickSeed(seed);
    const rng = createMulberry32(resolvedSeed);
    const seededPlayers = sortSeededPlayers(players, cfg.seeding, rng);

    const balanced = computeBalancedTableSizes(seededPlayers.length, round1Game);
    if (!balanced.ok) {
      return {
        ok: false,
        error: balanced.issue.message,
        feasibility: { ok: false, issues: [balanced.issue] },
      };
    }

    const rounds: GeneratedRoundRow[] = [{ round_number: 1, meta: { label: 'Round 1' } }];
    const tables: GeneratedTableRow[] = [];
    const assignments: GeneratedAssignmentRow[] = [];

    let offset = 0;
    for (let t = 0; t < balanced.tablesCount; t++) {
      const tableNumber = t + 1;
      const size = balanced.sizes[t];
      tables.push({
        round_number: 1,
        tournament_game_id: round1Game.id,
        table_number: tableNumber,
        copy_number: tableNumber,
        meta: t === 0 ? { is_hill: true } : null,
      });

      for (let i = 0; i < size; i++) {
        assignments.push({
          round_number: 1,
          table_number: tableNumber,
          player_id: seededPlayers[offset + i].id,
        });
      }
      offset += size;
    }

    const totalCopiesAvailable = sortedGames.reduce(
      (sum, g) => sum + Math.max(0, Math.trunc(g.copies)),
      0,
    );
    const solverMs = Math.max(0, Math.round((performance.now() - startMs) * 100) / 100);
    const metrics: ScheduleMetrics = {
      total_tables_used: balanced.tablesCount,
      total_copies_available: totalCopiesAvailable,
      total_table_sessions: balanced.tablesCount,
      max_table_spread: balanced.spread,
      total_repeat_pairings: 0,
      max_pair_meetings: 1,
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

  canGenerateNextRound(state: TournamentRuntimeState<KingOfTheHillConfig>): NextRoundAvailability {
    const cfg = normalizeKingOfTheHillConfig(state.config);
    if (state.rounds.length === 0) {
      return {
        available: false,
        label: 'Round 1',
        reason: 'Generate Round 1 from Setup first.',
      };
    }

    if (state.rounds.length >= cfg.rounds) {
      return {
        available: false,
        label: null,
        reason: `All ${cfg.rounds} rounds have been generated.`,
      };
    }

    const latest = getLatestRound(state.rounds)!;
    const nextRoundNumber = latest.round_number + 1;
    if (latest.tables.length === 0 || latest.tables.some((t) => !t.scored)) {
      return {
        available: false,
        label: `Round ${nextRoundNumber}`,
        reason: `Score all tables in Round ${latest.round_number} before starting Round ${nextRoundNumber}.`,
      };
    }

    return {
      available: true,
      label: `Round ${nextRoundNumber}`,
      is_final: nextRoundNumber === cfg.rounds,
    };
  },

  generateNextRound(
    state: TournamentRuntimeState<KingOfTheHillConfig>,
    seed?: number,
  ): NextRoundGenerationResult {
    const availability = kingOfTheHillPlugin.canGenerateNextRound!(state);
    if (!availability.available) {
      return {
        ok: false,
        error: availability.reason ?? 'Cannot generate next round.',
      };
    }

    const cfgCheck = validateKingOfTheHillConfig(state.config);
    if (!cfgCheck.ok) {
      return { ok: false, error: cfgCheck.error };
    }
    const cfg = cfgCheck.config;

    const sortedGames = sortGames(state.games);
    if (sortedGames.length === 0) {
      return {
        ok: false,
        error: 'At least 1 game is required to generate the next round.',
      };
    }

    const activePlayers = sortActivePlayers(state.players);
    const activePlayerSet = new Set(activePlayers.map((p) => p.id));
    const latestRound = getLatestRound(state.rounds)!;
    const nextRoundNumber = latestRound.round_number + 1;
    const nextRoundIndex = nextRoundNumber - 1;
    const nextGame = sortedGames[nextRoundIndex % sortedGames.length];

    const nextBalanced = computeBalancedTableSizes(activePlayers.length, nextGame);
    if (!nextBalanced.ok) {
      return {
        ok: false,
        error: nextBalanced.issue.message,
        issues: [nextBalanced.issue],
      };
    }

    if (nextBalanced.tablesCount < 2) {
      const issue = tooFewTablesIssue(nextGame, activePlayers.length);
      return {
        ok: false,
        error: issue.message,
        issues: [issue],
      };
    }

    const resolvedSeed =
      seed !== undefined
        ? pickSeed(seed)
        : typeof state.schedule_seed === 'number' && Number.isFinite(state.schedule_seed)
          ? pickSeed(((state.schedule_seed >>> 0) + Math.imul(nextRoundNumber, 0x9e3779b1)) >>> 0)
          : pickSeed(undefined);
    const rng = createMulberry32(resolvedSeed);

    // Deterministic tiebreak rolls per active player.
    const randomTiebreak = new Map<string, number>();
    for (const player of activePlayers) {
      randomTiebreak.set(player.id, rng());
    }

    // Cumulative scores across all scored rounds so far for cutoff tiebreaking.
    const cumulativeScores = new Map<string, number>();
    for (const round of state.rounds) {
      for (const table of round.tables) {
        if (!table.scored) continue;
        for (const tp of table.players) {
          if (typeof tp.round_score === 'number' && Number.isFinite(tp.round_score)) {
            cumulativeScores.set(
              tp.player_id,
              (cumulativeScores.get(tp.player_id) ?? 0) + tp.round_score,
            );
          }
        }
      }
    }

    interface MovementCandidate {
      playerId: string;
      targetTable: number;
      priorTableSortKey: number;
      prevTable: number | null;
      priorRank: number;
    }

    const prevTables = [...latestRound.tables].sort((a, b) => a.table_number - b.table_number);
    const cPrev = prevTables.length;
    const seenInLatestRound = new Set<string>();
    const candidates: MovementCandidate[] = [];

    for (let tableIdx = 0; tableIdx < cPrev; tableIdx++) {
      const table = prevTables[tableIdx];
      const t = tableIdx + 1;
      const seated = [...table.players].sort((a, b) => {
        const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
        const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
        if (Math.abs(ra - rb) > RANK_EPS) return ra - rb;

        const va = a.raw_vp ?? Number.NEGATIVE_INFINITY;
        const vb = b.raw_vp ?? Number.NEGATIVE_INFINITY;
        if (va !== vb) return vb - va;

        const ca = cumulativeScores.get(a.player_id) ?? 0;
        const cb = cumulativeScores.get(b.player_id) ?? 0;
        if (Math.abs(ca - cb) > STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL) {
          return cb - ca;
        }

        const rna = randomTiebreak.get(a.player_id) ?? 0;
        const rnb = randomTiebreak.get(b.player_id) ?? 0;
        if (rna !== rnb) return rna - rnb;

        return a.player_id.localeCompare(b.player_id);
      });

      const m = seated.length;
      const maxMovable = Math.max(0, m - 1);
      let effPromote = 0;
      let effRelegate = 0;

      if (t === 1) {
        effPromote = 0;
        effRelegate = cPrev > 1 ? Math.min(cfg.relegate_count, maxMovable) : 0;
      } else if (t === cPrev && cPrev > 1) {
        effPromote = Math.min(cfg.promote_count, maxMovable);
        effRelegate = 0;
      } else {
        effPromote = Math.min(cfg.promote_count, maxMovable);
        effRelegate = Math.min(cfg.relegate_count, Math.max(0, m - effPromote));
      }

      for (let idx = 0; idx < m; idx++) {
        const playerId = seated[idx].player_id;
        if (seenInLatestRound.has(playerId)) continue;
        seenInLatestRound.add(playerId);

        if (!activePlayerSet.has(playerId)) continue;

        let targetTable = t;
        if (idx < effPromote) {
          targetTable = t - 1;
        } else if (idx >= m - effRelegate) {
          targetTable = t + 1;
        }

        candidates.push({
          playerId,
          targetTable,
          priorTableSortKey: table.table_number,
          prevTable: table.table_number,
          priorRank: idx,
        });
      }
    }

    // Late walk-ins (active players not seated in the latest round) join at the bottom.
    const lateWalkIns = activePlayers.filter((p) => !seenInLatestRound.has(p.id));
    const orderedWalkIns = sortSeededPlayers(lateWalkIns, cfg.seeding, rng);
    for (let idx = 0; idx < orderedWalkIns.length; idx++) {
      candidates.push({
        playerId: orderedWalkIns[idx].id,
        targetTable: cPrev + 1,
        priorTableSortKey: cPrev + 1,
        prevTable: null,
        priorRank: idx,
      });
    }

    candidates.sort((a, b) => {
      if (a.targetTable !== b.targetTable) return a.targetTable - b.targetTable;
      if (a.priorTableSortKey !== b.priorTableSortKey) {
        return a.priorTableSortKey - b.priorTableSortKey;
      }
      if (a.priorRank !== b.priorRank) return a.priorRank - b.priorRank;
      return a.playerId.localeCompare(b.playerId);
    });

    const tables: GeneratedNextRound['tables'] = [];
    const assignments: GeneratedNextRound['assignments'] = [];
    let offset = 0;

    for (let t = 0; t < nextBalanced.tablesCount; t++) {
      const tableNumber = t + 1;
      const size = nextBalanced.sizes[t];
      const slice = candidates.slice(offset, offset + size);
      offset += size;

      const movements: Record<string, PlayerMovement> = {};
      for (const candidate of slice) {
        let movement: PlayerMovement;
        if (candidate.prevTable === null) {
          movement = 'new';
        } else if (tableNumber < candidate.prevTable) {
          movement = 'promoted';
        } else if (tableNumber > candidate.prevTable) {
          movement = 'relegated';
        } else {
          movement = 'stayed';
        }
        movements[candidate.playerId] = movement;
        assignments.push({
          table_number: tableNumber,
          player_id: candidate.playerId,
        });
      }

      const tableMeta: TableMeta = t === 0 ? { is_hill: true, movements } : { movements };
      tables.push({
        tournament_game_id: nextGame.id,
        table_number: tableNumber,
        copy_number: tableNumber,
        meta: tableMeta,
      });
    }

    const isFinal = nextRoundNumber === cfg.rounds;
    const roundMeta: RoundMeta = {
      label: isFinal ? `Round ${nextRoundNumber} (Final)` : `Round ${nextRoundNumber}`,
      is_final: isFinal,
    };

    return {
      ok: true,
      round: {
        round_number: nextRoundNumber,
        meta: roundMeta,
        tables,
        assignments,
      },
    };
  },

  canModifyRoundScores(
    roundNumber: number,
    state: TournamentRuntimeState<KingOfTheHillConfig>,
  ): { ok: true } | { ok: false; error: string } {
    return guardDownstreamRounds(roundNumber, state.rounds);
  },

  computeStandings(input: StandingsComputationInput<KingOfTheHillConfig>): StandingRow[] {
    const cfg = normalizeKingOfTheHillConfig(input.config);
    const baseRows = computeBaseStandings(input.players, input.scoreRecords);

    // Map (round_number, player_id) and table_id -> table_number from runtime rounds,
    // plus track each player's latest played/scheduled table number.
    const latestTableByPlayer = new Map<string, { roundNumber: number; tableNumber: number }>();
    const roundPlayerTable = new Map<string, number>();
    const tableIdToNumber = new Map<string, number>();
    let latestScoredRound: number | null = null;

    for (const round of input.rounds) {
      let roundHasScoredTable = false;
      for (const table of round.tables) {
        tableIdToNumber.set(table.id, table.table_number);
        if (table.scored) roundHasScoredTable = true;
        for (const tp of table.players) {
          roundPlayerTable.set(`${round.round_number}:${tp.player_id}`, table.table_number);
          const cur = latestTableByPlayer.get(tp.player_id);
          if (!cur || round.round_number >= cur.roundNumber) {
            latestTableByPlayer.set(tp.player_id, {
              roundNumber: round.round_number,
              tableNumber: table.table_number,
            });
          }
        }
      }
      if (roundHasScoredTable) {
        if (latestScoredRound === null || round.round_number > latestScoredRound) {
          latestScoredRound = round.round_number;
        }
      }
    }

    for (const rec of input.scoreRecords) {
      if (latestScoredRound === null || rec.round_number > latestScoredRound) {
        latestScoredRound = rec.round_number;
      }
      if (rec.table_number !== undefined) {
        const cur = latestTableByPlayer.get(rec.player_id);
        if (!cur || rec.round_number > cur.roundNumber) {
          latestTableByPlayer.set(rec.player_id, {
            roundNumber: rec.round_number,
            tableNumber: rec.table_number,
          });
        }
      }
    }

    const resolveTableNumber = (
      playerId: string,
      roundNumber: number,
      tableNumber?: number,
      tableId?: string,
    ): number => {
      if (typeof tableNumber === 'number' && Number.isFinite(tableNumber)) {
        return tableNumber;
      }
      if (tableId && tableIdToNumber.has(tableId)) {
        return tableIdToNumber.get(tableId)!;
      }
      const fromRound = roundPlayerTable.get(`${roundNumber}:${playerId}`);
      if (fromRound !== undefined) return fromRound;
      return Number.POSITIVE_INFINITY;
    };

    if (cfg.ranking_mode === 'cumulative_points') {
      return baseRows.map((row) => {
        const currentTable = latestTableByPlayer.get(row.player_id)?.tableNumber ?? null;
        return {
          ...row,
          current_table_number: currentTable,
          tiebreaker_label: formatCurrentTableLabel(currentTable),
        };
      });
    }

    // ranking_mode === 'final_table_position'
    if (latestScoredRound === null) {
      const unscoredRows = baseRows.map((row) => {
        const currentTable = latestTableByPlayer.get(row.player_id)?.tableNumber ?? null;
        return {
          ...row,
          rank: 1,
          current_table_number: currentTable,
          tiebreaker_label: formatCurrentTableLabel(currentTable),
        };
      });

      unscoredRows.sort((a, b) => {
        const ta = a.current_table_number ?? Number.POSITIVE_INFINITY;
        const tb = b.current_table_number ?? Number.POSITIVE_INFINITY;
        if (ta !== tb) return ta - tb;
        return compareNamesAndId(a, b);
      });

      return unscoredRows;
    }

    interface PositionKey {
      inLatestRound: boolean;
      latestScoredRoundNumber: number;
      tableNumber: number;
      tableRank: number;
      isTableWin: boolean;
    }

    const decorated = baseRows.map((row) => {
      const currentTable = latestTableByPlayer.get(row.player_id)?.tableNumber ?? null;

      let latestRec = null;
      for (const rs of row.round_scores) {
        if (!latestRec || rs.round_number > latestRec.round_number) {
          latestRec = rs;
        }
      }

      let pos: PositionKey;
      let tiebreakerLabel: string | null;

      if (!latestRec) {
        pos = {
          inLatestRound: false,
          latestScoredRoundNumber: -1,
          tableNumber: Number.POSITIVE_INFINITY,
          tableRank: Number.POSITIVE_INFINITY,
          isTableWin: false,
        };
        tiebreakerLabel = formatCurrentTableLabel(currentTable);
      } else {
        const tableNum = resolveTableNumber(
          row.player_id,
          latestRec.round_number,
          latestRec.table_number,
          latestRec.table_id,
        );
        const inLatest = latestRec.round_number === latestScoredRound;
        pos = {
          inLatestRound: inLatest,
          latestScoredRoundNumber: latestRec.round_number,
          tableNumber: tableNum,
          tableRank: latestRec.table_rank,
          isTableWin: latestRec.is_table_win,
        };

        const tableText = Number.isFinite(tableNum) ? `Table ${tableNum}` : 'Table ?';
        const rankText = formatTableRank(latestRec.table_rank);
        if (inLatest) {
          const isHillWinner = tableNum === 1 && latestRec.is_table_win;
          tiebreakerLabel = `${tableText} · ${rankText}${isHillWinner ? ' 👑' : ''}`;
        } else {
          tiebreakerLabel = `R${latestRec.round_number} · ${tableText} · ${rankText}`;
        }
      }

      const nextRow: StandingRow = {
        ...row,
        current_table_number: currentTable,
        tiebreaker_label: tiebreakerLabel,
      };

      return { row: nextRow, pos };
    });

    decorated.sort((a, b) => {
      // 1. Has a scored record in latestScoredRound (true before false)
      if (a.pos.inLatestRound !== b.pos.inLatestRound) {
        return a.pos.inLatestRound ? -1 : 1;
      }
      // 2 & 3. Latest scored round DESC (for dropped players), then table_number ASC, then table_rank ASC
      if (a.pos.latestScoredRoundNumber !== b.pos.latestScoredRoundNumber) {
        return b.pos.latestScoredRoundNumber - a.pos.latestScoredRoundNumber;
      }
      if (a.pos.tableNumber !== b.pos.tableNumber) {
        return a.pos.tableNumber - b.pos.tableNumber;
      }
      if (
        a.pos.tableRank !== b.pos.tableRank &&
        Math.abs(a.pos.tableRank - b.pos.tableRank) > RANK_EPS
      ) {
        return a.pos.tableRank - b.pos.tableRank;
      }
      // 4. Cumulative total_score DESC
      const scoreCmp = compareDescWithTieEps(a.row.total_score, b.row.total_score);
      if (scoreCmp !== 0) return scoreCmp;
      // 5. table_wins DESC
      if (a.row.table_wins !== b.row.table_wins) {
        return b.row.table_wins - a.row.table_wins;
      }
      // 6. highest_round_score DESC
      const highCmp = compareDescWithTieEps(
        a.row.highest_round_score,
        b.row.highest_round_score,
      );
      if (highCmp !== 0) return highCmp;
      // 7. bonus_count DESC
      if (a.row.bonus_count !== b.row.bonus_count) {
        return b.row.bonus_count - a.row.bonus_count;
      }
      // 8. display_name ASC, player_id ASC
      return compareNamesAndId(a.row, b.row);
    });

    // Standard competition ranking (1, 1, 3...)
    for (let i = 0; i < decorated.length; i++) {
      if (i === 0) {
        decorated[i].row.rank = 1;
        continue;
      }
      const prev = decorated[i - 1];
      const cur = decorated[i];
      const sameTableRank =
        cur.pos.tableRank === prev.pos.tableRank ||
        Math.abs(cur.pos.tableRank - prev.pos.tableRank) <= RANK_EPS;
      const tied =
        cur.pos.inLatestRound === prev.pos.inLatestRound &&
        cur.pos.latestScoredRoundNumber === prev.pos.latestScoredRoundNumber &&
        cur.pos.tableNumber === prev.pos.tableNumber &&
        sameTableRank &&
        withinTieEpsilon(cur.row.total_score, prev.row.total_score) &&
        cur.row.table_wins === prev.row.table_wins &&
        withinTieEpsilon(cur.row.highest_round_score, prev.row.highest_round_score) &&
        cur.row.bonus_count === prev.row.bonus_count;
      cur.row.rank = tied ? prev.row.rank : i + 1;
    }

    return decorated.map((d) => d.row);
  },
};
