import {
  roundScoreValue,
  scoreTable as scoreTableNormalized,
  type ScoreTableResult,
  type StandingsScoreRecord,
} from '../scoring';
import type {
  FeasibilityIssue,
  FeasibilityResult,
  GeneratedAssignmentRow,
  GeneratedRoundRow,
  GeneratedTableRow,
  RoundMeta,
  RoundRobinConfig,
  RoundScoreSummary,
  ScheduleMetrics,
  ScoredEntry,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';
import {
  createMulberry32,
  extractNormalizedScoring,
  isPlainObject,
  pickSeed,
  shuffleInPlace,
  sortActivePlayers,
  sortGames,
  validateNormalizedScoring,
} from './shared';
import type {
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
} from './types';

export const DEFAULT_ROUND_ROBIN_CONFIG: Readonly<RoundRobinConfig> = {
  double_round_robin: false,
  scoring_mode: 'match_points',
  win_points: 3,
  draw_points: 1,
  loss_points: 0,
  bye_points: 0,
  min_score: 20,
  max_score: 80,
  bonus_multiplier: 1.5,
  bonus_points: 10,
};

const MAX_PLAYERS_SINGLE_RR = 32;
const MAX_PLAYERS_DOUBLE_RR = 20;

const RANK_EQ_EPS = 1e-6;
const STANDINGS_TIE_EPS = 1e-4;
const STANDINGS_TIE_FLOAT_TOL = 1e-12;

function withinTieEpsilon(a: number, b: number): boolean {
  return Math.abs(a - b) <= STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL;
}

function compareDescWithTieEps(a: number, b: number): number {
  if (withinTieEpsilon(a, b)) return 0;
  return b - a;
}

function formatShort(value: number): string {
  const rounded = roundScoreValue(value);
  return rounded.toFixed(4).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
}

function tableGroupKey(record: StandingsScoreRecord): string {
  if (record.table_id !== undefined && record.table_id !== '') {
    return record.table_id;
  }
  return `r:${record.round_number}:t:${record.table_number ?? 0}`;
}

export function normalizeRoundRobinConfig(raw: unknown): RoundRobinConfig {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_ROUND_ROBIN_CONFIG };
  }
  const scoring = extractNormalizedScoring(raw);
  const double_round_robin =
    typeof raw.double_round_robin === 'boolean'
      ? raw.double_round_robin
      : DEFAULT_ROUND_ROBIN_CONFIG.double_round_robin;
  const scoring_mode: 'match_points' | 'normalized' =
    raw.scoring_mode === 'match_points' || raw.scoring_mode === 'normalized'
      ? raw.scoring_mode
      : DEFAULT_ROUND_ROBIN_CONFIG.scoring_mode;

  const pickNum = (
    key: 'win_points' | 'draw_points' | 'loss_points' | 'bye_points',
  ): number => {
    const val = raw[key];
    return typeof val === 'number' && Number.isFinite(val)
      ? val
      : DEFAULT_ROUND_ROBIN_CONFIG[key];
  };

  return {
    ...scoring,
    double_round_robin,
    scoring_mode,
    win_points: pickNum('win_points'),
    draw_points: pickNum('draw_points'),
    loss_points: pickNum('loss_points'),
    bye_points: pickNum('bye_points'),
  };
}

