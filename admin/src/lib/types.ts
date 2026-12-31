import type { LeadBudget, LeadVenue } from './corporateLead';

export interface CustomQuestionOption {
  value: string;
  capacity?: number;
  price?: number;
}

export interface CustomQuestion {
  id: string;
  label: string;
  type: 'select' | 'radio' | 'text' | 'checkbox';
  required: boolean;
  options?: CustomQuestionOption[];
}

export interface Event {
  id: string;
  name: string;
  description: string | null;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  ends_at: string;
  venue_name: string | null;
  venue_area: string | null;
  is_online?: boolean;
  /** Online events only, and only sent to full admins. */
  join_url?: string | null;
  join_instructions?: string | null;
  /** The event's own group, null for the BGC one. Only sent to full admins. */
  whatsapp_group_url?: string | null;
  price: number;
  capacity: number;
  custom_questions: CustomQuestion[] | null;
  price_includes: string | null;
  llm_notes: string | null;
  is_published: boolean;
  guild_path_exclusive: boolean;
  replay_pass_free: boolean;
  is_collaboration: boolean;
  externally_managed: boolean;
  external_registration_url: string | null;
  google_photos_url: string | null;
  created_at: string;
}

/** Whether an event can still be deleted, and what would go with it. */
export interface EventDeletability {
  allowed: boolean;
  reason: string | null;
  blocked_by: 'published' | 'past' | 'registrations' | 'finance' | 'tournaments' | null;
  leads: number;
  guest_admins: number;
}

export interface Game {
  id: string;
  title: string;
  player_count: string | null;
  max_players: number | null;
  avg_rating: number | null;
  weight: number | null;
  complexity: string | null;
  play_time: string | null;
  max_play_time: number | null;
  length: string | null;
  owned_by: string | null;
  currently_with: string | null;
  notes?: string | null;
  held_since?: string | null;
  bgg_id?: number | null;
  image_url?: string | null;
  year_published?: number | null;
}

export interface BggGameDetail {
  bgg_id: number;
  bgg_url: string;
  title: string;
  year_published: number | null;
  image_url: string | null;
  min_players: number | null;
  max_players: number | null;
  player_count: string | null;
  min_play_time: number | null;
  max_play_time: number | null;
  play_time: string | null;
  avg_rating: number | null;
  weight: number | null;
  complexity: 'Light' | 'Medium' | 'Heavy' | null;
  length: 'Quick' | 'Mid-Length' | 'Long' | 'Very Long' | null;
}

export interface BggSearchResult {
  bgg_id: number;
  title: string;
  year_published: number | null;
  type: 'boardgame' | 'boardgameexpansion';
  image_url: string | null;
}

export interface CorporateEventCompany {
  name: string;
  logo_url: string | null;
}

export interface CorporateEvent {
  id: string;
  /** Source of truth since migration 029; one entry per company involved. */
  companies: CorporateEventCompany[];
  /** Derived by the database: company names joined with " × ". */
  company_name: string;
  title: string | null;
  event_date: string;
  headcount: number | null;
  description: string | null;
  /** Derived by the database: the first company's logo. */
  logo_url: string | null;
  testimonial: string | null;
  is_published: boolean;
  created_at: string;
}

export type EmailStatus = 'sending' | 'sent' | 'failed';

export interface Registration {
  id: string;
  event_id: string;
  user_id: string | null;
  name: string;
  phone: string;
  email: string | null;
  seats: number;
  original_seats?: number | null;
  total_amount: number;
  discount_applied: string | null;
  custom_answers: Record<string, string | boolean> | null;
  payment_status: 'pending' | 'confirmed' | 'cancelled';
  plus_ones_consumed: number;
  credits_applied: number;
  credited_amount_inr?: number;
  forfeited_amount_paise?: number;
  is_community_host: boolean;
  source: string | null;
  payment_account_id: string | null;
  paid_at: string | null;
  payment_method: FinancePaymentMethod | null;
  payment_recorded_by: string | null;
  payment_provider?: 'manual' | 'manual_upi' | 'razorpay' | 'free' | null;
  payment_expires_at?: string | null;
  cancellation_reason?: string | null;
  razorpay_payment_id?: string | null;
  convenience_fee_paise?: number | null;
  refund_status?: 'credit' | 'partial_credit' | 'refund_pending' | 'partial_refund' | 'full_refund' | null;
  refunded_amount_paise?: number | null;
  email_status?: EmailStatus | null;
  email_sent_at?: string | null;
  email_error?: string | null;
  created_at: string;
}

