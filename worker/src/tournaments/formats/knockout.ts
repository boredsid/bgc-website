import {
  computeStandings as computeBaseStandings,
  DEFAULT_TABLETOP_TOUR_CONFIG,
  roundScoreValue,
  scoreTable as scoreTableNormalized,
  type ScoreTableResult,
} from '../scoring';
import type {
  BracketFeedTarget,
  BracketKind,
  EliminationStatus,
  FeasibilityIssue,
  FeasibilityResult,
  GeneratedAssignmentRow,
  GeneratedNextRound,
  GeneratedRoundRow,
  GeneratedSchedule,
  GeneratedTableRow,
  KnockoutConfig,
  NextRoundAvailability,
  RoundByeEntry,
  RoundMeta,
  RuntimeRound,
  RuntimeTable,
  RuntimeTablePlayer,
  ScheduleMetrics,
  ScoredEntry,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TableMeta,
  TournamentGameInput,
  TournamentPlayerInput,
  TournamentRuntimeState,
} from '../types';
import {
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

export const DEFAULT_KNOCKOUT_CONFIG: Readonly<KnockoutConfig> = {
  bracket_type: 'single_elimination',
  pod_size: 2,
  advance_per_table: 1,
  third_place_match: false,
  bracket_reset: true,
  seeding: 'random',
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

const RANK_TIE_EPS = 1e-6;
const STANDINGS_TIE_EPS = 1e-4;
const STANDINGS_TIE_FLOAT_TOL = 1e-12;

// ---------------------------------------------------------------------------
// Math, seeding, labeling, and wave helpers
// ---------------------------------------------------------------------------

export function nextPowerOf2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Standard 1v1 canonical bracket seed order (0-based seed indices).
 * - B = 2 -> [0, 1]
 * - B = 4 -> [0, 3, 1, 2]
 * - B = 8 -> [0, 7, 3, 4, 1, 6, 2, 5]
 * Recursive formula: for each seed s in canonicalSeedOrder(B / 2), emit [s, B - 1 - s].
 */
export function canonicalSeedOrder(bracketSize: number): number[] {
  if (bracketSize <= 2) return [0, 1];
  const prev = canonicalSeedOrder(bracketSize / 2);
  const out: number[] = [];
  for (let i = 0; i < prev.length; i++) {
    const s = prev[i];
    out.push(s, bracketSize - 1 - s);
  }
  return out;
}

/**
 * Standard single-elimination round name given bracket size B and 1-based bracketRound.
 */
export function singleElimRoundLabel(bracketSize: number, bracketRound: number): string {
  const slotsRemaining = bracketSize / Math.pow(2, bracketRound - 1);
  if (slotsRemaining <= 2) return 'Final';
  if (slotsRemaining === 4) return 'Semifinals';
  if (slotsRemaining === 8) return 'Quarterfinals';
  return `Round of ${slotsRemaining}`;
}

function wbRoundLabel(bracketSize: number, wbRound: number): string {
  return `Winners ${singleElimRoundLabel(bracketSize, wbRound)}`;
}

function lbRoundLabel(totalWbRounds: number, lbRound: number): string {
  const totalLbRounds = 2 * (totalWbRounds - 1);
  if (lbRound === totalLbRounds) return 'Losers Final';
  if (lbRound === totalLbRounds - 1 && totalLbRounds >= 2) return 'Losers Semifinal';
  return `Losers Round ${lbRound}`;
}

function podRoundLabel(
  tablesCount: number,
  totalRounds: number,
  currentRoundNumber: number,
): string {
  if (tablesCount <= 1) return 'Final Table';
  if (currentRoundNumber === totalRounds - 1) return 'Semifinals';
  return `Round ${currentRoundNumber}`;
}

function ordinalPlace(rank: number): string {
  const mod100 = rank % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${rank}th Place`;
  switch (rank % 10) {
    case 1:
      return `${rank}st Place`;
    case 2:
      return `${rank}nd Place`;
    case 3:
      return `${rank}rd Place`;
    default:
      return `${rank}th Place`;
  }
}

function waveMetadata(
  idx: number,
  totalMatchesInRound: number,
  copies: number,
): Pick<TableMeta, 'physical_table' | 'wave'> {
  if (totalMatchesInRound <= copies) {
    return {};
  }
  return {
    physical_table: (idx % copies) + 1,
    wave: Math.floor(idx / copies) + 1,
  };
}

function computeBalancedSizes(totalPlayers: number, tablesCount: number): number[] {
  const base = Math.floor(totalPlayers / tablesCount);
  const rem = totalPlayers % tablesCount;
  const sizes: number[] = [];
  for (let i = 0; i < tablesCount; i++) {
    sizes.push(i < rem ? base + 1 : base);
  }
  return sizes;
}

function linearBaseScore(rank: number, n: number, config: KnockoutConfig): number {
  return config.min_score + ((rank - n) * (config.max_score - config.min_score)) / (1 - n);
}

function withinStandingsTieEps(a: number, b: number): boolean {
  return Math.abs(a - b) <= STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL;
}

// ---------------------------------------------------------------------------
// Config normalization & validation
// ---------------------------------------------------------------------------

function normalizeKnockoutConfig(raw: unknown): KnockoutConfig {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_KNOCKOUT_CONFIG };
  }

  const bracketType: KnockoutConfig['bracket_type'] =
    raw.bracket_type === 'double_elimination' ? 'double_elimination' : 'single_elimination';

  let podSize =
    typeof raw.pod_size === 'number' &&
    Number.isInteger(raw.pod_size) &&
    raw.pod_size >= 2 &&
    raw.pod_size <= 6
      ? raw.pod_size
      : DEFAULT_KNOCKOUT_CONFIG.pod_size;

  let advancePerTable =
    typeof raw.advance_per_table === 'number' &&
    Number.isInteger(raw.advance_per_table) &&
    raw.advance_per_table >= 1 &&
    raw.advance_per_table <= 5
      ? raw.advance_per_table
      : DEFAULT_KNOCKOUT_CONFIG.advance_per_table;

  if (bracketType === 'double_elimination') {
    podSize = 2;
    advancePerTable = 1;
  } else if (advancePerTable >= podSize) {
    advancePerTable = Math.max(1, podSize - 1);
  }

  const thirdPlaceMatch =
    typeof raw.third_place_match === 'boolean'
      ? raw.third_place_match
      : DEFAULT_KNOCKOUT_CONFIG.third_place_match;

  const bracketReset =
    typeof raw.bracket_reset === 'boolean'
      ? raw.bracket_reset
      : DEFAULT_KNOCKOUT_CONFIG.bracket_reset;

  const seeding: KnockoutConfig['seeding'] = raw.seeding === 'manual' ? 'manual' : 'random';

  return {
    bracket_type: bracketType,
    pod_size: podSize,
    advance_per_table: advancePerTable,
    third_place_match: thirdPlaceMatch,
    bracket_reset: bracketReset,
    seeding,
    ...extractNormalizedScoring(raw),
  };
}

function validateKnockoutConfig(
  raw: unknown,
): { ok: true; config: KnockoutConfig } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, config: { ...DEFAULT_KNOCKOUT_CONFIG } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Knockout configuration must be an object' };
  }

  let bracketType: KnockoutConfig['bracket_type'] = DEFAULT_KNOCKOUT_CONFIG.bracket_type;
  if (raw.bracket_type !== undefined) {
    if (raw.bracket_type !== 'single_elimination' && raw.bracket_type !== 'double_elimination') {
      return {
        ok: false,
        error: 'bracket_type must be "single_elimination" or "double_elimination"',
      };
    }
    bracketType = raw.bracket_type;
  }

  let podSize = DEFAULT_KNOCKOUT_CONFIG.pod_size;
  if (raw.pod_size !== undefined) {
    if (
      typeof raw.pod_size !== 'number' ||
      !Number.isFinite(raw.pod_size) ||
      !Number.isInteger(raw.pod_size) ||
      raw.pod_size < 2 ||
      raw.pod_size > 6
    ) {
      return { ok: false, error: 'pod_size must be an integer between 2 and 6' };
    }
    podSize = raw.pod_size;
  }

  let advancePerTable = DEFAULT_KNOCKOUT_CONFIG.advance_per_table;
  if (raw.advance_per_table !== undefined) {
    if (
      typeof raw.advance_per_table !== 'number' ||
      !Number.isFinite(raw.advance_per_table) ||
      !Number.isInteger(raw.advance_per_table) ||
      raw.advance_per_table < 1 ||
      raw.advance_per_table > 5
    ) {
      return { ok: false, error: 'advance_per_table must be an integer between 1 and 5' };
    }
    advancePerTable = raw.advance_per_table;
  }

  if (bracketType === 'double_elimination' && (podSize !== 2 || advancePerTable !== 1)) {
    return {
      ok: false,
      error: 'Double Elimination currently supports 1v1 matches (pod size 2, top 1 advances).',
    };
  }

  if (advancePerTable >= podSize) {
    return {
      ok: false,
      error: `advance_per_table (${advancePerTable}) must be less than pod_size (${podSize}) so each round eliminates players`,
    };
  }

  let thirdPlaceMatch = DEFAULT_KNOCKOUT_CONFIG.third_place_match;
  if (raw.third_place_match !== undefined) {
    if (typeof raw.third_place_match !== 'boolean') {
      return { ok: false, error: 'third_place_match must be a boolean' };
    }
    thirdPlaceMatch = raw.third_place_match;
  }

  let bracketReset = DEFAULT_KNOCKOUT_CONFIG.bracket_reset;
  if (raw.bracket_reset !== undefined) {
    if (typeof raw.bracket_reset !== 'boolean') {
      return { ok: false, error: 'bracket_reset must be a boolean' };
    }
    bracketReset = raw.bracket_reset;
  }

  let seeding: KnockoutConfig['seeding'] = DEFAULT_KNOCKOUT_CONFIG.seeding;
  if (raw.seeding !== undefined) {
    if (raw.seeding !== 'random' && raw.seeding !== 'manual') {
      return { ok: false, error: 'seeding must be "random" or "manual"' };
    }
    seeding = raw.seeding;
  }

  const scoringCheck = validateNormalizedScoring(raw);
  if (!scoringCheck.ok) {
    return scoringCheck;
  }

  return {
    ok: true,
    config: {
      bracket_type: bracketType,
      pod_size: podSize,
      advance_per_table: advancePerTable,
      third_place_match: thirdPlaceMatch,
      bracket_reset: bracketReset,
      seeding,
      ...scoringCheck.scoring,
    },
  };
}

// ---------------------------------------------------------------------------
// Multiplayer Pod Tree Pre-Simulation
// ---------------------------------------------------------------------------

type PodTreeSimulation =
  | {
      ok: true;
      totalRounds: number;
      counts: number[];
      tablesPerRound: number[];
      maxTables: number;
    }
  | {
      ok: false;
      failedRound: number;
      remaining: number;
      tablesCount: number;
      minTableSize: number;
      reason: 'UNEVEN_POD_SPLIT' | 'ADVANCE_NOT_SHRINKING' | 'NOT_SHRINKING' | 'FINAL_TABLE_TOO_SMALL';
      countsSoFar: number[];
    };

function simulatePodTree(
  x: number,
  podSize: number,
  advancePerTable: number,
  minPlayers: number,
): PodTreeSimulation {
  let remaining = x;
  let roundIdx = 1;
  const counts: number[] = [x];
  const tablesPerRound: number[] = [];
  let maxTables = 1;

  // Hard cap prevents any pathological loop (max x is 128).
  for (let guard = 0; guard < 128 && remaining > podSize; guard++) {
    const t = Math.ceil(remaining / podSize);
    if (t > maxTables) maxTables = t;

    if (remaining < t * minPlayers) {
      return {
        ok: false,
        failedRound: roundIdx,
        remaining,
        tablesCount: t,
        minTableSize: Math.floor(remaining / t),
        reason: 'UNEVEN_POD_SPLIT',
        countsSoFar: counts,
      };
    }

    const minTableSize = Math.floor(remaining / t);
    if (advancePerTable >= minTableSize) {
      return {
        ok: false,
        failedRound: roundIdx,
        remaining,
        tablesCount: t,
        minTableSize,
        reason: 'ADVANCE_NOT_SHRINKING',
        countsSoFar: counts,
      };
    }

    const nextRemaining = t * advancePerTable;
    if (nextRemaining >= remaining) {
      return {
        ok: false,
        failedRound: roundIdx,
        remaining,
        tablesCount: t,
        minTableSize,
        reason: 'NOT_SHRINKING',
        countsSoFar: counts,
      };
    }

    tablesPerRound.push(t);
    remaining = nextRemaining;
    counts.push(remaining);
    roundIdx++;
  }

  if (remaining < minPlayers || remaining > podSize) {
    return {
      ok: false,
      failedRound: roundIdx,
      remaining,
      tablesCount: 1,
      minTableSize: remaining,
      reason: 'FINAL_TABLE_TOO_SMALL',
      countsSoFar: counts,
    };
  }

  tablesPerRound.push(1);
  return {
    ok: true,
    totalRounds: counts.length,
    counts,
    tablesPerRound,
    maxTables,
  };
}

function findNearestValidPodPlayerCounts(
  x: number,
  podSize: number,
  advancePerTable: number,
  minPlayers: number,
): number[] {
  const candidates: number[] = [];
  for (let delta = 1; delta <= 24 && candidates.length < 2; delta++) {
    const below = x - delta;
    if (below >= minPlayers && simulatePodTree(below, podSize, advancePerTable, minPlayers).ok) {
      candidates.push(below);
    }
    const above = x + delta;
    if (above <= 128 && simulatePodTree(above, podSize, advancePerTable, minPlayers).ok) {
      candidates.push(above);
    }
  }
  return candidates.sort((a, b) => Math.abs(a - x) - Math.abs(b - x) || a - b);
}

// ---------------------------------------------------------------------------
// Feasibility
// ---------------------------------------------------------------------------

function checkKnockoutFeasibility(
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
  config?: KnockoutConfig,
): FeasibilityResult {
  const cfgCheck = validateKnockoutConfig(config ?? DEFAULT_KNOCKOUT_CONFIG);
  if (!cfgCheck.ok) {
    return {
      ok: false,
      issues: [
        {
          code: 'INVALID_CONFIG',
          message: cfgCheck.error,
          suggestion: 'Update the Knockout bracket settings to valid values before generating.',
        },
      ],
    };
  }
  const cfg = cfgCheck.config;

  const sortedGames = sortGames(games);
  const activePlayers = sortActivePlayers(players);
  const x = activePlayers.length;

  if (sortedGames.length === 0) {
    return {
      ok: false,
      issues: [
        {
          code: 'NO_GAMES',
          message: 'Knockout Brackets requires exactly 1 game, but none have been added.',
          suggestion: 'Add 1 game to this tournament before generating the bracket.',
        },
      ],
    };
  }

  if (sortedGames.length > 1) {
    return {
      ok: false,
      issues: [
        {
          code: 'MULTIPLE_GAMES_NOT_SUPPORTED',
          message: `Knockout Brackets runs a single game across the bracket, but ${sortedGames.length} games are added.`,
          suggestion:
            'Remove extra games until exactly 1 game remains, or switch to Tabletop Tour for a multi-game tournament.',
        },
      ],
    };
  }

  const game = sortedGames[0];
  const issues: FeasibilityIssue[] = [];

  if (game.copies < 1) {
    issues.push({
      code: 'NO_COPIES',
      tournament_game_id: game.id,
      message: `"${game.title}" must have at least 1 copy available.`,
      suggestion: `Set copies of "${game.title}" to 1 or more.`,
    });
  }

  if (cfg.pod_size < game.min_players || cfg.pod_size > game.max_players) {
    const validMin = Math.max(2, game.min_players);
    const validMax = Math.min(6, game.max_players);
    issues.push({
      code: 'POD_SIZE_OUT_OF_BOUNDS',
      tournament_game_id: game.id,
      message:
        cfg.bracket_type === 'double_elimination'
          ? `"${game.title}" supports ${game.min_players}–${game.max_players} players, which cannot run 1v1 (2-player) Double Elimination matches.`
          : `Pod size ${cfg.pod_size} is outside "${game.title}"'s player range (${game.min_players}–${game.max_players} players).`,
      suggestion:
        cfg.bracket_type === 'double_elimination'
          ? `Choose a 2-player-compatible game, adjust "${game.title}"'s player bounds to include 2, or switch to Single Elimination pods.`
          : validMin <= validMax
            ? `Set pod size between ${validMin} and ${validMax}, or adjust "${game.title}"'s min/max player bounds.`
            : `Adjust "${game.title}"'s player bounds to overlap 2–6 players.`,
    });
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  // Mode 1: 1v1 Double Elimination
  if (cfg.bracket_type === 'double_elimination') {
    if (x < 4) {
      return {
        ok: false,
        issues: [
          {
            code: 'TOO_FEW_PLAYERS',
            message: `Double Elimination requires at least 4 active players, but only ${x} ${x === 1 ? 'is' : 'are'} active.`,
            suggestion:
              x >= 2
                ? `Add ${4 - x} more active player${4 - x === 1 ? '' : 's'} (to 4), or switch to Single Elimination for ${x} players.`
                : `Add ${4 - x} more active players (to 4) before generating the bracket.`,
          },
        ],
      };
    }
    if (x > 64) {
      return {
        ok: false,
        issues: [
          {
            code: 'TOO_MANY_PLAYERS',
            message: `1v1 Double Elimination supports at most 64 active players, but ${x} are active.`,
            suggestion:
              'Reduce active players to 64 or fewer, or switch to Multiplayer Pod Single Elimination (up to 128 players).',
          },
        ],
      };
    }

    const B = nextPowerOf2(x);
    const k = Math.log2(B);
    const byes = B - x;
    const realMatchesInR1 = x - Math.floor(B / 2);
    const peakStageMatches = Math.max(realMatchesInR1, Math.floor(B / 4));
    const notes: string[] = [
      `${x} players in a ${B}-slot Double Elimination bracket (${2 * k} stages${cfg.bracket_reset ? ' + optional Grand Final Reset' : ''}${byes > 0 ? `, ${byes} first-round ${byes === 1 ? 'bye' : 'byes'}` : ''}).`,
    ];
    if (game.copies < realMatchesInR1) {
      const waves = Math.ceil(realMatchesInR1 / game.copies);
      notes.push(
        `Round 1 has ${realMatchesInR1} matches and will run in ${waves} waves on ${game.copies} ${game.copies === 1 ? 'copy' : 'copies'}.`,
      );
    } else if (game.copies < peakStageMatches) {
      notes.push(
        `Later combined stages may run in waves on ${game.copies} ${game.copies === 1 ? 'copy' : 'copies'}.`,
      );
    }

    return {
      ok: true,
      issues: [],
      summary: {
        rounds: 2 * k,
        active_players: x,
        total_copies_available: game.copies,
        min_tables_needed: Math.min(game.copies, Math.max(1, realMatchesInR1)),
        note: notes.join(' '),
      },
    };
  }

  // Mode 2: 1v1 Single Elimination
  if (cfg.pod_size === 2) {
    if (x < 2) {
      return {
        ok: false,
        issues: [
          {
            code: 'TOO_FEW_PLAYERS',
            message: `Single Elimination requires at least 2 active players, but only ${x} ${x === 1 ? 'is' : 'are'} active.`,
            suggestion: `Add ${2 - x} more active player${2 - x === 1 ? '' : 's'} before generating the bracket.`,
          },
        ],
      };
    }
    if (x > 64) {
      return {
        ok: false,
        issues: [
          {
            code: 'TOO_MANY_PLAYERS',
            message: `1v1 Single Elimination supports at most 64 active players, but ${x} are active.`,
            suggestion:
              'Reduce active players to 64 or fewer, or increase pod size for Multiplayer Pod elimination.',
          },
        ],
      };
    }

    const B = nextPowerOf2(x);
    const k = Math.log2(B);
    const byes = B - x;
    const realMatchesInR1 = x - Math.floor(B / 2);
    const notes: string[] = [
      `${x} players in a ${B}-slot bracket (${k} ${k === 1 ? 'round' : 'rounds'}${byes > 0 ? `, ${byes} first-round ${byes === 1 ? 'bye' : 'byes'}` : ''}${cfg.third_place_match && B >= 4 && x >= 4 ? ', includes 3rd-place match' : ''}).`,
    ];
    if (game.copies < realMatchesInR1) {
      const waves = Math.ceil(realMatchesInR1 / game.copies);
      notes.push(
        `Round 1 has ${realMatchesInR1} matches and will run in ${waves} waves on ${game.copies} ${game.copies === 1 ? 'copy' : 'copies'}.`,
      );
    } else if (k >= 2 && game.copies < Math.floor(B / 4)) {
      const r2Matches = Math.floor(B / 4);
      const waves = Math.ceil(r2Matches / game.copies);
      notes.push(
        `Round 2 has ${r2Matches} matches and will run in ${waves} waves on ${game.copies} ${game.copies === 1 ? 'copy' : 'copies'}.`,
      );
    }

    return {
      ok: true,
      issues: [],
      summary: {
        rounds: k,
        active_players: x,
        total_copies_available: game.copies,
        min_tables_needed: Math.min(game.copies, realMatchesInR1),
        note: notes.join(' '),
      },
    };
  }

  // Mode 3: Multiplayer Pod Elimination (pod_size >= 3)
  if (x < game.min_players) {
    const need = game.min_players - x;
    return {
      ok: false,
      issues: [
        {
          code: 'TOO_FEW_PLAYERS_FOR_GAME',
          tournament_game_id: game.id,
          message: `"${game.title}" requires at least ${game.min_players} players, but only ${x} active player${x === 1 ? ' is' : 's are'} in the roster.`,
          suggestion: `Add ${need} more active player${need === 1 ? '' : 's'} (to ${game.min_players}) or lower "${game.title}"'s minimum players.`,
        },
      ],
    };
  }
  if (x > 128) {
    return {
      ok: false,
      issues: [
        {
          code: 'TOO_MANY_PLAYERS',
          message: `Multiplayer Pod elimination supports at most 128 active players, but ${x} are active.`,
          suggestion: 'Reduce active players to 128 or fewer.',
        },
      ],
    };
  }

  const sim = simulatePodTree(x, cfg.pod_size, cfg.advance_per_table, game.min_players);
  if (!sim.ok) {
    const nearestCounts = findNearestValidPodPlayerCounts(
      x,
      cfg.pod_size,
      cfg.advance_per_table,
      game.min_players,
    );
    const altAdvances: number[] = [];
    for (let adv = 1; adv < cfg.pod_size; adv++) {
      if (adv === cfg.advance_per_table) continue;
      if (simulatePodTree(x, cfg.pod_size, adv, game.min_players).ok) {
        altAdvances.push(adv);
      }
    }

    const suggestionParts: string[] = [];
    if (nearestCounts.length > 0) {
      suggestionParts.push(
        `adjust active players to ${nearestCounts.join(' or ')}`,
      );
    }
    if (altAdvances.length > 0) {
      suggestionParts.push(
        `change advance_per_table to ${altAdvances.join(' or ')}`,
      );
    }
    if (sim.reason === 'UNEVEN_POD_SPLIT' && sim.minTableSize >= 2 && sim.minTableSize < game.min_players) {
      suggestionParts.push(
        `lower "${game.title}"'s min_players to ${sim.minTableSize}`,
      );
    } else if (sim.reason === 'FINAL_TABLE_TOO_SMALL' && sim.remaining >= 2 && sim.remaining < game.min_players) {
      suggestionParts.push(
        `lower "${game.title}"'s min_players to ${sim.remaining}`,
      );
    }

    const reasonDetail =
      sim.reason === 'UNEVEN_POD_SPLIT'
        ? `Round ${sim.failedRound} reaches ${sim.remaining} players across ${sim.tablesCount} pods (up to ${cfg.pod_size}/pod), which cannot meet "${game.title}"'s minimum of ${game.min_players} players per table (needs at least ${sim.tablesCount * game.min_players}).`
        : sim.reason === 'ADVANCE_NOT_SHRINKING' || sim.reason === 'NOT_SHRINKING'
          ? `Round ${sim.failedRound} reaches ${sim.remaining} players with a smallest pod of ${sim.minTableSize}, so advancing ${cfg.advance_per_table} per table would not shrink the field.`
          : `Final round reaches ${sim.remaining} players, which is below "${game.title}"'s minimum of ${game.min_players} players per table.`;

    return {
      ok: false,
      issues: [
        {
          code: 'POD_TREE_INFEASIBLE',
          tournament_game_id: game.id,
          message: `Pod elimination tree is not feasible for ${x} players (${sim.countsSoFar.join(' → ')}): ${reasonDetail}`,
          suggestion:
            suggestionParts.length > 0
              ? `Try to ${suggestionParts.join(', or ')}.`
              : `Adjust the player count, pod size, advance_per_table, or "${game.title}"'s min_players.`,
        },
      ],
    };
  }

  const tablesInR1 = sim.tablesPerRound[0];
  const progression = `${sim.counts.join(' → ')} (${sim.totalRounds} ${sim.totalRounds === 1 ? 'round' : 'rounds'})`;
  const waveNote =
    game.copies < tablesInR1
      ? ` Round 1 has ${tablesInR1} pods and will run in ${Math.ceil(tablesInR1 / game.copies)} waves on ${game.copies} ${game.copies === 1 ? 'copy' : 'copies'}.`
      : '';

  return {
    ok: true,
    issues: [],
    summary: {
      rounds: sim.totalRounds,
      active_players: x,
      total_copies_available: game.copies,
      min_tables_needed: Math.min(game.copies, tablesInR1),
      note: `${progression}.${waveNote}`,
    },
  };
}

