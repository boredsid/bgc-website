import type { ScoreTableResult, StandingsScoreRecord } from '../scoring';
import type {
  FeasibilityResult,
  GeneratedNextRound,
  GeneratedSchedule,
  NextRoundAvailability,
  SchedulingMode,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TableMeta,
  TournamentConfig,
  TournamentFormat,
  TournamentGameInput,
  TournamentPlayerInput,
  TournamentRuntimeState,
} from '../types';

export type ScheduleGenerationResult =
  | { ok: true; schedule: GeneratedSchedule }
  | { ok: false; error: string; feasibility: FeasibilityResult };

export type NextRoundGenerationResult =
  | { ok: true; round: GeneratedNextRound }
  | { ok: false; error: string; issues?: FeasibilityResult['issues'] };

export interface StandingsComputationInput<TConfig = TournamentConfig>
  extends TournamentRuntimeState<TConfig> {
  scoreRecords: readonly StandingsScoreRecord[];
}

export interface TournamentFormatPlugin<TConfig = TournamentConfig> {
  readonly format: TournamentFormat;
  readonly label: string;
  readonly description: string;
  readonly schedulingMode: SchedulingMode;
  readonly allowsScheduleGeneration: boolean;
  readonly allowsNextRound: boolean;
  readonly allowsPlayerSwap: boolean;
  readonly supportsSeeding: boolean;

  defaultConfig(): TConfig;
  normalizeConfig(raw: unknown): TConfig;
  validateConfig(raw: unknown): { ok: true; config: TConfig } | { ok: false; error: string };

  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config?: TConfig,
  ): FeasibilityResult;

  scoreTable(
    scoringType: ScoringType,
    entries: readonly ScoreInputEntry[],
    config: TConfig,
    tableMeta?: TableMeta | null,
  ): ScoreTableResult;

  generateSchedule(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config: TConfig,
    seed?: number,
  ): ScheduleGenerationResult;

  canGenerateNextRound?(state: TournamentRuntimeState<TConfig>): NextRoundAvailability;

  generateNextRound?(
    state: TournamentRuntimeState<TConfig>,
    seed?: number,
  ): NextRoundGenerationResult;

  canModifyRoundScores?(
    roundNumber: number,
    state: TournamentRuntimeState<TConfig>,
  ): { ok: true } | { ok: false; error: string };

  computeStandings(input: StandingsComputationInput<TConfig>): StandingRow[];
}