export interface GuildMember {
  id: string;
  user_id: string;
  tier: 'initiate' | 'adventurer' | 'pathfinder' | 'guildmaster';
  /** The plan version this membership was sold under (Guild Path v2). */
  plan_id: string | null;
  plan: import('./guildPlan').GuildPlan | null;
  /** Site-wide sale applied at purchase time, if any. */
  promo_id?: string | null;
  promo_name?: string | null;
  promo_discount_inr?: number;
  /** Free tag-along seats left; null for plans without a counter. */
  tag_alongs_remaining: number | null;
  amount: number;
  credits_applied?: number;
  status: 'pending' | 'paid' | 'cancelled';
  starts_at: string;
  expires_at: string;
  /** Community host memberships never lapse; `expires_at` holds a sentinel date. */
  never_expires: boolean;
  plus_ones_used: number;
  source: string | null;
  payment_account_id: string | null;
  paid_at: string | null;
  payment_method: FinancePaymentMethod | null;
  payment_recorded_by: string | null;
  payment_provider?: 'manual_upi' | 'razorpay' | 'free' | null;
  payment_expires_at?: string | null;
  cancellation_reason?: string | null;
  razorpay_payment_id?: string | null;
  convenience_fee_paise?: number | null;
  refund_status?: 'credit' | 'refund_pending' | 'partial_refund' | 'full_refund' | null;
  refunded_amount_paise?: number | null;
  email_status?: EmailStatus | null;
  email_sent_at?: string | null;
  email_error?: string | null;
  created_at?: string | null;
  user_name: string | null;
  user_phone: string;
  user_email: string | null;
}

export interface PaymentOrderSummary {
  id: string;
  channel: 'web' | 'mcp' | 'admin' | 'qr';
  razorpay_order_id: string | null;
  razorpay_payment_link_id: string | null;
  razorpay_payment_link_url: string | null;
  amount_paise: number;
  status: 'created' | 'attempted' | 'paid' | 'expired' | 'cancelled' | 'failed';
  expires_at: string;
  created_at: string;
}

export interface RazorpayPaymentSummary {
  id: string;
  payment_order_id: string | null;
  razorpay_payment_id: string;
  razorpay_order_id: string | null;
  amount_paise: number;
  convenience_fee_paise: number;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
  method: string | null;
  vpa: string | null;
  bank: string | null;
  wallet: string | null;
  card_last4: string | null;
  card_network: string | null;
  acquirer_rrn: string | null;
  fee_paise: number | null;
  tax_paise: number | null;
  amount_refunded_paise: number;
  refund_status: string | null;
  error_code: string | null;
  error_description: string | null;
  captured_at: string | null;
  settlement_id: string | null;
  needs_attention: boolean;
  attention_reason: string | null;
  created_at: string;
  registrations?: {
    id: string;
    name: string;
    phone: string;
    seats: number;
    total_amount: number;
    payment_status: string;
    event_id: string;
    events?: { name: string } | null;
  } | null;
  guild_path_members?: {
    id: string;
    tier: string;
    amount: number;
    status: string;
    users?: { name: string | null; phone: string } | null;
  } | null;
  manual_payment_links?: {
    id: string;
    title: string;
    customer_name: string | null;
    customer_phone: string | null;
  } | null;
}

export interface RazorpayRefundSummary {
  id: string;
  razorpay_refund_id: string;
  razorpay_payment_id: string;
  amount_paise: number;
  speed_requested: 'normal' | 'optimum';
  speed_processed: 'normal' | 'instant' | null;
  status: 'pending' | 'processed' | 'failed';
  reason: string | null;
  initiated_by: string | null;
  finance_transaction_id: string | null;
  processed_at: string | null;
  created_at: string;
}

