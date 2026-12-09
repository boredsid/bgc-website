import type { Env } from './index';
import { getSupabase } from './supabase';
import { jsonResponse } from './validation';
import {
  isScoringType,
  isTournamentFormat,
  type BracketFeedTarget,
  type BracketKind,
  type EliminationStatus,
  type PlayerMovement,
  type RoundByeEntry,
  type RoundMeta,
  type RoundScoreSummary,
  type RuntimeRound,
  type RuntimeTable,
  type SchedulingMode,
  type ScoringType,
  type StandingRow,
  type TableMeta,
  type TournamentConfig,
  type TournamentFormat,
  type TournamentGameInput,
  type TournamentPlayerInput,
} from './tournaments/types';
import {
  roundScoreValue,
  type StandingsScoreRecord,
} from './tournaments/scoring';
import { getFormatPlugin } from './tournaments/formats';

type SupabaseClient = ReturnType<typeof getSupabase>;

const PUBLIC_TOURNAMENT_STATUSES = ['scheduled', 'in_progress', 'completed'] as const;
type PublicTournamentStatus = (typeof PUBLIC_TOURNAMENT_STATUSES)[number];

const STATUS_PRIORITY: Readonly<Record<PublicTournamentStatus, number>> = {
  in_progress: 0,
  scheduled: 1,
  completed: 2,
};

export interface PublicLeaderboardEvent {
  name: string;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  venue_name: string | null;
}

export interface PublicTournamentSummary {
  id: string;
  name: string;
  format: TournamentFormat;
  status: 'scheduled' | 'in_progress' | 'completed';
  updated_at: string;
  event: PublicLeaderboardEvent | null;
  player_count: number;
  rounds_total: number;
  rounds_completed: number;
  tables_total: number;
  tables_scored: number;
}

export interface PublicFormatMeta {
  scheduling_mode: SchedulingMode;
  scoring_mode?: 'normalized' | 'match_points' | 'win_points';
  rounds_configured?: number;
  include_final_table?: boolean;
  double_round_robin?: boolean;
  ranking_mode?: 'final_table_position' | 'cumulative_points';
  promote_count?: number;
  relegate_count?: number;
  best_k_games?: number | null;
  min_games_to_qualify?: number;
  allow_repeat_games?: boolean;
  bracket_type?: 'single_elimination' | 'double_elimination';
  pod_size?: number;
  advance_per_table?: number;
  third_place_match?: boolean;
  bracket_reset?: boolean;
}

export interface PublicRoundBye {
  player_id: string;
  display_name: string;
  bracket?: 'winners' | 'losers';
  target_match_id?: string;
  target_slot?: number;
  reason?: string;
}

export interface PublicPlayerRoundSlot {
  round_number: number;
  round_label?: string | null;
  table_number: number;
  copy_number: number;
  game_title: string;
  scoring_type: ScoringType;
  scored: boolean;
  table_rank: number | null;
  round_score: number | null;
  bonus_awarded: boolean;
  is_table_win: boolean;
  counted?: boolean;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  tablemates: string[];
}