// ---------------------------------------------------------------------------
// Table scoring with cutoff tie validation & inline VP tiebreaker override
// ---------------------------------------------------------------------------

function scoreKnockoutTable(
  scoringType: ScoringType,
  entries: readonly ScoreInputEntry[],
  config: KnockoutConfig,
  tableMeta?: TableMeta | null,
): ScoreTableResult {
  const base = scoreTableNormalized(scoringType, entries, config);
  if (!base.ok) return base;

  const n = entries.length;
  const advances =
    tableMeta?.advances_count ??
    (config.bracket_type === 'double_elimination' ? 1 : config.advance_per_table);

  if (advances < 1 || advances >= n) {
    return base;
  }

  if (scoringType === 'individual_vp' || scoringType === 'team_vp') {
    for (const entry of entries) {
      if (
        entry.is_winner !== undefined &&
        entry.is_winner !== null &&
        typeof entry.is_winner !== 'boolean'
      ) {
        return { ok: false, error: 'is_winner must be a boolean' };
      }
    }

    const sortedIdx = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
      const vpA = base.results[a].raw_vp!;
      const vpB = base.results[b].raw_vp!;
      if (vpB !== vpA) return vpB - vpA;
      return a - b;
    });

    const cutoffVp = base.results[sortedIdx[advances - 1]].raw_vp!;
    const nextVp = base.results[sortedIdx[advances]].raw_vp!;

    if (cutoffVp !== nextVp) {
      return base;
    }

    let strictlyBetterCount = 0;
    const tiedGroup: number[] = [];
    for (let i = 0; i < n; i++) {
      const vp = base.results[i].raw_vp!;
      if (vp > cutoffVp) {
        strictlyBetterCount++;
      } else if (vp === cutoffVp) {
        tiedGroup.push(i);
      }
    }

    const slotsNeeded = advances - strictlyBetterCount;
    const tiedWinners = tiedGroup.filter((idx) => entries[idx].is_winner === true);
    const tiedLosers = tiedGroup.filter((idx) => entries[idx].is_winner !== true);

    if (tiedWinners.length !== slotsNeeded) {
      return {
        ok: false,
        error:
          'Knockout match cannot end in a tie for advancement. Select the tiebreaker winner to continue.',
      };
    }

    const winnerRank = roundScoreValue(
      (strictlyBetterCount + 1 + (strictlyBetterCount + tiedWinners.length)) / 2,
    );
    const loserRank = roundScoreValue(
      (strictlyBetterCount + tiedWinners.length + 1 + (strictlyBetterCount + tiedGroup.length)) / 2,
    );

    const tiedWinnerSet = new Set(tiedWinners);
    const tiedLoserSet = new Set(tiedLosers);

    const adjusted: ScoredEntry[] = base.results.map((row, idx) => {
      if (tiedWinnerSet.has(idx)) {
        const baseScore = linearBaseScore(winnerRank, n, config);
        return {
          ...row,
          is_winner: true,
          table_rank: winnerRank,
          round_score: roundScoreValue(baseScore + (row.bonus_awarded ? config.bonus_points : 0)),
        };
      }
      if (tiedLoserSet.has(idx)) {
        const baseScore = linearBaseScore(loserRank, n, config);
        return {
          ...row,
          is_winner: false,
          table_rank: loserRank,
          round_score: roundScoreValue(baseScore + (row.bonus_awarded ? config.bonus_points : 0)),
        };
      }
      return row;
    });

    return {
      ok: true,
      results: adjusted,
      average_vp: base.average_vp,
    };
  }

  // individual_rank, single_winner, team_win_loss
  const sortedByRank = [...base.results].sort((a, b) => a.table_rank - b.table_rank);
  if (Math.abs(sortedByRank[advances - 1].table_rank - sortedByRank[advances].table_rank) <= RANK_TIE_EPS) {
    return {
      ok: false,
      error:
        'Knockout match cannot end in a tie for advancement. Break the tie so a clear advancing set exists.',
    };
  }

  return base;
}

