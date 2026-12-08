import type {
  FeasibilityResult,
  GeneratedSchedule,
  TournamentFormat,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';

export type ScheduleGenerationResult =
  | { ok: true; schedule: GeneratedSchedule }
  | { ok: false; error: string; feasibility: FeasibilityResult };

export interface TournamentFormatPlugin<TConfig = Record<string, unknown>> {
  readonly format: TournamentFormat;
  readonly label: string;
  readonly description: string;
  defaultConfig(): TConfig;
  validateConfig(raw: unknown): { ok: true; config: TConfig } | { ok: false; error: string };
  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
  ): FeasibilityResult;
  generateSchedule(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config: TConfig,
    seed?: number,
  ): ScheduleGenerationResult;
}
