export const TOURNAMENT_FORMATS = ['tabletop_tour'] as const;
export type TournamentFormat = (typeof TOURNAMENT_FORMATS)[number];

export const TOURNAMENT_STATUSES = [
  'draft',
  'scheduled',
  'in_progress',
  'completed',
  'cancelled',
] as const;
export type TournamentStatus = (typeof TOURNAMENT_STATUSES)[number];

export const SCORING_TYPES = [
  'individual_vp',
  'individual_rank',
  'single_winner',
  'team_vp',
  'team_win_loss',
] as const;
export type ScoringType = (typeof SCORING_TYPES)[number];

export function isTournamentFormat(value: unknown): value is TournamentFormat {
  return typeof value === 'string' && (TOURNAMENT_FORMATS as readonly string[]).includes(value);
}

export function isTournamentStatus(value: unknown): value is TournamentStatus {
  return typeof value === 'string' && (TOURNAMENT_STATUSES as readonly string[]).includes(value);
}

export function isScoringType(value: unknown): value is ScoringType {
  return typeof value === 'string' && (SCORING_TYPES as readonly string[]).includes(value);
}

export interface TabletopTourConfig {
  min_score: number;
  max_score: number;
  bonus_multiplier: number;
  bonus_points: number;
}

export interface TournamentGameInput {
  id: string;
  game_id: string;
  title: string;
  copies: number;
  min_players: number;
  max_players: number;
  scoring_type: ScoringType;
  display_order: number;
}

export interface TournamentPlayerInput {
  id: string;
  display_name: string;
  is_active: boolean;
  user_id?: string | null;
}

export interface FeasibilityIssue {
  code: string;
  message: string;
  suggestion: string;
  tournament_game_id?: string;
}

export interface FeasibilityResult {
  ok: boolean;
  issues: FeasibilityIssue[];
  summary?: {
    rounds: number;
    active_players: number;
    total_copies_available: number;
    min_tables_needed?: number;
  };
}

export interface ScheduleMetrics {
  total_tables_used: number;
  total_copies_available: number;
  total_table_sessions: number;
  max_table_spread: number;
  total_repeat_pairings: number;
  max_pair_meetings: number;
  solver_ms: number;
}

export interface GeneratedSchedule {
  seed: number;
  rounds: Array<{ round_number: number }>;
  tables: Array<{
    round_number: number;
    tournament_game_id: string;
    table_number: number;
    copy_number: number;
  }>;
  assignments: Array<{
    round_number: number;
    table_number: number;
    player_id: string;
  }>;
  metrics: ScheduleMetrics;
}

export interface ScoreInputEntry {
  player_id: string;
  raw_vp?: number | null;
  manual_rank?: number | null;
  is_winner?: boolean | null;
  team_label?: string | null;
}

export interface ScoredEntry {
  player_id: string;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  effective_vp: number | null;
  table_rank: number;
  bonus_awarded: boolean;
  round_score: number;
}

export interface RoundScoreSummary {
  round_number: number;
  table_id?: string;
  table_number?: number;
  tournament_game_id?: string;
  game_title?: string;
  scoring_type?: ScoringType;
  table_rank: number;
  round_score: number;
  bonus_awarded: boolean;
  is_table_win: boolean;
  raw_vp?: number | null;
  manual_rank?: number | null;
  is_winner?: boolean | null;
  team_label?: string | null;
}

export interface StandingRow {
  rank: number;
  player_id: string;
  user_id: string | null;
  display_name: string;
  is_active: boolean;
  total_score: number;
  rounds_played: number;
  table_wins: number;
  highest_round_score: number;
  bonus_count: number;
  round_scores: RoundScoreSummary[];
}