// ---------------------------------------------------------------------------
// Table result partitioning
// ---------------------------------------------------------------------------

function sortTablePlayersByPerformance(players: readonly RuntimeTablePlayer[]): RuntimeTablePlayer[] {
  return [...players].sort((a, b) => {
    const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
    const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
    if (Math.abs(ra - rb) > RANK_TIE_EPS) return ra - rb;
    const wa = a.is_winner === true ? 0 : 1;
    const wb = b.is_winner === true ? 0 : 1;
    if (wa !== wb) return wa - wb;
    const sa = a.round_score ?? Number.NEGATIVE_INFINITY;
    const sb = b.round_score ?? Number.NEGATIVE_INFINITY;
    if (sb !== sa) return sb - sa;
    return a.player_id.localeCompare(b.player_id);
  });
}

function partitionTableResults(
  table: RuntimeTable,
  defaultAdvances: number,
):
  | { ok: true; advancers: string[]; eliminated: string[]; sorted: RuntimeTablePlayer[] }
  | { ok: false; error: string } {
  const advances = table.meta?.advances_count ?? defaultAdvances;
  const sorted = sortTablePlayersByPerformance(table.players);

  if (sorted.length < advances) {
    return {
      ok: false,
      error: `Table ${table.table_number} in Round ${table.round_number} has fewer players than expected.`,
    };
  }

  if (advances >= 1 && advances < sorted.length) {
    const cutA = sorted[advances - 1];
    const cutB = sorted[advances];
    const ra = cutA.table_rank ?? Number.POSITIVE_INFINITY;
    const rb = cutB.table_rank ?? Number.POSITIVE_INFINITY;
    if (Math.abs(ra - rb) <= RANK_TIE_EPS) {
      return {
        ok: false,
        error: `Table ${table.table_number} in Round ${table.round_number} has a tie across the advancement cutoff. Resolve the tie before generating the next round.`,
      };
    }
  }

  return {
    ok: true,
    advancers: sorted.slice(0, advances).map((p) => p.player_id),
    eliminated: sorted.slice(advances).map((p) => p.player_id),
    sorted,
  };
}

// ---------------------------------------------------------------------------
// Virtual Double Elimination Bracket Graph & Deterministic Replay
// ---------------------------------------------------------------------------

interface VirtualDeMatch {
  match_id: string;
  bracket: 'winners' | 'losers' | 'grand_final' | 'grand_final_reset';
  bracket_round: number;
  match_index: number;
  stage: number;
  feeds_winner_to: BracketFeedTarget | null;
  feeds_loser_to: BracketFeedTarget | null;
}

interface DoubleElimGraph {
  bracketSize: number;
  totalWbRounds: number;
  totalLbRounds: number;
  matchesById: Map<string, VirtualDeMatch>;
  matchesByStage: Map<number, VirtualDeMatch[]>;
}