export function validateRoundRobinConfig(
  raw: unknown,
): { ok: true; config: RoundRobinConfig } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, config: { ...DEFAULT_ROUND_ROBIN_CONFIG } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Tournament configuration must be an object' };
  }

  let double_round_robin = DEFAULT_ROUND_ROBIN_CONFIG.double_round_robin;
  if (raw.double_round_robin !== undefined) {
    if (typeof raw.double_round_robin !== 'boolean') {
      return { ok: false, error: 'double_round_robin must be a boolean' };
    }
    double_round_robin = raw.double_round_robin;
  }

  let scoring_mode: 'match_points' | 'normalized' = DEFAULT_ROUND_ROBIN_CONFIG.scoring_mode;
  if (raw.scoring_mode !== undefined) {
    if (raw.scoring_mode !== 'match_points' && raw.scoring_mode !== 'normalized') {
      return { ok: false, error: "scoring_mode must be 'match_points' or 'normalized'" };
    }
    scoring_mode = raw.scoring_mode;
  }

  const pointKeys = ['win_points', 'draw_points', 'loss_points', 'bye_points'] as const;
  const points: Record<(typeof pointKeys)[number], number> = {
    win_points: DEFAULT_ROUND_ROBIN_CONFIG.win_points,
    draw_points: DEFAULT_ROUND_ROBIN_CONFIG.draw_points,
    loss_points: DEFAULT_ROUND_ROBIN_CONFIG.loss_points,
    bye_points: DEFAULT_ROUND_ROBIN_CONFIG.bye_points,
  };

  for (const key of pointKeys) {
    const val = raw[key];
    if (val === undefined) continue;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { ok: false, error: `${key} must be a finite number` };
    }
    points[key] = val;
  }

  if (!(points.win_points >= points.draw_points && points.draw_points >= points.loss_points)) {
    return {
      ok: false,
      error:
        'win_points must be greater than or equal to draw_points, and draw_points must be greater than or equal to loss_points',
    };
  }
  if (!(points.bye_points >= 0)) {
    return { ok: false, error: 'bye_points must be 0 or greater' };
  }

  const scoringRes = validateNormalizedScoring(raw);
  if (!scoringRes.ok) {
    return scoringRes;
  }

  return {
    ok: true,
    config: {
      ...scoringRes.scoring,
      double_round_robin,
      scoring_mode,
      ...points,
    },
  };
}