export interface PublicStandingRow {
  rank: number;
  player_id: string;
  display_name: string;
  total_score: number;
  rounds_played: number;
  table_wins: number;
  highest_round_score: number;
  bonus_count: number;
  rounds: PublicPlayerRoundSlot[];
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

export interface PublicRoundTablePlayer {
  player_id: string;
  display_name: string;
  table_rank: number | null;
  round_score: number | null;
  bonus_awarded: boolean;
  is_winner: boolean | null;
  raw_vp: number | null;
  team_label: string | null;
}

export interface PublicRoundTable {
  table_number: number;
  copy_number: number;
  game_title: string;
  scoring_type: ScoringType;
  scored: boolean;
  meta: TableMeta | null;
  players: PublicRoundTablePlayer[];
}

export interface PublicRoundOverview {
  round_number: number;
  status: 'pending' | 'in_progress' | 'completed';
  meta: RoundMeta | null;
  byes: PublicRoundBye[];
  tables: PublicRoundTable[];
}

export interface PublicTournamentLeaderboard {
  id: string;
  name: string;
  format: TournamentFormat;
  format_meta: PublicFormatMeta;
  status: 'scheduled' | 'in_progress' | 'completed';
  updated_at: string;
  event: PublicLeaderboardEvent | null;
  rounds_total: number;
  rounds_completed: number;
  tables_total: number;
  tables_scored: number;
  standings: PublicStandingRow[];
  rounds: PublicRoundOverview[];
}

interface NormalizedTournamentHeader {
  id: string;
  name: string;
  format: TournamentFormat;
  status: PublicTournamentStatus;
  config: TournamentConfig;
  created_at: string;
  updated_at: string;
  event: PublicLeaderboardEvent | null;
}

const VALID_PLAYER_MOVEMENTS: ReadonlySet<string> = new Set<PlayerMovement>([
  'promoted',
  'relegated',
  'stayed',
  'new',
]);

const VALID_BRACKET_KINDS: ReadonlySet<string> = new Set<BracketKind>([
  'winners',
  'losers',
  'grand_final',
  'grand_final_reset',
  'third_place',
  'pods',
]);

export function extractPublicFormatMeta(
  format: TournamentFormat,
  rawConfig: unknown,
): PublicFormatMeta {
  switch (format) {
    case 'tabletop_tour': {
      const plugin = getFormatPlugin('tabletop_tour');
      return {
        scheduling_mode: plugin.schedulingMode,
      };
    }
    case 'single_game_open': {
      const plugin = getFormatPlugin('single_game_open');
      const cfg = plugin.normalizeConfig(rawConfig);
      return {
        scheduling_mode: plugin.schedulingMode,
        rounds_configured: cfg.rounds,
        include_final_table: cfg.include_final_table,
      };
    }
    case 'round_robin': {
      const plugin = getFormatPlugin('round_robin');
      const cfg = plugin.normalizeConfig(rawConfig);
      return {
        scheduling_mode: plugin.schedulingMode,
        scoring_mode: cfg.scoring_mode,
        double_round_robin: cfg.double_round_robin,
      };
    }
    case 'king_of_the_hill': {
      const plugin = getFormatPlugin('king_of_the_hill');
      const cfg = plugin.normalizeConfig(rawConfig);
      return {
        scheduling_mode: plugin.schedulingMode,
        rounds_configured: cfg.rounds,
        ranking_mode: cfg.ranking_mode,
        promote_count: cfg.promote_count,
        relegate_count: cfg.relegate_count,
      };
    }
    case 'open_play': {
      const plugin = getFormatPlugin('open_play');
      const cfg = plugin.normalizeConfig(rawConfig);
      return {
        scheduling_mode: plugin.schedulingMode,
        scoring_mode: cfg.scoring_mode,
        best_k_games: cfg.best_k_games,
        min_games_to_qualify: cfg.min_games_to_qualify,
        allow_repeat_games: cfg.allow_repeat_games,
      };
    }
    case 'knockout': {
      const plugin = getFormatPlugin('knockout');
      const cfg = plugin.normalizeConfig(rawConfig);
      return {
        scheduling_mode: plugin.schedulingMode,
        bracket_type: cfg.bracket_type,
        pod_size: cfg.pod_size,
        advance_per_table: cfg.advance_per_table,
        third_place_match: cfg.third_place_match,
        bracket_reset: cfg.bracket_reset,
      };
    }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeBracketFeedTarget(raw: unknown): BracketFeedTarget | null | undefined {
  if (raw === null) return null;
  if (!isPlainRecord(raw)) return undefined;
  if (typeof raw.match_id !== 'string' || typeof raw.slot !== 'number' || !Number.isFinite(raw.slot)) {
    return undefined;
  }
  return {
    match_id: raw.match_id,
    slot: raw.slot,
  };
}

function sanitizeRoundMeta(raw: unknown): RoundMeta | null {
  if (!isPlainRecord(raw)) return null;
  const out: RoundMeta = {};
  if (typeof raw.label === 'string') out.label = raw.label;
  if (typeof raw.is_final === 'boolean') out.is_final = raw.is_final;
  if (typeof raw.logical_round === 'number' && Number.isFinite(raw.logical_round)) {
    out.logical_round = raw.logical_round;
  }
  if (typeof raw.wave === 'number' && Number.isFinite(raw.wave)) {
    out.wave = raw.wave;
  }
  if (Array.isArray(raw.byes)) {
    const byes: RoundByeEntry[] = [];
    for (const item of raw.byes) {
      if (!isPlainRecord(item) || typeof item.player_id !== 'string' || !item.player_id) continue;
      const entry: RoundByeEntry = { player_id: item.player_id };
      if (item.bracket === 'winners' || item.bracket === 'losers') {
        entry.bracket = item.bracket;
      }
      if (typeof item.target_match_id === 'string') {
        entry.target_match_id = item.target_match_id;
      }
      if (typeof item.target_slot === 'number' && Number.isFinite(item.target_slot)) {
        entry.target_slot = item.target_slot;
      }
      if (typeof item.reason === 'string') {
        entry.reason = item.reason;
      }
      byes.push(entry);
    }
    out.byes = byes;
  }
  if (typeof raw.bracket_phase === 'string') out.bracket_phase = raw.bracket_phase;
  if (typeof raw.bracket_size === 'number' && Number.isFinite(raw.bracket_size)) {
    out.bracket_size = raw.bracket_size;
  }
  if (typeof raw.total_wb_rounds === 'number' && Number.isFinite(raw.total_wb_rounds)) {
    out.total_wb_rounds = raw.total_wb_rounds;
  }
  if (typeof raw.played_at === 'string') out.played_at = raw.played_at;

  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeTableMeta(raw: unknown): TableMeta | null {
  if (!isPlainRecord(raw)) return null;
  const out: TableMeta = {};
  if (typeof raw.is_hill === 'boolean') out.is_hill = raw.is_hill;
  if (isPlainRecord(raw.movements)) {
    const movements: Record<string, PlayerMovement> = {};
    for (const [playerId, mv] of Object.entries(raw.movements)) {
      if (typeof mv === 'string' && VALID_PLAYER_MOVEMENTS.has(mv)) {
        movements[playerId] = mv as PlayerMovement;
      }
    }
    out.movements = movements;
  }
  if (typeof raw.bracket === 'string' && VALID_BRACKET_KINDS.has(raw.bracket)) {
    out.bracket = raw.bracket as BracketKind;
  }
  if (typeof raw.match_id === 'string') out.match_id = raw.match_id;
  if (typeof raw.match_index === 'number' && Number.isFinite(raw.match_index)) {
    out.match_index = raw.match_index;
  }
  if (typeof raw.bracket_round === 'number' && Number.isFinite(raw.bracket_round)) {
    out.bracket_round = raw.bracket_round;
  }
  const winnerFeed = sanitizeBracketFeedTarget(raw.feeds_winner_to);
  if (winnerFeed !== undefined) out.feeds_winner_to = winnerFeed;
  const loserFeed = sanitizeBracketFeedTarget(raw.feeds_loser_to);
  if (loserFeed !== undefined) out.feeds_loser_to = loserFeed;
  if (typeof raw.advances_count === 'number' && Number.isFinite(raw.advances_count)) {
    out.advances_count = raw.advances_count;
  }
  if (typeof raw.physical_table === 'number' && Number.isFinite(raw.physical_table)) {
    out.physical_table = raw.physical_table;
  }
  if (typeof raw.wave === 'number' && Number.isFinite(raw.wave)) {
    out.wave = raw.wave;
  }
  if (Array.isArray(raw.slot_order)) {
    out.slot_order = raw.slot_order.filter((id): id is string => typeof id === 'string');
  }

  return Object.keys(out).length > 0 ? out : null;
}

function computeFormatStandings(
  format: TournamentFormat,
  config: TournamentConfig,
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
  rounds: readonly RuntimeRound[],
  scoreRecords: readonly StandingsScoreRecord[],
): StandingRow[] {
  switch (format) {
    case 'tabletop_tour': {
      const plugin = getFormatPlugin('tabletop_tour');
      return plugin.computeStandings({
        games,
        players,
        rounds,
        config: plugin.normalizeConfig(config),
        scoreRecords,
      });
    }
    case 'single_game_open': {
      const plugin = getFormatPlugin('single_game_open');
      return plugin.computeStandings({
        games,
        players,
        rounds,
        config: plugin.normalizeConfig(config),
        scoreRecords,
      });
    }
    case 'round_robin': {
      const plugin = getFormatPlugin('round_robin');
      return plugin.computeStandings({
        games,
        players,
        rounds,
        config: plugin.normalizeConfig(config),
        scoreRecords,
      });
    }
    case 'king_of_the_hill': {
      const plugin = getFormatPlugin('king_of_the_hill');
      return plugin.computeStandings({
        games,
        players,
        rounds,
        config: plugin.normalizeConfig(config),
        scoreRecords,
      });
    }
    case 'open_play': {
      const plugin = getFormatPlugin('open_play');
      return plugin.computeStandings({
        games,
        players,
        rounds,
        config: plugin.normalizeConfig(config),
        scoreRecords,
      });
    }
    case 'knockout': {
      const plugin = getFormatPlugin('knockout');
      return plugin.computeStandings({
        games,
        players,
        rounds,
        config: plugin.normalizeConfig(config),
        scoreRecords,
      });
    }
  }
}

function isPublicTournamentStatus(value: unknown): value is PublicTournamentStatus {
  return (
    typeof value === 'string' &&
    (PUBLIC_TOURNAMENT_STATUSES as readonly string[]).includes(value)
  );
}

function unwrapRelation<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function normalizePublicEvent(raw: unknown): PublicLeaderboardEvent | null {
  const rel = unwrapRelation(
    raw as Record<string, unknown> | Array<Record<string, unknown>> | null | undefined,
  );
  if (!rel || typeof rel !== 'object') return null;
  if (typeof rel.name !== 'string' || typeof rel.date !== 'string') return null;
  return {
    name: rel.name,
    date: rel.date,
    end_date: typeof rel.end_date === 'string' ? rel.end_date : null,
    is_all_day: Boolean(rel.is_all_day),
    venue_name: typeof rel.venue_name === 'string' ? rel.venue_name : null,
  };
}

function normalizeTournamentHeader(
  row: Record<string, unknown>,
): NormalizedTournamentHeader | null {
  if (!row.is_public || !isPublicTournamentStatus(row.status)) {
    return null;
  }
  const format: TournamentFormat = isTournamentFormat(row.format) ? row.format : 'tabletop_tour';
  const plugin = getFormatPlugin(format);
  return {
    id: String(row.id),
    name: String(row.name),
    format,
    status: row.status,
    config: plugin.normalizeConfig(row.config),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    event: normalizePublicEvent(row.event),
  };
}

function compareTournamentHeaders(
  a: NormalizedTournamentHeader,
  b: NormalizedTournamentHeader,
): number {
  const statusDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
  if (statusDiff !== 0) return statusDiff;

  const aPrimary = parseTimestamp(a.event?.date) ?? parseTimestamp(a.created_at) ?? 0;
  const bPrimary = parseTimestamp(b.event?.date) ?? parseTimestamp(b.created_at) ?? 0;
  if (aPrimary !== bPrimary) return bPrimary - aPrimary;

  const aCreated = parseTimestamp(a.created_at) ?? 0;
  const bCreated = parseTimestamp(b.created_at) ?? 0;
  if (aCreated !== bCreated) return bCreated - aCreated;

  return a.id.localeCompare(b.id);
}

function compareDisplayNames(a: string, b: string): number {
  const ci = a.localeCompare(b, undefined, { sensitivity: 'base' });
  if (ci !== 0) return ci;
  return a.localeCompare(b);
}

interface InternalTableInfo {
  id: string;
  round_id: string;
  round_number: number;
  tournament_game_id: string;
  game_title: string;
  scoring_type: ScoringType;
  table_number: number;
  copy_number: number;
  scored: boolean;
  meta: TableMeta | null;
}

interface InternalTablePlayer {
  round_id: string;
  table_id: string;
  player_id: string;
  display_name: string;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  effective_vp: number | null;
  table_rank: number | null;
  bonus_awarded: boolean;
  round_score: number | null;
}

async function loadPublicTournamentLeaderboard(
  supabase: SupabaseClient,
  header: NormalizedTournamentHeader,
): Promise<PublicTournamentLeaderboard> {
  const tournamentId = header.id;

  const [gamesRes, playersRes, roundsRes, tablesRes, tablePlayersRes] = await Promise.all([
    supabase
      .from('tournament_games')
      .select('id, game_id, copies, min_players, max_players, scoring_type, display_order, game:games(title)')
      .eq('tournament_id', tournamentId),
    supabase
      .from('tournament_players')
      .select('id, display_name, is_active, seed')
      .eq('tournament_id', tournamentId),
    supabase
      .from('tournament_rounds')
      .select('id, round_number, status, meta')
      .eq('tournament_id', tournamentId)
      .order('round_number', { ascending: true }),
    supabase
      .from('tournament_tables')
      .select('id, round_id, tournament_game_id, table_number, copy_number, scored_at, meta')
      .eq('tournament_id', tournamentId)
      .order('table_number', { ascending: true }),
    supabase
      .from('tournament_table_players')
      .select(
        'round_id, table_id, player_id, raw_vp, manual_rank, is_winner, team_label, effective_vp, table_rank, bonus_awarded, round_score',
      )
      .eq('tournament_id', tournamentId),
  ]);

  if (gamesRes.error) throw new Error(gamesRes.error.message || 'Failed to load tournament games');
  if (playersRes.error) throw new Error(playersRes.error.message || 'Failed to load tournament players');
  if (roundsRes.error) throw new Error(roundsRes.error.message || 'Failed to load tournament rounds');
  if (tablesRes.error) throw new Error(tablesRes.error.message || 'Failed to load tournament tables');
  if (tablePlayersRes.error) {
    throw new Error(tablePlayersRes.error.message || 'Failed to load table players');
  }

  const gameById = new Map<string, TournamentGameInput>();
  const games: TournamentGameInput[] = [];
  for (const row of (gamesRes.data || []) as Array<Record<string, unknown>>) {
    const gameRel = unwrapRelation(
      row.game as { title?: unknown } | Array<{ title?: unknown }> | null,
    );
    const title =
      typeof gameRel?.title === 'string' && gameRel.title.trim().length > 0
        ? gameRel.title
        : 'Unknown game';
    const scoringType: ScoringType = isScoringType(row.scoring_type)
      ? row.scoring_type
      : 'individual_vp';
    const copies = toNumberOrNull(row.copies) ?? 1;
    const minPlayers = toNumberOrNull(row.min_players) ?? 2;
    const maxPlayers = toNumberOrNull(row.max_players) ?? Math.max(4, minPlayers);
    const displayOrder = toNumberOrNull(row.display_order) ?? 0;
    const gameInput: TournamentGameInput = {
      id: String(row.id),
      game_id: row.game_id !== undefined && row.game_id !== null ? String(row.game_id) : '',
      title,
      copies,
      min_players: minPlayers,
      max_players: maxPlayers,
      scoring_type: scoringType,
      display_order: displayOrder,
    };
    gameById.set(gameInput.id, gameInput);
    games.push(gameInput);
  }
  games.sort((a, b) => a.display_order - b.display_order || a.id.localeCompare(b.id));

  const rawRounds = (roundsRes.data || []) as Array<Record<string, unknown>>;
  const rawTables = (tablesRes.data || []) as Array<Record<string, unknown>>;
  const rawPlayers = (playersRes.data || []) as Array<Record<string, unknown>>;
  const rawTablePlayers = (tablePlayersRes.data || []) as Array<Record<string, unknown>>;

  const roundNumberById = new Map<string, number>();
  const roundMetaById = new Map<string, RoundMeta | null>();
  const byePlayerIds = new Set<string>();
  for (const row of rawRounds) {
    const roundId = String(row.id);
    roundNumberById.set(roundId, Number(row.round_number));
    const roundMeta = sanitizeRoundMeta(row.meta);
    roundMetaById.set(roundId, roundMeta);
    for (const bye of roundMeta?.byes ?? []) {
      byePlayerIds.add(bye.player_id);
    }
  }

  const tableById = new Map<string, InternalTableInfo>();
  const tablesByRoundId = new Map<string, InternalTableInfo[]>();
  for (const row of rawTables) {
    const id = String(row.id);
    const roundId = String(row.round_id);
    const tournamentGameId = String(row.tournament_game_id);
    const game = gameById.get(tournamentGameId);
    const info: InternalTableInfo = {
      id,
      round_id: roundId,
      round_number: roundNumberById.get(roundId) ?? 0,
      tournament_game_id: tournamentGameId,
      game_title: game?.title ?? 'Unknown game',
      scoring_type: game?.scoring_type ?? 'individual_vp',
      table_number: Number(row.table_number),
      copy_number: Number(row.copy_number),
      scored: row.scored_at !== null && row.scored_at !== undefined,
      meta: sanitizeTableMeta(row.meta),
    };
    tableById.set(id, info);
    let list = tablesByRoundId.get(roundId);
    if (!list) {
      list = [];
      tablesByRoundId.set(roundId, list);
    }
    list.push(info);
  }

  for (const list of tablesByRoundId.values()) {
    list.sort((a, b) => a.table_number - b.table_number);
  }

  const playerById = new Map<
    string,
    { id: string; display_name: string; is_active: boolean; seed: number | null }
  >();
  for (const row of rawPlayers) {
    const id = String(row.id);
    playerById.set(id, {
      id,
      display_name: String(row.display_name),
      is_active: Boolean(row.is_active),
      seed: toNumberOrNull(row.seed),
    });
  }

  const seatedPlayerIds = new Set<string>();
  const tablePlayersByTableId = new Map<string, InternalTablePlayer[]>();
  const tablePlayersByPlayerId = new Map<string, InternalTablePlayer[]>();
  const scoreRecords: StandingsScoreRecord[] = [];

  for (const row of rawTablePlayers) {
    const playerId = String(row.player_id);
    const tableId = String(row.table_id);
    const roundId = String(row.round_id);
    const table = tableById.get(tableId);
    if (!table) continue;

    seatedPlayerIds.add(playerId);

    const player = playerById.get(playerId);
    const rawVp = toNumberOrNull(row.raw_vp);
    const manualRank = toNumberOrNull(row.manual_rank);
    const effectiveVp = toNumberOrNull(row.effective_vp);
    const tableRank = toNumberOrNull(row.table_rank);
    const roundScore = toNumberOrNull(row.round_score);
    const isWinner = typeof row.is_winner === 'boolean' ? row.is_winner : null;
    const teamLabel = typeof row.team_label === 'string' ? row.team_label : null;
    const bonusAwarded = Boolean(row.bonus_awarded);

    const tp: InternalTablePlayer = {
      round_id: roundId,
      table_id: tableId,
      player_id: playerId,
      display_name: player?.display_name ?? 'Unknown player',
      raw_vp: rawVp,
      manual_rank: manualRank,
      is_winner: isWinner,
      team_label: teamLabel,
      effective_vp: effectiveVp,
      table_rank: tableRank,
      bonus_awarded: bonusAwarded,
      round_score: roundScore !== null ? roundScoreValue(roundScore) : null,
    };

    let byTable = tablePlayersByTableId.get(tableId);
    if (!byTable) {
      byTable = [];
      tablePlayersByTableId.set(tableId, byTable);
    }
    byTable.push(tp);

    let byPlayer = tablePlayersByPlayerId.get(playerId);
    if (!byPlayer) {
      byPlayer = [];
      tablePlayersByPlayerId.set(playerId, byPlayer);
    }
    byPlayer.push(tp);

    if (roundScore !== null && tableRank !== null) {
      const roundMeta = roundMetaById.get(table.round_id);
      const record: StandingsScoreRecord = {
        player_id: playerId,
        round_number: table.round_number,
        table_id: tableId,
        table_number: table.table_number,
        tournament_game_id: table.tournament_game_id,
        game_title: table.game_title,
        scoring_type: table.scoring_type,
        table_rank: tableRank,
        round_score: roundScore,
        bonus_awarded: bonusAwarded,
        is_winner: isWinner,
        raw_vp: rawVp,
        manual_rank: manualRank,
        team_label: teamLabel,
      };
      if (roundMeta?.label !== undefined) {
        record.round_label = roundMeta.label;
      }
      scoreRecords.push(record);
    }
  }

  for (const [tableId, list] of tablePlayersByTableId.entries()) {
    const table = tableById.get(tableId);
    const slotOrder = !table?.scored ? table?.meta?.slot_order : undefined;
    const slotIndex =
      slotOrder && slotOrder.length > 0
        ? new Map(slotOrder.map((pid, idx) => [pid, idx]))
        : null;

    list.sort((a, b) => {
      if (slotIndex) {
        const ai = slotIndex.get(a.player_id);
        const bi = slotIndex.get(b.player_id);
        if (ai !== undefined && bi !== undefined && ai !== bi) return ai - bi;
        if (ai !== undefined && bi === undefined) return -1;
        if (ai === undefined && bi !== undefined) return 1;
      }
      if (a.table_rank !== null && b.table_rank !== null) {
        if (a.table_rank !== b.table_rank) return a.table_rank - b.table_rank;
      } else if (a.table_rank !== null) {
        return -1;
      } else if (b.table_rank !== null) {
        return 1;
      }
      const nameCmp = compareDisplayNames(a.display_name, b.display_name);
      if (nameCmp !== 0) return nameCmp;
      return a.player_id.localeCompare(b.player_id);
    });
  }

  const runtimeRounds: RuntimeRound[] = rawRounds
    .map((row) => {
      const roundId = String(row.id);
      const roundNumber = Number(row.round_number);
      const status: RuntimeRound['status'] =
        row.status === 'in_progress' || row.status === 'completed' ? row.status : 'pending';
      const meta = roundMetaById.get(roundId) ?? null;
      const tables: RuntimeTable[] = (tablesByRoundId.get(roundId) ?? []).map((table) => ({
        id: table.id,
        round_number: roundNumber,
        tournament_game_id: table.tournament_game_id,
        game_title: table.game_title,
        scoring_type: table.scoring_type,
        table_number: table.table_number,
        copy_number: table.copy_number,
        scored: table.scored,
        meta: table.meta,
        players: (tablePlayersByTableId.get(table.id) ?? []).map((tp) => ({
          player_id: tp.player_id,
          raw_vp: tp.raw_vp,
          manual_rank: tp.manual_rank,
          is_winner: tp.is_winner,
          team_label: tp.team_label,
          effective_vp: tp.effective_vp,
          table_rank: tp.table_rank,
          bonus_awarded: tp.bonus_awarded,
          round_score: tp.round_score,
        })),
      }));

      return {
        id: roundId,
        round_number: roundNumber,
        status,
        meta,
        tables,
      };
    })
    .sort((a, b) => a.round_number - b.round_number);

  const eligiblePlayers: TournamentPlayerInput[] = [];
  for (const player of playerById.values()) {
    if (player.is_active || seatedPlayerIds.has(player.id) || byePlayerIds.has(player.id)) {
      eligiblePlayers.push({
        id: player.id,
        display_name: player.display_name,
        is_active: player.is_active,
        seed: player.seed,
      });
    }
  }

  const computedStandings = computeFormatStandings(
    header.format,
    header.config,
    games,
    eligiblePlayers,
    runtimeRounds,
    scoreRecords,
  );

  const standings: PublicStandingRow[] = computedStandings.map((row) => {
    const scoreByTableId = new Map<string, RoundScoreSummary>();
    for (const rs of row.round_scores) {
      if (rs.table_id) {
        scoreByTableId.set(rs.table_id, rs);
      }
    }

    const playerAssignments = tablePlayersByPlayerId.get(row.player_id) ?? [];
    const slots: PublicPlayerRoundSlot[] = playerAssignments
      .map((assignment) => {
        const table = tableById.get(assignment.table_id)!;
        const roundMeta = roundMetaById.get(table.round_id) ?? null;
        const scoreSummary = scoreByTableId.get(assignment.table_id);
        const isScored = Boolean(scoreSummary);
        const tablemates = (tablePlayersByTableId.get(assignment.table_id) ?? [])
          .filter((other) => other.player_id !== row.player_id)
          .map((other) => other.display_name)
          .sort(compareDisplayNames);

        const slot: PublicPlayerRoundSlot = {
          round_number: table.round_number,
          table_number: table.table_number,
          copy_number: table.copy_number,
          game_title: table.game_title,
          scoring_type: table.scoring_type,
          scored: isScored,
          table_rank: isScored ? scoreSummary!.table_rank : null,
          round_score: isScored ? scoreSummary!.round_score : null,
          bonus_awarded: isScored ? scoreSummary!.bonus_awarded : false,
          is_table_win: isScored ? scoreSummary!.is_table_win : false,
          raw_vp: isScored ? assignment.raw_vp : null,
          manual_rank: isScored ? assignment.manual_rank : null,
          is_winner: isScored ? assignment.is_winner : null,
          team_label: isScored ? assignment.team_label : null,
          tablemates,
        };
        const roundLabel = roundMeta?.label ?? scoreSummary?.round_label ?? null;
        if (roundLabel !== null) {
          slot.round_label = roundLabel;
        }
        if (scoreSummary?.counted !== undefined) {
          slot.counted = scoreSummary.counted;
        }
        return slot;
      })
      .sort((a, b) => a.round_number - b.round_number || a.table_number - b.table_number);

    const publicRow: PublicStandingRow = {
      rank: row.rank,
      player_id: row.player_id,
      display_name: row.display_name,
      total_score: row.total_score,
      rounds_played: row.rounds_played,
      table_wins: row.table_wins,
      highest_round_score: row.highest_round_score,
      bonus_count: row.bonus_count,
      rounds: slots,
    };
    if (row.ties !== undefined) publicRow.ties = row.ties;
    if (row.losses !== undefined) publicRow.losses = row.losses;
    if (row.tiebreaker_value !== undefined) publicRow.tiebreaker_value = row.tiebreaker_value;
    if (row.tiebreaker_label !== undefined) publicRow.tiebreaker_label = row.tiebreaker_label;
    if (row.qualified !== undefined) publicRow.qualified = row.qualified;
    if (row.counted_round_numbers !== undefined) {
      publicRow.counted_round_numbers = row.counted_round_numbers;
    }
    if (row.current_table_number !== undefined) {
      publicRow.current_table_number = row.current_table_number;
    }
    if (row.elimination_status !== undefined) {
      publicRow.elimination_status = row.elimination_status;
    }
    if (row.eliminated_round_label !== undefined) {
      publicRow.eliminated_round_label = row.eliminated_round_label;
    }
    return publicRow;
  });

  const rounds: PublicRoundOverview[] = runtimeRounds.map((runtimeRound) => {
    const roundTables: PublicRoundTable[] = runtimeRound.tables.map((table) => {
      const players: PublicRoundTablePlayer[] = (
        tablePlayersByTableId.get(table.id) ?? []
      ).map((tp) => ({
        player_id: tp.player_id,
        display_name: tp.display_name,
        table_rank: tp.table_rank,
        round_score: tp.round_score,
        bonus_awarded: tp.bonus_awarded,
        is_winner: tp.is_winner,
        raw_vp: tp.raw_vp,
        team_label: tp.team_label,
      }));

      return {
        table_number: table.table_number,
        copy_number: table.copy_number,
        game_title: table.game_title,
        scoring_type: table.scoring_type,
        scored: table.scored,
        meta: table.meta,
        players,
      };
    });

    const byes: PublicRoundBye[] = (runtimeRound.meta?.byes ?? []).map((bye) => {
      const resolved: PublicRoundBye = {
        player_id: bye.player_id,
        display_name: playerById.get(bye.player_id)?.display_name ?? 'Unknown player',
      };
      if (bye.bracket !== undefined) resolved.bracket = bye.bracket;
      if (bye.target_match_id !== undefined) resolved.target_match_id = bye.target_match_id;
      if (bye.target_slot !== undefined) resolved.target_slot = bye.target_slot;
      if (bye.reason !== undefined) resolved.reason = bye.reason;
      return resolved;
    });

    return {
      round_number: runtimeRound.round_number,
      status: runtimeRound.status,
      meta: runtimeRound.meta,
      byes,
      tables: roundTables,
    };
  });

  const roundsTotal = rounds.length;
  const roundsCompleted = rounds.filter((r) => r.status === 'completed').length;
  let tablesTotal = 0;
  let tablesScored = 0;
  for (const r of rounds) {
    tablesTotal += r.tables.length;
    for (const t of r.tables) {
      if (t.scored) tablesScored++;
    }
  }

  return {
    id: header.id,
    name: header.name,
    format: header.format,
    format_meta: extractPublicFormatMeta(header.format, header.config),
    status: header.status,
    updated_at: header.updated_at,
    event: header.event,
    rounds_total: roundsTotal,
    rounds_completed: roundsCompleted,
    tables_total: tablesTotal,
    tables_scored: tablesScored,
    standings,
    rounds,
  };
}

// ---------------------------------------------------------------------------
// GET /api/leaderboard[?tournament=<uuid>]
// ---------------------------------------------------------------------------

export async function handleGetLeaderboard(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const requestedId = url.searchParams.get('tournament')?.trim() || null;

  const { data: rawTournaments, error: listError } = await supabase
    .from('tournaments')
    .select(
      'id, name, format, status, config, is_public, created_at, updated_at, event:events(name, date, end_date, is_all_day, venue_name)',
    )
    .eq('is_public', true)
    .in('status', [...PUBLIC_TOURNAMENT_STATUSES]);

  if (listError) {
    console.error('[leaderboard] list tournaments failed', listError);
    return jsonResponse({ error: 'Failed to load leaderboard' }, 500);
  }

  const headers: NormalizedTournamentHeader[] = [];
  for (const row of (rawTournaments || []) as Array<Record<string, unknown>>) {
    const normalized = normalizeTournamentHeader(row);
    if (normalized) headers.push(normalized);
  }

  headers.sort(compareTournamentHeaders);

  if (headers.length === 0) {
    if (requestedId) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ tournaments: [], tournament: null });
  }

  const selectedHeader = requestedId
    ? headers.find((h) => h.id === requestedId) ?? null
    : headers[0];

  if (requestedId && !selectedHeader) {
    return jsonResponse({ error: 'Tournament not found' }, 404);
  }

  const ids = headers.map((h) => h.id);

  try {
    const [playersRes, roundsRes, tablesRes, tournament] = await Promise.all([
      supabase
        .from('tournament_players')
        .select('tournament_id, is_active')
        .eq('is_active', true)
        .in('tournament_id', ids),
      supabase
        .from('tournament_rounds')
        .select('tournament_id, status')
        .in('tournament_id', ids),
      supabase
        .from('tournament_tables')
        .select('tournament_id, scored_at')
        .in('tournament_id', ids),
      selectedHeader
        ? loadPublicTournamentLeaderboard(supabase, selectedHeader)
        : Promise.resolve(null),
    ]);

    if (playersRes.error || roundsRes.error || tablesRes.error) {
      console.error('[leaderboard] list counts failed', {
        players: playersRes.error,
        rounds: roundsRes.error,
        tables: tablesRes.error,
      });
      return jsonResponse({ error: 'Failed to load leaderboard' }, 500);
    }

    const playerCount = new Map<string, number>();
    for (const r of (playersRes.data || []) as Array<{
      tournament_id: string;
      is_active?: boolean;
    }>) {
      if (r.is_active !== false) {
        playerCount.set(r.tournament_id, (playerCount.get(r.tournament_id) ?? 0) + 1);
      }
    }

    const roundsTotal = new Map<string, number>();
    const roundsCompleted = new Map<string, number>();
    for (const r of (roundsRes.data || []) as Array<{ tournament_id: string; status: string }>) {
      roundsTotal.set(r.tournament_id, (roundsTotal.get(r.tournament_id) ?? 0) + 1);
      if (r.status === 'completed') {
        roundsCompleted.set(r.tournament_id, (roundsCompleted.get(r.tournament_id) ?? 0) + 1);
      }
    }

    const tablesTotal = new Map<string, number>();
    const tablesScored = new Map<string, number>();
    for (const r of (tablesRes.data || []) as Array<{
      tournament_id: string;
      scored_at: string | null;
    }>) {
      tablesTotal.set(r.tournament_id, (tablesTotal.get(r.tournament_id) ?? 0) + 1);
      if (r.scored_at !== null && r.scored_at !== undefined) {
        tablesScored.set(r.tournament_id, (tablesScored.get(r.tournament_id) ?? 0) + 1);
      }
    }

    const tournaments: PublicTournamentSummary[] = headers.map((h) => ({
      id: h.id,
      name: h.name,
      format: h.format,
      status: h.status,
      updated_at: h.updated_at,
      event: h.event,
      player_count: playerCount.get(h.id) ?? 0,
      rounds_total: roundsTotal.get(h.id) ?? 0,
      rounds_completed: roundsCompleted.get(h.id) ?? 0,
      tables_total: tablesTotal.get(h.id) ?? 0,
      tables_scored: tablesScored.get(h.id) ?? 0,
    }));

    return jsonResponse({ tournaments, tournament });
  } catch (err) {
    console.error('[leaderboard] load failed', err);
    return jsonResponse({ error: 'Failed to load leaderboard' }, 500);
  }
}

// ---------------------------------------------------------------------------
// GET /api/leaderboard/:id
// ---------------------------------------------------------------------------

export async function handleGetTournamentLeaderboard(
  tournamentId: string,
  env: Env,
): Promise<Response> {
  const trimmedId = tournamentId.trim();
  if (!trimmedId) {
    return jsonResponse({ error: 'Tournament not found' }, 404);
  }

  const supabase = getSupabase(env);

  const { data: rawTournament, error } = await supabase
    .from('tournaments')
    .select(
      'id, name, format, status, config, is_public, created_at, updated_at, event:events(name, date, end_date, is_all_day, venue_name)',
    )
    .eq('id', trimmedId)
    .eq('is_public', true)
    .in('status', [...PUBLIC_TOURNAMENT_STATUSES])
    .maybeSingle();

  if (error) {
    if (error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    console.error('[leaderboard] get tournament failed', error);
    return jsonResponse({ error: 'Failed to load leaderboard' }, 500);
  }

  if (!rawTournament) {
    return jsonResponse({ error: 'Tournament not found' }, 404);
  }

  const header = normalizeTournamentHeader(rawTournament as Record<string, unknown>);
  if (!header) {
    return jsonResponse({ error: 'Tournament not found' }, 404);
  }

  try {
    const tournament = await loadPublicTournamentLeaderboard(supabase, header);
    return jsonResponse({ tournament });
  } catch (err) {
    console.error('[leaderboard] detail load failed', err);
    return jsonResponse({ error: 'Failed to load leaderboard' }, 500);
  }
}