function buildDoubleElimGraph(bracketSize: number): DoubleElimGraph {
  const k = Math.log2(bracketSize);
  const totalLbRounds = 2 * (k - 1);
  const matchesById = new Map<string, VirtualDeMatch>();
  const matchesByStage = new Map<number, VirtualDeMatch[]>();

  const register = (vm: VirtualDeMatch): void => {
    matchesById.set(vm.match_id, vm);
    let list = matchesByStage.get(vm.stage);
    if (!list) {
      list = [];
      matchesByStage.set(vm.stage, list);
    }
    list.push(vm);
  };

  // Winners Bracket rounds w = 1 .. k
  for (let w = 1; w <= k; w++) {
    const M = bracketSize / Math.pow(2, w);
    const stage = w === 1 ? 1 : 2 * w - 2;
    for (let m = 0; m < M; m++) {
      const i = m + 1;
      const match_id = `W-R${w}-M${i}`;
      const feeds_winner_to: BracketFeedTarget =
        w < k
          ? { match_id: `W-R${w + 1}-M${Math.floor(m / 2) + 1}`, slot: m % 2 }
          : { match_id: 'GF-1', slot: 0 };

      let feeds_loser_to: BracketFeedTarget;
      if (w === 1) {
        feeds_loser_to = { match_id: `L-R1-M${Math.floor(m / 2) + 1}`, slot: m % 2 };
      } else {
        const lbDropRound = 2 * (w - 1);
        const targetMatch =
          w % 2 === 0
            ? M - i + 1
            : ((i - 1 + Math.floor(M / 2)) % M) + 1;
        feeds_loser_to = { match_id: `L-R${lbDropRound}-M${targetMatch}`, slot: 1 };
      }

      register({
        match_id,
        bracket: 'winners',
        bracket_round: w,
        match_index: m,
        stage,
        feeds_winner_to,
        feeds_loser_to,
      });
    }
  }

  // Losers Bracket rounds l = 1 .. 2*(k - 1)
  for (let l = 1; l <= totalLbRounds; l++) {
    const pairIdx = Math.floor((l + 1) / 2);
    const M = bracketSize / Math.pow(2, pairIdx + 1);
    const stage = l + 1;
    for (let m = 0; m < M; m++) {
      const i = m + 1;
      const match_id = `L-R${l}-M${i}`;
      let feeds_winner_to: BracketFeedTarget;
      if (l === totalLbRounds) {
        feeds_winner_to = { match_id: 'GF-1', slot: 1 };
      } else if (l % 2 === 1) {
        feeds_winner_to = { match_id: `L-R${l + 1}-M${i}`, slot: 0 };
      } else {
        feeds_winner_to = { match_id: `L-R${l + 1}-M${Math.floor(m / 2) + 1}`, slot: m % 2 };
      }

      register({
        match_id,
        bracket: 'losers',
        bracket_round: l,
        match_index: m,
        stage,
        feeds_winner_to,
        feeds_loser_to: null,
      });
    }
  }

  // Grand Final (stage 2*k)
  register({
    match_id: 'GF-1',
    bracket: 'grand_final',
    bracket_round: 1,
    match_index: 0,
    stage: 2 * k,
    feeds_winner_to: null,
    feeds_loser_to: null,
  });

  // Grand Final Reset (stage 2*k + 1, conditional)
  register({
    match_id: 'GF-2',
    bracket: 'grand_final_reset',
    bracket_round: 2,
    match_index: 0,
    stage: 2 * k + 1,
    feeds_winner_to: null,
    feeds_loser_to: null,
  });

  return {
    bracketSize,
    totalWbRounds: k,
    totalLbRounds,
    matchesById,
    matchesByStage,
  };
}

type SlotOccupant = string | 'BYE' | null;

interface DoubleElimReplay {
  graph: DoubleElimGraph;
  slots: Map<string, [SlotOccupant, SlotOccupant]>;
  playedTablesByMatchId: Map<string, RuntimeTable>;
  lastEmittedStage: number;
  error?: string;
}

function resolveDoubleElimBracketSize(
  rounds: readonly RuntimeRound[],
  players: readonly TournamentPlayerInput[],
): number {
  for (const r of rounds) {
    if (typeof r.meta?.bracket_size === 'number' && r.meta.bracket_size >= 4) {
      return r.meta.bracket_size;
    }
  }
  const activeCount = Math.max(4, sortActivePlayers(players).length);
  return nextPowerOf2(activeCount);
}

function replayDoubleElimState(
  rounds: readonly RuntimeRound[],
  players: readonly TournamentPlayerInput[],
): DoubleElimReplay {
  const B = resolveDoubleElimBracketSize(rounds, players);
  const graph = buildDoubleElimGraph(B);
  const slots = new Map<string, [SlotOccupant, SlotOccupant]>();
  const playedTablesByMatchId = new Map<string, RuntimeTable>();
  const recordedByesByTarget = new Map<string, string>();
  let lastEmittedStage = 0;

  const sortedRounds = [...rounds].sort((a, b) => a.round_number - b.round_number);
  for (const r of sortedRounds) {
    for (const bye of r.meta?.byes ?? []) {
      if (bye.target_match_id && typeof bye.target_slot === 'number') {
        recordedByesByTarget.set(`${bye.target_match_id}:${bye.target_slot}`, bye.player_id);
      }
    }
    for (const tbl of r.tables) {
      const mid = tbl.meta?.match_id;
      if (mid) {
        playedTablesByMatchId.set(mid, tbl);
        const vm = graph.matchesById.get(mid);
        if (vm && vm.stage > lastEmittedStage) {
          lastEmittedStage = vm.stage;
        }
      }
    }
  }

  const setSlot = (target: BracketFeedTarget | null, occupant: SlotOccupant): void => {
    if (!target || occupant === null) return;
    let pair = slots.get(target.match_id);
    if (!pair) {
      pair = [null, null];
      slots.set(target.match_id, pair);
    }
    pair[target.slot] = occupant;
  };

  // Replay stages 1 .. 2*k (GF-2 is handled separately via GF-1 outcome).
  const maxStage = 2 * graph.totalWbRounds;
  for (let stage = 1; stage <= maxStage; stage++) {
    const stageMatches = graph.matchesByStage.get(stage) ?? [];
    for (const vm of stageMatches) {
      const played = playedTablesByMatchId.get(vm.match_id);
      if (played) {
        if (played.meta?.slot_order && played.meta.slot_order.length === 2) {
          slots.set(vm.match_id, [played.meta.slot_order[0], played.meta.slot_order[1]]);
        } else if (played.players.length >= 2 && !slots.has(vm.match_id)) {
          slots.set(vm.match_id, [played.players[0].player_id, played.players[1].player_id]);
        }

        if (played.scored) {
          const part = partitionTableResults(played, 1);
          if (!part.ok) {
            return { graph, slots, playedTablesByMatchId, lastEmittedStage, error: part.error };
          }
          setSlot(vm.feeds_winner_to, part.advancers[0]);
          setSlot(vm.feeds_loser_to, part.eliminated[0]);
        }
        continue;
      }

      // Not emitted as a real table.
      if (stage === 1) {
        // Unemitted WB R1 match MUST be a Round 1 bye.
        const winTarget = vm.feeds_winner_to!;
        const byePlayer = recordedByesByTarget.get(`${winTarget.match_id}:${winTarget.slot}`) ?? 'BYE';
        setSlot(vm.feeds_winner_to, byePlayer);
        setSlot(vm.feeds_loser_to, 'BYE');
        continue;
      }

      // For stages <= lastEmittedStage, auto-resolve any bye / double-bye matches
      // (their slots were already populated by earlier stages).
      // For stages > lastEmittedStage, only inspect — do NOT propagate past ready real matches;
      // the next-stage finder handles fast-forwarding empty stages explicitly.
      if (stage <= lastEmittedStage) {
        const pair = slots.get(vm.match_id);
        if (!pair) continue;
        const [s0, s1] = pair;
        if (s0 === null || s1 === null) continue;
        if (s0 === 'BYE' && s1 === 'BYE') {
          setSlot(vm.feeds_winner_to, 'BYE');
          setSlot(vm.feeds_loser_to, 'BYE');
        } else if (s0 !== 'BYE' && s1 === 'BYE') {
          setSlot(vm.feeds_winner_to, s0);
          setSlot(vm.feeds_loser_to, 'BYE');
        } else if (s0 === 'BYE' && s1 !== 'BYE') {
          setSlot(vm.feeds_winner_to, s1);
          setSlot(vm.feeds_loser_to, 'BYE');
        }
      }
    }
  }

  return { graph, slots, playedTablesByMatchId, lastEmittedStage };
}

function resolveGrandFinalParticipants(
  gf1Table: RuntimeTable,
  replay: DoubleElimReplay,
): { wbChampId: string; lbChampId: string } | null {
  if (gf1Table.meta?.slot_order && gf1Table.meta.slot_order.length === 2) {
    return {
      wbChampId: gf1Table.meta.slot_order[0],
      lbChampId: gf1Table.meta.slot_order[1],
    };
  }
  const slotPair = replay.slots.get('GF-1');
  if (
    slotPair &&
    slotPair[0] &&
    slotPair[0] !== 'BYE' &&
    slotPair[1] &&
    slotPair[1] !== 'BYE'
  ) {
    return { wbChampId: slotPair[0], lbChampId: slotPair[1] };
  }
  if (gf1Table.players.length >= 2) {
    return {
      wbChampId: gf1Table.players[0].player_id,
      lbChampId: gf1Table.players[1].player_id,
    };
  }
  return null;
}

interface NextDeStagePlan {
  stage: number;
  label: string;
  isFinal: boolean;
  bracketPhase: string;
  realMatches: Array<{ vm: VirtualDeMatch; pA: string; pB: string }>;
  byes: RoundByeEntry[];
}