function evaluateFeasibility(
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
  config?: RoundRobinConfig,
): {
  feasibility: FeasibilityResult;
  cfg: RoundRobinConfig | null;
  sortedGames: TournamentGameInput[];
  activePlayers: TournamentPlayerInput[];
} {
  const cfgRes = validateRoundRobinConfig(config);
  if (!cfgRes.ok) {
    return {
      feasibility: {
        ok: false,
        issues: [
          {
            code: 'INVALID_CONFIG',
            message: cfgRes.error,
            suggestion: 'Fix the Round Robin configuration settings and try again.',
          },
        ],
      },
      cfg: null,
      sortedGames: [],
      activePlayers: [],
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
  const issues: FeasibilityIssue[] = [];

  if (sortedGames.length === 0) {
    issues.push({
      code: 'NO_GAMES',
      message: 'Add at least 1 game to schedule a Round Robin tournament.',
      suggestion: 'Add a 2-player-capable game with its available copy count.',
    });
  }

  for (const g of sortedGames) {
    let validMinMax = true;
    if (!Number.isInteger(g.min_players) || g.min_players < 2) {
      validMinMax = false;
      issues.push({
        code: 'INVALID_GAME_MIN_PLAYERS',
        tournament_game_id: g.id,
        message: `"${g.title}" must have a minimum player count of at least 2 (currently ${g.min_players}).`,
        suggestion: `Set minimum players for "${g.title}" to 2.`,
      });
    }
    if (!Number.isInteger(g.max_players) || g.max_players < g.min_players) {
      validMinMax = false;
      issues.push({
        code: 'INVALID_GAME_MAX_PLAYERS',
        tournament_game_id: g.id,
        message: `"${g.title}" max players (${g.max_players}) cannot be less than min players (${g.min_players}).`,
        suggestion: `Set maximum players for "${g.title}" to at least ${Math.max(2, g.min_players)}.`,
      });
    }
    if (!Number.isInteger(g.copies) || g.copies < 1) {
      issues.push({
        code: 'INVALID_GAME_COPIES',
        tournament_game_id: g.id,
        message: `"${g.title}" must have at least 1 copy available (currently ${g.copies}).`,
        suggestion: `Set available copies for "${g.title}" to 1 or more.`,
      });
    }
    if (validMinMax && !(g.min_players <= 2 && g.max_players >= 2)) {
      issues.push({
        code: 'GAME_NOT_2P_CAPABLE',
        tournament_game_id: g.id,
        message: `"${g.title}" requires ${g.min_players}–${g.max_players} players per table and cannot run 1v1 Round Robin matches.`,
        suggestion: `Lower "${g.title}"'s Min/table to 2, replace it with a 2-player-capable game, or use Single-Game Open instead.`,
      });
    }
  }

  if (x < 2) {
    issues.push({
      code: 'TOO_FEW_PLAYERS',
      message: `At least 2 active players are required for Round Robin (currently ${x}).`,
      suggestion: 'Add or activate players so at least 2 players are active.',
    });
  }

  const maxPlayers = cfg.double_round_robin ? MAX_PLAYERS_DOUBLE_RR : MAX_PLAYERS_SINGLE_RR;
  if (x > maxPlayers) {
    issues.push({
      code: 'TOO_MANY_PLAYERS',
      message: `${cfg.double_round_robin ? 'Double' : 'Single'} Round Robin supports at most ${maxPlayers} active players (currently ${x}).`,
      suggestion: `Reduce active players to at most ${maxPlayers}${cfg.double_round_robin ? ', switch to Single Round Robin (up to 32 players)' : ''}, or use Single-Game Open or Knockout for larger turnouts.`,
    });
  }

  const baseLogicalRounds = x >= 2 ? (x % 2 === 0 ? x - 1 : x) : 0;
  const logicalRounds = baseLogicalRounds * (cfg.double_round_robin ? 2 : 1);

  if (issues.length > 0) {
    return {
      feasibility: {
        ok: false,
        issues,
        summary: {
          rounds: logicalRounds,
          active_players: x,
          total_copies_available: totalCopiesAvailable,
        },
      },
      cfg,
      sortedGames,
      activePlayers,
    };
  }

  const matchesPerLogicalRound = Math.floor(x / 2);
  let totalActualRounds = 0;
  let maxTablesInWave = 0;
  let minCopiesUsed = Number.POSITIVE_INFINITY;

  for (let L = 1; L <= logicalRounds; L++) {
    const game = sortedGames[(L - 1) % sortedGames.length];
    const wavesForRound = Math.ceil(matchesPerLogicalRound / game.copies);
    totalActualRounds += wavesForRound;
    const waveTables = Math.min(matchesPerLogicalRound, game.copies);
    if (waveTables > maxTablesInWave) maxTablesInWave = waveTables;
    if (game.copies < minCopiesUsed) minCopiesUsed = game.copies;
  }

  const hasWaves = totalActualRounds > logicalRounds;
  const note = hasWaves
    ? `Split into ${totalActualRounds} waves (${minCopiesUsed} ${minCopiesUsed === 1 ? 'copy' : 'copies'} available; ${matchesPerLogicalRound} copies allows simultaneous rounds)`
    : undefined;

  return {
    feasibility: {
      ok: true,
      issues: [],
      summary: {
        rounds: totalActualRounds,
        active_players: x,
        total_copies_available: totalCopiesAvailable,
        min_tables_needed: maxTablesInWave,
        ...(note !== undefined ? { note } : {}),
      },
    },
    cfg,
    sortedGames,
    activePlayers,
  };
}

interface LogicalRoundPlan {
  logicalRound: number;
  matches: Array<[TournamentPlayerInput, TournamentPlayerInput]>;
  byePlayerId: string | null;
}

function buildCircleMethodRounds(
  shuffledPlayers: readonly TournamentPlayerInput[],
  doubleRoundRobin: boolean,
): LogicalRoundPlan[] {
  const circle: Array<TournamentPlayerInput | null> = [...shuffledPlayers];
  if (circle.length % 2 === 1) {
    circle.push(null);
  }

  const m = circle.length;
  const half = m / 2;
  const baseRounds = m - 1;
  const firstHalf: LogicalRoundPlan[] = [];

  for (let r = 0; r < baseRounds; r++) {
    const rotated: Array<TournamentPlayerInput | null> = new Array(m);
    rotated[0] = circle[0];
    for (let pos = 1; pos < m; pos++) {
      rotated[pos] = circle[1 + ((pos - 1 + r) % (m - 1))];
    }

    const matches: Array<[TournamentPlayerInput, TournamentPlayerInput]> = [];
    let byePlayerId: string | null = null;

    for (let k = 0; k < half; k++) {
      const left = rotated[k];
      const right = rotated[m - 1 - k];
      if (left === null && right !== null) {
        byePlayerId = right.id;
      } else if (right === null && left !== null) {
        byePlayerId = left.id;
      } else if (left !== null && right !== null) {
        if (r % 2 === 1) {
          matches.push([right, left]);
        } else {
          matches.push([left, right]);
        }
      }
    }

    firstHalf.push({
      logicalRound: r + 1,
      matches,
      byePlayerId,
    });
  }

  if (!doubleRoundRobin) {
    return firstHalf;
  }

  const secondHalf: LogicalRoundPlan[] = firstHalf.map((plan, idx) => ({
    logicalRound: baseRounds + idx + 1,
    matches: plan.matches.map(([a, b]) => [b, a] as [TournamentPlayerInput, TournamentPlayerInput]),
    byePlayerId: plan.byePlayerId,
  }));

  return [...firstHalf, ...secondHalf];
}

type MatchOutcome = 'win' | 'draw' | 'loss';

interface PlayerMatchRecord {
  opponentId: string;
  outcome: MatchOutcome;
  points: number;
}

interface InternalStandingRow {
  row: StandingRow;
  ties: number;
  losses: number;
  vpDiff: number;
  sb: number;
  h2h: number;
  scoreGroupId: number;
}

export const roundRobinPlugin: TournamentFormatPlugin<RoundRobinConfig> = {
  format: 'round_robin',
  label: 'Round Robin',
  description:
    'Every player faces every other player 1v1 once (or twice), with automatic byes, wave splitting for limited copies, and Head-to-Head + Sonneborn–Berger tiebreakers.',
  schedulingMode: 'upfront',
  allowsScheduleGeneration: true,
  allowsNextRound: false,
  allowsPlayerSwap: true,
  supportsSeeding: false,

  defaultConfig(): RoundRobinConfig {
    return { ...DEFAULT_ROUND_ROBIN_CONFIG };
  },

  normalizeConfig(raw: unknown): RoundRobinConfig {
    return normalizeRoundRobinConfig(raw);
  },

  validateConfig(raw: unknown) {
    return validateRoundRobinConfig(raw);
  },

  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config?: RoundRobinConfig,
  ): FeasibilityResult {
    return evaluateFeasibility(games, players, config).feasibility;
  },

  scoreTable(
    scoringType: ScoringType,
    entries: readonly ScoreInputEntry[],
    config: RoundRobinConfig,
  ): ScoreTableResult {
    const cfgCheck = validateRoundRobinConfig(config);
    if (!cfgCheck.ok) {
      return { ok: false, error: cfgCheck.error };
    }
    const cfg = cfgCheck.config;

    const base = scoreTableNormalized(scoringType, entries, {
      min_score: cfg.min_score,
      max_score: cfg.max_score,
      bonus_multiplier: cfg.bonus_multiplier,
      bonus_points: cfg.bonus_points,
    });
    if (!base.ok) return base;

    if (cfg.scoring_mode === 'normalized') {
      return base;
    }

    const ranks = base.results.map((r) => r.table_rank);
    const minRank = Math.min(...ranks);
    const maxRank = Math.max(...ranks);
    const isDraw = Math.abs(maxRank - minRank) <= RANK_EQ_EPS;

    const results: ScoredEntry[] = base.results.map((entry) => {
      const pts = isDraw
        ? cfg.draw_points
        : Math.abs(entry.table_rank - minRank) <= RANK_EQ_EPS
          ? cfg.win_points
          : cfg.loss_points;
      return {
        ...entry,
        bonus_awarded: false,
        round_score: roundScoreValue(pts),
      };
    });

    return {
      ok: true,
      results,
      average_vp: base.average_vp,
    };
  },

  generateSchedule(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config: RoundRobinConfig,
    seed?: number,
  ): ScheduleGenerationResult {
    const startMs = performance.now();
    const prep = evaluateFeasibility(games, players, config);
    if (!prep.feasibility.ok || !prep.cfg) {
      const error =
        prep.feasibility.issues[0]?.message ?? 'Tournament configuration is not feasible.';
      return { ok: false, error, feasibility: prep.feasibility };
    }

    const { cfg, sortedGames, activePlayers } = prep;
    const resolvedSeed = pickSeed(seed);
    const rng = createMulberry32(resolvedSeed);

    const shuffled = shuffleInPlace([...activePlayers], rng);
    const logicalPlans = buildCircleMethodRounds(shuffled, cfg.double_round_robin);

    const rounds: GeneratedRoundRow[] = [];
    const tables: GeneratedTableRow[] = [];
    const assignments: GeneratedAssignmentRow[] = [];
    const pairCounts = new Map<string, number>();

    let actualRoundNumber = 1;
    let maxWaveTables = 0;

    for (const plan of logicalPlans) {
      const L = plan.logicalRound;
      const game = sortedGames[(L - 1) % sortedGames.length];
      const waveSize = game.copies;
      const numWaves = Math.ceil(plan.matches.length / waveSize);

      for (let w = 1; w <= numWaves; w++) {
        const startIdx = (w - 1) * waveSize;
        const waveMatches = plan.matches.slice(startIdx, startIdx + waveSize);
        if (waveMatches.length > maxWaveTables) {
          maxWaveTables = waveMatches.length;
        }

        const meta: RoundMeta =
          numWaves === 1
            ? {
                label: `Round ${L}`,
                logical_round: L,
                ...(plan.byePlayerId
                  ? { byes: [{ player_id: plan.byePlayerId, reason: 'Odd player count' }] }
                  : {}),
              }
            : {
                label: `Round ${L} · Wave ${w}`,
                logical_round: L,
                wave: w,
                ...(w === 1 && plan.byePlayerId
                  ? { byes: [{ player_id: plan.byePlayerId, reason: 'Odd player count' }] }
                  : {}),
              };

        rounds.push({
          round_number: actualRoundNumber,
          meta,
        });

        for (let idx = 0; idx < waveMatches.length; idx++) {
          const [pA, pB] = waveMatches[idx];
          const tableNumber = idx + 1;
          tables.push({
            round_number: actualRoundNumber,
            tournament_game_id: game.id,
            table_number: tableNumber,
            copy_number: tableNumber,
          });
          assignments.push(
            {
              round_number: actualRoundNumber,
              table_number: tableNumber,
              player_id: pA.id,
            },
            {
              round_number: actualRoundNumber,
              table_number: tableNumber,
              player_id: pB.id,
            },
          );

          const pairKey = pA.id < pB.id ? `${pA.id}|${pB.id}` : `${pB.id}|${pA.id}`;
          pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
        }

        actualRoundNumber++;
      }
    }

    let totalRepeatPairings = 0;
    let maxPairMeetings = 0;
    for (const count of pairCounts.values()) {
      if (count > maxPairMeetings) maxPairMeetings = count;
      if (count > 1) totalRepeatPairings += count - 1;
    }

    const totalCopiesAvailable = sortedGames.reduce((sum, g) => sum + g.copies, 0);
    const solverMs = Math.max(0, Math.round((performance.now() - startMs) * 100) / 100);

    const metrics: ScheduleMetrics = {
      total_tables_used: maxWaveTables,
      total_copies_available: totalCopiesAvailable,
      total_table_sessions: tables.length,
      max_table_spread: 0,
      total_repeat_pairings: totalRepeatPairings,
      max_pair_meetings: maxPairMeetings,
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

  computeStandings(input: StandingsComputationInput<RoundRobinConfig>): StandingRow[] {
    const cfg = normalizeRoundRobinConfig(input.config);

    // 1. Determine which logical rounds have been played so bye points are only
    //    credited once the round is completed or at least one table in it is scored.
    const scoredRoundNumbers = new Set<number>(input.scoreRecords.map((r) => r.round_number));
    const activeLogicalRounds = new Set<number>();
    for (const round of input.rounds) {
      const logicalKey = round.meta?.logical_round ?? round.round_number;
      if (
        round.status === 'completed' ||
        round.tables.some((t) => t.scored) ||
        scoredRoundNumbers.has(round.round_number)
      ) {
        activeLogicalRounds.add(logicalKey);
      }
    }

    const byePointsByPlayer = new Map<string, number>();
    for (const round of input.rounds) {
      const logicalKey = round.meta?.logical_round ?? round.round_number;
      if (!activeLogicalRounds.has(logicalKey)) continue;
      for (const bye of round.meta?.byes ?? []) {
        byePointsByPlayer.set(
          bye.player_id,
          (byePointsByPlayer.get(bye.player_id) ?? 0) + cfg.bye_points,
        );
      }
    }

    // 2. Group scoreRecords by table so we can classify W/D/L, VP diff, and pairwise matches.
    const recordsByTable = new Map<string, StandingsScoreRecord[]>();
    const recordsByPlayer = new Map<string, StandingsScoreRecord[]>();
    for (const rec of input.scoreRecords) {
      const tKey = tableGroupKey(rec);
      let tableList = recordsByTable.get(tKey);
      if (!tableList) {
        tableList = [];
        recordsByTable.set(tKey, tableList);
      }
      tableList.push(rec);

      let playerList = recordsByPlayer.get(rec.player_id);
      if (!playerList) {
        playerList = [];
        recordsByPlayer.set(rec.player_id, playerList);
      }
      playerList.push(rec);
    }

    const outcomeByTablePlayer = new Map<string, MatchOutcome>();
    const matchesByPlayer = new Map<string, PlayerMatchRecord[]>();
    const playedPairs = new Set<string>();
    const vpDiffByPlayer = new Map<string, number>();

    const recordPlayerMatch = (playerId: string, entry: PlayerMatchRecord): void => {
      let list = matchesByPlayer.get(playerId);
      if (!list) {
        list = [];
        matchesByPlayer.set(playerId, list);
      }
      list.push(entry);
    };

    for (const [tKey, recs] of recordsByTable.entries()) {
      if (recs.length === 0) continue;
      const isWinLossType =
        recs[0].scoring_type === 'single_winner' || recs[0].scoring_type === 'team_win_loss';

      let minRank = Infinity;
      let maxRank = -Infinity;
      for (const r of recs) {
        if (r.table_rank < minRank) minRank = r.table_rank;
        if (r.table_rank > maxRank) maxRank = r.table_rank;
      }
      let minRankCount = 0;
      for (const r of recs) {
        if (Math.abs(r.table_rank - minRank) <= RANK_EQ_EPS) minRankCount++;
      }
      const allEqualRank = Math.abs(maxRank - minRank) <= RANK_EQ_EPS;

      // Classify table-level W/D/L per player.
      for (const rec of recs) {
        let outcome: MatchOutcome;
        if (isWinLossType) {
          outcome = rec.is_winner === true ? 'win' : 'loss';
        } else if (allEqualRank) {
          outcome = 'draw';
        } else if (Math.abs(rec.table_rank - minRank) <= RANK_EQ_EPS) {
          outcome = minRankCount === 1 ? 'win' : 'draw';
        } else {
          outcome = 'loss';
        }
        outcomeByTablePlayer.set(`${tKey}::${rec.player_id}`, outcome);
      }

      // Pairwise match tracking for Head-to-Head, Sonneborn–Berger, and VP differential.
      for (let i = 0; i < recs.length; i++) {
        const me = recs[i];
        for (let j = 0; j < recs.length; j++) {
          if (i === j) continue;
          const opp = recs[j];

          let pairOutcome: MatchOutcome;
          if (isWinLossType) {
            if (me.is_winner === true && opp.is_winner !== true) pairOutcome = 'win';
            else if (me.is_winner !== true && opp.is_winner === true) pairOutcome = 'loss';
            else pairOutcome = 'draw';
          } else {
            if (me.table_rank < opp.table_rank - RANK_EQ_EPS) pairOutcome = 'win';
            else if (me.table_rank > opp.table_rank + RANK_EQ_EPS) pairOutcome = 'loss';
            else pairOutcome = 'draw';
          }

          recordPlayerMatch(me.player_id, {
            opponentId: opp.player_id,
            outcome: pairOutcome,
            points: me.round_score,
          });

          const pairKey =
            me.player_id < opp.player_id
              ? `${me.player_id}|${opp.player_id}`
              : `${opp.player_id}|${me.player_id}`;
          playedPairs.add(pairKey);

          if (
            (me.scoring_type === 'individual_vp' || me.scoring_type === 'team_vp') &&
            typeof me.raw_vp === 'number' &&
            Number.isFinite(me.raw_vp) &&
            typeof opp.raw_vp === 'number' &&
            Number.isFinite(opp.raw_vp)
          ) {
            vpDiffByPlayer.set(
              me.player_id,
              (vpDiffByPlayer.get(me.player_id) ?? 0) + (me.raw_vp - opp.raw_vp),
            );
          }
        }
      }
    }

    // 3. Compute base totals for all players (and any extra player_ids in scoreRecords).
    const totalScoreByPlayer = new Map<string, number>();
    for (const [playerId, recs] of recordsByPlayer.entries()) {
      let sum = byePointsByPlayer.get(playerId) ?? 0;
      for (const r of recs) sum += r.round_score;
      totalScoreByPlayer.set(playerId, roundScoreValue(sum));
    }
    for (const player of input.players) {
      if (!totalScoreByPlayer.has(player.id)) {
        totalScoreByPlayer.set(player.id, roundScoreValue(byePointsByPlayer.get(player.id) ?? 0));
      }
    }

    // 4. Build per-player standings rows + Sonneborn–Berger scores.
    const internalRows: InternalStandingRow[] = input.players.map((player) => {
      const recs = recordsByPlayer.get(player.id) ?? [];
      const sortedRecs = [...recs].sort((a, b) => {
        if (a.round_number !== b.round_number) return a.round_number - b.round_number;
        return (a.table_number ?? 0) - (b.table_number ?? 0);
      });

      let wins = 0;
      let ties = 0;
      let losses = 0;
      let bonusCount = 0;
      let highestRoundScore = 0;

      const roundScores: RoundScoreSummary[] = sortedRecs.map((rec, idx) => {
        const outcome = outcomeByTablePlayer.get(`${tableGroupKey(rec)}::${player.id}`) ?? 'loss';
        const isTableWin = outcome === 'win';
        if (outcome === 'win') wins++;
        else if (outcome === 'draw') ties++;
        else losses++;

        if (rec.bonus_awarded) bonusCount++;
        if (idx === 0 || rec.round_score > highestRoundScore) {
          highestRoundScore = rec.round_score;
        }

        const summary: RoundScoreSummary = {
          round_number: rec.round_number,
          table_rank: rec.table_rank,
          round_score: roundScoreValue(rec.round_score),
          bonus_awarded: rec.bonus_awarded,
          is_table_win: isTableWin,
        };
        if (rec.round_label !== undefined) summary.round_label = rec.round_label;
        if (rec.table_id !== undefined) summary.table_id = rec.table_id;
        if (rec.table_number !== undefined) summary.table_number = rec.table_number;
        if (rec.tournament_game_id !== undefined) {
          summary.tournament_game_id = rec.tournament_game_id;
        }
        if (rec.game_title !== undefined) summary.game_title = rec.game_title;
        if (rec.scoring_type !== undefined) summary.scoring_type = rec.scoring_type;
        if (rec.raw_vp !== undefined) summary.raw_vp = rec.raw_vp;
        if (rec.manual_rank !== undefined) summary.manual_rank = rec.manual_rank;
        if (rec.is_winner !== undefined) summary.is_winner = rec.is_winner;
        if (rec.team_label !== undefined) summary.team_label = rec.team_label;
        return summary;
      });

      let sb = 0;
      const matches = matchesByPlayer.get(player.id) ?? [];
      for (const m of matches) {
        const oppTotal = totalScoreByPlayer.get(m.opponentId) ?? 0;
        if (m.outcome === 'win') sb += oppTotal;
        else if (m.outcome === 'draw') sb += 0.5 * oppTotal;
      }
      const roundedSb = roundScoreValue(sb);
      const totalScore = totalScoreByPlayer.get(player.id) ?? 0;

      const row: StandingRow = {
        rank: 1,
        player_id: player.id,
        user_id: player.user_id ?? null,
        display_name: player.display_name,
        is_active: player.is_active,
        total_score: totalScore,
        rounds_played: roundScores.length,
        table_wins: wins,
        highest_round_score: roundScores.length > 0 ? roundScoreValue(highestRoundScore) : 0,
        bonus_count: bonusCount,
        round_scores: roundScores,
        ties,
        losses,
        tiebreaker_value: roundedSb,
        tiebreaker_label: `${wins}W-${ties}D-${losses}L · SB ${formatShort(roundedSb)}`,
      };

      return {
        row,
        ties,
        losses,
        vpDiff: roundScoreValue(vpDiffByPlayer.get(player.id) ?? 0),
        sb: roundedSb,
        h2h: 0,
        scoreGroupId: 0,
      };
    });

    // 5. Group by total_score DESC so Head-to-Head mini-table points are computed
    //    exclusively within each tied-score group when every pair in that group has met.
    internalRows.sort((a, b) => {
      const scoreCmp = compareDescWithTieEps(a.row.total_score, b.row.total_score);
      if (scoreCmp !== 0) return scoreCmp;
      return a.row.player_id.localeCompare(b.row.player_id);
    });

    const ordered: InternalStandingRow[] = [];
    let groupStart = 0;
    let nextGroupId = 1;
    while (groupStart < internalRows.length) {
      let groupEnd = groupStart + 1;
      while (
        groupEnd < internalRows.length &&
        withinTieEpsilon(
          internalRows[groupEnd].row.total_score,
          internalRows[groupStart].row.total_score,
        )
      ) {
        groupEnd++;
      }

      const groupId = nextGroupId++;
      const group = internalRows.slice(groupStart, groupEnd);
      for (const item of group) {
        item.scoreGroupId = groupId;
      }

      if (group.length >= 2) {
        let allPairsPlayed = true;
        for (let i = 0; i < group.length && allPairsPlayed; i++) {
          for (let j = i + 1; j < group.length; j++) {
            const idA = group[i].row.player_id;
            const idB = group[j].row.player_id;
            const key = idA < idB ? `${idA}|${idB}` : `${idB}|${idA}`;
            if (!playedPairs.has(key)) {
              allPairsPlayed = false;
              break;
            }
          }
        }

        if (allPairsPlayed) {
          const groupIds = new Set(group.map((g) => g.row.player_id));
          for (const item of group) {
            let h2hSum = 0;
            for (const m of matchesByPlayer.get(item.row.player_id) ?? []) {
              if (groupIds.has(m.opponentId)) {
                h2hSum += m.points;
              }
            }
            item.h2h = roundScoreValue(h2hSum);
          }
        }
      }

      group.sort((a, b) => {
        const h2hCmp = compareDescWithTieEps(a.h2h, b.h2h);
        if (h2hCmp !== 0) return h2hCmp;

        const sbCmp = compareDescWithTieEps(a.sb, b.sb);
        if (sbCmp !== 0) return sbCmp;

        if (a.row.table_wins !== b.row.table_wins) {
          return b.row.table_wins - a.row.table_wins;
        }

        const vpDiffCmp = compareDescWithTieEps(a.vpDiff, b.vpDiff);
        if (vpDiffCmp !== 0) return vpDiffCmp;

        const highCmp = compareDescWithTieEps(
          a.row.highest_round_score,
          b.row.highest_round_score,
        );
        if (highCmp !== 0) return highCmp;

        const nameCmp = a.row.display_name.localeCompare(b.row.display_name, undefined, {
          sensitivity: 'base',
        });
        if (nameCmp !== 0) return nameCmp;
        const exactNameCmp = a.row.display_name.localeCompare(b.row.display_name);
        if (exactNameCmp !== 0) return exactNameCmp;
        return a.row.player_id.localeCompare(b.row.player_id);
      });

      ordered.push(...group);
      groupStart = groupEnd;
    }

    // 6. Assign standard competition ranks (1, 1, 3) when all tiebreakers agree.
    for (let i = 0; i < ordered.length; i++) {
      if (i === 0) {
        ordered[i].row.rank = 1;
        continue;
      }
      const prev = ordered[i - 1];
      const cur = ordered[i];
      const tied =
        cur.scoreGroupId === prev.scoreGroupId &&
        withinTieEpsilon(cur.row.total_score, prev.row.total_score) &&
        withinTieEpsilon(cur.h2h, prev.h2h) &&
        withinTieEpsilon(cur.sb, prev.sb) &&
        cur.row.table_wins === prev.row.table_wins &&
        withinTieEpsilon(cur.vpDiff, prev.vpDiff) &&
        withinTieEpsilon(cur.row.highest_round_score, prev.row.highest_round_score);
      cur.row.rank = tied ? prev.row.rank : i + 1;
    }

    return ordered.map((item) => item.row);
  },
};