export interface RazorpaySettlementSummary {
  id: string;
  razorpay_settlement_id: string;
  gross_paise: number;
  fee_paise: number;
  tax_paise: number;
  refund_paise: number;
  net_paise: number;
  utr: string | null;
  status: string;
  settled_at: string | null;
  reconciled_at: string | null;
  transfer_transaction_id: string | null;
  fee_transaction_id: string | null;
  created_at: string;
}

export interface RazorpayDisputeSummary {
  id: string;
  razorpay_dispute_id: string;
  razorpay_payment_id: string;
  registration_id: string | null;
  guild_member_id: string | null;
  amount_paise: number;
  phase: string | null;
  reason_code: string | null;
  status: string;
  respond_by: string | null;
  created_at: string;
  registrations?: {
    id: string;
    name: string;
    phone: string;
    event_id: string;
    events?: { name: string } | null;
  } | null;
  guild_path_members?: {
    id: string;
    tier: string;
    users?: { name: string | null; phone: string } | null;
  } | null;
}

export interface RazorpayOverviewResponse {
  enabled: boolean;
  key_mode: 'live' | 'test' | 'unconfigured';
  clearing_account: { id: string; name: string; system_role: string; is_active: boolean } | null;
  bank_account: { id: string; name: string; system_role: string; is_active: boolean } | null;
  settlements: RazorpaySettlementSummary[];
  disputes: RazorpayDisputeSummary[];
  attention_payments: RazorpayPaymentSummary[];
}

export interface User {
  id: string;
  phone: string;
  name: string | null;
  email: string | null;
  first_registered_at: string;
  last_registered_at: string;
  source: string | null;
  is_community_host: boolean;
  community_host_since: string | null;
  community_host_notes: string | null;
  notes?: string | null;
}

/** A member of the community host roster, with how much they've hosted. */
export interface CommunityHost {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  community_host_since: string | null;
  community_host_notes: string | null;
  sessions_hosted: number;
  membership_tier: string | null;
  /** The plan in force as shown: "Community host perk", "Pathfinder", … */
  membership_label?: string | null;
  membership_never_expires: boolean;
}

export type QuestionSummary =
  | { type: 'select' | 'radio'; counts: Record<string, number> }
  | { type: 'checkbox'; yes: number; no: number }
  | { type: 'text'; count: number; answers: string[] };

export interface SummaryCard {
  event: Event;
  totals: { pending: number; confirmed: number; cancelled: number };
  guild_member_count: number;
  host_count?: number; // confirmed community host seats; missing from workers deployed before it existed
  capacity_used: number;
  paid_so_far?: number;
  custom_question_summary: Record<string, QuestionSummary>;
}

export type UserCreditReason =
  | 'cancellation'
  | 'cancellation_reversal'
  | 'partial_cancellation'
  | 'registration_use'
  | 'guild_use'
  | 'admin_adjustment'
  | 'payment_expired_release'
  | 'guild_cancellation'
  | 'guild_cancellation_reversal';

export interface RegistrationRefundSummary {
  original_value_paise: number;
  credited_amount_inr: number;
  forfeited_amount_paise: number;
  manual_refunded_paise: number;
  razorpay_active_refunds_paise: number;
  razorpay_unrefunded_paise: number;
  remaining_ticket_value_paise: number;
  max_partial_razorpay_paise: number;
  max_full_razorpay_paise: number;
  max_manual_cash_paise: number;
  max_credit_inr: number;
  remaining_credits_on_cash_full_cancel_inr: number;
}

export interface ReplayClaimSummary {
  id: string;
  phone: string;
  is_purchaser: boolean;
}