function planNextDoubleElimStage(
  state: TournamentRuntimeState<KnockoutConfig>,
):
  | { ok: true; plan: NextDeStagePlan }
  | { ok: false; done: boolean; reason: string } {
  const replay = replayDoubleElimState(state.rounds, state.players);
  if (replay.error) {
    return { ok: false, done: false, reason: replay.error };
  }

  const { graph, slots, playedTablesByMatchId, lastEmittedStage } = replay;
  const k = graph.totalWbRounds;
  const B = graph.bracketSize;

  // Check GF-2 / GF-1 completion first.
  const gf2Table = playedTablesByMatchId.get('GF-2');
  if (gf2Table) {
    return { ok: false, done: true, reason: 'Grand Final Reset has already been generated.' };
  }

  const gf1Table = playedTablesByMatchId.get('GF-1');
  if (gf1Table) {
    if (!gf1Table.scored) {
      return {
        ok: false,
        done: false,
        reason: 'Score the Grand Final before checking for a Bracket Reset.',
      };
    }
    if (!state.config.bracket_reset) {
      return { ok: false, done: true, reason: 'The Grand Final is complete.' };
    }
    const participants = resolveGrandFinalParticipants(gf1Table, replay);
    if (!participants) {
      return { ok: false, done: true, reason: 'Could not identify Grand Final participants.' };
    }
    const part = partitionTableResults(gf1Table, 1);
    if (!part.ok) {
      return { ok: false, done: false, reason: part.error };
    }
    const winnerId = part.advancers[0];
    if (winnerId === participants.wbChampId) {
      return {
        ok: false,
        done: true,
        reason: 'Winners Bracket champion won the Grand Final — no Bracket Reset needed.',
      };
    }

    const gf2Vm = graph.matchesById.get('GF-2')!;
    return {
      ok: true,
      plan: {
        stage: 2 * k + 1,
        label: 'Grand Final Reset',
        isFinal: true,
        bracketPhase: 'de_reset',
        realMatches: [{ vm: gf2Vm, pA: participants.wbChampId, pB: participants.lbChampId }],
        byes: [],
      },
    };
  }

  // Clone slots map so we can fast-forward empty bye-only stages cleanly.
  const workingSlots = new Map<string, [SlotOccupant, SlotOccupant]>();
  for (const [mid, pair] of slots.entries()) {
    workingSlots.set(mid, [pair[0], pair[1]]);
  }
  const setWorkSlot = (target: BracketFeedTarget | null, occ: SlotOccupant): void => {
    if (!target || occ === null) return;
    let pair = workingSlots.get(target.match_id);
    if (!pair) {
      pair = [null, null];
      workingSlots.set(target.match_id, pair);
    }
    pair[target.slot] = occ;
  };

  const accumulatedByes: RoundByeEntry[] = [];
  const maxStage = 2 * k;

  for (let stage = lastEmittedStage + 1; stage <= maxStage; stage++) {
    const stageMatches = graph.matchesByStage.get(stage) ?? [];
    const realMatches: Array<{ vm: VirtualDeMatch; pA: string; pB: string }> = [];
    const stageByes: RoundByeEntry[] = [];

    for (const vm of stageMatches) {
      const pair = workingSlots.get(vm.match_id);
      if (!pair || pair[0] === null || pair[1] === null) {
        return {
          ok: false,
          done: false,
          reason: `Upstream matches for ${vm.match_id} are not scored yet.`,
        };
      }
      const [s0, s1] = pair;
      if (s0 === 'BYE' && s1 === 'BYE') {
        setWorkSlot(vm.feeds_winner_to, 'BYE');
        setWorkSlot(vm.feeds_loser_to, 'BYE');
      } else if (s0 !== 'BYE' && s1 === 'BYE') {
        setWorkSlot(vm.feeds_winner_to, s0);
        setWorkSlot(vm.feeds_loser_to, 'BYE');
        if (vm.feeds_winner_to) {
          stageByes.push({
            player_id: s0,
            bracket: vm.bracket === 'losers' ? 'losers' : 'winners',
            target_match_id: vm.feeds_winner_to.match_id,
            target_slot: vm.feeds_winner_to.slot,
            reason: vm.bracket === 'losers' ? 'Losers bracket bye' : 'Winners bracket bye',
          });
        }
      } else if (s0 === 'BYE' && s1 !== 'BYE') {
        setWorkSlot(vm.feeds_winner_to, s1);
        setWorkSlot(vm.feeds_loser_to, 'BYE');
        if (vm.feeds_winner_to) {
          stageByes.push({
            player_id: s1,
            bracket: vm.bracket === 'losers' ? 'losers' : 'winners',
            target_match_id: vm.feeds_winner_to.match_id,
            target_slot: vm.feeds_winner_to.slot,
            reason: vm.bracket === 'losers' ? 'Losers bracket bye' : 'Winners bracket bye',
          });
        }
      } else {
        realMatches.push({ vm, pA: s0, pB: s1 });
      }
    }

    accumulatedByes.push(...stageByes);

    if (realMatches.length > 0) {
      let label: string;
      let isFinal = false;
      let bracketPhase = `de_stage_${stage}`;

      if (stage === 2 * k) {
        label = 'Grand Final';
        isFinal = true;
        bracketPhase = 'de_grand_final';
      } else if (stage % 2 === 0) {
        // Combined stage: WB R{j} + LB R{2j - 3}
        const j = stage / 2 + 1;
        const l = stage - 1;
        const hasWb = realMatches.some((m) => m.vm.bracket === 'winners');
        const hasLb = realMatches.some((m) => m.vm.bracket === 'losers');
        if (hasWb && hasLb) {
          label = `${wbRoundLabel(B, j)} & ${lbRoundLabel(k, l)}`;
        } else if (hasWb) {
          label = wbRoundLabel(B, j);
        } else {
          label = lbRoundLabel(k, l);
        }
      } else {
        // Odd stage >= 3: LB R{stage - 1}
        label = lbRoundLabel(k, stage - 1);
      }

      return {
        ok: true,
        plan: {
          stage,
          label,
          isFinal,
          bracketPhase,
          realMatches,
          byes: accumulatedByes,
        },
      };
    }
    // Zero real matches in this stage — all resolved by byes; loop fast-forwards!
  }

  return { ok: false, done: true, reason: 'All Double Elimination stages have been completed.' };
}

// ---------------------------------------------------------------------------
// Pod distribution helpers
// ---------------------------------------------------------------------------

/**
 * Distributes seeded players across `tablesCount` pods using snake-draft order
 * while honoring exact balanced pod capacities (`sizes`).
 */
function snakeDraftIntoPods(
  orderedPlayerIds: readonly string[],
  sizes: readonly number[],
): string[][] {
  const t = sizes.length;
  const pods: string[][] = Array.from({ length: t }, () => []);
  let cursor = 0;
  let row = 0;
  while (cursor < orderedPlayerIds.length) {
    const forward = row % 2 === 0;
    for (let step = 0; step < t && cursor < orderedPlayerIds.length; step++) {
      const podIdx = forward ? step : t - 1 - step;
      if (pods[podIdx].length < sizes[podIdx]) {
        pods[podIdx].push(orderedPlayerIds[cursor++]);
      }
    }
    row++;
  }
  return pods;
}

/**
 * Distributes advancing players from prior pods into `sizes.length` next-round pods,
 * separating players from the same prior table and balancing rank tiers across pods.
 */
function distributePodAdvancers(
  advancersByTable: readonly (readonly string[])[],
  sizes: readonly number[],
): string[][] {
  const tNext = sizes.length;
  const pods: string[][] = Array.from({ length: tNext }, () => []);
  const podOriginCounts: Array<Map<number, number>> = Array.from({ length: tNext }, () => new Map());
  const podRankCounts: Array<Map<number, number>> = Array.from({ length: tNext }, () => new Map());

  const maxAdv = advancersByTable.reduce((mx, arr) => Math.max(mx, arr.length), 0);

  for (let rankIdx = 0; rankIdx < maxAdv; rankIdx++) {
    const forward = rankIdx % 2 === 0;
    for (let prevIdx = 0; prevIdx < advancersByTable.length; prevIdx++) {
      const playerId = advancersByTable[prevIdx][rankIdx];
      if (!playerId) continue;

      let bestPod = -1;
      let bestSameOrigin = Number.POSITIVE_INFINITY;
      let bestSameRank = Number.POSITIVE_INFINITY;
      let bestFill = Number.POSITIVE_INFINITY;

      for (let step = 0; step < tNext; step++) {
        const p = forward ? step : tNext - 1 - step;
        if (pods[p].length >= sizes[p]) continue;
        const sameOrigin = podOriginCounts[p].get(prevIdx) ?? 0;
        const sameRank = podRankCounts[p].get(rankIdx) ?? 0;
        const fill = pods[p].length;

        if (
          sameOrigin < bestSameOrigin ||
          (sameOrigin === bestSameOrigin && sameRank < bestSameRank) ||
          (sameOrigin === bestSameOrigin && sameRank === bestSameRank && fill < bestFill)
        ) {
          bestPod = p;
          bestSameOrigin = sameOrigin;
          bestSameRank = sameRank;
          bestFill = fill;
        }
      }

      pods[bestPod].push(playerId);
      podOriginCounts[bestPod].set(prevIdx, (podOriginCounts[bestPod].get(prevIdx) ?? 0) + 1);
      podRankCounts[bestPod].set(rankIdx, (podRankCounts[bestPod].get(rankIdx) ?? 0) + 1);
    }
  }

  return pods;
}

// ---------------------------------------------------------------------------
// Schedule generation (Round 1)
// ---------------------------------------------------------------------------

