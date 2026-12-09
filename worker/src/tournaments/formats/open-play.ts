import {
  DEFAULT_TABLETOP_TOUR_CONFIG,
  roundScoreValue,
  scoreTable as scoreTableNormalized,
  type StandingsScoreRecord,
} from '../scoring';
import type {
  FeasibilityIssue,
  FeasibilityResult,
  OpenPlayConfig,
  RoundScoreSummary,
  ScoredEntry,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';
import {
  extractNormalizedScoring,
  isPlainObject,
  sortActivePlayers,
  sortGames,
  validateNormalizedScoring,
} from './shared';
import type {
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
} from './types';

export const DEFAULT_OPEN_PLAY_CONFIG: Readonly<OpenPlayConfig> = {
  scoring_mode: 'normalized',
  win_points: 3,
  participation_points: 1,
  best_k_games: null,
  min_games_to_qualify: 0,
  allow_repeat_games: true,
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

const MIN_BEST_K = 1;
const MAX_BEST_K = 50;
const MIN_QUALIFY_GAMES = 0;
const MAX_QUALIFY_GAMES = 50;
const RANK_WIN_EPS = 1e-6;
const SCORE_SELECT_EPS = 1e-9;
const STANDINGS_TIE_EPS = 1e-4;
const STANDINGS_TIE_FLOAT_TOL = 1e-12;

export function normalizeOpenPlayConfig(raw: unknown): OpenPlayConfig {
  const scoring = extractNormalizedScoring(raw);
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_OPEN_PLAY_CONFIG, ...scoring };
  }

  const scoring_mode =
    raw.scoring_mode === 'normalized' || raw.scoring_mode === 'win_points'
      ? raw.scoring_mode
      : DEFAULT_OPEN_PLAY_CONFIG.scoring_mode;

  let win_points =
    typeof raw.win_points === 'number' && Number.isFinite(raw.win_points)
      ? raw.win_points
      : DEFAULT_OPEN_PLAY_CONFIG.win_points;

  let participation_points =
    typeof raw.participation_points === 'number' &&
    Number.isFinite(raw.participation_points) &&
    raw.participation_points >= 0
      ? raw.participation_points
      : DEFAULT_OPEN_PLAY_CONFIG.participation_points;

  if (!(win_points > participation_points)) {
    win_points = DEFAULT_OPEN_PLAY_CONFIG.win_points;
    participation_points = DEFAULT_OPEN_PLAY_CONFIG.participation_points;
  }

  const best_k_games =
    raw.best_k_games === null
      ? null
      : typeof raw.best_k_games === 'number' &&
          Number.isInteger(raw.best_k_games) &&
          raw.best_k_games >= MIN_BEST_K &&
          raw.best_k_games <= MAX_BEST_K
        ? raw.best_k_games
        : DEFAULT_OPEN_PLAY_CONFIG.best_k_games;

  const min_games_to_qualify =
    typeof raw.min_games_to_qualify === 'number' &&
    Number.isInteger(raw.min_games_to_qualify) &&
    raw.min_games_to_qualify >= MIN_QUALIFY_GAMES &&
    raw.min_games_to_qualify <= MAX_QUALIFY_GAMES
      ? raw.min_games_to_qualify
      : DEFAULT_OPEN_PLAY_CONFIG.min_games_to_qualify;

  const allow_repeat_games =
    typeof raw.allow_repeat_games === 'boolean'
      ? raw.allow_repeat_games
      : DEFAULT_OPEN_PLAY_CONFIG.allow_repeat_games;

  return {
    scoring_mode,
    win_points,
    participation_points,
    best_k_games,
    min_games_to_qualify,
    allow_repeat_games,
    ...scoring,
  };
}