export interface SeatCancellationRecord {
  id: string;
  registration_id: string;
  event_id: string;
  user_id: string | null;
  seats_before: number;
  seats_cancelled: number;
  seats_after: number;
  refund_mode: 'credit' | 'razorpay_refund' | 'manual_refund' | 'none';
  suggested_value_paise: number;
  credit_amount_inr: number;
  cash_refund_paise: number;
  forfeited_amount_paise: number;
  plus_ones_restored: number;
  promo_uses_restored: number;
  replay_passes_released: Array<{ id?: string; phone: string; is_purchaser: boolean }>;
  razorpay_refund_id: string | null;
  finance_transaction_id: string | null;
  refund_account_id: string | null;
  refund_method: FinancePaymentMethod | null;
  refunded_on: string | null;
  reason: string | null;
  created_by: string;
  created_at: string;
}

export interface PartialCancelPreview {
  seats_before: number;
  seats_to_cancel: number;
  seats_after: number;
  pricing_source: 'snapshot' | 'reconstructed' | 'pro_rata';
  suggested_refund_paise: number;
  remaining_seats_cost_paise: number;
  refund_summary: RegistrationRefundSummary;
  plus_ones_to_restore: number;
  promo_uses_to_restore: number;
  replay_claims: Array<ReplayClaimSummary & { selected: boolean }>;
  min_replay_claims_to_release: number;
  replay_selection_valid: boolean;
  default_splits: {
    razorpay_refund: { cash_refund_paise: number; credit_overflow_inr: number };
    manual_refund: { cash_refund_paise: number; credit_overflow_inr: number };
  };
}