function generateKnockoutSchedule(
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
  config: KnockoutConfig,
  seed?: number,
): ScheduleGenerationResult {
  const startMs = performance.now();
  const feasibility = checkKnockoutFeasibility(games, players, config);
  if (!feasibility.ok) {
    const message =
      feasibility.issues[0]?.message ?? 'Knockout tournament configuration is not feasible.';
    return { ok: false, error: message, feasibility };
  }

  const cfg = validateKnockoutConfig(config);
  if (!cfg.ok) {
    return { ok: false, error: cfg.error, feasibility };
  }
  const normalizedCfg = cfg.config;
  const game = sortGames(games)[0];
  const resolvedSeed = pickSeed(seed);
  const rng = createMulberry32(resolvedSeed);
  const orderedPlayers = sortSeededPlayers(players, normalizedCfg.seeding, rng);
  const x = orderedPlayers.length;

  const rounds: GeneratedRoundRow[] = [];
  const tables: GeneratedTableRow[] = [];
  const assignments: GeneratedAssignmentRow[] = [];
  let maxTableSpread = 0;

  if (normalizedCfg.bracket_type === 'double_elimination') {
    const B = nextPowerOf2(x);
    const k = Math.log2(B);
    const graph = buildDoubleElimGraph(B);
    const seedOrder = canonicalSeedOrder(B);
    const slotPlayer = (idx: number): TournamentPlayerInput | null =>
      seedOrder[idx] < x ? orderedPlayers[seedOrder[idx]] : null;

    const realMatches: Array<{ vm: VirtualDeMatch; pA: TournamentPlayerInput; pB: TournamentPlayerInput }> = [];
    const byes: RoundByeEntry[] = [];

    const wbR1 = graph.matchesByStage.get(1) ?? [];
    for (let m = 0; m < wbR1.length; m++) {
      const vm = wbR1[m];
      const pA = slotPlayer(2 * m);
      const pB = slotPlayer(2 * m + 1);
      if (pA && pB) {
        realMatches.push({ vm, pA, pB });
      } else if (pA || pB) {
        const real = (pA ?? pB)!;
        byes.push({
          player_id: real.id,
          bracket: 'winners',
          target_match_id: vm.feeds_winner_to!.match_id,
          target_slot: vm.feeds_winner_to!.slot,
          reason: 'First-round bye',
        });
      }
    }

    const roundMeta: RoundMeta = {
      label: wbRoundLabel(B, 1),
      is_final: false,
      byes,
      bracket_phase: 'de_stage_1',
      bracket_size: B,
      total_wb_rounds: k,
    };
    rounds.push({ round_number: 1, meta: roundMeta });

    for (let idx = 0; idx < realMatches.length; idx++) {
      const { vm, pA, pB } = realMatches[idx];
      const tableNum = idx + 1;
      tables.push({
        round_number: 1,
        tournament_game_id: game.id,
        table_number: tableNum,
        copy_number: tableNum,
        meta: {
          bracket: 'winners',
          match_id: vm.match_id,
          match_index: vm.match_index,
          bracket_round: 1,
          feeds_winner_to: vm.feeds_winner_to,
          feeds_loser_to: vm.feeds_loser_to,
          advances_count: 1,
          slot_order: [pA.id, pB.id],
          ...waveMetadata(idx, realMatches.length, game.copies),
        },
      });
      assignments.push(
        { round_number: 1, table_number: tableNum, player_id: pA.id },
        { round_number: 1, table_number: tableNum, player_id: pB.id },
      );
    }
  } else if (normalizedCfg.pod_size === 2) {
    // 1v1 Single Elimination
    const B = nextPowerOf2(x);
    const k = Math.log2(B);
    const seedOrder = canonicalSeedOrder(B);
    const slotPlayer = (idx: number): TournamentPlayerInput | null =>
      seedOrder[idx] < x ? orderedPlayers[seedOrder[idx]] : null;

    const realMatches: Array<{
      m: number;
      pA: TournamentPlayerInput;
      pB: TournamentPlayerInput;
      feedsWinnerTo: BracketFeedTarget | null;
      feedsLoserTo: BracketFeedTarget | null;
    }> = [];
    const byes: RoundByeEntry[] = [];

    for (let m = 0; m < B / 2; m++) {
      const pA = slotPlayer(2 * m);
      const pB = slotPlayer(2 * m + 1);
      const feedsWinnerTo: BracketFeedTarget | null =
        k > 1 ? { match_id: `W-R2-M${Math.floor(m / 2) + 1}`, slot: m % 2 } : null;
      const feedsLoserTo: BracketFeedTarget | null =
        k === 2 && normalizedCfg.third_place_match
          ? { match_id: 'TP-1', slot: m }
          : null;

      if (pA && pB) {
        realMatches.push({ m, pA, pB, feedsWinnerTo, feedsLoserTo });
      } else if (pA || pB) {
        const real = (pA ?? pB)!;
        byes.push({
          player_id: real.id,
          bracket: 'winners',
          target_match_id: `W-R2-M${Math.floor(m / 2) + 1}`,
          target_slot: m % 2,
          reason: 'First-round bye',
        });
      }
    }

    rounds.push({
      round_number: 1,
      meta: {
        label: singleElimRoundLabel(B, 1),
        is_final: k === 1,
        byes,
        bracket_phase: 'se_1',
        bracket_size: B,
        total_wb_rounds: k,
      },
    });

    for (let idx = 0; idx < realMatches.length; idx++) {
      const match = realMatches[idx];
      const tableNum = idx + 1;
      tables.push({
        round_number: 1,
        tournament_game_id: game.id,
        table_number: tableNum,
        copy_number: tableNum,
        meta: {
          bracket: 'winners',
          match_id: `W-R1-M${match.m + 1}`,
          match_index: match.m,
          bracket_round: 1,
          feeds_winner_to: match.feedsWinnerTo,
          feeds_loser_to: match.feedsLoserTo,
          advances_count: 1,
          slot_order: [match.pA.id, match.pB.id],
          ...waveMetadata(idx, realMatches.length, game.copies),
        },
      });
      assignments.push(
        { round_number: 1, table_number: tableNum, player_id: match.pA.id },
        { round_number: 1, table_number: tableNum, player_id: match.pB.id },
      );
    }
  } else {
    // Multiplayer Pod Single Elimination (pod_size >= 3)
    const sim = simulatePodTree(
      x,
      normalizedCfg.pod_size,
      normalizedCfg.advance_per_table,
      game.min_players,
    );
    if (!sim.ok) {
      return { ok: false, error: 'Pod elimination tree is not feasible.', feasibility };
    }

    const t = Math.ceil(x / normalizedCfg.pod_size);
    const sizes = computeBalancedSizes(x, t);
    maxTableSpread = Math.max(...sizes) - Math.min(...sizes);
    const pods = snakeDraftIntoPods(
      orderedPlayers.map((p) => p.id),
      sizes,
    );

    const isFinal = t === 1;
    const advancesCount = isFinal ? 1 : normalizedCfg.advance_per_table;

    rounds.push({
      round_number: 1,
      meta: {
        label: podRoundLabel(t, sim.totalRounds, 1),
        is_final: isFinal,
        bracket_phase: 'pods_1',
        total_wb_rounds: sim.totalRounds,
      },
    });

    for (let m = 0; m < t; m++) {
      const tableNum = m + 1;
      tables.push({
        round_number: 1,
        tournament_game_id: game.id,
        table_number: tableNum,
        copy_number: tableNum,
        meta: {
          bracket: 'pods',
          match_id: `P-R1-M${m + 1}`,
          match_index: m,
          bracket_round: 1,
          advances_count: advancesCount,
          ...waveMetadata(m, t, game.copies),
        },
      });
      for (const pid of pods[m]) {
        assignments.push({ round_number: 1, table_number: tableNum, player_id: pid });
      }
    }
  }

  const solverMs = Math.max(0, Math.round((performance.now() - startMs) * 100) / 100);
  const metrics: ScheduleMetrics = {
    total_tables_used: Math.min(game.copies, tables.length),
    total_copies_available: game.copies,
    total_table_sessions: tables.length,
    max_table_spread: maxTableSpread,
    total_repeat_pairings: 0,
    max_pair_meetings: tables.length > 0 ? 1 : 0,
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
}

// ---------------------------------------------------------------------------
// Next-round availability & generation
// ---------------------------------------------------------------------------

function roundDisplayName(round: RuntimeRound): string {
  return round.meta?.label?.trim() || `Round ${round.round_number}`;
}

function checkRoundsReadyForNext(
  state: TournamentRuntimeState<KnockoutConfig>,
): { ok: true; sortedRounds: RuntimeRound[]; lastRound: RuntimeRound; game: TournamentGameInput } | { ok: false; reason: string } {
  if (state.rounds.length === 0) {
    return { ok: false, reason: 'Generate Round 1 before advancing to the next round.' };
  }
  const sortedGames = sortGames(state.games);
  if (sortedGames.length !== 1) {
    return { ok: false, reason: 'Knockout Brackets requires exactly 1 game.' };
  }

  const sortedRounds = [...state.rounds].sort((a, b) => a.round_number - b.round_number);
  const lastRound = sortedRounds[sortedRounds.length - 1];

  if (!lastRound.tables.every((t) => t.scored)) {
    return {
      ok: false,
      reason: `Score all tables in ${roundDisplayName(lastRound)} before generating the next round.`,
    };
  }

  for (let i = 0; i < sortedRounds.length - 1; i++) {
    if (!sortedRounds[i].tables.every((t) => t.scored)) {
      return {
        ok: false,
        reason: `Score all tables in ${roundDisplayName(sortedRounds[i])} before generating the next round.`,
      };
    }
  }

  return { ok: true, sortedRounds, lastRound, game: sortedGames[0] };
}

function canGenerateKnockoutNextRound(
  state: TournamentRuntimeState<KnockoutConfig>,
): NextRoundAvailability {
  const ready = checkRoundsReadyForNext(state);
  if (!ready.ok) {
    return { available: false, label: null, reason: ready.reason };
  }

  const { lastRound, game } = ready;
  const cfg = state.config;

  if (cfg.bracket_type === 'double_elimination') {
    const res = planNextDoubleElimStage(state);
    if (!res.ok) {
      return { available: false, label: null, reason: res.reason };
    }
    return {
      available: true,
      label: res.plan.label,
      is_final: res.plan.isFinal,
    };
  }

  if (cfg.pod_size === 2) {
    // 1v1 Single Elimination
    const B =
      lastRound.meta?.bracket_size ??
      nextPowerOf2(Math.max(2, sortActivePlayers(state.players).length));
    const k = lastRound.meta?.total_wb_rounds ?? Math.log2(B);
    const curR = lastRound.round_number;

    if (lastRound.meta?.is_final || curR >= k) {
      return {
        available: false,
        label: null,
        reason: 'The Final has already been generated.',
      };
    }

    const nextR = curR + 1;
    return {
      available: true,
      label: singleElimRoundLabel(B, nextR),
      is_final: nextR === k,
    };
  }

  // Multiplayer Pod Elimination
  if (lastRound.meta?.is_final || lastRound.tables.length <= 1) {
    return {
      available: false,
      label: null,
      reason: 'The Final Table has already been generated.',
    };
  }

  let advancingCount = 0;
  for (const tbl of lastRound.tables) {
    const part = partitionTableResults(tbl, cfg.advance_per_table);
    if (!part.ok) {
      return { available: false, label: null, reason: part.error };
    }
    advancingCount += part.advancers.length;
  }

  const tNext = Math.ceil(advancingCount / cfg.pod_size);
  if (advancingCount < tNext * game.min_players) {
    return {
      available: false,
      label: null,
      reason: `${advancingCount} advancing players cannot form valid pods of ${game.min_players}–${cfg.pod_size} players.`,
    };
  }

  const nextRoundNum = lastRound.round_number + 1;
  const remSim = simulatePodTree(advancingCount, cfg.pod_size, cfg.advance_per_table, game.min_players);
  const estTotalRounds = remSim.ok ? lastRound.round_number + remSim.totalRounds : nextRoundNum;
  const isFinal = tNext === 1;

  return {
    available: true,
    label: podRoundLabel(tNext, estTotalRounds, nextRoundNum),
    is_final: isFinal,
  };
}

function generateKnockoutNextRound(
  state: TournamentRuntimeState<KnockoutConfig>,
  _seed?: number,
): NextRoundGenerationResult {
  const ready = checkRoundsReadyForNext(state);
  if (!ready.ok) {
    return { ok: false, error: ready.reason };
  }

  const { lastRound, game } = ready;
  const cfg = state.config;
  const nextRoundNumber = lastRound.round_number + 1;

  // Mode C: Double Elimination
  if (cfg.bracket_type === 'double_elimination') {
    const planRes = planNextDoubleElimStage(state);
    if (!planRes.ok) {
      return { ok: false, error: planRes.reason };
    }
    const { plan } = planRes;
    const B = resolveDoubleElimBracketSize(state.rounds, state.players);
    const k = Math.log2(B);

    const tables: GeneratedNextRound['tables'] = [];
    const assignments: GeneratedNextRound['assignments'] = [];

    for (let idx = 0; idx < plan.realMatches.length; idx++) {
      const { vm, pA, pB } = plan.realMatches[idx];
      const tableNum = idx + 1;
      tables.push({
        tournament_game_id: game.id,
        table_number: tableNum,
        copy_number: tableNum,
        meta: {
          bracket: vm.bracket,
          match_id: vm.match_id,
          match_index: vm.match_index,
          bracket_round: vm.bracket_round,
          feeds_winner_to: vm.feeds_winner_to,
          feeds_loser_to: vm.feeds_loser_to,
          advances_count: 1,
          slot_order: [pA, pB],
          ...waveMetadata(idx, plan.realMatches.length, game.copies),
        },
      });
      assignments.push(
        { table_number: tableNum, player_id: pA },
        { table_number: tableNum, player_id: pB },
      );
    }

    return {
      ok: true,
      round: {
        round_number: nextRoundNumber,
        meta: {
          label: plan.label,
          is_final: plan.isFinal,
          byes: plan.byes,
          bracket_phase: plan.bracketPhase,
          bracket_size: B,
          total_wb_rounds: k,
        },
        tables,
        assignments,
      },
    };
  }

  // Mode A: 1v1 Single Elimination
  if (cfg.pod_size === 2) {
    const B =
      lastRound.meta?.bracket_size ??
      nextPowerOf2(Math.max(2, sortActivePlayers(state.players).length));
    const k = lastRound.meta?.total_wb_rounds ?? Math.log2(B);
    const curR = lastRound.round_number;

    if (lastRound.meta?.is_final || curR >= k) {
      return { ok: false, error: 'The Final has already been generated.' };
    }

    const nextR = curR + 1;
    const matchSlots = new Map<string, [string | null, string | null]>();
    const placeSlot = (matchId: string, slot: number, playerId: string): void => {
      let pair = matchSlots.get(matchId);
      if (!pair) {
        pair = [null, null];
        matchSlots.set(matchId, pair);
      }
      pair[slot] = playerId;
    };

    for (const bye of lastRound.meta?.byes ?? []) {
      if (bye.target_match_id && typeof bye.target_slot === 'number') {
        placeSlot(bye.target_match_id, bye.target_slot, bye.player_id);
      }
    }

    const sortedLastTables = [...lastRound.tables].sort((a, b) => a.table_number - b.table_number);
    for (const tbl of sortedLastTables) {
      const part = partitionTableResults(tbl, 1);
      if (!part.ok) {
        return { ok: false, error: part.error };
      }
      const winner = part.advancers[0];
      const loser = part.eliminated[0];
      if (tbl.meta?.feeds_winner_to) {
        placeSlot(tbl.meta.feeds_winner_to.match_id, tbl.meta.feeds_winner_to.slot, winner);
      }
      if (tbl.meta?.feeds_loser_to && loser) {
        placeSlot(tbl.meta.feeds_loser_to.match_id, tbl.meta.feeds_loser_to.slot, loser);
      }
    }

    const matchesCount = B / Math.pow(2, nextR);
    const pendingMatches: Array<{
      bracket: BracketKind;
      matchId: string;
      matchIndex: number;
      pA: string;
      pB: string;
      feedsWinnerTo: BracketFeedTarget | null;
      feedsLoserTo: BracketFeedTarget | null;
    }> = [];

    for (let m = 0; m < matchesCount; m++) {
      const matchId = `W-R${nextR}-M${m + 1}`;
      const pair = matchSlots.get(matchId);
      if (!pair || !pair[0] || !pair[1]) {
        return {
          ok: false,
          error: `Could not resolve both players for ${matchId} from Round ${curR} results.`,
        };
      }
      const feedsWinnerTo: BracketFeedTarget | null =
        nextR < k ? { match_id: `W-R${nextR + 1}-M${Math.floor(m / 2) + 1}`, slot: m % 2 } : null;
      const feedsLoserTo: BracketFeedTarget | null =
        nextR === k - 1 && cfg.third_place_match && B >= 4
          ? { match_id: 'TP-1', slot: m }
          : null;

      pendingMatches.push({
        bracket: 'winners',
        matchId,
        matchIndex: m,
        pA: pair[0],
        pB: pair[1],
        feedsWinnerTo,
        feedsLoserTo,
      });
    }

    // Optional 3rd-place match alongside the Final when both semifinal losers exist.
    if (nextR === k && cfg.third_place_match && B >= 4) {
      const tpPair = matchSlots.get('TP-1');
      if (tpPair && tpPair[0] && tpPair[1]) {
        pendingMatches.push({
          bracket: 'third_place',
          matchId: 'TP-1',
          matchIndex: 0,
          pA: tpPair[0],
          pB: tpPair[1],
          feedsWinnerTo: null,
          feedsLoserTo: null,
        });
      }
    }

    const tables: GeneratedNextRound['tables'] = [];
    const assignments: GeneratedNextRound['assignments'] = [];

    for (let idx = 0; idx < pendingMatches.length; idx++) {
      const match = pendingMatches[idx];
      const tableNum = idx + 1;
      tables.push({
        tournament_game_id: game.id,
        table_number: tableNum,
        copy_number: tableNum,
        meta: {
          bracket: match.bracket,
          match_id: match.matchId,
          match_index: match.matchIndex,
          bracket_round: nextR,
          feeds_winner_to: match.feedsWinnerTo,
          feeds_loser_to: match.feedsLoserTo,
          advances_count: 1,
          slot_order: [match.pA, match.pB],
          ...waveMetadata(idx, pendingMatches.length, game.copies),
        },
      });
      assignments.push(
        { table_number: tableNum, player_id: match.pA },
        { table_number: tableNum, player_id: match.pB },
      );
    }

    return {
      ok: true,
      round: {
        round_number: nextRoundNumber,
        meta: {
          label: singleElimRoundLabel(B, nextR),
          is_final: nextR === k,
          byes: [],
          bracket_phase: `se_${nextR}`,
          bracket_size: B,
          total_wb_rounds: k,
        },
        tables,
        assignments,
      },
    };
  }

  // Mode B: Multiplayer Pod Single Elimination
  if (lastRound.meta?.is_final || lastRound.tables.length <= 1) {
    return { ok: false, error: 'The Final Table has already been generated.' };
  }

  const sortedLastTables = [...lastRound.tables].sort((a, b) => a.table_number - b.table_number);
  const advancersByTable: string[][] = [];
  let totalAdvancers = 0;

  for (const tbl of sortedLastTables) {
    const part = partitionTableResults(tbl, cfg.advance_per_table);
    if (!part.ok) {
      return { ok: false, error: part.error };
    }
    advancersByTable.push(part.advancers);
    totalAdvancers += part.advancers.length;
  }

  const tNext = Math.ceil(totalAdvancers / cfg.pod_size);
  if (totalAdvancers < tNext * game.min_players) {
    return {
      ok: false,
      error: `${totalAdvancers} advancing players cannot form valid pods of ${game.min_players}–${cfg.pod_size} players.`,
    };
  }

  const sizes = computeBalancedSizes(totalAdvancers, tNext);
  const pods = distributePodAdvancers(advancersByTable, sizes);
  const isFinal = tNext === 1;
  const advancesCount = isFinal ? 1 : cfg.advance_per_table;
  const remSim = simulatePodTree(totalAdvancers, cfg.pod_size, cfg.advance_per_table, game.min_players);
  const estTotalRounds = remSim.ok ? lastRound.round_number + remSim.totalRounds : nextRoundNumber;

  const tables: GeneratedNextRound['tables'] = [];
  const assignments: GeneratedNextRound['assignments'] = [];

  for (let m = 0; m < tNext; m++) {
    const tableNum = m + 1;
    tables.push({
      tournament_game_id: game.id,
      table_number: tableNum,
      copy_number: tableNum,
      meta: {
        bracket: 'pods',
        match_id: `P-R${nextRoundNumber}-M${m + 1}`,
        match_index: m,
        bracket_round: nextRoundNumber,
        advances_count: advancesCount,
        ...waveMetadata(m, tNext, game.copies),
      },
    });
    for (const pid of pods[m]) {
      assignments.push({ table_number: tableNum, player_id: pid });
    }
  }

  return {
    ok: true,
    round: {
      round_number: nextRoundNumber,
      meta: {
        label: podRoundLabel(tNext, estTotalRounds, nextRoundNumber),
        is_final: isFinal,
        bracket_phase: `pods_${nextRoundNumber}`,
        total_wb_rounds: estTotalRounds,
      },
      tables,
      assignments,
    },
  };
}

// ---------------------------------------------------------------------------
// Standings Computation
// ---------------------------------------------------------------------------

interface PlayerPlacement {
  tier: number;
  elimination_status: EliminationStatus;
  eliminated_round_label: string | null;
}

function computeKnockoutStandings(
  input: StandingsComputationInput<KnockoutConfig>,
): StandingRow[] {
  const baseRows = computeBaseStandings(input.players, input.scoreRecords);
  const playerSeedById = new Map<string, number>();
  for (const p of input.players) {
    if (typeof p.seed === 'number' && Number.isFinite(p.seed)) {
      playerSeedById.set(p.id, p.seed);
    }
  }

  const sortedRounds = [...input.rounds].sort((a, b) => a.round_number - b.round_number);
  const appearedInBracket = new Set<string>();
  for (const r of sortedRounds) {
    for (const bye of r.meta?.byes ?? []) {
      appearedInBracket.add(bye.player_id);
    }
    for (const tbl of r.tables) {
      for (const tp of tbl.players) {
        appearedInBracket.add(tp.player_id);
      }
    }
  }

  const placements = new Map<string, PlayerPlacement>();
  const cfg = input.config;

  if (sortedRounds.length === 0) {
    for (const p of input.players) {
      placements.set(p.id, {
        tier: p.is_active ? 800_000 : -1,
        elimination_status: p.is_active ? 'active' : 'eliminated',
        eliminated_round_label: null,
      });
    }
  } else if (cfg.bracket_type === 'double_elimination') {
    const replay = replayDoubleElimState(sortedRounds, input.players);
    const k = replay.graph.totalWbRounds;
    const totalLbRounds = replay.graph.totalLbRounds;

    const wbLost = new Set<string>();
    const lbEliminated = new Map<string, { lbRound: number; label: string; isThirdPlace: boolean }>();
    let championId: string | null = null;
    let runnerUpId: string | null = null;
    let gfResetActiveIds: Set<string> | null = null;

    for (const r of sortedRounds) {
      for (const tbl of r.tables) {
        if (!tbl.scored) continue;
        const part = partitionTableResults(tbl, 1);
        if (!part.ok) continue;
        const winner = part.advancers[0];
        const loser = part.eliminated[0];
        const bracket = tbl.meta?.bracket;
        const matchId = tbl.meta?.match_id;

        if (bracket === 'grand_final_reset' || matchId === 'GF-2') {
          championId = winner;
          runnerUpId = loser;
        } else if (bracket === 'grand_final' || matchId === 'GF-1') {
          const participants = resolveGrandFinalParticipants(tbl, replay);
          const lbWonGf1 = participants !== null && winner === participants.lbChampId;
          if (lbWonGf1 && cfg.bracket_reset) {
            // Reset triggered — unless GF-2 is already scored above/later, both remain alive.
            gfResetActiveIds = new Set([winner, loser]);
          } else {
            championId = winner;
            runnerUpId = loser;
          }
        } else if (bracket === 'winners' || (matchId && matchId.startsWith('W-'))) {
          if (loser) wbLost.add(loser);
        } else if (bracket === 'losers' || (matchId && matchId.startsWith('L-'))) {
          const lbRound = tbl.meta?.bracket_round ?? 1;
          const isLbFinal = lbRound === totalLbRounds;
          if (loser) {
            lbEliminated.set(loser, {
              lbRound,
              label: isLbFinal ? '3rd Place' : lbRoundLabel(k, lbRound),
              isThirdPlace: isLbFinal,
            });
          }
        }
      }
    }

    for (const p of input.players) {
      if (p.id === championId) {
        placements.set(p.id, {
          tier: 1_000_000,
          elimination_status: 'champion',
          eliminated_round_label: 'Champion',
        });
      } else if (p.id === runnerUpId) {
        placements.set(p.id, {
          tier: 900_000,
          elimination_status: 'runner_up',
          eliminated_round_label: 'Runner-Up',
        });
      } else if (gfResetActiveIds?.has(p.id)) {
        placements.set(p.id, {
          tier: 850_000,
          elimination_status: 'active',
          eliminated_round_label: null,
        });
      } else if (lbEliminated.has(p.id)) {
        const info = lbEliminated.get(p.id)!;
        placements.set(p.id, {
          tier: info.isThirdPlace ? 700_000 : 1_000 + info.lbRound,
          elimination_status: 'eliminated',
          eliminated_round_label: info.label,
        });
      } else if (appearedInBracket.has(p.id)) {
        if (wbLost.has(p.id)) {
          placements.set(p.id, {
            tier: 800_000,
            elimination_status: 'losers_bracket',
            eliminated_round_label: null,
          });
        } else {
          placements.set(p.id, {
            tier: 850_000,
            elimination_status: 'active',
            eliminated_round_label: null,
          });
        }
      } else {
        placements.set(p.id, {
          tier: -1,
          elimination_status: 'eliminated',
          eliminated_round_label: null,
        });
      }
    }
  } else if (cfg.pod_size === 2) {
    // 1v1 Single Elimination
    let championId: string | null = null;
    let runnerUpId: string | null = null;
    let thirdPlaceId: string | null = null;
    let fourthPlaceId: string | null = null;
    const eliminated = new Map<string, { roundNumber: number; label: string }>();

    for (const r of sortedRounds) {
      const rLabel = roundDisplayName(r);
      for (const tbl of r.tables) {
        if (!tbl.scored) continue;
        const part = partitionTableResults(tbl, 1);
        if (!part.ok) continue;
        const winner = part.advancers[0];
        const loser = part.eliminated[0];
        const bracket = tbl.meta?.bracket;
        const matchId = tbl.meta?.match_id;

        if (bracket === 'third_place' || matchId === 'TP-1') {
          thirdPlaceId = winner;
          fourthPlaceId = loser;
        } else if (r.meta?.is_final || tbl.meta?.feeds_winner_to === null) {
          championId = winner;
          runnerUpId = loser;
        } else if (loser) {
          eliminated.set(loser, { roundNumber: r.round_number, label: rLabel });
        }
      }
    }

    for (const p of input.players) {
      if (p.id === championId) {
        placements.set(p.id, {
          tier: 1_000_000,
          elimination_status: 'champion',
          eliminated_round_label: 'Champion',
        });
      } else if (p.id === runnerUpId) {
        placements.set(p.id, {
          tier: 900_000,
          elimination_status: 'runner_up',
          eliminated_round_label: 'Runner-Up',
        });
      } else if (p.id === thirdPlaceId) {
        placements.set(p.id, {
          tier: 700_000,
          elimination_status: 'eliminated',
          eliminated_round_label: '3rd Place',
        });
      } else if (p.id === fourthPlaceId) {
        placements.set(p.id, {
          tier: 699_000,
          elimination_status: 'eliminated',
          eliminated_round_label: '4th Place',
        });
      } else if (eliminated.has(p.id)) {
        const info = eliminated.get(p.id)!;
        placements.set(p.id, {
          tier: 1_000 + info.roundNumber,
          elimination_status: 'eliminated',
          eliminated_round_label: info.label,
        });
      } else if (appearedInBracket.has(p.id)) {
        placements.set(p.id, {
          tier: 800_000,
          elimination_status: 'active',
          eliminated_round_label: null,
        });
      } else {
        placements.set(p.id, {
          tier: -1,
          elimination_status: 'eliminated',
          eliminated_round_label: null,
        });
      }
    }
  } else {
    // Multiplayer Pod Single Elimination
    const finalPlacements = new Map<string, PlayerPlacement>();
    const eliminated = new Map<string, { roundNumber: number; label: string }>();

    for (const r of sortedRounds) {
      const rLabel = roundDisplayName(r);
      const isFinalRound =
        Boolean(r.meta?.is_final) ||
        (r.tables.length === 1 && r.tables[0].meta?.advances_count === 1);

      for (const tbl of r.tables) {
        if (!tbl.scored) continue;

        if (isFinalRound) {
          const sorted = sortTablePlayersByPerformance(tbl.players);
          if (sorted.length > 0) {
            finalPlacements.set(sorted[0].player_id, {
              tier: 1_000_000,
              elimination_status: 'champion',
              eliminated_round_label: 'Champion',
            });
          }
          if (sorted.length >= 2) {
            const second = sorted[1];
            const third = sorted[2];
            const clearRunnerUp =
              !third ||
              Math.abs((second.table_rank ?? Infinity) - (third.table_rank ?? Infinity)) >
                RANK_TIE_EPS;

            if (clearRunnerUp) {
              finalPlacements.set(second.player_id, {
                tier: 900_000,
                elimination_status: 'runner_up',
                eliminated_round_label: 'Runner-Up',
              });
              for (let i = 2; i < sorted.length; i++) {
                const tp = sorted[i];
                const tr = tp.table_rank ?? i + 1;
                const isIntRank = Math.abs(tr - Math.round(tr)) <= RANK_TIE_EPS;
                finalPlacements.set(tp.player_id, {
                  tier: 700_000 - Math.round(tr * 100),
                  elimination_status: 'eliminated',
                  eliminated_round_label: isIntRank ? ordinalPlace(Math.round(tr)) : 'Final Table',
                });
              }
            } else {
              // Non-winners tied at the Final Table (e.g., single_winner scoring)
              for (let i = 1; i < sorted.length; i++) {
                const tp = sorted[i];
                const tr = tp.table_rank ?? i + 1;
                finalPlacements.set(tp.player_id, {
                  tier: 700_000 - Math.round(tr * 100),
                  elimination_status: 'eliminated',
                  eliminated_round_label: 'Final Table',
                });
              }
            }
          }
        } else {
          const part = partitionTableResults(tbl, cfg.advance_per_table);
          if (!part.ok) continue;
          for (const elimId of part.eliminated) {
            eliminated.set(elimId, { roundNumber: r.round_number, label: rLabel });
          }
        }
      }
    }

    for (const p of input.players) {
      if (finalPlacements.has(p.id)) {
        placements.set(p.id, finalPlacements.get(p.id)!);
      } else if (eliminated.has(p.id)) {
        const info = eliminated.get(p.id)!;
        placements.set(p.id, {
          tier: 1_000 + info.roundNumber,
          elimination_status: 'eliminated',
          eliminated_round_label: info.label,
        });
      } else if (appearedInBracket.has(p.id)) {
        placements.set(p.id, {
          tier: 800_000,
          elimination_status: 'active',
          eliminated_round_label: null,
        });
      } else {
        placements.set(p.id, {
          tier: -1,
          elimination_status: 'eliminated',
          eliminated_round_label: null,
        });
      }
    }
  }

  const enriched = baseRows.map((row) => {
    const place = placements.get(row.player_id) ?? {
      tier: -1,
      elimination_status: 'eliminated' as EliminationStatus,
      eliminated_round_label: null,
    };
    return {
      row: {
        ...row,
        elimination_status: place.elimination_status,
        eliminated_round_label: place.eliminated_round_label,
      } satisfies StandingRow,
      tier: place.tier,
      seed: playerSeedById.get(row.player_id) ?? Number.POSITIVE_INFINITY,
    };
  });

  enriched.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (b.row.table_wins !== a.row.table_wins) return b.row.table_wins - a.row.table_wins;
    if (!withinStandingsTieEps(a.row.total_score, b.row.total_score)) {
      return b.row.total_score - a.row.total_score;
    }
    if (a.seed !== b.seed) return a.seed - b.seed;
    const nameCmp = a.row.display_name.localeCompare(b.row.display_name, undefined, {
      sensitivity: 'base',
    });
    if (nameCmp !== 0) return nameCmp;
    const exactCmp = a.row.display_name.localeCompare(b.row.display_name);
    if (exactCmp !== 0) return exactCmp;
    return a.row.player_id.localeCompare(b.row.player_id);
  });

  for (let i = 0; i < enriched.length; i++) {
    if (i === 0) {
      enriched[i].row.rank = 1;
      continue;
    }
    const prev = enriched[i - 1];
    const cur = enriched[i];
    const tied =
      cur.tier === prev.tier &&
      cur.row.table_wins === prev.row.table_wins &&
      withinStandingsTieEps(cur.row.total_score, prev.row.total_score);
    cur.row.rank = tied ? prev.row.rank : i + 1;
  }

  return enriched.map((e) => e.row);
}