export function validateOpenPlayConfig(
  raw: unknown,
): { ok: true; config: OpenPlayConfig } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, config: { ...DEFAULT_OPEN_PLAY_CONFIG } };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Open Play configuration must be an object' };
  }

  const scoringCheck = validateNormalizedScoring(raw);
  if (!scoringCheck.ok) {
    return scoringCheck;
  }

  let scoring_mode = DEFAULT_OPEN_PLAY_CONFIG.scoring_mode;
  if (raw.scoring_mode !== undefined) {
    if (raw.scoring_mode !== 'normalized' && raw.scoring_mode !== 'win_points') {
      return {
        ok: false,
        error: 'scoring_mode must be either "normalized" or "win_points"',
      };
    }
    scoring_mode = raw.scoring_mode;
  }

  let win_points = DEFAULT_OPEN_PLAY_CONFIG.win_points;
  if (raw.win_points !== undefined) {
    if (typeof raw.win_points !== 'number' || !Number.isFinite(raw.win_points)) {
      return { ok: false, error: 'win_points must be a finite number' };
    }
    win_points = raw.win_points;
  }

  let participation_points = DEFAULT_OPEN_PLAY_CONFIG.participation_points;
  if (raw.participation_points !== undefined) {
    if (
      typeof raw.participation_points !== 'number' ||
      !Number.isFinite(raw.participation_points)
    ) {
      return { ok: false, error: 'participation_points must be a finite number' };
    }
    participation_points = raw.participation_points;
  }

  if (!(participation_points >= 0)) {
    return { ok: false, error: 'participation_points must be 0 or greater' };
  }
  if (!(win_points > participation_points)) {
    return { ok: false, error: 'win_points must be greater than participation_points' };
  }

  let best_k_games: number | null = DEFAULT_OPEN_PLAY_CONFIG.best_k_games;
  if (raw.best_k_games !== undefined) {
    if (raw.best_k_games === null) {
      best_k_games = null;
    } else if (
      typeof raw.best_k_games !== 'number' ||
      !Number.isInteger(raw.best_k_games) ||
      raw.best_k_games < MIN_BEST_K ||
      raw.best_k_games > MAX_BEST_K
    ) {
      return {
        ok: false,
        error: `best_k_games must be null or a whole number between ${MIN_BEST_K} and ${MAX_BEST_K}`,
      };
    } else {
      best_k_games = raw.best_k_games;
    }
  }

  let min_games_to_qualify = DEFAULT_OPEN_PLAY_CONFIG.min_games_to_qualify;
  if (raw.min_games_to_qualify !== undefined) {
    if (
      typeof raw.min_games_to_qualify !== 'number' ||
      !Number.isInteger(raw.min_games_to_qualify) ||
      raw.min_games_to_qualify < MIN_QUALIFY_GAMES ||
      raw.min_games_to_qualify > MAX_QUALIFY_GAMES
    ) {
      return {
        ok: false,
        error: `min_games_to_qualify must be a whole number between ${MIN_QUALIFY_GAMES} and ${MAX_QUALIFY_GAMES}`,
      };
    }
    min_games_to_qualify = raw.min_games_to_qualify;
  }

  let allow_repeat_games = DEFAULT_OPEN_PLAY_CONFIG.allow_repeat_games;
  if (raw.allow_repeat_games !== undefined) {
    if (typeof raw.allow_repeat_games !== 'boolean') {
      return { ok: false, error: 'allow_repeat_games must be a boolean' };
    }
    allow_repeat_games = raw.allow_repeat_games;
  }

  return {
    ok: true,
    config: {
      scoring_mode,
      win_points,
      participation_points,
      best_k_games,
      min_games_to_qualify,
      allow_repeat_games,
      ...scoringCheck.scoring,
    },
  };
}

function tableGroupKey(record: StandingsScoreRecord): string {
  if (record.table_id !== undefined && record.table_id !== '') {
    return record.table_id;
  }
  return `r:${record.round_number}:t:${record.table_number ?? 0}`;
}

function repeatGameGroupKey(record: StandingsScoreRecord): string {
  if (record.tournament_game_id !== undefined && record.tournament_game_id !== '') {
    return `game:${record.tournament_game_id}`;
  }
  if (record.table_id !== undefined && record.table_id !== '') {
    return `table:${record.table_id}`;
  }
  return `slot:${tableGroupKey(record)}`;
}