export interface UserCreditEntry {
  id: string;
  user_id: string;
  amount: number;
  reason: UserCreditReason;
  registration_id: string | null;
  guild_member_id: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

export interface UserListItem extends User {
  credit_balance: number;
  booking_count?: number;
  latest_booking?: { event_name: string | null; event_date: string | null; seats: number; created_at: string } | null;
  next_booking?: { event_id: string; event_name: string | null; event_date: string | null; seats: number } | null;
  active_guild?: {
    id: string;
    tier: string;
    label: string;
    color: string | null;
    never_expires: boolean;
    is_host_perk: boolean;
    expires_at: string;
  } | null;
}

export interface UserPromoItem {
  id: string;
  user_id: string;
  remaining_uses: number;
  total_uses: number;
  max_event_price: number | null;
  expires_at: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

export interface UserDetail {
  user: User;
  credit_balance: number;
  credits: UserCreditEntry[];
  registrations?: Array<{
    id: string;
    event_id: string;
    seats: number;
    total_amount: number;
    discount_applied: string | null;
    payment_status: 'pending' | 'confirmed' | 'cancelled';
    payment_provider?: string | null;
    is_community_host?: boolean;
    created_at: string;
    events?: {
      id: string;
      name: string;
      date: string;
      end_date: string | null;
      is_all_day: boolean;
      ends_at: string;
      is_online?: boolean;
      venue_name: string | null;
    } | null;
  }>;
  guild_memberships?: Array<{
    id: string;
    tier: string;
    plan_id: string | null;
    amount: number;
    status: 'pending' | 'paid' | 'cancelled';
    starts_at: string;
    expires_at: string;
    never_expires: boolean;
    plus_ones_used: number;
    source: string | null;
    payment_provider?: string | null;
    created_at?: string | null;
    plan?: (import('./guildPlan').GuildPlan & { label?: string }) | null;
  }>;
  promos?: UserPromoItem[];
}

export interface OwnerSummaryRow {
  owner: string | null;
  total: number;
  with_owner: number;
  with_others: number;
  top_holders: Array<{ name: string; count: number }>;
  more_holders: number;
}

export type FinanceTransactionType = 'income' | 'expense' | 'transfer';
export type FinancePaymentMethod = 'upi' | 'cash' | 'bank_transfer' | 'card' | 'other';

export interface FinanceAccount {
  id: string;
  name: string;
  account_type: 'person' | 'organisation' | 'other';
  is_active: boolean;
  is_default: boolean;
  system_role?: 'razorpay_clearing' | 'primary_bank' | null;
  created_at: string;
  updated_at: string;
}

export interface FinanceCategory {
  id: string;
  name: string;
  transaction_type: 'income' | 'expense';
  is_active: boolean;
  created_at: string;
}

export interface FinanceTransaction {
  id: string;
  transaction_type: FinanceTransactionType;
  occurred_on: string;
  amount: number;
  title: string;
  category_id: string | null;
  from_account_id: string | null;
  to_account_id: string | null;
  payment_method: FinancePaymentMethod | null;
  event_id: string | null;
  registration_id: string | null;
  guild_member_id: string | null;
  corporate_event_id: string | null;
  game_id: string | null;
  notes: string | null;
  receipt_url: string | null;
  source:
    | 'manual'
    | 'registration'
    | 'guild'
    | 'payment_link'
    | 'import'
    | 'adjustment'
    | 'refund'
    | 'razorpay_fee'
    | 'razorpay_settlement'
    | 'razorpay_dispute';
  source_key: string | null;
  source_row: number | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  category?: Pick<FinanceCategory, 'id' | 'name' | 'transaction_type'> | null;
  from_account?: Pick<FinanceAccount, 'id' | 'name' | 'account_type'> | null;
  to_account?: Pick<FinanceAccount, 'id' | 'name' | 'account_type'> | null;
  event?: { id: string; name: string } | null;
  corporate_event?: { id: string; company_name: string; title: string | null } | null;
  game?: { id: string; title: string } | null;
}

export interface FinanceSummary {
  totals: {
    income: number;
    expenses: number;
    surplus: number;
    total_funds_held?: number;
    outstanding_credits: number | null;
  };
  account_balances: Array<FinanceAccount & { balance: number }>;
  category_spend: Array<{ category: string; amount: number }>;
  monthly: Array<{ month: string; income: number; expenses: number }>;
  event_profit: Array<{
    event_id: string;
    event_name: string;
    income: number;
    expenses: number;
    surplus: number;
  }>;
  untracked: {
    registrations: Array<{
      id: string;
      name: string;
      total_amount: number;
      event_id: string;
      created_at: string;
      events?: { name: string } | null;
    }>;
    guild_members: Array<{
      id: string;
      amount: number;
      tier: string;
      starts_at: string;
      users?: { name: string } | null;
    }>;
  };
  recent_transactions: FinanceTransaction[];
}

export type TournamentFormat =
  | 'tabletop_tour'
  | 'single_game_open'
  | 'round_robin'
  | 'king_of_the_hill'
  | 'open_play'
  | 'knockout';

export type SchedulingMode = 'upfront' | 'round_by_round' | 'ad_hoc';

export type TournamentStatus =
  | 'draft'
  | 'scheduled'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

export type ScoringType =
  | 'individual_vp'
  | 'individual_rank'
  | 'single_winner'
  | 'team_vp'
  | 'team_win_loss';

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

export interface NextRoundAvailability {
  available: boolean;
  label: string | null;
  reason?: string;
  is_final?: boolean;
}

export type EliminationStatus =
  | 'champion'
  | 'runner_up'
  | 'active'
  | 'losers_bracket'
  | 'eliminated';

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

export interface TournamentEventSummary {
  id: string;
  name: string;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  ends_at: string;
  venue_name: string | null;
}

export interface TournamentBase {
  id: string;
  event_id: string;
  name: string;
  format: TournamentFormat;
  status: TournamentStatus;
  config: TournamentConfig;
  schedule_seed: number | null;
  schedule_metrics: ScheduleMetrics | null;
  is_public: boolean;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TournamentListItem extends TournamentBase {
  event: TournamentEventSummary | null;
  game_count: number;
  active_player_count: number;
  rounds_total: number;
  rounds_completed: number;
  tables_total: number;
  tables_scored: number;
}

export interface TournamentGameRecord {
  id: string;
  tournament_id: string;
  game_id: string;
  copies: number;
  min_players: number;
  max_players: number;
  scoring_type: ScoringType;
  display_order: number;
  created_at: string;
  game: {
    id: string;
    title: string;
    player_count: string | null;
    max_players: number | null;
    complexity: string | null;
  };
  has_scored_tables: boolean;
}

export interface TournamentPlayerRecord {
  id: string;
  tournament_id: string;
  user_id: string | null;
  registration_id: string | null;
  seat_index: number | null;
  display_name: string;
  phone: string | null;
  source: string;
  is_active: boolean;
  seed?: number | null;
  created_at: string;
  updated_at: string;
  registration_status: string | null;
  is_community_host: boolean;
}

export interface TournamentTablePlayerRecord {
  id: string;
  table_id: string;
  round_id: string;
  player_id: string;
  display_name: string;
  is_active: boolean;
  is_community_host?: boolean;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  effective_vp: number | null;
  table_rank: number | null;
  bonus_awarded: boolean;
  round_score: number | null;
}

export interface TournamentTableRecord {
  id: string;
  tournament_id: string;
  round_id: string;
  round_number: number;
  tournament_game_id: string;
  game_id: string;
  game_title: string;
  scoring_type: ScoringType;
  table_number: number;
  copy_number: number;
  scored_at: string | null;
  scored_by: string | null;
  notes: string | null;
  meta?: TableMeta | null;
  players: TournamentTablePlayerRecord[];
}

export interface TournamentRoundRecord {
  id: string;
  tournament_id: string;
  round_number: number;
  status: string;
  meta?: RoundMeta | null;
  tables_total: number;
  tables_scored: number;
  tables: TournamentTableRecord[];
}

export interface ManualPaymentLink {
  id: string;
  title: string;
  amount_paise: number;
  currency: string;
  category_id: string;
  event_id: string | null;
  corporate_event_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  notes: string | null;
  status: 'pending' | 'paid' | 'expired' | 'cancelled';
  expires_at: string | null;
  razorpay_payment_link_id: string | null;
  razorpay_payment_link_url: string | null;
  razorpay_payment_id: string | null;
  convenience_fee_paise: number;
  paid_at: string | null;
  payment_method: FinancePaymentMethod | null;
  refund_status: 'refund_pending' | 'partial_refund' | 'full_refund' | null;
  refunded_amount_paise: number;
  finance_transaction_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  category?: { id: string; name: string; transaction_type: 'income' | 'expense' } | null;
  event?: { id: string; name: string } | null;
  corporate_event?: { id: string; company_name: string; title: string | null } | null;
  payment?: Pick<
    RazorpayPaymentSummary,
    | 'id'
    | 'razorpay_payment_id'
    | 'amount_paise'
    | 'convenience_fee_paise'
    | 'amount_refunded_paise'
    | 'status'
    | 'refund_status'
    | 'method'
    | 'vpa'
    | 'bank'
    | 'card_network'
    | 'card_last4'
    | 'acquirer_rrn'
    | 'captured_at'
  > | null;
}

export interface TournamentDetailPayload {
  tournament: TournamentBase;
  event: TournamentEventSummary | null;
  games: TournamentGameRecord[];
  players: TournamentPlayerRecord[];
  rounds: TournamentRoundRecord[];
  standings: StandingRow[];
  feasibility: FeasibilityResult;
  next_round?: NextRoundAvailability;
  undo_last_round_available?: boolean;
}

/** Where a player who joined a running Tabletop Tour was seated (worker `LateSeatingSummary`). */
export interface LateSeatingSummary {
  /** First round they were seated from; `null` when every round had already started. */
  from_round: number | null;
  players: Array<{
    player_id: string;
    display_name: string;
    seats: Array<{
      round_number: number;
      table_id: string;
      table_number: number;
      tournament_game_id: string;
      game_title: string;
    }>;
    /** Rounds from `from_round` on where every table was already full. */
    full_rounds: number[];
  }>;
}

/** Where a callout stands, and what to send back to dismiss it (worker `needs-you.ts`). */
export interface Need {
  key: string;
  seen_at: string | null;
  state: string;
  dismissed: { by: string; at: string } | null;
}

export type NeedCheck =
  | 'late_payments' | 'refunds' | 'disputes' | 'online_events' | 'enquiries' | 'corporate_followups'
  | 'instagram' | 'waitlist' | 'memberships' | 'drop_offs';

export interface NeedsYouFailedRefund {
  razorpay_refund_id: string;
  razorpay_payment_id: string;
  amount_paise: number;
  /** What can still go back: the failed amount, or less if part of the payment has been refunded since. */
  owed_paise: number;
  refundable_paise: number;
  created_at: string;
  name: string | null;
  phone: string | null;
  /** The event, Guild plan or payment link it was for. */
  item: string | null;
  method: string | null;
  acquirer_rrn: string | null;
  need?: Need;
}

/** A company that asked us for an event and hasn't had an answer. */
export interface NeedsYouEnquiry {
  id: string;
  company: string;
  team_size: number | null;
  preferred_month: string | null;
  venue: LeadVenue;
  budget_band: LeadBudget;
  created_at: string;
  need?: Need;
}

/** Every corporate follow-up that has fallen due, in one callout. */
export interface NeedsYouFollowUps {
  /** Only those that fell due since this was last dismissed. */
  count: number;
  /** The first three, longest overdue first. */
  companies: string[];
  oldest_due: string | null;
  need?: Need;
}

export interface NeedsYouMember {
  id: string;
  name: string | null;
  phone: string;
  plan_label: string;
  plan_color: string | null;
  expires_at: string;
  paid_at: string;
  renewed: boolean;
  need?: Need;
}

export interface NeedsYouLatePayment {
  id: string;
  need?: Need;
  /** The last try at refunding it, when that didn't go through. */
  failed_refund?: NeedsYouFailedRefund | null;
  razorpay_payment_id: string;
  amount_paise: number;
  convenience_fee_paise: number;
  method: string | null;
  acquirer_rrn: string | null;
  attention_reason: string | null;
  created_at: string;
  registration_id: string | null;
  guild_member_id: string | null;
  manual_link_id: string | null;
  event_capacity: number | null;
  event_taken: number | null;
  registrations?: {
    id: string;
    name: string;
    phone: string;
    seats: number;
    total_amount: number;
    payment_status: string;
    event_id: string;
    events?: { id: string; name: string; date: string; venue_name: string | null; capacity: number } | null;
  } | null;
  guild_path_members?: {
    id: string;
    tier: string;
    amount: number;
    status: string;
    users?: { name: string | null; phone: string } | null;
  } | null;
  manual_payment_links?: {
    id: string;
    title: string;
    customer_name: string | null;
    customer_phone: string | null;
  } | null;
}

export interface NeedsYouWaitlistGroup {
  need?: Need;
  event_id: string;
  event_name: string;
  event_date: string;
  is_full: boolean;
  spots_open: number;
  count: number;
  total_seats: number;
  entries: Array<{
    id: string;
    name: string | null;
    phone: string;
    email: string | null;
    seats: number;
    waitlist_at: string;
    created_at: string;
  }>;
  suggested_event: { id: string; name: string; date: string } | null;
}

export interface NeedsYouDropOffGroup {
  event_id: string;
  event_name: string;
  event_date: string;
  is_full: boolean;
  /** Everyone who dropped off this event. */
  count: number;
  checkout_count?: number;
  /** Only those since it was last dismissed. */
  fresh_count?: number;
  fresh_checkout_count?: number;
  need?: Need;
  leads: Array<{
    id: string;
    name: string | null;
    phone: string;
    seats: number | null;
    last_step: string | null;
    created_at: string;
  }>;
  suggested_event: { id: string; name: string; date: string } | null;
}

export interface LatestBookingItem {
  kind: 'registration' | 'guild';
  id: string;
  name: string;
  seats: number | null;
  amount: number;
  event_name: string;
  discount_applied: string | null;
  is_community_host: boolean;
  payment_provider: string | null;
  created_at: string;
}

export interface EndingGuildMember {
  id: string;
  user_id: string;
  user_name: string | null;
  user_phone: string;
  tier: string;
  plan_label: string;
  plan_color: string | null;
  expires_at: string;
}

export interface NeedsYouOnlineEvents {
  /** Invites have stopped while an online event is coming up. */
  calendar_disconnected: boolean;
  calendar_need?: Need | null;
  events: Array<{
    need?: Need;
    event_id: string;
    event_name: string;
    event_date: string;
    problem: 'no_link' | 'invites_failing';
    seats: number;
    detail: string | null;
  }>;
}

export interface NeedsYouInstagramChats {
  count: number;
  oldest_since: string;
  /** Up to three usernames, longest wait first. */
  names: string[];
  need?: Need;
}

export interface AdminSummaryResponse {
  upcoming: SummaryCard[];
  past: SummaryCard[];
  pending_guild_count?: number;
  pending_registration_count?: number;
  needs_you?: {
    total: number;
    late_payments: NeedsYouLatePayment[];
    failed_refunds?: NeedsYouFailedRefund[];
    disputes: Array<RazorpayDisputeSummary & { need?: Need }>;
    enquiries?: NeedsYouEnquiry[];
    corporate_follow_ups?: NeedsYouFollowUps | null;
    new_members?: NeedsYouMember[];
    waitlist_groups?: NeedsYouWaitlistGroup[];
    drop_off_groups: NeedsYouDropOffGroup[];
    /** Instagram chats the bot left for a person. Null when nobody is waiting. */
    instagram_chats?: NeedsYouInstagramChats | null;
    /** Online events people couldn't join as things stand. Null when all is well. */
    online_events?: NeedsYouOnlineEvents | null;
    /** Lists that didn't load, so an empty one isn't taken for "all clear". */
    unchecked?: NeedCheck[];
    rooms: { events: number; people: number; money: number };
  };
  latest_bookings?: LatestBookingItem[];
  ending_guild_members?: EndingGuildMember[];
  counts?: {
    users_total: number;
    active_guild_paid: number;
    community_hosts: number;
    open_drop_offs: number;
    waitlist_count: number;
    unused_giveaways: number;
    total_games: number;
    games_out: number;
  };
}

export interface UnifiedPaymentItem {
  id: string;
  kind: 'payment' | 'refund' | 'dispute' | 'unpaid_link';
  razorpay_payment_id: string | null;
  razorpay_refund_id?: string | null;
  razorpay_dispute_id?: string | null;
  payment_order_id?: string | null;
  manual_link_id?: string | null;
  created_at: string;
  who: string;
  phone: string | null;
  for_label: string;
  amount_paise: number;
  convenience_fee_paise: number;
  how: string;
  status_key: 'held' | 'paid' | 'not_paid' | 'refunded' | 'chargeback' | 'failed';
  status_label: string;
  needs_attention: boolean;
  attention_reason: string | null;
  acquirer_rrn: string | null;
  payment_link_url?: string | null;
  expires_at?: string | null;
  respond_by?: string | null;
  registration_id?: string | null;
  guild_member_id?: string | null;
  event_id?: string | null;
  event_name?: string | null;
  event_date?: string | null;
  event_capacity?: number | null;
  event_taken?: number | null;
}

export interface PaymentDetailResponse {
  payment: RazorpayPaymentSummary & {
    registration_id?: string | null;
    guild_member_id?: string | null;
    manual_link_id?: string | null;
    registrations?: (NonNullable<RazorpayPaymentSummary['registrations']> & {
      email?: string | null;
      created_at?: string;
      events?: { id: string; name: string; date: string; venue_name: string | null; capacity: number } | null;
    }) | null;
    guild_path_members?: (NonNullable<RazorpayPaymentSummary['guild_path_members']> & {
      starts_at?: string;
      expires_at?: string;
      users?: { id: string; name: string | null; phone: string; email?: string | null } | null;
    }) | null;
    manual_payment_links?: (NonNullable<RazorpayPaymentSummary['manual_payment_links']> & {
      amount_paise?: number;
      customer_email?: string | null;
      status?: string;
    }) | null;
  };
  order: PaymentOrderSummary | null;
  refunds: RazorpayRefundSummary[];
  disputes: RazorpayDisputeSummary[];
  event_taken: number | null;
  event_capacity: number | null;
}
