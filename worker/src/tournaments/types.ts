export const TOURNAMENT_FORMATS = [
  'tabletop_tour',
  'single_game_open',
  'round_robin',
  'king_of_the_hill',
  'open_play',
  'knockout',
] as const;
export type TournamentFormat = (typeof TOURNAMENT_FORMATS)[number];

export type SchedulingMode = 'upfront' | 'round_by_round' | 'ad_hoc';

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

export interface NormalizedScoringConfig {
  min_score: number;
  max_score: number;
  bonus_multiplier: number;
  bonus_points: number;
}

export type TabletopTourConfig = NormalizedScoringConfig;

export interface SingleGameOpenConfig extends NormalizedScoringConfig {
  rounds: number;
  include_final_table: boolean;
  final_table_size: number | null;
}

export interface RoundRobinConfig extends NormalizedScoringConfig {
  double_round_robin: boolean;
  scoring_mode: 'match_points' | 'normalized';
  win_points: number;
  draw_points: number;
  loss_points: number;
  bye_points: number;
}

export interface KingOfTheHillConfig extends NormalizedScoringConfig {
  rounds: number;
  promote_count: number;
  relegate_count: number;
  ranking_mode: 'final_table_position' | 'cumulative_points';
  seeding: 'random' | 'manual';
}

export interface OpenPlayConfig extends NormalizedScoringConfig {
  scoring_mode: 'normalized' | 'win_points';
  win_points: number;
  participation_points: number;
  best_k_games: number | null;
  min_games_to_qualify: number;
  allow_repeat_games: boolean;
}

export interface KnockoutConfig extends NormalizedScoringConfig {
  bracket_type: 'single_elimination' | 'double_elimination';
  pod_size: number;
  advance_per_table: number;
  third_place_match: boolean;
  bracket_reset: boolean;
  seeding: 'random' | 'manual';
}

export interface TournamentFormatConfigMap {
  tabletop_tour: TabletopTourConfig;
  single_game_open: SingleGameOpenConfig;
  round_robin: RoundRobinConfig;
  king_of_the_hill: KingOfTheHillConfig;
  open_play: OpenPlayConfig;
  knockout: KnockoutConfig;
}

export type TournamentConfig = TournamentFormatConfigMap[TournamentFormat];

// ---------------------------------------------------------------------------
// Round & Table metadata stored in `tournament_rounds.meta` / `tournament_tables.meta`
// ---------------------------------------------------------------------------

export interface RoundByeEntry {
  player_id: string;
  bracket?: 'winners' | 'losers';
  target_match_id?: string;
  target_slot?: number;
  reason?: string;
}

export interface RoundMeta {
  label?: string;
  is_final?: boolean;
  logical_round?: number;
  wave?: number;
  byes?: RoundByeEntry[];
  bracket_phase?: string;
  bracket_size?: number;
  total_wb_rounds?: number;
  played_at?: string;
}

export type PlayerMovement = 'promoted' | 'relegated' | 'stayed' | 'new';

export type BracketKind =
  | 'winners'
  | 'losers'
  | 'grand_final'
  | 'grand_final_reset'
  | 'third_place'
  | 'pods';

export interface BracketFeedTarget {
  match_id: string;
  slot: number;
}

export interface TableMeta {
  is_hill?: boolean;
  movements?: Record<string, PlayerMovement>;
  bracket?: BracketKind;
  match_id?: string;
  match_index?: number;
  bracket_round?: number;
  feeds_winner_to?: BracketFeedTarget | null;
  feeds_loser_to?: BracketFeedTarget | null;
  advances_count?: number;
  physical_table?: number;
  wave?: number;
  slot_order?: string[];
}

// ---------------------------------------------------------------------------
// Core inputs & outputs
// ---------------------------------------------------------------------------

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
  seed?: number | null;
  is_community_host?: boolean;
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
    note?: string;
  };
}

export interface ScheduleMetrics {
  total_tables_used: number;
  total_copies_available: number;
  total_table_sessions: number;
  max_table_spread: number;
  total_repeat_pairings: number;
  max_pair_meetings: number;
  host_co_seatings?: number;
  solver_ms: number;
}

export interface GeneratedRoundRow {
  round_number: number;
  meta?: RoundMeta | null;
}

export interface GeneratedTableRow {
  round_number: number;
  tournament_game_id: string;
  table_number: number;
  copy_number: number;
  meta?: TableMeta | null;
}

export interface GeneratedAssignmentRow {
  round_number: number;
  table_number: number;
  player_id: string;
}

export interface GeneratedSchedule {
  seed: number;
  rounds: GeneratedRoundRow[];
  tables: GeneratedTableRow[];
  assignments: GeneratedAssignmentRow[];
  metrics: ScheduleMetrics;
}

export interface GeneratedNextRound {
  round_number: number;
  meta: RoundMeta | null;
  tables: Array<{
    tournament_game_id: string;
    table_number: number;
    copy_number: number;
    meta?: TableMeta | null;
  }>;
  assignments: Array<{
    table_number: number;
    player_id: string;
  }>;
}

export interface NextRoundAvailability {
  available: boolean;
  label: string | null;
  reason?: string;
  is_final?: boolean;
}

// ---------------------------------------------------------------------------
// Scoring & Standings
// ---------------------------------------------------------------------------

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
  round_label?: string | null;
  table_id?: string;
  table_number?: number;
  tournament_game_id?: string;
  game_title?: string;
  scoring_type?: ScoringType;
  table_rank: number;
  round_score: number;
  bonus_awarded: boolean;
  is_table_win: boolean;
  counted?: boolean;
  raw_vp?: number | null;
  manual_rank?: number | null;
  is_winner?: boolean | null;
  team_label?: string | null;
}

export type EliminationStatus =
  | 'champion'
  | 'runner_up'
  | 'active'
  | 'losers_bracket'
  | 'eliminated';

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
  // Optional format-specific extensions (strictly additive)
  ties?: number;
  losses?: number;
  tiebreaker_value?: number | null;
  tiebreaker_label?: string | null;
  qualified?: boolean;
  counted_round_numbers?: number[];
  current_table_number?: number | null;
  elimination_status?: EliminationStatus;
  eliminated_round_label?: string | null;
}

// ---------------------------------------------------------------------------
// Runtime state passed into format plugin progression & standings hooks
// ---------------------------------------------------------------------------

export interface RuntimeTablePlayer {
  player_id: string;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  effective_vp: number | null;
  table_rank: number | null;
  bonus_awarded: boolean;
  round_score: number | null;
}

export interface RuntimeTable {
  id: string;
  round_number: number;
  tournament_game_id: string;
  game_title: string;
  scoring_type: ScoringType;
  table_number: number;
  copy_number: number;
  scored: boolean;
  meta: TableMeta | null;
  players: RuntimeTablePlayer[];
}

export interface RuntimeRound {
  id: string;
  round_number: number;
  status: 'pending' | 'in_progress' | 'completed';
  meta: RoundMeta | null;
  tables: RuntimeTable[];
}

export interface TournamentRuntimeState<TConfig = TournamentConfig> {
  games: readonly TournamentGameInput[];
  players: readonly TournamentPlayerInput[];
  rounds: readonly RuntimeRound[];
  config: TConfig;
  schedule_seed?: number | null;
}
