import type {
  KingOfTheHillConfig,
  KnockoutConfig,
  LateSeatingSummary,
  NormalizedScoringConfig,
  OpenPlayConfig,
  RoundRobinConfig,
  SchedulingMode,
  ScoredEntry,
  ScoreInputEntry,
  ScoringType,
  SingleGameOpenConfig,
  StandingRow,
  TableMeta,
  TabletopTourConfig,
  TournamentConfig,
  TournamentDetailPayload,
  TournamentFormat,
  TournamentFormatConfigMap,
  TournamentRoundRecord,
  TournamentStatus,
} from './types';

export const DEFAULT_TABLETOP_TOUR_CONFIG: Readonly<TabletopTourConfig> = {
  min_score: 20,
  max_score: 80,
  bonus_multiplier: 1.5,
  bonus_points: 10,
};

export const DEFAULT_SINGLE_GAME_OPEN_CONFIG: Readonly<SingleGameOpenConfig> = {
  rounds: 3,
  include_final_table: false,
  final_table_size: null,
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

export const DEFAULT_ROUND_ROBIN_CONFIG: Readonly<RoundRobinConfig> = {
  double_round_robin: false,
  scoring_mode: 'match_points',
  win_points: 3,
  draw_points: 1,
  loss_points: 0,
  bye_points: 0,
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

export const DEFAULT_KING_OF_THE_HILL_CONFIG: Readonly<KingOfTheHillConfig> = {
  rounds: 4,
  promote_count: 1,
  relegate_count: 1,
  ranking_mode: 'final_table_position',
  seeding: 'random',
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

export const DEFAULT_OPEN_PLAY_CONFIG: Readonly<OpenPlayConfig> = {
  scoring_mode: 'normalized',
  win_points: 3,
  participation_points: 1,
  best_k_games: null,
  min_games_to_qualify: 0,
  allow_repeat_games: true,
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

export const DEFAULT_KNOCKOUT_CONFIG: Readonly<KnockoutConfig> = {
  bracket_type: 'single_elimination',
  pod_size: 2,
  advance_per_table: 1,
  third_place_match: false,
  bracket_reset: true,
  seeding: 'random',
  ...DEFAULT_TABLETOP_TOUR_CONFIG,
};

export const SCORING_TYPE_ORDER: readonly ScoringType[] = [
  'individual_vp',
  'individual_rank',
  'single_winner',
  'team_vp',
  'team_win_loss',
];

export const SCORING_TYPE_META: Record<
  ScoringType,
  { label: string; shortLabel: string; description: string }
> = {
  individual_vp: {
    label: 'Individual VP',
    shortLabel: 'VP',
    description:
      'Enter each player’s victory points. Higher VP places higher; scoring ≥ threshold earns the bonus.',
  },
  individual_rank: {
    label: 'Player Ranking',
    shortLabel: 'Rank',
    description:
      'Tap each player’s finishing place (1st, 2nd, …). Ties automatically split points.',
  },
  single_winner: {
    label: 'Single Winner',
    shortLabel: '1 Winner',
    description:
      'Tap the one winner at the table. Winner gets max points; everyone else shares the remaining pool.',
  },
  team_vp: {
    label: 'Team VP',
    shortLabel: 'Team VP',
    description:
      'Group players into teams and enter each team’s VP once, or enter per-player VP directly.',
  },
  team_win_loss: {
    label: 'Team Win / Loss',
    shortLabel: 'Team W/L',
    description:
      'Tap everyone on the winning team. Winners get max points; the losing side shares the rest.',
  },
};

export const TOURNAMENT_FORMAT_ORDER: readonly TournamentFormat[] = [
  'tabletop_tour',
  'single_game_open',
  'round_robin',
  'king_of_the_hill',
  'open_play',
  'knockout',
];

export interface TournamentFormatMeta {
  label: string;
  shortLabel: string;
  description: string;
  schedulingMode: SchedulingMode;
  singleGameOnly: boolean;
  supportsSeeding: boolean;
  allowsScheduleGeneration: boolean;
  allowsNextRound: boolean;
}

export const TOURNAMENT_FORMAT_META: Record<TournamentFormat, TournamentFormatMeta> = {
  tabletop_tour: {
    label: 'Tabletop Tour',
    shortLabel: 'Tour',
    description:
      'Every player plays every selected game once across balanced tables, earning linear rank points plus a high-score bonus.',
    schedulingMode: 'upfront',
    singleGameOnly: false,
    supportsSeeding: false,
    allowsScheduleGeneration: true,
    allowsNextRound: false,
  },
  single_game_open: {
    label: 'Single-Game Open',
    shortLabel: 'Single Game',
    description:
      'Everyone plays the same game across multiple heats with balanced tables and minimal repeat opponents, plus an optional Final Table.',
    schedulingMode: 'upfront',
    singleGameOnly: true,
    supportsSeeding: false,
    allowsScheduleGeneration: true,
    allowsNextRound: true,
  },
  round_robin: {
    label: 'Round Robin',
    shortLabel: 'Round Robin',
    description:
      'Every player faces every other player 1v1 once (or twice), with automatic byes, wave splitting for limited copies, and Sonneborn–Berger tiebreakers.',
    schedulingMode: 'upfront',
    singleGameOnly: false,
    supportsSeeding: false,
    allowsScheduleGeneration: true,
    allowsNextRound: false,
  },
  king_of_the_hill: {
    label: 'King of the Hill',
    shortLabel: 'King of Hill',
    description:
      'Ordered tables with Table 1 as The Hill — winners climb up a table each round while last place drops down.',
    schedulingMode: 'round_by_round',
    singleGameOnly: false,
    supportsSeeding: true,
    allowsScheduleGeneration: true,
    allowsNextRound: true,
  },
  open_play: {
    label: 'Open Play',
    shortLabel: 'Open Play',
    description:
      'Drop-in convention ladder — log finished games on the fly with optional Best-K scoring and minimum games to qualify.',
    schedulingMode: 'ad_hoc',
    singleGameOnly: false,
    supportsSeeding: false,
    allowsScheduleGeneration: false,
    allowsNextRound: false,
  },
  knockout: {
    label: 'Knockout Brackets',
    shortLabel: 'Knockout',
    description:
      'Single or Double Elimination brackets for 1v1 duels, plus Multiplayer Pod elimination with automatic byes and bracket tracking.',
    schedulingMode: 'round_by_round',
    singleGameOnly: true,
    supportsSeeding: true,
    allowsScheduleGeneration: true,
    allowsNextRound: true,
  },
};

export const TOURNAMENT_STATUS_META: Record<
  TournamentStatus,
  { label: string; className: string }
> = {
  draft: {
    label: 'Draft',
    className: 'bg-status-draft text-status-draft-foreground',
  },
  scheduled: {
    label: 'Scheduled',
    className: 'bg-status-paid text-status-paid-foreground',
  },
  in_progress: {
    label: 'In Progress',
    className: 'bg-status-pending text-status-pending-foreground',
  },
  completed: {
    label: 'Completed',
    className: 'bg-status-confirmed text-status-confirmed-foreground',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-status-cancelled text-status-cancelled-foreground',
  },
};

const BONUS_EPS = 1e-9;
const RANK_EQ_EPS = 1e-6;

function roundScoreValue(x: number): number {
  const rounded = Math.round(x * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Formats numeric tournament scores up to 2 decimal places, trimming trailing zeroes.
 * Examples: 80 -> "80", 42.5 -> "42.5", 33.3333 -> "33.33", null -> "—".
 */
export function formatScore(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 100) / 100;
  const normalized = rounded === 0 ? 0 : rounded;
  return Number(normalized.toFixed(2)).toString();
}

export function formatOrdinal(n: number): string {
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return formatScore(n);
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (abs % 10) {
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

export function formatTableRank(rank: number | null | undefined): string {
  if (rank === null || rank === undefined || !Number.isFinite(rank)) return '—';
  return Number.isInteger(rank) ? formatOrdinal(rank) : `${formatScore(rank)} (tie)`;
}

export function formatKnockoutPlacement(row: StandingRow): string {
  if (row.eliminated_round_label) return row.eliminated_round_label;
  switch (row.elimination_status) {
    case 'champion':
      return 'Champion';
    case 'runner_up':
      return 'Runner-Up';
    case 'losers_bracket':
      return 'Losers Bracket';
    case 'active':
      return 'Winners Bracket';
    case 'eliminated':
      return 'Eliminated';
    default:
      return '—';
  }
}

/**
 * Normalizes a partial Tabletop Tour / normalized scoring config with defaults.
 */
export function normalizeTourConfig(
  raw?: Partial<NormalizedScoringConfig> | null,
): TabletopTourConfig {
  const pick = (key: keyof NormalizedScoringConfig): number => {
    const v = raw?.[key];
    return typeof v === 'number' && Number.isFinite(v)
      ? v
      : DEFAULT_TABLETOP_TOUR_CONFIG[key];
  };
  return {
    min_score: pick('min_score'),
    max_score: pick('max_score'),
    bonus_multiplier: pick('bonus_multiplier'),
    bonus_points: pick('bonus_points'),
  };
}

export function defaultConfigForFormat<F extends TournamentFormat>(
  format: F,
): TournamentFormatConfigMap[F] {
  switch (format) {
    case 'single_game_open':
      return { ...DEFAULT_SINGLE_GAME_OPEN_CONFIG } as TournamentFormatConfigMap[F];
    case 'round_robin':
      return { ...DEFAULT_ROUND_ROBIN_CONFIG } as TournamentFormatConfigMap[F];
    case 'king_of_the_hill':
      return { ...DEFAULT_KING_OF_THE_HILL_CONFIG } as TournamentFormatConfigMap[F];
    case 'open_play':
      return { ...DEFAULT_OPEN_PLAY_CONFIG } as TournamentFormatConfigMap[F];
    case 'knockout':
      return { ...DEFAULT_KNOCKOUT_CONFIG } as TournamentFormatConfigMap[F];
    case 'tabletop_tour':
    default:
      return { ...DEFAULT_TABLETOP_TOUR_CONFIG } as TournamentFormatConfigMap[F];
  }
}

export function normalizeConfigForFormat<F extends TournamentFormat>(
  format: F,
  raw?: Partial<TournamentConfig> | Record<string, unknown> | null,
): TournamentFormatConfigMap[F] {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const scoring = normalizeTourConfig(obj as Partial<NormalizedScoringConfig>);

  switch (format) {
    case 'tabletop_tour':
      return scoring as TournamentFormatConfigMap[F];

    case 'single_game_open': {
      const rounds =
        typeof obj.rounds === 'number' &&
        Number.isInteger(obj.rounds) &&
        obj.rounds >= 1 &&
        obj.rounds <= 12
          ? obj.rounds
          : DEFAULT_SINGLE_GAME_OPEN_CONFIG.rounds;
      const include_final_table =
        typeof obj.include_final_table === 'boolean'
          ? obj.include_final_table
          : DEFAULT_SINGLE_GAME_OPEN_CONFIG.include_final_table;
      const final_table_size =
        obj.final_table_size === null || obj.final_table_size === undefined
          ? null
          : typeof obj.final_table_size === 'number' &&
              Number.isInteger(obj.final_table_size) &&
              obj.final_table_size >= 2 &&
              obj.final_table_size <= 20
            ? obj.final_table_size
            : DEFAULT_SINGLE_GAME_OPEN_CONFIG.final_table_size;
      return {
        ...scoring,
        rounds,
        include_final_table,
        final_table_size,
      } as TournamentFormatConfigMap[F];
    }

    case 'round_robin': {
      const double_round_robin =
        typeof obj.double_round_robin === 'boolean'
          ? obj.double_round_robin
          : DEFAULT_ROUND_ROBIN_CONFIG.double_round_robin;
      const scoring_mode: 'match_points' | 'normalized' =
        obj.scoring_mode === 'match_points' || obj.scoring_mode === 'normalized'
          ? obj.scoring_mode
          : DEFAULT_ROUND_ROBIN_CONFIG.scoring_mode;
      const pickNum = (
        key: 'win_points' | 'draw_points' | 'loss_points' | 'bye_points',
      ): number => {
        const val = obj[key];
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
      } as TournamentFormatConfigMap[F];
    }

    case 'king_of_the_hill': {
      const rounds =
        typeof obj.rounds === 'number' &&
        Number.isInteger(obj.rounds) &&
        obj.rounds >= 2 &&
        obj.rounds <= 15
          ? obj.rounds
          : DEFAULT_KING_OF_THE_HILL_CONFIG.rounds;
      const promote_count =
        typeof obj.promote_count === 'number' &&
        Number.isInteger(obj.promote_count) &&
        obj.promote_count >= 1 &&
        obj.promote_count <= 3
          ? obj.promote_count
          : DEFAULT_KING_OF_THE_HILL_CONFIG.promote_count;
      const relegate_count =
        typeof obj.relegate_count === 'number' &&
        Number.isInteger(obj.relegate_count) &&
        obj.relegate_count >= 1 &&
        obj.relegate_count <= 3
          ? obj.relegate_count
          : DEFAULT_KING_OF_THE_HILL_CONFIG.relegate_count;
      const ranking_mode: 'final_table_position' | 'cumulative_points' =
        obj.ranking_mode === 'final_table_position' || obj.ranking_mode === 'cumulative_points'
          ? obj.ranking_mode
          : DEFAULT_KING_OF_THE_HILL_CONFIG.ranking_mode;
      const seeding: 'random' | 'manual' =
        obj.seeding === 'manual' ? 'manual' : 'random';
      return {
        ...scoring,
        rounds,
        promote_count,
        relegate_count,
        ranking_mode,
        seeding,
      } as TournamentFormatConfigMap[F];
    }

    case 'open_play': {
      const scoring_mode: 'normalized' | 'win_points' =
        obj.scoring_mode === 'normalized' || obj.scoring_mode === 'win_points'
          ? obj.scoring_mode
          : DEFAULT_OPEN_PLAY_CONFIG.scoring_mode;
      const win_points =
        typeof obj.win_points === 'number' && Number.isFinite(obj.win_points)
          ? obj.win_points
          : DEFAULT_OPEN_PLAY_CONFIG.win_points;
      const participation_points =
        typeof obj.participation_points === 'number' && Number.isFinite(obj.participation_points)
          ? obj.participation_points
          : DEFAULT_OPEN_PLAY_CONFIG.participation_points;
      const best_k_games =
        obj.best_k_games === null || obj.best_k_games === undefined
          ? null
          : typeof obj.best_k_games === 'number' &&
              Number.isInteger(obj.best_k_games) &&
              obj.best_k_games >= 1 &&
              obj.best_k_games <= 50
            ? obj.best_k_games
            : DEFAULT_OPEN_PLAY_CONFIG.best_k_games;
      const min_games_to_qualify =
        typeof obj.min_games_to_qualify === 'number' &&
        Number.isInteger(obj.min_games_to_qualify) &&
        obj.min_games_to_qualify >= 0 &&
        obj.min_games_to_qualify <= 50
          ? obj.min_games_to_qualify
          : DEFAULT_OPEN_PLAY_CONFIG.min_games_to_qualify;
      const allow_repeat_games =
        typeof obj.allow_repeat_games === 'boolean'
          ? obj.allow_repeat_games
          : DEFAULT_OPEN_PLAY_CONFIG.allow_repeat_games;
      return {
        ...scoring,
        scoring_mode,
        win_points,
        participation_points,
        best_k_games,
        min_games_to_qualify,
        allow_repeat_games,
      } as TournamentFormatConfigMap[F];
    }

    case 'knockout': {
      const bracket_type: 'single_elimination' | 'double_elimination' =
        obj.bracket_type === 'double_elimination'
          ? 'double_elimination'
          : 'single_elimination';
      let pod_size =
        typeof obj.pod_size === 'number' &&
        Number.isInteger(obj.pod_size) &&
        obj.pod_size >= 2 &&
        obj.pod_size <= 6
          ? obj.pod_size
          : DEFAULT_KNOCKOUT_CONFIG.pod_size;
      let advance_per_table =
        typeof obj.advance_per_table === 'number' &&
        Number.isInteger(obj.advance_per_table) &&
        obj.advance_per_table >= 1 &&
        obj.advance_per_table <= 5
          ? obj.advance_per_table
          : DEFAULT_KNOCKOUT_CONFIG.advance_per_table;
      if (bracket_type === 'double_elimination') {
        pod_size = 2;
        advance_per_table = 1;
      } else if (advance_per_table >= pod_size) {
        advance_per_table = Math.max(1, pod_size - 1);
      }
      const third_place_match =
        typeof obj.third_place_match === 'boolean'
          ? obj.third_place_match
          : DEFAULT_KNOCKOUT_CONFIG.third_place_match;
      const bracket_reset =
        typeof obj.bracket_reset === 'boolean'
          ? obj.bracket_reset
          : DEFAULT_KNOCKOUT_CONFIG.bracket_reset;
      const seeding: 'random' | 'manual' =
        obj.seeding === 'manual' ? 'manual' : 'random';
      return {
        ...scoring,
        bracket_type,
        pod_size,
        advance_per_table,
        third_place_match,
        bracket_reset,
        seeding,
      } as TournamentFormatConfigMap[F];
    }
  }
}

function validateNormalizedRules(
  config: Partial<NormalizedScoringConfig>,
): string | null {
  const min = config.min_score;
  const max = config.max_score;
  const mult = config.bonus_multiplier;
  const bonus = config.bonus_points;
  if (typeof min !== 'number' || !Number.isFinite(min)) {
    return 'Last place points must be a valid number.';
  }
  if (typeof max !== 'number' || !Number.isFinite(max)) {
    return '1st place points must be a valid number.';
  }
  if (!(max > min)) {
    return '1st place points (max) must be greater than last place points (min).';
  }
  if (typeof mult !== 'number' || !Number.isFinite(mult) || !(mult > 0)) {
    return 'Bonus threshold multiplier must be greater than 0.';
  }
  if (typeof bonus !== 'number' || !Number.isFinite(bonus) || bonus < 0) {
    return 'Bonus points cannot be negative.';
  }
  return null;
}

export type ValidateConfigResult<F extends TournamentFormat = TournamentFormat> =
  | { ok: true; config: TournamentFormatConfigMap[F] }
  | { ok: false; error: string };

/**
 * Validates tournament configuration with plain-English error messages matching the Worker.
 */
export function validateConfigForFormat<F extends TournamentFormat>(
  format: F,
  raw: Partial<TournamentConfig> | Record<string, unknown>,
): ValidateConfigResult<F> {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const scoringErr = validateNormalizedRules(obj as Partial<NormalizedScoringConfig>);
  if (scoringErr) {
    return { ok: false, error: scoringErr };
  }

  switch (format) {
    case 'tabletop_tour':
      return {
        ok: true,
        config: normalizeConfigForFormat('tabletop_tour', obj) as TournamentFormatConfigMap[F],
      };

    case 'single_game_open': {
      const rounds = obj.rounds;
      if (
        typeof rounds !== 'number' ||
        !Number.isInteger(rounds) ||
        rounds < 1 ||
        rounds > 12
      ) {
        return { ok: false, error: 'Number of heats must be a whole number between 1 and 12.' };
      }
      const fts = obj.final_table_size;
      if (
        fts !== undefined &&
        fts !== null &&
        (typeof fts !== 'number' || !Number.isInteger(fts) || fts < 2 || fts > 20)
      ) {
        return {
          ok: false,
          error: 'Final Table size must be blank (auto) or a whole number between 2 and 20.',
        };
      }
      return {
        ok: true,
        config: normalizeConfigForFormat('single_game_open', obj) as TournamentFormatConfigMap[F],
      };
    }

    case 'round_robin': {
      const wp = obj.win_points;
      const dp = obj.draw_points;
      const lp = obj.loss_points;
      const bp = obj.bye_points;
      if (
        typeof wp !== 'number' ||
        !Number.isFinite(wp) ||
        typeof dp !== 'number' ||
        !Number.isFinite(dp) ||
        typeof lp !== 'number' ||
        !Number.isFinite(lp) ||
        typeof bp !== 'number' ||
        !Number.isFinite(bp)
      ) {
        return { ok: false, error: 'Win, Draw, Loss, and Bye points must be valid numbers.' };
      }
      if (!(wp >= dp && dp >= lp)) {
        return {
          ok: false,
          error: 'Win points must be at least Draw points, and Draw points must be at least Loss points.',
        };
      }
      if (bp < 0) {
        return { ok: false, error: 'Bye points cannot be negative.' };
      }
      return {
        ok: true,
        config: normalizeConfigForFormat('round_robin', obj) as TournamentFormatConfigMap[F],
      };
    }

    case 'king_of_the_hill': {
      const rounds = obj.rounds;
      if (
        typeof rounds !== 'number' ||
        !Number.isInteger(rounds) ||
        rounds < 2 ||
        rounds > 15
      ) {
        return { ok: false, error: 'Number of rounds must be a whole number between 2 and 15.' };
      }
      const promote = obj.promote_count;
      if (
        typeof promote !== 'number' ||
        !Number.isInteger(promote) ||
        promote < 1 ||
        promote > 3
      ) {
        return { ok: false, error: 'Promote count must be a whole number between 1 and 3.' };
      }
      const relegate = obj.relegate_count;
      if (
        typeof relegate !== 'number' ||
        !Number.isInteger(relegate) ||
        relegate < 1 ||
        relegate > 3
      ) {
        return { ok: false, error: 'Relegate count must be a whole number between 1 and 3.' };
      }
      return {
        ok: true,
        config: normalizeConfigForFormat('king_of_the_hill', obj) as TournamentFormatConfigMap[F],
      };
    }

    case 'open_play': {
      const wp = obj.win_points;
      const pp = obj.participation_points;
      if (
        typeof wp !== 'number' ||
        !Number.isFinite(wp) ||
        typeof pp !== 'number' ||
        !Number.isFinite(pp)
      ) {
        return { ok: false, error: 'Win and participation points must be valid numbers.' };
      }
      if (pp < 0) {
        return { ok: false, error: 'Participation points cannot be negative.' };
      }
      if (!(wp > pp)) {
        return { ok: false, error: 'Win points must be greater than participation points.' };
      }
      const bestK = obj.best_k_games;
      if (
        bestK !== undefined &&
        bestK !== null &&
        (typeof bestK !== 'number' || !Number.isInteger(bestK) || bestK < 1 || bestK > 50)
      ) {
        return {
          ok: false,
          error: 'Best-K games must be left blank or a whole number between 1 and 50.',
        };
      }
      const minQual = obj.min_games_to_qualify;
      if (
        typeof minQual !== 'number' ||
        !Number.isInteger(minQual) ||
        minQual < 0 ||
        minQual > 50
      ) {
        return {
          ok: false,
          error: 'Minimum games to qualify must be a whole number between 0 and 50.',
        };
      }
      return {
        ok: true,
        config: normalizeConfigForFormat('open_play', obj) as TournamentFormatConfigMap[F],
      };
    }

    case 'knockout': {
      const bt = obj.bracket_type;
      if (bt !== 'single_elimination' && bt !== 'double_elimination') {
        return { ok: false, error: 'Choose Single Elimination or Double Elimination.' };
      }
      const podSize = obj.pod_size;
      if (
        typeof podSize !== 'number' ||
        !Number.isInteger(podSize) ||
        podSize < 2 ||
        podSize > 6
      ) {
        return { ok: false, error: 'Pod size must be a whole number between 2 and 6.' };
      }
      const advance = obj.advance_per_table;
      if (
        typeof advance !== 'number' ||
        !Number.isInteger(advance) ||
        advance < 1 ||
        advance > 5
      ) {
        return {
          ok: false,
          error: 'Players advancing per table must be a whole number between 1 and 5.',
        };
      }
      if (bt === 'double_elimination' && (podSize !== 2 || advance !== 1)) {
        return {
          ok: false,
          error: 'Double Elimination supports 1v1 matches (2 players per match, winner advances).',
        };
      }
      if (advance >= podSize) {
        return {
          ok: false,
          error: 'Advancing players per table must be less than pod size so players are eliminated each round.',
        };
      }
      return {
        ok: true,
        config: normalizeConfigForFormat('knockout', obj) as TournamentFormatConfigMap[F],
      };
    }
  }
}

/**
 * Live 4-player scoring summary line shown in config forms.
 */
export function formatFourPlayerBreakdown(config: Partial<NormalizedScoringConfig>): string {
  const cfg = normalizeTourConfig(config);
  if (!(cfg.max_score > cfg.min_score)) {
    return 'Max score must be greater than min score.';
  }
  const s1 = formatScore(cfg.max_score);
  const s2 = formatScore(cfg.min_score + ((2 - 4) * (cfg.max_score - cfg.min_score)) / (1 - 4));
  const s3 = formatScore(cfg.min_score + ((3 - 4) * (cfg.max_score - cfg.min_score)) / (1 - 4));
  const s4 = formatScore(cfg.min_score);
  const bonus =
    cfg.bonus_points > 0
      ? ` · Bonus: +${formatScore(cfg.bonus_points)} at ≥ ${formatScore(cfg.bonus_multiplier)}× avg`
      : ' · No bonus';
  return `1st: ${s1} · 2nd: ${s2} · 3rd: ${s3} · 4th: ${s4}${bonus}`;
}

/**
 * Parses library player_count strings (e.g. "3-4", "1–5", "2 to 6", "4", "2+")
 * and optional max_players into tournament table bounds (min >= 2).
 */
export function parseGamePlayerBounds(
  playerCount: string | null | undefined,
  maxPlayers: number | null | undefined,
): { min: number; max: number } {
  const fallbackMax =
    typeof maxPlayers === 'number' && Number.isFinite(maxPlayers) && maxPlayers >= 2
      ? Math.round(maxPlayers)
      : null;

  const text = (playerCount ?? '').trim();
  if (text) {
    const rangeMatch = text.match(/(\d+)\s*(?:[-–—]|to)\s*(\d+)/i);
    if (rangeMatch) {
      const lo = Number(rangeMatch[1]);
      const hi = Number(rangeMatch[2]);
      const min = Math.max(2, Math.min(lo, hi));
      const max = Math.max(min, Math.max(lo, hi));
      return { min, max };
    }
    const plusMatch = text.match(/(\d+)\s*\+/);
    if (plusMatch) {
      const lo = Number(plusMatch[1]);
      const min = Math.max(2, lo);
      const max = Math.max(min, fallbackMax ?? Math.max(min, 6));
      return { min, max };
    }
    const singleMatch = text.match(/(\d+)/);
    if (singleMatch) {
      const val = Number(singleMatch[1]);
      const min = Math.max(2, val);
      const max = Math.max(min, fallbackMax ?? min);
      return { min, max };
    }
  }

  if (fallbackMax !== null) {
    return { min: Math.min(2, fallbackMax), max: Math.max(2, fallbackMax) };
  }

  return { min: 2, max: 4 };
}

function normalizeTeamLabel(label: string | null | undefined): string | null {
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function linearBaseScore(rank: number, n: number, config: NormalizedScoringConfig): number {
  return config.min_score + ((rank - n) * (config.max_score - config.min_score)) / (1 - n);
}

function assignFractionalRanks(
  values: readonly number[],
  direction: 'desc' | 'asc',
): number[] {
  const n = values.length;
  const indexed = values.map((value, idx) => ({ value, idx }));
  indexed.sort((a, b) => {
    const diff = direction === 'desc' ? b.value - a.value : a.value - b.value;
    return diff !== 0 ? diff : a.idx - b.idx;
  });

  const ranks = new Array<number>(n);
  let start = 0;
  while (start < n) {
    let end = start;
    while (end + 1 < n && indexed[end + 1].value === indexed[start].value) {
      end++;
    }
    const avgRank = (start + 1 + (end + 1)) / 2;
    for (let k = start; k <= end; k++) {
      ranks[indexed[k].idx] = avgRank;
    }
    start = end + 1;
  }
  return ranks;
}

function isBonusAwarded(
  effectiveVp: number,
  sumEffectiveVp: number,
  n: number,
  config: NormalizedScoringConfig,
): boolean {
  return (
    sumEffectiveVp > 0 &&
    effectiveVp * n + BONUS_EPS >= config.bonus_multiplier * sumEffectiveVp
  );
}

export type PreviewTableScoresResult =
  | {
      ok: true;
      results: ScoredEntry[];
      average_vp: number | null;
      bonus_threshold: number | null;
    }
  | {
      ok: false;
      error: string;
      code?: 'knockout_cutoff_tie';
      tied_player_ids?: string[];
      slots_needed?: number;
    };

function previewNormalizedScores(
  scoringType: ScoringType,
  entries: readonly ScoreInputEntry[],
  cfg: NormalizedScoringConfig,
): PreviewTableScoresResult {
  if (!(cfg.max_score > cfg.min_score)) {
    return { ok: false, error: 'Max score must be greater than min score.' };
  }
  if (!(cfg.bonus_multiplier > 0)) {
    return { ok: false, error: 'Bonus multiplier must be greater than 0.' };
  }
  if (!(cfg.bonus_points >= 0)) {
    return { ok: false, error: 'Bonus points must be 0 or greater.' };
  }
  if (!Array.isArray(entries) || entries.length < 2) {
    return { ok: false, error: 'A table needs at least 2 players to score.' };
  }

  const n = entries.length;
  const seenPlayers = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry.player_id !== 'string' || entry.player_id.trim() === '') {
      return { ok: false, error: 'Every score entry must have a valid player.' };
    }
    if (seenPlayers.has(entry.player_id)) {
      return { ok: false, error: 'Duplicate player in table entries.' };
    }
    seenPlayers.add(entry.player_id);
  }

  if (scoringType === 'individual_vp' || scoringType === 'team_vp') {
    const rawVps = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const vp = entries[i].raw_vp;
      if (typeof vp !== 'number' || !Number.isFinite(vp)) {
        return { ok: false, error: 'Enter a score for every player to preview results.' };
      }
      rawVps[i] = vp;
    }

    const ranks = assignFractionalRanks(rawVps, 'desc');
    let sumVp = 0;
    for (let i = 0; i < n; i++) sumVp += rawVps[i];
    const avgVp = roundScoreValue(sumVp / n);
    const bonusThreshold =
      sumVp > 0 ? roundScoreValue((sumVp / n) * cfg.bonus_multiplier) : null;

    const results: ScoredEntry[] = entries.map((entry, i) => {
      const tableRank = roundScoreValue(ranks[i]);
      const effectiveVp = rawVps[i];
      const bonus = isBonusAwarded(effectiveVp, sumVp, n, cfg);
      const base = linearBaseScore(tableRank, n, cfg);
      const roundScore = roundScoreValue(base + (bonus ? cfg.bonus_points : 0));
      return {
        player_id: entry.player_id,
        raw_vp: rawVps[i],
        manual_rank: null,
        is_winner: null,
        team_label: scoringType === 'team_vp' ? normalizeTeamLabel(entry.team_label) : null,
        effective_vp: effectiveVp,
        table_rank: tableRank,
        bonus_awarded: bonus,
        round_score: roundScore,
      };
    });

    return { ok: true, results, average_vp: avgVp, bonus_threshold: bonusThreshold };
  }

  if (scoringType === 'individual_rank') {
    const manualRanks = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const r = entries[i].manual_rank;
      if (typeof r !== 'number' || !Number.isFinite(r) || r < 1 || r > n) {
        return {
          ok: false,
          error: `Pick a rank (1–${n}) for every player to preview results.`,
        };
      }
      manualRanks[i] = r;
    }

    const tableRanks = assignFractionalRanks(manualRanks, 'asc');
    const effectiveVps = tableRanks.map((r) => n - (r - 1));
    let sumVp = 0;
    for (let i = 0; i < n; i++) sumVp += effectiveVps[i];
    const avgVp = roundScoreValue(sumVp / n);
    const bonusThreshold =
      sumVp > 0 ? roundScoreValue((sumVp / n) * cfg.bonus_multiplier) : null;

    const results: ScoredEntry[] = entries.map((entry, i) => {
      const tableRank = roundScoreValue(tableRanks[i]);
      const effectiveVp = effectiveVps[i];
      const bonus = isBonusAwarded(effectiveVp, sumVp, n, cfg);
      const base = linearBaseScore(tableRank, n, cfg);
      const roundScore = roundScoreValue(base + (bonus ? cfg.bonus_points : 0));
      return {
        player_id: entry.player_id,
        raw_vp: null,
        manual_rank: manualRanks[i],
        is_winner: null,
        team_label: null,
        effective_vp: effectiveVp,
        table_rank: tableRank,
        bonus_awarded: bonus,
        round_score: roundScore,
      };
    });

    return { ok: true, results, average_vp: avgVp, bonus_threshold: bonusThreshold };
  }

  if (scoringType === 'single_winner') {
    let winnerCount = 0;
    for (const entry of entries) {
      if (entry.is_winner === true) winnerCount++;
    }
    if (winnerCount !== 1) {
      return {
        ok: false,
        error:
          winnerCount === 0
            ? 'Tap the winner of this table.'
            : 'Pick only 1 winner for Single Winner scoring.',
      };
    }

    const winnerScore = roundScoreValue(cfg.max_score);
    const loserRank = roundScoreValue((2 + n) / 2);
    const loserScore = roundScoreValue(
      ((n / 2) * (cfg.max_score + cfg.min_score) - cfg.max_score) / (n - 1),
    );

    const results: ScoredEntry[] = entries.map((entry) => {
      const isWinner = entry.is_winner === true;
      return {
        player_id: entry.player_id,
        raw_vp: null,
        manual_rank: null,
        is_winner: isWinner,
        team_label: null,
        effective_vp: null,
        table_rank: isWinner ? 1 : loserRank,
        bonus_awarded: false,
        round_score: isWinner ? winnerScore : loserScore,
      };
    });

    return { ok: true, results, average_vp: null, bonus_threshold: null };
  }

  // team_win_loss
  let winnerCount = 0;
  for (const entry of entries) {
    if (entry.is_winner === true) winnerCount++;
  }
  if (winnerCount < 1 || winnerCount > n - 1) {
    return {
      ok: false,
      error:
        winnerCount < 1
          ? 'Tap at least 1 player on the winning team.'
          : 'At least 1 player must remain on the losing side.',
    };
  }

  const k = winnerCount;
  const winnerRank = roundScoreValue((1 + k) / 2);
  const loserRank = roundScoreValue((k + 1 + n) / 2);
  const winnerScore = roundScoreValue(cfg.max_score);
  const loserScore = roundScoreValue(
    ((n / 2) * (cfg.max_score + cfg.min_score) - cfg.max_score * k) / (n - k),
  );

  const results: ScoredEntry[] = entries.map((entry) => {
    const isWinner = entry.is_winner === true;
    return {
      player_id: entry.player_id,
      raw_vp: null,
      manual_rank: null,
      is_winner: isWinner,
      team_label: normalizeTeamLabel(entry.team_label),
      effective_vp: null,
      table_rank: isWinner ? winnerRank : loserRank,
      bonus_awarded: false,
      round_score: isWinner ? winnerScore : loserScore,
    };
  });

  return { ok: true, results, average_vp: null, bonus_threshold: null };
}

/**
 * Pure client-side mirror of worker/src/tournaments/scoring.ts and format-specific scoreTable
 * plugins so TableScoreSheet & LogOpenPlayModal display exact rank, bonus threshold,
 * Match Points / Win Points, and Knockout cutoff tiebreaker resolution.
 */
export function previewTableScores(
  scoringType: ScoringType,
  entries: readonly ScoreInputEntry[],
  config: Partial<TournamentConfig> = DEFAULT_TABLETOP_TOUR_CONFIG,
  opts?: { format?: TournamentFormat; tableMeta?: TableMeta | null },
): PreviewTableScoresResult {
  const format = opts?.format ?? 'tabletop_tour';
  const normCfg = normalizeTourConfig(config);
  const base = previewNormalizedScores(scoringType, entries, normCfg);
  if (!base.ok) return base;

  if (format === 'round_robin') {
    const rrCfg = normalizeConfigForFormat('round_robin', config);
    if (rrCfg.scoring_mode === 'match_points') {
      if (!(rrCfg.win_points >= rrCfg.draw_points && rrCfg.draw_points >= rrCfg.loss_points)) {
        return {
          ok: false,
          error: 'Win points must be at least Draw points, and Draw points must be at least Loss points.',
        };
      }
      const ranks = base.results.map((r) => r.table_rank);
      const minRank = Math.min(...ranks);
      const maxRank = Math.max(...ranks);
      const isDraw = Math.abs(maxRank - minRank) <= RANK_EQ_EPS;

      const results: ScoredEntry[] = base.results.map((entry) => {
        const pts = isDraw
          ? rrCfg.draw_points
          : Math.abs(entry.table_rank - minRank) <= RANK_EQ_EPS
            ? rrCfg.win_points
            : rrCfg.loss_points;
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
        bonus_threshold: null,
      };
    }
    return base;
  }

  if (format === 'open_play') {
    const opCfg = normalizeConfigForFormat('open_play', config);
    if (opCfg.scoring_mode === 'win_points') {
      let minRank = Number.POSITIVE_INFINITY;
      for (const r of base.results) {
        if (r.table_rank < minRank) minRank = r.table_rank;
      }
      const winScore = roundScoreValue(opCfg.win_points);
      const partScore = roundScoreValue(opCfg.participation_points);

      const results: ScoredEntry[] = base.results.map((r) => {
        const isWinner =
          scoringType === 'single_winner' || scoringType === 'team_win_loss'
            ? r.is_winner === true
            : Math.abs(r.table_rank - minRank) <= RANK_EQ_EPS;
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
        bonus_threshold: null,
      };
    }
    return base;
  }

  if (format === 'knockout') {
    const koCfg = normalizeConfigForFormat('knockout', config);
    const n = entries.length;
    const advances =
      opts?.tableMeta?.advances_count ??
      (koCfg.bracket_type === 'double_elimination' ? 1 : koCfg.advance_per_table);

    if (advances < 1 || advances >= n) {
      return base;
    }

    if (scoringType === 'individual_vp' || scoringType === 'team_vp') {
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
          error: 'Tie for advancement — pick the tiebreaker winner below.',
          code: 'knockout_cutoff_tie',
          tied_player_ids: tiedGroup.map((idx) => entries[idx].player_id),
          slots_needed: slotsNeeded,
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
          const baseScore = linearBaseScore(winnerRank, n, koCfg);
          return {
            ...row,
            is_winner: true,
            table_rank: winnerRank,
            round_score: roundScoreValue(baseScore + (row.bonus_awarded ? koCfg.bonus_points : 0)),
          };
        }
        if (tiedLoserSet.has(idx)) {
          const baseScore = linearBaseScore(loserRank, n, koCfg);
          return {
            ...row,
            is_winner: false,
            table_rank: loserRank,
            round_score: roundScoreValue(baseScore + (row.bonus_awarded ? koCfg.bonus_points : 0)),
          };
        }
        return row;
      });

      return {
        ok: true,
        results: adjusted,
        average_vp: base.average_vp,
        bonus_threshold: base.bonus_threshold,
      };
    }

    // individual_rank, single_winner, team_win_loss
    const sortedByRank = [...base.results].sort((a, b) => a.table_rank - b.table_rank);
    if (
      Math.abs(sortedByRank[advances - 1].table_rank - sortedByRank[advances].table_rank) <=
      RANK_EQ_EPS
    ) {
      return {
        ok: false,
        error:
          'Knockout match cannot end in a tie for advancement. Break the tie so a clear advancing set exists.',
      };
    }

    return base;
  }

  return base;
}

/**
 * Formats a round's table seating (and scores if scored) into a WhatsApp-friendly message.
 */
export function formatRoundForWhatsApp(
  tournamentName: string,
  round: TournamentRoundRecord,
  opts?: { playersById?: ReadonlyMap<string, string>; format?: TournamentFormat },
): string {
  const roundLabel = round.meta?.label?.trim() || `Round ${round.round_number}`;
  const lines: string[] = [`*${tournamentName} — ${roundLabel}*`];
  const gameCounts = new Map<string, number>();
  for (const t of round.tables) {
    gameCounts.set(t.tournament_game_id, (gameCounts.get(t.tournament_game_id) ?? 0) + 1);
  }

  const sortedTables = [...round.tables].sort((a, b) => a.table_number - b.table_number);
  for (const table of sortedTables) {
    lines.push('');
    const multiCopy =
      (gameCounts.get(table.tournament_game_id) ?? 0) > 1 || table.copy_number > 1;
    const copyTag = multiCopy ? ` (Copy ${table.copy_number})` : '';
    const hillPrefix = table.meta?.is_hill ? '👑 ' : '';
    const waveTag = table.meta?.wave ? ` · Wave ${table.meta.wave}` : '';
    lines.push(`*${hillPrefix}Table ${table.table_number} · ${table.game_title}*${copyTag}${waveTag}`);
    if (table.scored_at) {
      const ranked = [...table.players].sort((a, b) => {
        const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
        const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
        if (ra !== rb) return ra - rb;
        return a.display_name.localeCompare(b.display_name);
      });
      for (const p of ranked) {
        const bonusStar = p.bonus_awarded ? ' ★' : '';
        const scorePart = p.round_score !== null ? `${formatScore(p.round_score)} pts` : '—';
        const rankPart = p.table_rank !== null ? `${formatTableRank(p.table_rank)}: ` : '';
        lines.push(`• ${rankPart}${p.display_name} — ${scorePart}${bonusStar}`);
      }
    } else {
      for (const p of table.players) {
        lines.push(`• ${p.display_name}`);
      }
    }
  }

  const byes = round.meta?.byes ?? [];
  if (byes.length > 0) {
    lines.push('');
    const byeNames = byes.map(
      (b) => opts?.playersById?.get(b.player_id) ?? b.player_id,
    );
    lines.push(`*Byes:* ${byeNames.join(', ')}`);
  }

  return lines.join('\n');
}

/**
 * Formats tournament standings into a WhatsApp-friendly leaderboard summary.
 */
export function formatStandingsForWhatsApp(
  tournamentName: string,
  standings: readonly StandingRow[],
  roundsCompleted: number,
  roundsTotal: number,
  opts?: { format?: TournamentFormat; tablesScored?: number },
): string {
  const format = opts?.format;
  const progress =
    format === 'open_play'
      ? (opts?.tablesScored ?? roundsCompleted) > 0
        ? ` (${opts?.tablesScored ?? roundsCompleted} games logged)`
        : ''
      : roundsTotal > 0
        ? ` (${roundsCompleted}/${roundsTotal} rounds)`
        : '';
  const lines: string[] = [`🏆 *${tournamentName} — Standings${progress}*`];

  const visible = standings.filter((row) => row.is_active || row.rounds_played > 0);
  if (visible.length === 0) {
    lines.push('No standings yet.');
    return lines.join('\n');
  }

  lines.push('');
  for (const row of visible) {
    const medal =
      row.rank === 1
        ? '🥇'
        : row.rank === 2
          ? '🥈'
          : row.rank === 3
            ? '🥉'
            : `${row.rank}.`;
    const inactiveTag = !row.is_active ? ' [withdrawn]' : '';

    if (format === 'knockout') {
      const placement = formatKnockoutPlacement(row);
      const losses = row.losses ?? Math.max(0, row.rounds_played - row.table_wins);
      lines.push(
        `${medal} ${row.display_name}${inactiveTag} — *${placement}* (${row.table_wins}W–${losses}L)`,
      );
      continue;
    }

    const extras: string[] = [];
    if (format === 'round_robin' && (row.ties !== undefined || row.losses !== undefined)) {
      extras.push(`${row.table_wins}W-${row.ties ?? 0}D-${row.losses ?? 0}L`);
    } else if (row.table_wins > 0) {
      extras.push(`${row.table_wins}W`);
    }
    if (row.bonus_count > 0) extras.push(`${row.bonus_count}★`);
    if (row.current_table_number !== null && row.current_table_number !== undefined) {
      extras.push(
        row.current_table_number === 1
          ? '👑 Table 1'
          : `Table ${row.current_table_number}`,
      );
    }
    if (row.tiebreaker_label) {
      extras.push(row.tiebreaker_label);
    }
    const extraStr = extras.length > 0 ? ` (${extras.join(', ')})` : '';
    lines.push(
      `${medal} ${row.display_name}${inactiveTag} — *${formatScore(row.total_score)} pts*${extraStr}`,
    );
  }
  return lines.join('\n');
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

/** True once any table in the tournament has a score (mirror of the worker's `hasTournamentStarted`). */
export function hasTournamentStarted(rounds: readonly TournamentRoundRecord[]): boolean {
  return rounds.some((r) => r.tables_scored > 0);
}

/**
 * Rounds a player who joins a running Tabletop Tour can still be seated in:
 * every round after the last one with any score. Empty when the tournament
 * hasn't started (no late seating needed) or every round has a score.
 * Mirrors `firstOpenRoundNumber` in worker/src/tournaments/late-seating.ts.
 */
export function lateSeatRoundOptions(detail: TournamentDetailPayload): number[] {
  if (detail.tournament.format !== 'tabletop_tour') return [];
  if (!hasTournamentStarted(detail.rounds)) return [];
  const lastScored = detail.rounds.reduce(
    (m, r) => (r.tables_scored > 0 ? Math.max(m, r.round_number) : m),
    0,
  );
  return detail.rounds
    .map((r) => r.round_number)
    .filter((n) => n > lastScored)
    .sort((a, b) => a - b);
}

function formatRoundList(rounds: readonly number[]): string {
  if (rounds.length === 0) return '';
  const sorted = [...rounds].sort((a, b) => a - b);
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1);
  if (sorted.length === 1) return `Round ${sorted[0]}`;
  if (contiguous) return `Rounds ${sorted[0]}–${sorted[sorted.length - 1]}`;
  return `Rounds ${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`;
}

/**
 * Plain-English result of seating late joiners: one success line plus a
 * warning per player who couldn't get a seat in some round.
 */
export function describeLateSeating(seating: LateSeatingSummary): {
  summary: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  const names = seating.players.map((p) => p.display_name);
  const who = names.length === 1 ? names[0] : `${names.length} new players`;

  if (seating.from_round === null) {
    return {
      summary: `${who} ${names.length === 1 ? 'is' : 'are'} on the roster`,
      warnings: [
        `Every round has already started, so ${names.length === 1 ? 'they aren’t' : 'nobody new is'} seated anywhere.`,
      ],
    };
  }

  const missedEarly =
    seating.from_round > 1
      ? ` ${formatRoundList(Array.from({ length: seating.from_round - 1 }, (_, i) => i + 1))} count${seating.from_round - 1 === 1 ? 's' : ''} as 0.`
      : '';

  for (const p of seating.players) {
    if (p.full_rounds.length > 0) {
      warnings.push(
        `No open seat for ${p.display_name} in ${formatRoundList(p.full_rounds)} — every table was full, so ${p.full_rounds.length === 1 ? 'that round counts' : 'those rounds count'} as 0.`,
      );
    }
  }

  if (seating.players.length === 1) {
    const seats = seating.players[0].seats;
    if (seats.length === 0) return { summary: `Added ${who}`, warnings };
    const where = seats.map((s) => `R${s.round_number} T${s.table_number}`).join(', ');
    return { summary: `Added ${who} · seated ${where}.${missedEarly}`, warnings };
  }

  return {
    summary: `Added ${who} · seated in open spots from Round ${seating.from_round}.${missedEarly}`,
    warnings,
  };
}

/**
 * Format-aware stale schedule detector. Returns true if the tournament is currently in
 * `scheduled` status and active players or games have changed since scheduling.
 */
export function isScheduleStale(detail: TournamentDetailPayload): boolean {
  if (detail.tournament.status !== 'scheduled') return false;
  if (detail.rounds.length === 0) return false;

  const format = detail.tournament.format;
  if (format === 'open_play') return false;

  const activePlayerIds = new Set(
    detail.players.filter((p) => p.is_active).map((p) => p.id),
  );
  const gameById = new Map(detail.games.map((g) => [g.id, g]));

  if (format === 'king_of_the_hill' || format === 'knockout') {
    // Only check Round 1 before any scores are entered
    if (detail.rounds.some((r) => r.tables_scored > 0)) return false;
    const round1 = detail.rounds.find((r) => r.round_number === 1) ?? detail.rounds[0];
    if (!round1) return false;

    if (format === 'knockout' && detail.games.length !== 1) return true;
    if (format === 'king_of_the_hill' && detail.games.length === 0) return true;

    const roundPlayerIds = new Set<string>();
    for (const bye of round1.meta?.byes ?? []) {
      roundPlayerIds.add(bye.player_id);
    }
    for (const table of round1.tables) {
      const game = gameById.get(table.tournament_game_id);
      if (!game) return true;
      // Knockout uses wave metadata for limited copies, so copy_number > game.copies is normal
      if (format === 'king_of_the_hill' && table.copy_number > game.copies) return true;
      const seatedCount = table.players.length;
      if (seatedCount < game.min_players || seatedCount > game.max_players) return true;
      for (const tp of table.players) {
        roundPlayerIds.add(tp.player_id);
      }
    }

    return !setsEqual(roundPlayerIds, activePlayerIds);
  }

  if (format === 'single_game_open') {
    if (detail.games.length !== 1) return true;
    const cfg = normalizeConfigForFormat('single_game_open', detail.tournament.config);
    const hasFinal = detail.rounds.some((r) => r.meta?.is_final);
    const expectedRounds = hasFinal ? cfg.rounds + 1 : cfg.rounds;
    if (detail.rounds.length !== expectedRounds) return true;

    for (const round of detail.rounds) {
      const isFinal = Boolean(round.meta?.is_final);
      const roundPlayerIds = new Set<string>();
      for (const table of round.tables) {
        const game = gameById.get(table.tournament_game_id);
        if (!game) return true;
        if (table.copy_number > game.copies) return true;
        const seatedCount = table.players.length;
        if (seatedCount < game.min_players || seatedCount > game.max_players) return true;
        for (const tp of table.players) {
          roundPlayerIds.add(tp.player_id);
        }
      }
      if (!isFinal && !setsEqual(roundPlayerIds, activePlayerIds)) return true;
    }
    return false;
  }

  if (format === 'round_robin') {
    if (detail.games.length === 0) return true;
    const logicalGroups = new Map<number, Set<string>>();

    for (const round of detail.rounds) {
      const logicalKey = round.meta?.logical_round ?? round.round_number;
      let groupPlayers = logicalGroups.get(logicalKey);
      if (!groupPlayers) {
        groupPlayers = new Set<string>();
        logicalGroups.set(logicalKey, groupPlayers);
      }
      for (const bye of round.meta?.byes ?? []) {
        groupPlayers.add(bye.player_id);
      }
      for (const table of round.tables) {
        const game = gameById.get(table.tournament_game_id);
        if (!game) return true;
        if (table.copy_number > game.copies) return true;
        const seatedCount = table.players.length;
        if (seatedCount < game.min_players || seatedCount > game.max_players) return true;
        for (const tp of table.players) {
          groupPlayers.add(tp.player_id);
        }
      }
    }

    for (const groupPlayers of logicalGroups.values()) {
      if (!setsEqual(groupPlayers, activePlayerIds)) return true;
    }
    return false;
  }

  // tabletop_tour — exact original logic
  if (detail.rounds.length !== detail.games.length) return true;

  const scheduledGameIds = new Set<string>();
  for (const round of detail.rounds) {
    const roundPlayerIds = new Set<string>();
    for (const table of round.tables) {
      scheduledGameIds.add(table.tournament_game_id);
      const game = gameById.get(table.tournament_game_id);
      if (!game) return true;
      if (table.copy_number > game.copies) return true;
      const seatedCount = table.players.length;
      if (seatedCount < game.min_players || seatedCount > game.max_players) return true;
      for (const tp of table.players) {
        roundPlayerIds.add(tp.player_id);
      }
    }
    if (!setsEqual(roundPlayerIds, activePlayerIds)) return true;
  }

  if (scheduledGameIds.size !== detail.games.length) return true;
  for (const g of detail.games) {
    if (!scheduledGameIds.has(g.id)) return true;
  }

  return false;
}