function withinTieEpsilon(a: number, b: number): boolean {
  return Math.abs(a - b) <= STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL;
}

function compareDescWithTieEps(a: number, b: number): number {
  if (withinTieEpsilon(a, b)) return 0;
  return b - a;
}

export const openPlayPlugin: TournamentFormatPlugin<OpenPlayConfig> = {
  format: 'open_play',
  label: 'Open Play',
  description:
    'Drop-in convention ladder — log finished games on the fly with optional Best-K scoring and minimum games to qualify.',
  schedulingMode: 'ad_hoc',
  allowsScheduleGeneration: false,
  allowsNextRound: false,
  allowsPlayerSwap: false,
  supportsSeeding: false,

  defaultConfig(): OpenPlayConfig {
    return { ...DEFAULT_OPEN_PLAY_CONFIG };
  },

  normalizeConfig(raw: unknown): OpenPlayConfig {
    return normalizeOpenPlayConfig(raw);
  },

  validateConfig(raw: unknown) {
    return validateOpenPlayConfig(raw);
  },

  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config?: OpenPlayConfig,
  ): FeasibilityResult {
    if (config !== undefined) {
      const cfgCheck = validateOpenPlayConfig(config);
      if (!cfgCheck.ok) {
        return {
          ok: false,
          issues: [
            {
              code: 'INVALID_CONFIG',
              message: cfgCheck.error,
              suggestion:
                'Provide valid scoring mode, point values, Best-K cap, minimum games to qualify, and normalized scoring settings.',
            },
          ],
        };
      }
    }

    const sortedGames = sortGames(games);
    const activePlayers = sortActivePlayers(players);
    const x = activePlayers.length;
    const totalCopiesAvailable = sortedGames.reduce(
      (sum, g) => sum + Math.max(0, Math.trunc(g.copies)),
      0,
    );

    const summary = {
      rounds: 0,
      active_players: x,
      total_copies_available: totalCopiesAvailable,
      note: 'Ad-hoc format — log games anytime from Games Log',
    };

    const issues: FeasibilityIssue[] = [];

    if (sortedGames.length === 0) {
      issues.push({
        code: 'NO_GAMES',
        message: 'Add at least 1 game to run an Open Play tournament.',
        suggestion: 'Add one or more games that players can play and log.',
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
        message: `At least 2 active players are required (currently ${x}).`,
        suggestion: 'Add or activate at least 2 players.',
      });
    }

    if (issues.length > 0 || hasInvalidGameSpec) {
      return { ok: false, issues, summary };
    }

    const hasPlayableGame = sortedGames.some((g) => g.min_players <= x);
    if (!hasPlayableGame) {
      const lowestMin = Math.min(...sortedGames.map((g) => g.min_players));
      const needed = lowestMin - x;
      issues.push({
        code: 'NO_PLAYABLE_GAME',
        message: `None of the selected games can start with ${x} active players (lowest minimum is ${lowestMin} players).`,
        suggestion: `Add ${needed} more active player${needed === 1 ? '' : 's'} or add a game whose minimum player count is at most ${x}.`,
      });
      return { ok: false, issues, summary };
    }

    return { ok: true, issues: [], summary };
  },

  scoreTable(
    scoringType: ScoringType,
    entries: readonly ScoreInputEntry[],
    config: OpenPlayConfig,
  ) {
    const cfgCheck = validateOpenPlayConfig(config);
    if (!cfgCheck.ok) {
      return { ok: false, error: cfgCheck.error };
    }
    const cfg = cfgCheck.config;

    const base = scoreTableNormalized(scoringType, entries, cfg);
    if (!base.ok) return base;

    if (cfg.scoring_mode === 'normalized') {
      return base;
    }

    let minRank = Number.POSITIVE_INFINITY;
    for (const r of base.results) {
      if (r.table_rank < minRank) minRank = r.table_rank;
    }

    const winScore = roundScoreValue(cfg.win_points);
    const partScore = roundScoreValue(cfg.participation_points);

    const results: ScoredEntry[] = base.results.map((r) => {
      const isWinner =
        scoringType === 'single_winner' || scoringType === 'team_win_loss'
          ? r.is_winner === true
          : Math.abs(r.table_rank - minRank) <= RANK_WIN_EPS;

      return {
        ...r,
        bonus_awarded: false,
        round_score: isWinner ? winScore : partScore,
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
    config: OpenPlayConfig,
  ): ScheduleGenerationResult {
    const feasibility = openPlayPlugin.checkFeasibility(games, players, config);
    return {
      ok: false,
      error:
        'Open Play tournaments do not use a preset schedule — log finished games from the Games Log tab instead.',
      feasibility,
    };
  },

  computeStandings(input: StandingsComputationInput<OpenPlayConfig>): StandingRow[] {
    const cfg = normalizeOpenPlayConfig(input.config);
    const records = input.scoreRecords;

    // Determine minimum table_rank per table for VP / rank scoring types (identical to scoring.ts).
    const tableMinRank = new Map<string, number>();
    for (const rec of records) {
      if (rec.scoring_type === 'single_winner' || rec.scoring_type === 'team_win_loss') {
        continue;
      }
      const key = tableGroupKey(rec);
      const cur = tableMinRank.get(key);
      if (cur === undefined || rec.table_rank < cur) {
        tableMinRank.set(key, rec.table_rank);
      }
    }

    // Group records by player_id.
    const playerRecords = new Map<string, StandingsScoreRecord[]>();
    for (const rec of records) {
      let list = playerRecords.get(rec.player_id);
      if (!list) {
        list = [];
        playerRecords.set(rec.player_id, list);
      }
      list.push(rec);
    }

    const rows: StandingRow[] = input.players.map((player) => {
      const recs = playerRecords.get(player.id) ?? [];
      const sortedRecs = [...recs].sort((a, b) => {
        if (a.round_number !== b.round_number) return a.round_number - b.round_number;
        return (a.table_number ?? 0) - (b.table_number ?? 0);
      });

      const summaries: RoundScoreSummary[] = sortedRecs.map((rec) => {
        const isTableWin =
          rec.scoring_type === 'single_winner' || rec.scoring_type === 'team_win_loss'
            ? rec.is_winner === true
            : Math.abs(rec.table_rank - (tableMinRank.get(tableGroupKey(rec)) ?? Infinity)) <=
              RANK_WIN_EPS;

        const summary: RoundScoreSummary = {
          round_number: rec.round_number,
          table_rank: rec.table_rank,
          round_score: roundScoreValue(rec.round_score),
          bonus_awarded: rec.bonus_awarded,
          is_table_win: isTableWin,
          counted: false,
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

      // Step 1: Apply allow_repeat_games filter.
      let eligibleIndices: number[];
      if (cfg.allow_repeat_games) {
        eligibleIndices = summaries.map((_, idx) => idx);
      } else {
        const byGame = new Map<string, number[]>();
        for (let i = 0; i < sortedRecs.length; i++) {
          const key = repeatGameGroupKey(sortedRecs[i]);
          let group = byGame.get(key);
          if (!group) {
            group = [];
            byGame.set(key, group);
          }
          group.push(i);
        }

        eligibleIndices = [];
        for (const group of byGame.values()) {
          group.sort((ia, ib) => {
            const a = summaries[ia];
            const b = summaries[ib];
            if (Math.abs(a.round_score - b.round_score) > SCORE_SELECT_EPS) {
              return b.round_score - a.round_score;
            }
            if (a.is_table_win !== b.is_table_win) {
              return a.is_table_win ? -1 : 1;
            }
            if (a.round_number !== b.round_number) {
              return a.round_number - b.round_number;
            }
            return ia - ib;
          });
          eligibleIndices.push(group[0]);
        }
      }

      const eligibleCount = eligibleIndices.length;

      // Step 2: Apply best_k_games selection.
      const rankedEligible = [...eligibleIndices].sort((ia, ib) => {
        const a = summaries[ia];
        const b = summaries[ib];
        if (Math.abs(a.round_score - b.round_score) > SCORE_SELECT_EPS) {
          return b.round_score - a.round_score;
        }
        if (a.is_table_win !== b.is_table_win) {
          return a.is_table_win ? -1 : 1;
        }
        if (a.bonus_awarded !== b.bonus_awarded) {
          return a.bonus_awarded ? -1 : 1;
        }
        if (a.round_number !== b.round_number) {
          return a.round_number - b.round_number;
        }
        return ia - ib;
      });

      const countedIndices =
        cfg.best_k_games !== null
          ? rankedEligible.slice(0, cfg.best_k_games)
          : rankedEligible;
      const countedSet = new Set<number>(countedIndices);

      let totalScore = 0;
      let tableWins = 0;
      let bonusCount = 0;
      let highestRoundScore = 0;
      let hasCounted = false;
      const countedRoundNumbers: number[] = [];

      for (let i = 0; i < summaries.length; i++) {
        const s = summaries[i];
        const isCounted = countedSet.has(i);
        s.counted = isCounted;
        if (isCounted) {
          totalScore += s.round_score;
          if (s.is_table_win) tableWins++;
          if (s.bonus_awarded) bonusCount++;
          if (!hasCounted || s.round_score > highestRoundScore) {
            highestRoundScore = s.round_score;
            hasCounted = true;
          }
          countedRoundNumbers.push(s.round_number);
        }
      }

      const qualified =
        cfg.min_games_to_qualify <= 0 ? true : eligibleCount >= cfg.min_games_to_qualify;

      let tiebreakerLabel: string | null;
      if (!qualified) {
        tiebreakerLabel = `Needs ${cfg.min_games_to_qualify - eligibleCount} more`;
      } else if (cfg.best_k_games !== null) {
        tiebreakerLabel = `Best ${Math.min(eligibleCount, cfg.best_k_games)} of ${eligibleCount}`;
      } else {
        tiebreakerLabel = null;
      }

      return {
        rank: 1,
        player_id: player.id,
        user_id: player.user_id ?? null,
        display_name: player.display_name,
        is_active: player.is_active,
        total_score: roundScoreValue(totalScore),
        rounds_played: summaries.length,
        table_wins: tableWins,
        highest_round_score: hasCounted ? roundScoreValue(highestRoundScore) : 0,
        bonus_count: bonusCount,
        round_scores: summaries,
        qualified,
        counted_round_numbers: countedRoundNumbers,
        tiebreaker_label: tiebreakerLabel,
      };
    });

    rows.sort((a, b) => {
      if (cfg.min_games_to_qualify > 0 && a.qualified !== b.qualified) {
        return a.qualified ? -1 : 1;
      }
      const scoreCmp = compareDescWithTieEps(a.total_score, b.total_score);
      if (scoreCmp !== 0) return scoreCmp;
      if (a.table_wins !== b.table_wins) return b.table_wins - a.table_wins;
      const highCmp = compareDescWithTieEps(a.highest_round_score, b.highest_round_score);
      if (highCmp !== 0) return highCmp;
      if (a.bonus_count !== b.bonus_count) return b.bonus_count - a.bonus_count;
      const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
        sensitivity: 'base',
      });
      if (nameCmp !== 0) return nameCmp;
      const exactNameCmp = a.display_name.localeCompare(b.display_name);
      if (exactNameCmp !== 0) return exactNameCmp;
      return a.player_id.localeCompare(b.player_id);
    });

    for (let i = 0; i < rows.length; i++) {
      if (i === 0) {
        rows[i].rank = 1;
        continue;
      }
      const prev = rows[i - 1];
      const cur = rows[i];
      const sameQualification =
        cfg.min_games_to_qualify <= 0 || cur.qualified === prev.qualified;
      const tied =
        sameQualification &&
        withinTieEpsilon(cur.total_score, prev.total_score) &&
        cur.table_wins === prev.table_wins &&
        withinTieEpsilon(cur.highest_round_score, prev.highest_round_score) &&
        cur.bonus_count === prev.bonus_count;
      cur.rank = tied ? prev.rank : i + 1;
    }

    return rows;
  },
};