// ---------------------------------------------------------------------------
// Exported Plugin
// ---------------------------------------------------------------------------

export const knockoutPlugin: TournamentFormatPlugin<KnockoutConfig> = {
  format: 'knockout',
  label: 'Knockout Brackets',
  description:
    'Single or Double Elimination brackets for 1v1 duels, plus Multiplayer Pod elimination with automatic byes and bracket tracking.',
  schedulingMode: 'round_by_round',
  allowsScheduleGeneration: true,
  allowsNextRound: true,
  allowsPlayerSwap: true,
  supportsSeeding: true,

  defaultConfig(): KnockoutConfig {
    return { ...DEFAULT_KNOCKOUT_CONFIG };
  },

  normalizeConfig(raw: unknown): KnockoutConfig {
    return normalizeKnockoutConfig(raw);
  },

  validateConfig(raw: unknown) {
    return validateKnockoutConfig(raw);
  },

  checkFeasibility(games, players, config) {
    return checkKnockoutFeasibility(games, players, config);
  },

  scoreTable(scoringType, entries, config, tableMeta) {
    return scoreKnockoutTable(scoringType, entries, config, tableMeta);
  },

  generateSchedule(games, players, config, seed) {
    return generateKnockoutSchedule(games, players, config, seed);
  },

  canGenerateNextRound(state) {
    return canGenerateKnockoutNextRound(state);
  },

  generateNextRound(state, seed) {
    return generateKnockoutNextRound(state, seed);
  },

  canModifyRoundScores(roundNumber, state) {
    return guardDownstreamRounds(roundNumber, state.rounds);
  },

  computeStandings(input) {
    return computeKnockoutStandings(input);
  },
};
