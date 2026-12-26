import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse, sanitizePhone } from '../validation';
import { toCsv } from './csv';
import {
  isScoringType,
  isTournamentFormat,
  isTournamentStatus,
  type FeasibilityResult,
  type NextRoundAvailability,
  type RoundMeta,
  type RuntimeRound,
  type RuntimeTable,
  type RuntimeTablePlayer,
  type ScheduleMetrics,
  type ScoreInputEntry,
  type ScoringType,
  type StandingRow,
  type TableMeta,
  type TournamentConfig,
  type TournamentFormat,
  type TournamentGameInput,
  type TournamentPlayerInput,
  type TournamentRuntimeState,
  type TournamentStatus,
} from '../tournaments/types';
import type { StandingsScoreRecord } from '../tournaments/scoring';
import { getFormatPlugin, openPlayPlugin } from '../tournaments/formats';
import {
  firstOpenRoundNumber,
  hasTournamentStarted,
  planLateSeating,
  type LateSeat,
  type LateSeatingPlan,
} from '../tournaments/late-seating';

type SupabaseClient = ReturnType<typeof getSupabase>;

const MAX_INT4 = 2_147_483_647;

export interface TournamentEventSummary {
  id: string;
  name: string;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  ends_at: string | null;
  venue_name: string | null;
  venue_area: string | null;
  is_published: boolean;
}

export interface TournamentRecord {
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

export interface TournamentListItem extends TournamentRecord {
  event: TournamentEventSummary | null;
  game_count: number;
  active_player_count: number;
  rounds_total: number;
  rounds_completed: number;
  tables_total: number;
  tables_scored: number;
}

export interface TournamentGameSummary {
  id: string;
  title: string;
  player_count: string | null;
  max_players: number | null;
  complexity: string | null;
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
  game: TournamentGameSummary | null;
  title: string;
  has_scored_tables: boolean;
}

export interface TournamentPlayerRecord {
  id: string;
  tournament_id: string;
  user_id: string | null;
  registration_id: string | null;
  seat_index: number;
  display_name: string;
  phone: string | null;
  source: 'registration' | 'walk_in';
  is_active: boolean;
  seed: number | null;
  created_at: string;
  updated_at: string;
  registration_status: string | null;
  is_community_host: boolean;
  registration: {
    payment_status: string;
    is_community_host: boolean | null;
  } | null;
  has_scores: boolean;
}

export interface TournamentTablePlayerRecord {
  id: string;
  tournament_id: string;
  round_id: string;
  table_id: string;
  player_id: string;
  display_name: string;
  is_active: boolean;
  is_community_host: boolean;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  effective_vp: number | null;
  table_rank: number | null;
  bonus_awarded: boolean;
  round_score: number | null;
  created_at: string;
  updated_at: string;
}

export interface TournamentTableRecord {
  id: string;
  tournament_id: string;
  round_id: string;
  round_number: number;
  tournament_game_id: string;
  game_id: string | null;
  game_title: string;
  scoring_type: ScoringType;
  table_number: number;
  copy_number: number;
  scored_at: string | null;
  scored_by: string | null;
  notes: string | null;
  meta: TableMeta | null;
  created_at: string;
  updated_at: string;
  players: TournamentTablePlayerRecord[];
}

export interface TournamentRoundRecord {
  id: string;
  tournament_id: string;
  round_number: number;
  status: 'pending' | 'in_progress' | 'completed';
  meta: RoundMeta | null;
  created_at: string;
  tables_total: number;
  tables_scored: number;
  tables: TournamentTableRecord[];
}

export interface TournamentDetailPayload {
  tournament: TournamentRecord;
  event: TournamentEventSummary | null;
  games: TournamentGameRecord[];
  players: TournamentPlayerRecord[];
  rounds: TournamentRoundRecord[];
  standings: StandingRow[];
  feasibility: FeasibilityResult;
  next_round: NextRoundAvailability;
  undo_last_round_available: boolean;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Safely coerces Postgres `numeric` columns (which may arrive as strings or numbers)
 * into finite JavaScript numbers or `null`.
 */
export function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Parses `games.player_count` strings like "2-4", "3–5", "2-6+", "4", "1-4"
 * into tournament table player bounds, clamping `min_players >= 2` and
 * `max_players >= min_players` with fallback `{ min_players: 2, max_players: 4 }`.
 */
export function parseGamePlayerBounds(
  playerCount: string | null | undefined,
  maxPlayers: number | null | undefined,
): { min_players: number; max_players: number } {
  const validMaxProp =
    typeof maxPlayers === 'number' && Number.isFinite(maxPlayers) && maxPlayers >= 2
      ? Math.trunc(maxPlayers)
      : null;

  if (typeof playerCount === 'string') {
    const trimmed = playerCount.trim();
    const rangeMatch = trimmed.match(/(\d+)\s*[-–—]\s*(\d+)/);
    if (rangeMatch) {
      const rawMin = parseInt(rangeMatch[1], 10);
      const rawMax = parseInt(rangeMatch[2], 10);
      const minPlayers = Math.max(2, rawMin);
      const maxP = Math.max(minPlayers, rawMax);
      return { min_players: minPlayers, max_players: maxP };
    }

    const singleMatch = trimmed.match(/(\d+)(\+)?/);
    if (singleMatch) {
      const raw = parseInt(singleMatch[1], 10);
      const hasPlus = Boolean(singleMatch[2]);
      const minPlayers = Math.max(2, raw);
      const maxP = hasPlus && validMaxProp !== null
        ? Math.max(minPlayers, validMaxProp)
        : minPlayers;
      return { min_players: minPlayers, max_players: maxP };
    }
  }

  return { min_players: 2, max_players: Math.max(2, validMaxProp ?? 4) };
}

function unwrapRelation<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function parseJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const parsed = await request.json().catch(() => null);
  return isPlainObject(parsed) ? parsed : null;
}

async function parseOptionalJsonObject(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  const text = await request.text();
  if (text.trim() === '') return { ok: true, body: {} };
  try {
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) return { ok: false };
    return { ok: true, body: parsed };
  } catch {
    return { ok: false };
  }
}

function randomInt4Seed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] & MAX_INT4;
}

function clampDisplayName(raw: unknown, maxLen: number): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const base = trimmed.length > 0 ? trimmed : 'Guest';
  return base.slice(0, maxLen);
}

function formatSeatDisplayName(rawName: unknown, seatIndex: number): string {
  if (seatIndex <= 1) return clampDisplayName(rawName, 120);
  const suffix = ` +${seatIndex - 1}`;
  return `${clampDisplayName(rawName, 120 - suffix.length)}${suffix}`;
}

function normalizeTournamentRow(row: Record<string, unknown>): TournamentRecord {
  const format: TournamentFormat = isTournamentFormat(row.format) ? row.format : 'tabletop_tour';
  const status: TournamentStatus = isTournamentStatus(row.status) ? row.status : 'draft';
  const plugin = getFormatPlugin(format);
  return {
    id: String(row.id),
    event_id: String(row.event_id),
    name: String(row.name),
    format,
    status,
    config: plugin.normalizeConfig(row.config),
    schedule_seed: toNumberOrNull(row.schedule_seed),
    schedule_metrics: (row.schedule_metrics as ScheduleMetrics | null) ?? null,
    is_public: Boolean(row.is_public),
    notes: typeof row.notes === 'string' ? row.notes : null,
    created_by: typeof row.created_by === 'string' ? row.created_by : null,
    updated_by: typeof row.updated_by === 'string' ? row.updated_by : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function normalizeTournamentGameRow(
  row: Record<string, unknown>,
  hasScoredTables: boolean,
): TournamentGameRecord {
  const game = unwrapRelation(row.game as TournamentGameSummary | TournamentGameSummary[] | null);
  const scoringType: ScoringType = isScoringType(row.scoring_type)
    ? row.scoring_type
    : 'individual_vp';
  return {
    id: String(row.id),
    tournament_id: String(row.tournament_id),
    game_id: String(row.game_id),
    copies: Number(row.copies),
    min_players: Number(row.min_players),
    max_players: Number(row.max_players),
    scoring_type: scoringType,
    display_order: Number(row.display_order ?? 0),
    created_at: String(row.created_at),
    game,
    title: game?.title ?? 'Unknown game',
    has_scored_tables: hasScoredTables,
  };
}

function normalizeSeedOrNull(value: unknown): number | null {
  const n = toNumberOrNull(value);
  return n !== null && Number.isInteger(n) && n >= 1 ? n : null;
}

function resolvePlayerIsHost(
  seatIndex: number,
  reg: { is_community_host?: boolean | null } | null,
  user: { is_community_host?: boolean | null } | null,
): boolean {
  return (seatIndex === 1 && reg?.is_community_host === true) || user?.is_community_host === true;
}

function normalizeTournamentPlayerRow(
  row: Record<string, unknown>,
  hasScores: boolean,
): TournamentPlayerRecord {
  const reg = unwrapRelation(
    row.registration as
      | { payment_status: string; is_community_host: boolean | null }
      | Array<{ payment_status: string; is_community_host: boolean | null }>
      | null,
  );
  const user = unwrapRelation(
    row.user as
      | { is_community_host: boolean | null }
      | Array<{ is_community_host: boolean | null }>
      | null,
  );
  const seatIndex = Number(row.seat_index ?? 1);
  return {
    id: String(row.id),
    tournament_id: String(row.tournament_id),
    user_id: typeof row.user_id === 'string' ? row.user_id : null,
    registration_id: typeof row.registration_id === 'string' ? row.registration_id : null,
    seat_index: seatIndex,
    display_name: String(row.display_name),
    phone: typeof row.phone === 'string' ? row.phone : null,
    source: row.source === 'walk_in' ? 'walk_in' : 'registration',
    is_active: Boolean(row.is_active),
    seed: normalizeSeedOrNull(row.seed),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    registration_status: reg ? String(reg.payment_status) : null,
    is_community_host: resolvePlayerIsHost(seatIndex, reg, user),
    registration: reg
      ? {
          payment_status: String(reg.payment_status),
          is_community_host:
            typeof reg.is_community_host === 'boolean' ? reg.is_community_host : null,
        }
      : null,
    has_scores: hasScores,
  };
}

function toGameInputs(games: readonly TournamentGameRecord[]): TournamentGameInput[] {
  return games.map((g) => ({
    id: g.id,
    game_id: g.game_id,
    title: g.title,
    copies: g.copies,
    min_players: g.min_players,
    max_players: g.max_players,
    scoring_type: g.scoring_type,
    display_order: g.display_order,
  }));
}

function toPlayerInputs(players: readonly TournamentPlayerRecord[]): TournamentPlayerInput[] {
  return players.map((p) => ({
    id: p.id,
    display_name: p.display_name,
    is_active: p.is_active,
    user_id: p.user_id,
    seed: p.seed,
    is_community_host: p.is_community_host,
  }));
}

function buildRuntimeState(
  tournament: TournamentRecord,
  games: readonly TournamentGameRecord[],
  players: readonly TournamentPlayerRecord[],
  rounds: readonly TournamentRoundRecord[],
): TournamentRuntimeState {
  const runtimeRounds: RuntimeRound[] = rounds.map((r) => ({
    id: r.id,
    round_number: r.round_number,
    status: r.status,
    meta: r.meta,
    tables: r.tables.map(
      (t): RuntimeTable => ({
        id: t.id,
        round_number: t.round_number,
        tournament_game_id: t.tournament_game_id,
        game_title: t.game_title,
        scoring_type: t.scoring_type,
        table_number: t.table_number,
        copy_number: t.copy_number,
        scored: t.scored_at !== null,
        meta: t.meta,
        players: t.players.map(
          (tp): RuntimeTablePlayer => ({
            player_id: tp.player_id,
            raw_vp: tp.raw_vp,
            manual_rank: tp.manual_rank,
            is_winner: tp.is_winner,
            team_label: tp.team_label,
            effective_vp: tp.effective_vp,
            table_rank: tp.table_rank,
            bonus_awarded: tp.bonus_awarded,
            round_score: tp.round_score,
          }),
        ),
      }),
    ),
  }));

  return {
    games: toGameInputs(games),
    players: toPlayerInputs(players),
    rounds: runtimeRounds,
    config: tournament.config,
    schedule_seed: tournament.schedule_seed,
  };
}

function slugifyFilename(name: string, fallbackId: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || fallbackId.slice(0, 12);
}

interface RegistrationImportRow {
  id: string;
  user_id: string | null;
  name: string;
  phone: string | null;
  seats: number | null;
  payment_status: string;
  is_community_host: boolean | null;
  user?: { is_community_host: boolean | null } | Array<{ is_community_host: boolean | null }> | null;
}

function registrationIncluded(
  reg: RegistrationImportRow,
  options: { includeHosts: boolean; includePending: boolean },
): boolean {
  const statusOk =
    reg.payment_status === 'confirmed' ||
    (options.includePending && reg.payment_status === 'pending');
  if (!statusOk) return false;
  if (!options.includeHosts && reg.is_community_host === true) return false;
  return true;
}

function registrationSeatCount(reg: RegistrationImportRow): number {
  return Math.max(1, Math.trunc(Number(reg.seats) || 1));
}

/**
 * Registration seats on the roster that a pre-start sync should drop: the
 * registration is gone, cancelled, or excluded by this sync's options, or the
 * booking now has fewer seats. Walk-ins are never touched.
 */
function findStaleRegistrationPlayers(
  players: readonly Pick<TournamentPlayerRecord, 'id' | 'source' | 'registration_id' | 'seat_index'>[],
  registrations: readonly RegistrationImportRow[],
  options: { includeHosts: boolean; includePending: boolean },
): string[] {
  const regById = new Map(registrations.map((r) => [r.id, r]));
  const stale: string[] = [];
  for (const p of players) {
    if (p.source !== 'registration') continue;
    const reg = p.registration_id ? regById.get(p.registration_id) : undefined;
    if (!reg || !registrationIncluded(reg, options) || p.seat_index > registrationSeatCount(reg)) {
      stale.push(p.id);
    }
  }
  return stale;
}

function buildRegistrationPlayerRows(
  tournamentId: string,
  registrations: readonly RegistrationImportRow[],
  options: { includeHosts: boolean; includePending: boolean },
  existingKeys: ReadonlySet<string>,
): Array<{
  tournament_id: string;
  user_id: string | null;
  registration_id: string;
  seat_index: number;
  display_name: string;
  phone: string | null;
  source: 'registration';
  is_active: boolean;
}> {
  const toInsert: Array<{
    tournament_id: string;
    user_id: string | null;
    registration_id: string;
    seat_index: number;
    display_name: string;
    phone: string | null;
    source: 'registration';
    is_active: boolean;
  }> = [];

  for (const reg of registrations) {
    if (!registrationIncluded(reg, options)) continue;

    const seats = registrationSeatCount(reg);
    for (let seatIndex = 1; seatIndex <= seats; seatIndex++) {
      const key = `${reg.id}:${seatIndex}`;
      if (existingKeys.has(key)) continue;

      toInsert.push({
        tournament_id: tournamentId,
        user_id: seatIndex === 1 ? (reg.user_id ?? null) : null,
        registration_id: reg.id,
        seat_index: seatIndex,
        display_name: formatSeatDisplayName(reg.name, seatIndex),
        phone: seatIndex === 1 ? (reg.phone ?? null) : null,
        source: 'registration',
        is_active: true,
      });
    }
  }

  return toInsert;
}

// ---------------------------------------------------------------------------
// Shared DB loaders
// ---------------------------------------------------------------------------

async function computeFeasibilityForTournament(
  supabase: SupabaseClient,
  tournamentId: string,
  format: TournamentFormat,
  rawConfig: unknown,
): Promise<FeasibilityResult> {
  const [gamesRes, playersRes] = await Promise.all([
    supabase
      .from('tournament_games')
      .select('id, game_id, copies, min_players, max_players, scoring_type, display_order, game:games(id, title)')
      .eq('tournament_id', tournamentId)
      .order('display_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('tournament_players')
      .select('id, display_name, is_active, user_id, seed')
      .eq('tournament_id', tournamentId),
  ]);

  if (gamesRes.error) throw new Error(gamesRes.error.message || 'Failed to load tournament games');
  if (playersRes.error) throw new Error(playersRes.error.message || 'Failed to load tournament players');

  const gameInputs: TournamentGameInput[] = (gamesRes.data || []).map((row: Record<string, unknown>) => {
    const game = unwrapRelation(row.game as { id: string; title: string } | Array<{ id: string; title: string }> | null);
    return {
      id: String(row.id),
      game_id: String(row.game_id),
      title: game?.title ?? 'Unknown game',
      copies: Number(row.copies),
      min_players: Number(row.min_players),
      max_players: Number(row.max_players),
      scoring_type: isScoringType(row.scoring_type) ? row.scoring_type : 'individual_vp',
      display_order: Number(row.display_order ?? 0),
    };
  });

  const playerInputs: TournamentPlayerInput[] = (playersRes.data || []).map(
    (row: Record<string, unknown>) => ({
      id: String(row.id),
      display_name: String(row.display_name),
      is_active: Boolean(row.is_active),
      user_id: typeof row.user_id === 'string' ? row.user_id : null,
      seed: normalizeSeedOrNull(row.seed),
    }),
  );

  const plugin = getFormatPlugin(format);
  const config = plugin.normalizeConfig(rawConfig);
  return plugin.checkFeasibility(gameInputs, playerInputs, config);
}

async function checkCanModifyRound(
  supabase: SupabaseClient,
  tournamentId: string,
  roundId: string,
  plugin: ReturnType<typeof getFormatPlugin>,
  config: TournamentConfig,
): Promise<{ ok: true } | { ok: false; status: number; body: Record<string, unknown> }> {
  if (!plugin.canModifyRoundScores) {
    return { ok: true };
  }

  const { data: rawRounds, error: roundsError } = await supabase
    .from('tournament_rounds')
    .select('id, round_number, status, meta')
    .eq('tournament_id', tournamentId)
    .order('round_number', { ascending: true });

  if (roundsError) {
    return {
      ok: false,
      status: 500,
      body: { error: 'Failed to load tournament rounds' },
    };
  }

  const runtimeRounds: RuntimeRound[] = (
    (rawRounds || []) as Array<Record<string, unknown>>
  ).map((r) => ({
    id: String(r.id),
    round_number: Number(r.round_number),
    status:
      r.status === 'in_progress' || r.status === 'completed' ? r.status : 'pending',
    meta: isPlainObject(r.meta) ? (r.meta as RoundMeta) : null,
    tables: [],
  }));

  const target = runtimeRounds.find((r) => r.id === roundId);
  if (!target) {
    return { ok: false, status: 404, body: { error: 'Round not found' } };
  }

  const guard = plugin.canModifyRoundScores(target.round_number, {
    games: [],
    players: [],
    rounds: runtimeRounds,
    config,
  });

  if (!guard.ok) {
    return {
      ok: false,
      status: 409,
      body: { error: guard.error, code: 'downstream_round_exists' },
    };
  }

  return { ok: true };
}

/**
 * Loads the complete tournament detail payload in minimal parallel queries
 * (zero N+1), computing live standings and feasibility.
 * Returns `null` if the tournament does not exist; throws on unexpected DB error.
 */
export async function loadTournamentDetail(
  supabase: SupabaseClient,
  tournamentId: string,
): Promise<TournamentDetailPayload | null> {
  const { data: rawTournament, error: tournamentError } = await supabase
    .from('tournaments')
    .select('*, event:events(id, name, date, end_date, is_all_day, ends_at, is_online, venue_name, venue_area, is_published)')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tournamentError) {
    if (tournamentError.code === '22P02') return null;
    throw new Error(tournamentError.message || 'Failed to load tournament');
  }
  if (!rawTournament) return null;

  const [gamesRes, playersRes, roundsRes, tablesRes, tablePlayersRes] = await Promise.all([
    supabase
      .from('tournament_games')
      .select('*, game:games(id, title, player_count, max_players, complexity)')
      .eq('tournament_id', tournamentId)
      .order('display_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('tournament_players')
      .select('*, registration:registrations(payment_status, is_community_host), user:users(is_community_host)')
      .eq('tournament_id', tournamentId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('tournament_rounds')
      .select('*')
      .eq('tournament_id', tournamentId)
      .order('round_number', { ascending: true }),
    supabase
      .from('tournament_tables')
      .select('*')
      .eq('tournament_id', tournamentId)
      .order('table_number', { ascending: true }),
    supabase
      .from('tournament_table_players')
      .select('*')
      .eq('tournament_id', tournamentId),
  ]);

  if (gamesRes.error) throw new Error(gamesRes.error.message || 'Failed to load tournament games');
  if (playersRes.error) throw new Error(playersRes.error.message || 'Failed to load tournament players');
  if (roundsRes.error) throw new Error(roundsRes.error.message || 'Failed to load tournament rounds');
  if (tablesRes.error) throw new Error(tablesRes.error.message || 'Failed to load tournament tables');
  if (tablePlayersRes.error) throw new Error(tablePlayersRes.error.message || 'Failed to load table players');

  const tournament = normalizeTournamentRow(rawTournament as Record<string, unknown>);
  const event = unwrapRelation(
    (rawTournament as Record<string, unknown>).event as
      | TournamentEventSummary
      | TournamentEventSummary[]
      | null,
  );

  const rawTables = (tablesRes.data || []) as Array<Record<string, unknown>>;
  const rawTablePlayers = (tablePlayersRes.data || []) as Array<Record<string, unknown>>;
  const rawRounds = (roundsRes.data || []) as Array<Record<string, unknown>>;

  const scoredGameIds = new Set<string>();
  for (const t of rawTables) {
    if (t.scored_at !== null && t.scored_at !== undefined) {
      scoredGameIds.add(String(t.tournament_game_id));
    }
  }

  const scoredPlayerIds = new Set<string>();
  for (const tp of rawTablePlayers) {
    if (toNumberOrNull(tp.round_score) !== null) {
      scoredPlayerIds.add(String(tp.player_id));
    }
  }

  const games: TournamentGameRecord[] = ((gamesRes.data || []) as Array<Record<string, unknown>>)
    .map((row) => normalizeTournamentGameRow(row, scoredGameIds.has(String(row.id))))
    .sort((a, b) => a.display_order - b.display_order || a.id.localeCompare(b.id));

  const players: TournamentPlayerRecord[] = (
    (playersRes.data || []) as Array<Record<string, unknown>>
  ).map((row) => normalizeTournamentPlayerRow(row, scoredPlayerIds.has(String(row.id))));

  const gameById = new Map<string, TournamentGameRecord>(games.map((g) => [g.id, g]));
  const playerById = new Map<string, TournamentPlayerRecord>(players.map((p) => [p.id, p]));

  const roundNumberById = new Map<string, number>();
  const roundMetaById = new Map<string, RoundMeta | null>();
  for (const r of rawRounds) {
    const id = String(r.id);
    roundNumberById.set(id, Number(r.round_number));
    roundMetaById.set(id, isPlainObject(r.meta) ? (r.meta as RoundMeta) : null);
  }

  const tablePlayersByTableId = new Map<string, TournamentTablePlayerRecord[]>();
  const scoreRecords: StandingsScoreRecord[] = [];
  const rawTableById = new Map<string, Record<string, unknown>>(
    rawTables.map((t) => [String(t.id), t]),
  );

  for (const row of rawTablePlayers) {
    const playerId = String(row.player_id);
    const tableId = String(row.table_id);
    const roundId = String(row.round_id);
    const player = playerById.get(playerId);

    const rawVp = toNumberOrNull(row.raw_vp);
    const manualRank = toNumberOrNull(row.manual_rank);
    const effectiveVp = toNumberOrNull(row.effective_vp);
    const tableRank = toNumberOrNull(row.table_rank);
    const roundScore = toNumberOrNull(row.round_score);
    const isWinner = typeof row.is_winner === 'boolean' ? row.is_winner : null;
    const teamLabel = typeof row.team_label === 'string' ? row.team_label : null;
    const bonusAwarded = Boolean(row.bonus_awarded);

    const tpRecord: TournamentTablePlayerRecord = {
      id: String(row.id),
      tournament_id: String(row.tournament_id),
      round_id: roundId,
      table_id: tableId,
      player_id: playerId,
      display_name: player?.display_name ?? 'Unknown player',
      is_active: player?.is_active ?? false,
      is_community_host: player?.is_community_host ?? false,
      raw_vp: rawVp,
      manual_rank: manualRank,
      is_winner: isWinner,
      team_label: teamLabel,
      effective_vp: effectiveVp,
      table_rank: tableRank,
      bonus_awarded: bonusAwarded,
      round_score: roundScore,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };

    let list = tablePlayersByTableId.get(tableId);
    if (!list) {
      list = [];
      tablePlayersByTableId.set(tableId, list);
    }
    list.push(tpRecord);

    if (roundScore !== null && tableRank !== null) {
      const rawTable = rawTableById.get(tableId);
      const tournamentGameId = rawTable ? String(rawTable.tournament_game_id) : undefined;
      const game = tournamentGameId ? gameById.get(tournamentGameId) : undefined;
      const roundNumber = roundNumberById.get(roundId) ?? 0;
      const roundMeta = roundMetaById.get(roundId) ?? null;

      scoreRecords.push({
        player_id: playerId,
        round_number: roundNumber,
        round_label: typeof roundMeta?.label === 'string' ? roundMeta.label : null,
        table_id: tableId,
        table_number: rawTable ? Number(rawTable.table_number) : undefined,
        tournament_game_id: tournamentGameId,
        game_title: game?.title,
        scoring_type: game?.scoring_type ?? 'individual_vp',
        table_rank: tableRank,
        round_score: roundScore,
        bonus_awarded: bonusAwarded,
        is_winner: isWinner,
        raw_vp: rawVp,
        manual_rank: manualRank,
        team_label: teamLabel,
      });
    }
  }

  for (const list of tablePlayersByTableId.values()) {
    list.sort((a, b) => {
      if (a.table_rank !== null && b.table_rank !== null) {
        if (a.table_rank !== b.table_rank) return a.table_rank - b.table_rank;
      } else if (a.table_rank !== null) {
        return -1;
      } else if (b.table_rank !== null) {
        return 1;
      }
      const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
        sensitivity: 'base',
      });
      if (nameCmp !== 0) return nameCmp;
      return a.player_id.localeCompare(b.player_id);
    });
  }

  const tablesByRoundId = new Map<string, TournamentTableRecord[]>();
  for (const row of rawTables) {
    const id = String(row.id);
    const roundId = String(row.round_id);
    const tournamentGameId = String(row.tournament_game_id);
    const game = gameById.get(tournamentGameId);

    const tableRecord: TournamentTableRecord = {
      id,
      tournament_id: String(row.tournament_id),
      round_id: roundId,
      round_number: roundNumberById.get(roundId) ?? 0,
      tournament_game_id: tournamentGameId,
      game_id: game?.game_id ?? null,
      game_title: game?.title ?? 'Unknown game',
      scoring_type: game?.scoring_type ?? 'individual_vp',
      table_number: Number(row.table_number),
      copy_number: Number(row.copy_number),
      scored_at: typeof row.scored_at === 'string' ? row.scored_at : null,
      scored_by: typeof row.scored_by === 'string' ? row.scored_by : null,
      notes: typeof row.notes === 'string' ? row.notes : null,
      meta: isPlainObject(row.meta) ? (row.meta as TableMeta) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      players: tablePlayersByTableId.get(id) ?? [],
    };

    let list = tablesByRoundId.get(roundId);
    if (!list) {
      list = [];
      tablesByRoundId.set(roundId, list);
    }
    list.push(tableRecord);
  }

  for (const list of tablesByRoundId.values()) {
    list.sort((a, b) => a.table_number - b.table_number);
  }

  const rounds: TournamentRoundRecord[] = rawRounds
    .map((row) => {
      const id = String(row.id);
      const roundTables = tablesByRoundId.get(id) ?? [];
      const tablesScored = roundTables.filter((t) => t.scored_at !== null).length;
      const status: TournamentRoundRecord['status'] =
        row.status === 'in_progress' || row.status === 'completed' ? row.status : 'pending';
      return {
        id,
        tournament_id: String(row.tournament_id),
        round_number: Number(row.round_number),
        status,
        meta: roundMetaById.get(id) ?? null,
        created_at: String(row.created_at),
        tables_total: roundTables.length,
        tables_scored: tablesScored,
        tables: roundTables,
      };
    })
    .sort((a, b) => a.round_number - b.round_number);

  const plugin = getFormatPlugin(tournament.format);
  const runtimeState = buildRuntimeState(tournament, games, players, rounds);
  const standings = plugin.computeStandings({ ...runtimeState, scoreRecords });
  const feasibility = plugin.checkFeasibility(
    runtimeState.games,
    runtimeState.players,
    tournament.config,
  );
  const next_round: NextRoundAvailability = plugin.canGenerateNextRound
    ? plugin.canGenerateNextRound(runtimeState)
    : { available: false, label: null };
  const latestRound = rounds.length > 0 ? rounds[rounds.length - 1] : null;
  const undo_last_round_available =
    plugin.allowsNextRound &&
    latestRound !== null &&
    (tournament.format === 'single_game_open' ? latestRound.meta?.is_final === true : true);

  return {
    tournament,
    event,
    games,
    players,
    rounds,
    standings,
    feasibility,
    next_round,
    undo_last_round_available,
  };
}

// ---------------------------------------------------------------------------
// 1. GET /api/admin/tournaments
// ---------------------------------------------------------------------------

export async function handleListTournaments(url: URL, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const eventId = url.searchParams.get('event_id');

  let query = supabase
    .from('tournaments')
    .select('*, event:events(id, name, date, end_date, is_all_day, ends_at, is_online, venue_name, venue_area, is_published)')
    .order('created_at', { ascending: false });

  if (eventId) query = query.eq('event_id', eventId);

  const { data: rawTournaments, error } = await query;
  if (error) {
    console.error('[tournaments] list failed', error);
    return jsonResponse({ error: 'Failed to load tournaments' }, 500);
  }

  const rows = (rawTournaments || []) as Array<Record<string, unknown>>;
  if (rows.length === 0) return jsonResponse({ tournaments: [] });

  const ids = rows.map((r) => String(r.id));
  const [gamesRes, playersRes, roundsRes, tablesRes] = await Promise.all([
    supabase.from('tournament_games').select('tournament_id').in('tournament_id', ids),
    supabase.from('tournament_players').select('tournament_id, is_active').in('tournament_id', ids),
    supabase.from('tournament_rounds').select('tournament_id, status').in('tournament_id', ids),
    supabase.from('tournament_tables').select('tournament_id, scored_at').in('tournament_id', ids),
  ]);

  if (gamesRes.error || playersRes.error || roundsRes.error || tablesRes.error) {
    console.error('[tournaments] list counts failed', {
      games: gamesRes.error,
      players: playersRes.error,
      rounds: roundsRes.error,
      tables: tablesRes.error,
    });
    return jsonResponse({ error: 'Failed to load tournaments' }, 500);
  }

  const gameCount = new Map<string, number>();
  for (const r of (gamesRes.data || []) as Array<{ tournament_id: string }>) {
    gameCount.set(r.tournament_id, (gameCount.get(r.tournament_id) ?? 0) + 1);
  }

  const activePlayerCount = new Map<string, number>();
  for (const r of (playersRes.data || []) as Array<{ tournament_id: string; is_active: boolean }>) {
    if (r.is_active) {
      activePlayerCount.set(r.tournament_id, (activePlayerCount.get(r.tournament_id) ?? 0) + 1);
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
  for (const r of (tablesRes.data || []) as Array<{ tournament_id: string; scored_at: string | null }>) {
    tablesTotal.set(r.tournament_id, (tablesTotal.get(r.tournament_id) ?? 0) + 1);
    if (r.scored_at !== null && r.scored_at !== undefined) {
      tablesScored.set(r.tournament_id, (tablesScored.get(r.tournament_id) ?? 0) + 1);
    }
  }

  const tournaments: TournamentListItem[] = rows.map((row) => {
    const base = normalizeTournamentRow(row);
    const event = unwrapRelation(
      row.event as TournamentEventSummary | TournamentEventSummary[] | null,
    );
    return {
      ...base,
      event,
      game_count: gameCount.get(base.id) ?? 0,
      active_player_count: activePlayerCount.get(base.id) ?? 0,
      rounds_total: roundsTotal.get(base.id) ?? 0,
      rounds_completed: roundsCompleted.get(base.id) ?? 0,
      tables_total: tablesTotal.get(base.id) ?? 0,
      tables_scored: tablesScored.get(base.id) ?? 0,
    };
  });

  return jsonResponse({ tournaments });
}

// ---------------------------------------------------------------------------
// 2. POST /api/admin/tournaments
// ---------------------------------------------------------------------------

export async function handleCreateTournament(
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (typeof body.event_id !== 'string' || body.event_id.trim() === '') {
    return jsonResponse({ error: 'Event is required' }, 400);
  }
  const eventId = body.event_id.trim();

  const rawFormat = body.format === undefined ? 'tabletop_tour' : body.format;
  if (!isTournamentFormat(rawFormat)) {
    return jsonResponse({ error: 'Unsupported tournament format' }, 400);
  }
  const format: TournamentFormat = rawFormat;
  const plugin = getFormatPlugin(format);

  const cfgCheck = plugin.validateConfig(body.config);
  if (!cfgCheck.ok) return jsonResponse({ error: cfgCheck.error }, 400);

  if (body.name !== undefined && body.name !== null && typeof body.name !== 'string') {
    return jsonResponse({ error: 'Tournament name must be text' }, 400);
  }
  if (typeof body.name === 'string' && body.name.trim().length > 200) {
    return jsonResponse({ error: 'Tournament name must be 200 characters or fewer' }, 400);
  }

  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
    return jsonResponse({ error: 'Notes must be text' }, 400);
  }
  const notes =
    typeof body.notes === 'string' ? (body.notes.trim() || null) : null;

  if (body.include_hosts !== undefined && typeof body.include_hosts !== 'boolean') {
    return jsonResponse({ error: 'include_hosts must be true or false' }, 400);
  }
  if (body.include_pending !== undefined && typeof body.include_pending !== 'boolean') {
    return jsonResponse({ error: 'include_pending must be true or false' }, 400);
  }
  const includeHosts = body.include_hosts === true;
  const includePending = body.include_pending === true;

  const supabase = getSupabase(env);
  const { data: event, error: eventError } = await supabase
    .from('events')
    .select('id, name')
    .eq('id', eventId)
    .maybeSingle();

  if (eventError) {
    if (eventError.code === '22P02') return jsonResponse({ error: 'Event not found' }, 404);
    console.error('[tournaments] event lookup failed', eventError);
    return jsonResponse({ error: 'Failed to load event' }, 500);
  }
  if (!event) return jsonResponse({ error: 'Event not found' }, 404);

  const suppliedName = typeof body.name === 'string' ? body.name.trim() : '';
  const resolvedName = (suppliedName || `${event.name} — ${plugin.label}`).slice(0, 200);

  const { data: created, error: createError } = await supabase
    .from('tournaments')
    .insert({
      event_id: event.id,
      name: resolvedName,
      format,
      status: 'draft',
      config: cfgCheck.config,
      is_public: false,
      notes,
      created_by: adminEmail,
      updated_by: adminEmail,
    })
    .select('*')
    .single();

  if (createError || !created) {
    console.error('[tournaments] create failed', createError);
    return jsonResponse({ error: 'Failed to create tournament' }, 500);
  }

  const tournament = normalizeTournamentRow(created as Record<string, unknown>);

  const { data: regs, error: regsError } = await supabase
    .from('registrations')
    .select('id, user_id, name, phone, seats, payment_status, is_community_host, created_at')
    .eq('event_id', event.id)
    .order('created_at', { ascending: true });

  if (regsError) {
    console.error('[tournaments] registration import query failed', regsError);
    return jsonResponse({ error: 'Failed to import event registrations' }, 500);
  }

  const toInsert = buildRegistrationPlayerRows(
    tournament.id,
    (regs || []) as RegistrationImportRow[],
    { includeHosts, includePending },
    new Set(),
  );

  if (toInsert.length > 0) {
    const { error: insertPlayersError } = await supabase
      .from('tournament_players')
      .insert(toInsert);
    if (insertPlayersError) {
      console.error('[tournaments] player import insert failed', insertPlayersError);
      return jsonResponse({ error: 'Failed to import event registrations' }, 500);
    }
  }

  return jsonResponse({ tournament, imported_players: toInsert.length }, 201);
}

// ---------------------------------------------------------------------------
// 3. GET /api/admin/tournaments/:id
// ---------------------------------------------------------------------------

export async function handleGetTournament(tournamentId: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] get failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 4. PATCH /api/admin/tournaments/:id
// ---------------------------------------------------------------------------

const TOURNAMENT_UPDATE_FIELDS = ['name', 'status', 'config', 'is_public', 'notes'] as const;

export async function handleUpdateTournament(
  tournamentId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const hasAny = TOURNAMENT_UPDATE_FIELDS.some((f) => f in body);
  if (!hasAny) return jsonResponse({ error: 'No fields to update' }, 400);

  const nonConfigUpdates: Record<string, unknown> = {};

  if ('name' in body) {
    if (typeof body.name !== 'string') {
      return jsonResponse({ error: 'Tournament name must be text' }, 400);
    }
    const trimmed = body.name.trim();
    if (trimmed.length < 1 || trimmed.length > 200) {
      return jsonResponse({ error: 'Tournament name must be between 1 and 200 characters' }, 400);
    }
    nonConfigUpdates.name = trimmed;
  }

  if ('status' in body) {
    if (!isTournamentStatus(body.status)) {
      return jsonResponse({ error: 'Choose a valid tournament status' }, 400);
    }
    nonConfigUpdates.status = body.status;
  }

  if ('is_public' in body) {
    if (typeof body.is_public !== 'boolean') {
      return jsonResponse({ error: 'is_public must be true or false' }, 400);
    }
    nonConfigUpdates.is_public = body.is_public;
  }

  if ('notes' in body) {
    if (body.notes !== null && typeof body.notes !== 'string') {
      return jsonResponse({ error: 'Notes must be text' }, 400);
    }
    nonConfigUpdates.notes =
      typeof body.notes === 'string' ? (body.notes.trim() || null) : null;
  }

  const hasConfig = 'config' in body;
  if (hasConfig && !isPlainObject(body.config)) {
    return jsonResponse({ error: 'Scoring configuration must be an object' }, 400);
  }

  const supabase = getSupabase(env);
  const { data: existing, error: existingError } = await supabase
    .from('tournaments')
    .select('id, format, config')
    .eq('id', tournamentId)
    .maybeSingle();

  if (existingError) {
    if (existingError.code === '22P02') return jsonResponse({ error: 'Tournament not found' }, 404);
    console.error('[tournaments] update lookup failed', existingError);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!existing) return jsonResponse({ error: 'Tournament not found' }, 404);

  const existingFormat: TournamentFormat = isTournamentFormat(existing.format)
    ? existing.format
    : 'tabletop_tour';
  const plugin = getFormatPlugin(existingFormat);

  if (hasConfig) {
    const mergedRaw = {
      ...plugin.normalizeConfig(existing.config),
      ...(body.config as Record<string, unknown>),
    };
    const cfgCheck = plugin.validateConfig(mergedRaw);
    if (!cfgCheck.ok) return jsonResponse({ error: cfgCheck.error }, 400);

    const [scoredTablesRes, gamesRes] = await Promise.all([
      supabase
        .from('tournament_tables')
        .select('id, tournament_game_id, meta')
        .eq('tournament_id', tournamentId)
        .not('scored_at', 'is', null),
      supabase
        .from('tournament_games')
        .select('id, scoring_type')
        .eq('tournament_id', tournamentId),
    ]);

    if (scoredTablesRes.error || gamesRes.error) {
      console.error('[tournaments] recompute load failed', {
        tables: scoredTablesRes.error,
        games: gamesRes.error,
      });
      return jsonResponse({ error: 'Failed to load scored tables for recomputation' }, 500);
    }

    const scoredTables = (scoredTablesRes.data || []) as Array<{
      id: string;
      tournament_game_id: string;
      meta?: unknown;
    }>;
    const scoringTypeByGameId = new Map<string, ScoringType>();
    for (const g of (gamesRes.data || []) as Array<{ id: string; scoring_type: string }>) {
      scoringTypeByGameId.set(
        g.id,
        isScoringType(g.scoring_type) ? g.scoring_type : 'individual_vp',
      );
    }

    const recomputedEntries: Array<{
      table_player_id: string;
      effective_vp: number | null;
      table_rank: number;
      bonus_awarded: boolean;
      round_score: number;
    }> = [];

    if (scoredTables.length > 0) {
      const scoredTableIds = scoredTables.map((t) => t.id);
      const { data: tablePlayers, error: tpError } = await supabase
        .from('tournament_table_players')
        .select('id, table_id, player_id, raw_vp, manual_rank, is_winner, team_label')
        .in('table_id', scoredTableIds);

      if (tpError) {
        console.error('[tournaments] recompute table players failed', tpError);
        return jsonResponse({ error: 'Failed to load table scores for recomputation' }, 500);
      }

      const playersByTableId = new Map<string, Array<Record<string, unknown>>>();
      for (const tp of (tablePlayers || []) as Array<Record<string, unknown>>) {
        const tid = String(tp.table_id);
        let list = playersByTableId.get(tid);
        if (!list) {
          list = [];
          playersByTableId.set(tid, list);
        }
        list.push(tp);
      }

      for (const table of scoredTables) {
        const seated = playersByTableId.get(table.id) ?? [];
        if (seated.length === 0) continue;

        const scoringType = scoringTypeByGameId.get(table.tournament_game_id) ?? 'individual_vp';
        const tpIdByPlayerId = new Map<string, string>();
        const entries: ScoreInputEntry[] = seated.map((tp) => {
          const playerId = String(tp.player_id);
          tpIdByPlayerId.set(playerId, String(tp.id));
          return {
            player_id: playerId,
            raw_vp: toNumberOrNull(tp.raw_vp),
            manual_rank: toNumberOrNull(tp.manual_rank),
            is_winner: typeof tp.is_winner === 'boolean' ? tp.is_winner : null,
            team_label: typeof tp.team_label === 'string' ? tp.team_label : null,
          };
        });

        const tableMeta = isPlainObject(table.meta) ? (table.meta as TableMeta) : null;
        const scored = plugin.scoreTable(scoringType, entries, cfgCheck.config, tableMeta);
        if (!scored.ok) {
          return jsonResponse({ error: scored.error }, 400);
        }

        for (const res of scored.results) {
          const tpId = tpIdByPlayerId.get(res.player_id);
          if (!tpId) continue;
          recomputedEntries.push({
            table_player_id: tpId,
            effective_vp: res.effective_vp,
            table_rank: res.table_rank,
            bonus_awarded: res.bonus_awarded,
            round_score: res.round_score,
          });
        }
      }
    }

    const { error: rpcError } = await supabase.rpc('recompute_tournament_scores', {
      p_tournament_id: tournamentId,
      p_config: cfgCheck.config,
      p_entries: recomputedEntries,
      p_actor: adminEmail,
    });

    if (rpcError) {
      if (rpcError.message?.includes('TOURNAMENT_NOT_FOUND')) {
        return jsonResponse({ error: 'Tournament not found' }, 404);
      }
      console.error('[tournaments] recompute RPC failed', rpcError);
      return jsonResponse({ error: 'Failed to update tournament configuration' }, 500);
    }
  }

  if (Object.keys(nonConfigUpdates).length > 0) {
    const { error: updateError } = await supabase
      .from('tournaments')
      .update({
        ...nonConfigUpdates,
        updated_by: adminEmail,
        updated_at: new Date().toISOString(),
      })
      .eq('id', tournamentId);

    if (updateError) {
      console.error('[tournaments] update failed', updateError);
      return jsonResponse({ error: 'Failed to update tournament' }, 500);
    }
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after update failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 5. DELETE /api/admin/tournaments/:id
// ---------------------------------------------------------------------------

export async function handleDeleteTournament(
  tournamentId: string,
  url: URL,
  env: Env,
): Promise<Response> {
  const supabase = getSupabase(env);
  const { data: existing, error: loadError } = await supabase
    .from('tournaments')
    .select('id, status')
    .eq('id', tournamentId)
    .maybeSingle();

  if (loadError) {
    if (loadError.code === '22P02') return jsonResponse({ error: 'Tournament not found' }, 404);
    console.error('[tournaments] delete lookup failed', loadError);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!existing) return jsonResponse({ error: 'Tournament not found' }, 404);

  const force = url.searchParams.get('force') === 'true';
  if ((existing.status === 'in_progress' || existing.status === 'completed') && !force) {
    return jsonResponse(
      {
        error:
          'This tournament already has scores recorded. Confirm force delete to permanently remove it.',
        code: 'tournament_has_scores',
      },
      409,
    );
  }

  const { error: deleteError } = await supabase
    .from('tournaments')
    .delete()
    .eq('id', tournamentId);

  if (deleteError) {
    console.error('[tournaments] delete failed', deleteError);
    return jsonResponse({ error: 'Failed to delete tournament' }, 500);
  }

  return jsonResponse({ success: true, id: tournamentId });
}

// ---------------------------------------------------------------------------
// 6. POST /api/admin/tournaments/:id/games
// ---------------------------------------------------------------------------

export async function handleAddTournamentGame(
  tournamentId: string,
  request: Request,
  env: Env,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (typeof body.game_id !== 'string' || body.game_id.trim() === '') {
    return jsonResponse({ error: 'Game is required' }, 400);
  }
  const gameId = body.game_id.trim();

  const supabase = getSupabase(env);
  const [tournamentRes, gameRes, existingGamesRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('games')
      .select('id, title, player_count, max_players, complexity')
      .eq('id', gameId)
      .maybeSingle(),
    supabase
      .from('tournament_games')
      .select('display_order')
      .eq('tournament_id', tournamentId),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (gameRes.error) {
    if (gameRes.error.code === '22P02') return jsonResponse({ error: 'Game not found' }, 404);
    return jsonResponse({ error: 'Failed to load game' }, 500);
  }
  if (!gameRes.data) return jsonResponse({ error: 'Game not found' }, 404);
  if (existingGamesRes.error) {
    return jsonResponse({ error: 'Failed to load tournament games' }, 500);
  }

  const bounds = parseGamePlayerBounds(gameRes.data.player_count, gameRes.data.max_players);

  const copies = body.copies === undefined ? 1 : body.copies;
  if (typeof copies !== 'number' || !Number.isInteger(copies) || copies < 1) {
    return jsonResponse({ error: 'Copies must be a whole number of at least 1' }, 400);
  }

  const minPlayers = body.min_players === undefined ? bounds.min_players : body.min_players;
  if (typeof minPlayers !== 'number' || !Number.isInteger(minPlayers) || minPlayers < 2) {
    return jsonResponse({ error: 'Minimum players must be a whole number of at least 2' }, 400);
  }

  const maxPlayers = body.max_players === undefined ? bounds.max_players : body.max_players;
  if (typeof maxPlayers !== 'number' || !Number.isInteger(maxPlayers) || maxPlayers < minPlayers) {
    return jsonResponse(
      { error: 'Maximum players must be a whole number greater than or equal to minimum players' },
      400,
    );
  }

  const rawScoringType = body.scoring_type === undefined ? 'individual_vp' : body.scoring_type;
  if (!isScoringType(rawScoringType)) {
    return jsonResponse({ error: 'Choose a valid scoring type' }, 400);
  }

  let displayOrder: number;
  if (body.display_order !== undefined) {
    if (typeof body.display_order !== 'number' || !Number.isInteger(body.display_order)) {
      return jsonResponse({ error: 'Display order must be a whole number' }, 400);
    }
    displayOrder = body.display_order;
  } else {
    const existingOrders = ((existingGamesRes.data || []) as Array<{ display_order: number }>).map(
      (g) => Number(g.display_order ?? 0),
    );
    displayOrder = existingOrders.length === 0 ? 0 : Math.max(...existingOrders) + 1;
  }

  const { data: inserted, error: insertError } = await supabase
    .from('tournament_games')
    .insert({
      tournament_id: tournamentId,
      game_id: gameId,
      copies,
      min_players: minPlayers,
      max_players: maxPlayers,
      scoring_type: rawScoringType,
      display_order: displayOrder,
    })
    .select('*, game:games(id, title, player_count, max_players, complexity)')
    .single();

  if (insertError) {
    if (insertError.code === '23505') {
      return jsonResponse(
        { error: 'This game is already in the tournament', code: 'duplicate_game' },
        409,
      );
    }
    console.error('[tournaments] add game failed', insertError);
    return jsonResponse({ error: 'Failed to add game to tournament' }, 500);
  }

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';

  try {
    const feasibility = await computeFeasibilityForTournament(
      supabase,
      tournamentId,
      format,
      tournamentRes.data.config,
    );
    const game = normalizeTournamentGameRow(inserted as Record<string, unknown>, false);
    return jsonResponse({ game, feasibility }, 201);
  } catch (err) {
    console.error('[tournaments] feasibility after add game failed', err);
    return jsonResponse({ error: 'Failed to compute schedule feasibility' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 7. PATCH /api/admin/tournaments/:id/games/:tgId
// ---------------------------------------------------------------------------

const GAME_UPDATE_FIELDS = [
  'copies',
  'min_players',
  'max_players',
  'scoring_type',
  'display_order',
] as const;

export async function handleUpdateTournamentGame(
  tournamentId: string,
  tgId: string,
  request: Request,
  env: Env,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const updates: Record<string, unknown> = {};
  for (const field of GAME_UPDATE_FIELDS) {
    if (field in body) updates[field] = body[field];
  }
  if (Object.keys(updates).length === 0) {
    return jsonResponse({ error: 'No fields to update' }, 400);
  }

  if (
    'copies' in updates &&
    (typeof updates.copies !== 'number' || !Number.isInteger(updates.copies) || updates.copies < 1)
  ) {
    return jsonResponse({ error: 'Copies must be a whole number of at least 1' }, 400);
  }
  if (
    'min_players' in updates &&
    (typeof updates.min_players !== 'number' ||
      !Number.isInteger(updates.min_players) ||
      updates.min_players < 2)
  ) {
    return jsonResponse({ error: 'Minimum players must be a whole number of at least 2' }, 400);
  }
  if (
    'max_players' in updates &&
    (typeof updates.max_players !== 'number' ||
      !Number.isInteger(updates.max_players) ||
      updates.max_players < 2)
  ) {
    return jsonResponse({ error: 'Maximum players must be a whole number of at least 2' }, 400);
  }
  if ('scoring_type' in updates && !isScoringType(updates.scoring_type)) {
    return jsonResponse({ error: 'Choose a valid scoring type' }, 400);
  }
  if (
    'display_order' in updates &&
    (typeof updates.display_order !== 'number' || !Number.isInteger(updates.display_order))
  ) {
    return jsonResponse({ error: 'Display order must be a whole number' }, 400);
  }

  const supabase = getSupabase(env);
  const [tournamentRes, existingRes, scoredTablesRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_games')
      .select('id, copies, min_players, max_players, scoring_type, display_order')
      .eq('id', tgId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
    supabase
      .from('tournament_tables')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .eq('tournament_game_id', tgId)
      .not('scored_at', 'is', null),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (existingRes.error) {
    if (existingRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament game not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament game' }, 500);
  }
  if (!existingRes.data) return jsonResponse({ error: 'Tournament game not found' }, 404);
  if (scoredTablesRes.error) {
    return jsonResponse({ error: 'Failed to check scored tables for this game' }, 500);
  }

  const existing = existingRes.data as {
    id: string;
    copies: number;
    min_players: number;
    max_players: number;
    scoring_type: ScoringType;
    display_order: number;
  };

  const mergedMin =
    typeof updates.min_players === 'number' ? updates.min_players : existing.min_players;
  const mergedMax =
    typeof updates.max_players === 'number' ? updates.max_players : existing.max_players;
  const mergedCopies =
    typeof updates.copies === 'number' ? updates.copies : existing.copies;

  if (mergedCopies < 1) {
    return jsonResponse({ error: 'Copies must be a whole number of at least 1' }, 400);
  }
  if (mergedMin < 2) {
    return jsonResponse({ error: 'Minimum players must be a whole number of at least 2' }, 400);
  }
  if (mergedMax < mergedMin) {
    return jsonResponse(
      { error: 'Maximum players must be a whole number greater than or equal to minimum players' },
      400,
    );
  }

  const hasScoredTables = (scoredTablesRes.count ?? 0) > 0;
  if (
    typeof updates.scoring_type === 'string' &&
    updates.scoring_type !== existing.scoring_type &&
    hasScoredTables
  ) {
    return jsonResponse(
      {
        error: 'Clear scores for this game before changing its scoring type.',
        code: 'game_has_scored_tables',
      },
      409,
    );
  }

  const { data: updated, error: updateError } = await supabase
    .from('tournament_games')
    .update(updates)
    .eq('id', tgId)
    .eq('tournament_id', tournamentId)
    .select('*, game:games(id, title, player_count, max_players, complexity)')
    .maybeSingle();

  if (updateError) {
    console.error('[tournaments] update game failed', updateError);
    return jsonResponse({ error: 'Failed to update tournament game' }, 500);
  }
  if (!updated) return jsonResponse({ error: 'Tournament game not found' }, 404);

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';

  try {
    const feasibility = await computeFeasibilityForTournament(
      supabase,
      tournamentId,
      format,
      tournamentRes.data.config,
    );
    const game = normalizeTournamentGameRow(updated as Record<string, unknown>, hasScoredTables);
    return jsonResponse({ game, feasibility });
  } catch (err) {
    console.error('[tournaments] feasibility after update game failed', err);
    return jsonResponse({ error: 'Failed to compute schedule feasibility' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 8. DELETE /api/admin/tournaments/:id/games/:tgId
// ---------------------------------------------------------------------------

export async function handleDeleteTournamentGame(
  tournamentId: string,
  tgId: string,
  env: Env,
): Promise<Response> {
  const supabase = getSupabase(env);
  const [tournamentRes, existingRes, scoredTablesRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_games')
      .select('id')
      .eq('id', tgId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
    supabase
      .from('tournament_tables')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .eq('tournament_game_id', tgId)
      .not('scored_at', 'is', null),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (existingRes.error) {
    if (existingRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament game not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament game' }, 500);
  }
  if (!existingRes.data) return jsonResponse({ error: 'Tournament game not found' }, 404);
  if (scoredTablesRes.error) {
    return jsonResponse({ error: 'Failed to check scored tables for this game' }, 500);
  }

  if ((scoredTablesRes.count ?? 0) > 0) {
    return jsonResponse(
      {
        error: 'Clear scores for this game before removing it.',
        code: 'game_has_scored_tables',
      },
      409,
    );
  }

  const { error: deleteError } = await supabase
    .from('tournament_games')
    .delete()
    .eq('id', tgId)
    .eq('tournament_id', tournamentId);

  if (deleteError) {
    console.error('[tournaments] delete game failed', deleteError);
    return jsonResponse({ error: 'Failed to remove game from tournament' }, 500);
  }

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';

  try {
    const feasibility = await computeFeasibilityForTournament(
      supabase,
      tournamentId,
      format,
      tournamentRes.data.config,
    );
    return jsonResponse({ success: true, id: tgId, feasibility });
  } catch (err) {
    console.error('[tournaments] feasibility after delete game failed', err);
    return jsonResponse({ error: 'Failed to compute schedule feasibility' }, 500);
  }
}

// ---------------------------------------------------------------------------
// Roster changes (sync + walk-in) — shared by sections 9 and 10
// ---------------------------------------------------------------------------
//
// Both actions go through the `apply_tournament_roster_changes` RPC so the
// "has the tournament started?" decision, removals, inserts and late seats are
// all checked and written together under the tournament lock.
//
// * Before any table is scored, a sync *refreshes* the roster (adds new
//   registration seats, drops ones that no longer match). Walk-ins are added.
// * Once a score exists, nobody is removed. In a Tabletop Tour, every new
//   player is seated in open spots of the rounds that haven't started yet
//   (see `planLateSeating`); rounds before that count as 0.

const ROSTER_RETRY_ERRORS = [
  'TOURNAMENT_STATE_CHANGED',
  'ROSTER_REMOVE_AFTER_START',
  'PLAYER_HAS_SCORES',
  'LATE_SEAT_ROUND_STARTED',
  'LATE_SEAT_TABLE_FULL',
];
const ROSTER_MAX_ATTEMPTS = 3;

interface NewRosterPlayer {
  user_id: string | null;
  registration_id: string | null;
  seat_index: number;
  display_name: string;
  phone: string | null;
  source: 'registration' | 'walk_in';
  is_community_host?: boolean;
}

interface RosterChangePlan {
  removeIds: string[];
  newPlayers: NewRosterPlayer[];
}

export interface LateSeatingSummary {
  /** First round new players were seated from; `null` when no round is left to seat them in. */
  from_round: number | null;
  players: Array<{
    player_id: string;
    display_name: string;
    seats: LateSeat[];
    /** Rounds from `from_round` on where every table was already full. */
    full_rounds: number[];
  }>;
}

interface RosterChangeOutcome {
  detail: TournamentDetailPayload;
  started: boolean;
  removed: number;
  insertedIds: string[];
  seating: LateSeatingSummary | null;
}

function parseSeatFromRound(
  body: Record<string, unknown>,
): { ok: true; value: number | undefined } | { ok: false; response: Response } {
  const raw = body.seat_from_round;
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    return {
      ok: false,
      response: jsonResponse({ error: 'Choose which round they should start from.' }, 400),
    };
  }
  return { ok: true, value: raw };
}

async function applyRosterChange(
  supabase: SupabaseClient,
  tournamentId: string,
  seatFromRound: number | undefined,
  buildPlan: (detail: TournamentDetailPayload, started: boolean) => RosterChangePlan,
): Promise<RosterChangeOutcome | Response> {
  for (let attempt = 1; attempt <= ROSTER_MAX_ATTEMPTS; attempt++) {
    let detail: TournamentDetailPayload | null;
    try {
      detail = await loadTournamentDetail(supabase, tournamentId);
    } catch (err) {
      console.error('[tournaments] load detail before roster change failed', err);
      return jsonResponse({ error: 'Failed to load tournament' }, 500);
    }
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);

    const runtime = buildRuntimeState(
      detail.tournament,
      detail.games,
      detail.players,
      detail.rounds,
    );
    const runtimeRounds = runtime.rounds;
    const started = hasTournamentStarted(runtimeRounds);
    const plan = buildPlan(detail, started);
    const removeIds = started ? [] : plan.removeIds;

    // Late seating: running Tabletop Tour only.
    let lateSeating: LateSeatingPlan | null = null;
    let fromRound: number | null = null;
    const seatsLate =
      started && detail.tournament.format === 'tabletop_tour' && plan.newPlayers.length > 0;
    if (seatsLate) {
      const openRound = firstOpenRoundNumber(runtimeRounds);
      const lastRound = runtimeRounds.reduce((m, r) => Math.max(m, r.round_number), 0);
      if (seatFromRound !== undefined && openRound !== null) {
        if (seatFromRound < openRound) {
          return jsonResponse(
            {
              error: `Round ${seatFromRound} has already started. Choose Round ${openRound} or later.`,
              code: 'round_already_started',
            },
            409,
          );
        }
        if (seatFromRound > lastRound) {
          return jsonResponse(
            {
              error: `This tournament only has ${lastRound} rounds. Choose Round ${openRound}–${lastRound}.`,
              code: 'round_not_found',
            },
            400,
          );
        }
      }
      fromRound = openRound === null ? null : (seatFromRound ?? openRound);
      if (fromRound !== null) {
        const hostIds = new Set<string>();
        for (const p of detail.players) {
          if (p.is_community_host) hostIds.add(p.id);
        }
        plan.newPlayers.forEach((p, i) => {
          if (p.is_community_host) hostIds.add(`new:${i}`);
        });
        lateSeating = planLateSeating({
          games: runtime.games,
          rounds: runtimeRounds,
          playerIds: plan.newPlayers.map((_, i) => `new:${i}`),
          fromRound,
          hostIds,
        });
      }
    }

    if (removeIds.length === 0 && plan.newPlayers.length === 0) {
      return { detail, started, removed: 0, insertedIds: [], seating: null };
    }

    const seats: Array<{ player_index: number; table_id: string }> = [];
    lateSeating?.players.forEach((p, index) => {
      for (const seat of p.seats) seats.push({ player_index: index, table_id: seat.table_id });
    });

    const rpcNewPlayers = plan.newPlayers.map((p) => ({
      user_id: p.user_id,
      registration_id: p.registration_id,
      seat_index: p.seat_index,
      display_name: p.display_name,
      phone: p.phone,
      source: p.source,
    }));

    const { data, error } = await supabase.rpc('apply_tournament_roster_changes', {
      p_tournament_id: tournamentId,
      p_expect_started: started,
      p_remove_player_ids: removeIds,
      p_new_players: rpcNewPlayers,
      p_seats: seats,
    });

    if (error) {
      const msg = error.message || '';
      const retryable =
        ROSTER_RETRY_ERRORS.some((code) => msg.includes(code)) || error.code === '23505';
      if (retryable && attempt < ROSTER_MAX_ATTEMPTS) continue;
      if (msg.includes('TOURNAMENT_NOT_FOUND')) {
        return jsonResponse({ error: 'Tournament not found' }, 404);
      }
      if (retryable) {
        return jsonResponse(
          {
            error:
              'The tournament changed while saving (a score was entered or the roster was edited). Refresh and try again.',
            code: 'roster_changed',
          },
          409,
        );
      }
      console.error('[tournaments] roster change RPC failed', error);
      return jsonResponse({ error: 'Failed to update players' }, 500);
    }

    const result = (data ?? {}) as { removed?: number; player_ids?: string[] };
    const insertedIds = Array.isArray(result.player_ids) ? result.player_ids.map(String) : [];

    let updated: TournamentDetailPayload | null;
    try {
      updated = await loadTournamentDetail(supabase, tournamentId);
    } catch (err) {
      console.error('[tournaments] reload after roster change failed', err);
      return jsonResponse({ error: 'Failed to load tournament' }, 500);
    }
    if (!updated) return jsonResponse({ error: 'Tournament not found' }, 404);

    let seating: LateSeatingSummary | null = null;
    if (seatsLate) {
      seating = {
        from_round: fromRound,
        players: plan.newPlayers.map((p, index) => ({
          player_id: insertedIds[index] ?? '',
          display_name: p.display_name,
          seats: lateSeating?.players[index]?.seats ?? [],
          full_rounds: lateSeating?.players[index]?.full_rounds ?? [],
        })),
      };
    }

    return {
      detail: updated,
      started,
      removed: Number(result.removed ?? removeIds.length),
      insertedIds,
      seating,
    };
  }

  // Unreachable: the loop either returns or retries until the last attempt.
  return jsonResponse({ error: 'Failed to update players' }, 500);
}

// ---------------------------------------------------------------------------
// 9. POST /api/admin/tournaments/:id/players/sync
// ---------------------------------------------------------------------------

export async function handleSyncTournamentPlayers(
  tournamentId: string,
  request: Request,
  env: Env,
): Promise<Response> {
  const parsed = await parseOptionalJsonObject(request);
  if (!parsed.ok) return jsonResponse({ error: 'Invalid request body' }, 400);
  const { body } = parsed;

  if (body.include_hosts !== undefined && typeof body.include_hosts !== 'boolean') {
    return jsonResponse({ error: 'include_hosts must be true or false' }, 400);
  }
  if (body.include_pending !== undefined && typeof body.include_pending !== 'boolean') {
    return jsonResponse({ error: 'include_pending must be true or false' }, 400);
  }
  const options = {
    includeHosts: body.include_hosts === true,
    includePending: body.include_pending === true,
  };
  const seatFrom = parseSeatFromRound(body);
  if (!seatFrom.ok) return seatFrom.response;

  const supabase = getSupabase(env);
  const { data: tournament, error: tournamentError } = await supabase
    .from('tournaments')
    .select('id, event_id')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tournamentError) {
    if (tournamentError.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournament) return jsonResponse({ error: 'Tournament not found' }, 404);

  const regsRes = await supabase
    .from('registrations')
    .select('id, user_id, name, phone, seats, payment_status, is_community_host, created_at, user:users(is_community_host)')
    .eq('event_id', tournament.event_id)
    .order('created_at', { ascending: true });

  if (regsRes.error) {
    console.error('[tournaments] sync load failed', { regs: regsRes.error });
    return jsonResponse({ error: 'Failed to sync registrations' }, 500);
  }
  const registrations = (regsRes.data || []) as RegistrationImportRow[];
  const regById = new Map(registrations.map((r) => [r.id, r]));

  const outcome = await applyRosterChange(
    supabase,
    tournamentId,
    seatFrom.value,
    (detail, started) => {
      // Before the start a sync is a refresh, so seats it is about to drop
      // don't count as "already on the roster".
      const removeIds = started
        ? []
        : findStaleRegistrationPlayers(detail.players, registrations, options);
      const removing = new Set(removeIds);
      const existingKeys = new Set<string>();
      for (const p of detail.players) {
        if (p.registration_id && !removing.has(p.id)) {
          existingKeys.add(`${p.registration_id}:${p.seat_index}`);
        }
      }
      const rows = buildRegistrationPlayerRows(tournamentId, registrations, options, existingKeys);
      return {
        removeIds,
        newPlayers: rows.map((r) => {
          const reg = regById.get(r.registration_id);
          const regUser = reg ? unwrapRelation(reg.user ?? null) : null;
          return {
            user_id: r.user_id,
            registration_id: r.registration_id,
            seat_index: r.seat_index,
            display_name: r.display_name,
            phone: r.phone,
            source: 'registration' as const,
            is_community_host: resolvePlayerIsHost(
              r.seat_index,
              reg ?? null,
              r.seat_index === 1 ? regUser : null,
            ),
          };
        }),
      };
    },
  );
  if (outcome instanceof Response) return outcome;

  const regStatusById = new Map<string, string>(
    registrations.map((r) => [r.id, r.payment_status]),
  );
  let cancelledCount = 0;
  for (const p of outcome.detail.players) {
    if (!p.is_active || !p.registration_id) continue;
    const status = p.registration?.payment_status ?? regStatusById.get(p.registration_id);
    if (status === 'cancelled') cancelledCount++;
  }

  return jsonResponse({
    mode: outcome.started ? 'add_only' : 'refresh',
    added: outcome.insertedIds.length,
    removed: outcome.removed,
    cancelled_count: cancelledCount,
    players: outcome.detail.players,
    feasibility: outcome.detail.feasibility,
    seating: outcome.seating,
    detail: outcome.detail,
  });
}

// ---------------------------------------------------------------------------
// 10. POST /api/admin/tournaments/:id/players
// ---------------------------------------------------------------------------

export async function handleAddTournamentPlayer(
  tournamentId: string,
  request: Request,
  env: Env,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (typeof body.display_name !== 'string') {
    return jsonResponse({ error: 'Player name is required' }, 400);
  }
  const displayName = body.display_name.trim();
  if (displayName.length < 1 || displayName.length > 120) {
    return jsonResponse({ error: 'Player name must be between 1 and 120 characters' }, 400);
  }

  let sanitizedPhone: string | null = null;
  if (body.phone !== undefined && body.phone !== null && body.phone !== '') {
    if (typeof body.phone !== 'string') {
      return jsonResponse({ error: 'Enter a valid 10-digit phone number' }, 400);
    }
    const cleaned = sanitizePhone(body.phone);
    if (!cleaned) {
      return jsonResponse({ error: 'Enter a valid 10-digit phone number' }, 400);
    }
    sanitizedPhone = cleaned;
  }

  let resolvedUserId: string | null = null;
  const hasExplicitUserId =
    body.user_id !== undefined && body.user_id !== null && body.user_id !== '';
  if (hasExplicitUserId) {
    if (typeof body.user_id !== 'string') {
      return jsonResponse({ error: 'user_id must be a valid ID' }, 400);
    }
    resolvedUserId = body.user_id.trim();
  }

  const seatFrom = parseSeatFromRound(body);
  if (!seatFrom.ok) return seatFrom.response;

  const supabase = getSupabase(env);
  const { data: tournament, error: tournamentError } = await supabase
    .from('tournaments')
    .select('id')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tournamentError) {
    if (tournamentError.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournament) return jsonResponse({ error: 'Tournament not found' }, 404);

  let resolvedUserIsHost = false;
  if (!hasExplicitUserId && sanitizedPhone) {
    const { data: matchedUser } = await supabase
      .from('users')
      .select('id, is_community_host')
      .eq('phone', sanitizedPhone)
      .maybeSingle();
    if (matchedUser?.id) {
      resolvedUserId = String(matchedUser.id);
      resolvedUserIsHost = matchedUser.is_community_host === true;
    }
  } else if (hasExplicitUserId && resolvedUserId) {
    const { data: matchedUser } = await supabase
      .from('users')
      .select('is_community_host')
      .eq('id', resolvedUserId)
      .maybeSingle();
    if (matchedUser?.is_community_host === true) {
      resolvedUserIsHost = true;
    }
  }

  const outcome = await applyRosterChange(supabase, tournamentId, seatFrom.value, () => ({
    removeIds: [],
    newPlayers: [
      {
        user_id: resolvedUserId,
        registration_id: null,
        seat_index: 1,
        display_name: displayName,
        phone: sanitizedPhone,
        source: 'walk_in',
        is_community_host: resolvedUserIsHost,
      },
    ],
  }));
  if (outcome instanceof Response) return outcome;

  const player = outcome.detail.players.find((p) => p.id === outcome.insertedIds[0]);
  if (!player) {
    console.error('[tournaments] added walk-in missing after reload', outcome.insertedIds);
    return jsonResponse({ error: 'Failed to add player' }, 500);
  }

  return jsonResponse(
    {
      player,
      feasibility: outcome.detail.feasibility,
      seating: outcome.seating,
      detail: outcome.detail,
    },
    201,
  );
}

// ---------------------------------------------------------------------------
// 11. PATCH /api/admin/tournaments/:id/players/:tpId
// ---------------------------------------------------------------------------

const PLAYER_UPDATE_FIELDS = ['display_name', 'phone', 'user_id', 'is_active', 'seed'] as const;

export async function handleUpdateTournamentPlayer(
  tournamentId: string,
  tpId: string,
  request: Request,
  env: Env,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  const hasAny = PLAYER_UPDATE_FIELDS.some((f) => f in body);
  if (!hasAny) return jsonResponse({ error: 'No fields to update' }, 400);

  const updates: Record<string, unknown> = {};

  if ('display_name' in body) {
    if (typeof body.display_name !== 'string') {
      return jsonResponse({ error: 'Player name must be text' }, 400);
    }
    const trimmed = body.display_name.trim();
    if (trimmed.length < 1 || trimmed.length > 120) {
      return jsonResponse({ error: 'Player name must be between 1 and 120 characters' }, 400);
    }
    updates.display_name = trimmed;
  }

  if ('is_active' in body) {
    if (typeof body.is_active !== 'boolean') {
      return jsonResponse({ error: 'is_active must be true or false' }, 400);
    }
    updates.is_active = body.is_active;
  }

  if ('user_id' in body) {
    if (body.user_id === null || body.user_id === '') {
      updates.user_id = null;
    } else if (typeof body.user_id === 'string') {
      updates.user_id = body.user_id.trim();
    } else {
      return jsonResponse({ error: 'user_id must be a valid ID or null' }, 400);
    }
  }

  if ('seed' in body) {
    if (body.seed === null || body.seed === '') {
      updates.seed = null;
    } else if (
      typeof body.seed === 'number' &&
      Number.isInteger(body.seed) &&
      body.seed >= 1 &&
      body.seed <= MAX_INT4
    ) {
      updates.seed = body.seed;
    } else {
      return jsonResponse({ error: 'Seed must be a positive whole number or blank' }, 400);
    }
  }

  let lookupPhone: string | null = null;
  if ('phone' in body) {
    if (body.phone === null || (typeof body.phone === 'string' && body.phone.trim() === '')) {
      updates.phone = null;
    } else if (typeof body.phone === 'string') {
      const cleaned = sanitizePhone(body.phone);
      if (!cleaned) {
        return jsonResponse({ error: 'Enter a valid 10-digit phone number' }, 400);
      }
      updates.phone = cleaned;
      if (!('user_id' in body)) lookupPhone = cleaned;
    } else {
      return jsonResponse({ error: 'Enter a valid 10-digit phone number' }, 400);
    }
  }

  const supabase = getSupabase(env);
  const [tournamentRes, existingRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_players')
      .select('id')
      .eq('id', tpId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (existingRes.error) {
    if (existingRes.error.code === '22P02') return jsonResponse({ error: 'Player not found' }, 404);
    return jsonResponse({ error: 'Failed to load player' }, 500);
  }
  if (!existingRes.data) return jsonResponse({ error: 'Player not found' }, 404);

  if (lookupPhone) {
    const { data: matchedUser } = await supabase
      .from('users')
      .select('id')
      .eq('phone', lookupPhone)
      .maybeSingle();
    updates.user_id = matchedUser?.id ? String(matchedUser.id) : null;
  }

  updates.updated_at = new Date().toISOString();

  const [updatedRes, scoredCountRes] = await Promise.all([
    supabase
      .from('tournament_players')
      .update(updates)
      .eq('id', tpId)
      .eq('tournament_id', tournamentId)
      .select('*, registration:registrations(payment_status, is_community_host), user:users(is_community_host)')
      .maybeSingle(),
    supabase
      .from('tournament_table_players')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .eq('player_id', tpId)
      .not('round_score', 'is', null),
  ]);

  if (updatedRes.error) {
    console.error('[tournaments] update player failed', updatedRes.error);
    return jsonResponse({ error: 'Failed to update player' }, 500);
  }
  if (!updatedRes.data) return jsonResponse({ error: 'Player not found' }, 404);

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';

  try {
    const feasibility = await computeFeasibilityForTournament(
      supabase,
      tournamentId,
      format,
      tournamentRes.data.config,
    );
    const player = normalizeTournamentPlayerRow(
      updatedRes.data as Record<string, unknown>,
      (scoredCountRes.count ?? 0) > 0,
    );
    return jsonResponse({ player, feasibility });
  } catch (err) {
    console.error('[tournaments] feasibility after update player failed', err);
    return jsonResponse({ error: 'Failed to compute schedule feasibility' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 12. DELETE /api/admin/tournaments/:id/players/:tpId
// ---------------------------------------------------------------------------

export async function handleDeleteTournamentPlayer(
  tournamentId: string,
  tpId: string,
  env: Env,
): Promise<Response> {
  const supabase = getSupabase(env);
  const [tournamentRes, existingRes, scoredCountRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_players')
      .select('id')
      .eq('id', tpId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
    supabase
      .from('tournament_table_players')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId)
      .eq('player_id', tpId)
      .not('round_score', 'is', null),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (existingRes.error) {
    if (existingRes.error.code === '22P02') return jsonResponse({ error: 'Player not found' }, 404);
    return jsonResponse({ error: 'Failed to load player' }, 500);
  }
  if (!existingRes.data) return jsonResponse({ error: 'Player not found' }, 404);
  if (scoredCountRes.error) {
    return jsonResponse({ error: 'Failed to check player scores' }, 500);
  }

  if ((scoredCountRes.count ?? 0) > 0) {
    return jsonResponse(
      {
        error:
          'Cannot delete a player who already has recorded round scores. Mark them inactive instead.',
        code: 'player_has_scores',
      },
      409,
    );
  }

  const { error: deleteError } = await supabase
    .from('tournament_players')
    .delete()
    .eq('id', tpId)
    .eq('tournament_id', tournamentId);

  if (deleteError) {
    console.error('[tournaments] delete player failed', deleteError);
    return jsonResponse({ error: 'Failed to remove player' }, 500);
  }

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';

  try {
    const feasibility = await computeFeasibilityForTournament(
      supabase,
      tournamentId,
      format,
      tournamentRes.data.config,
    );
    return jsonResponse({ success: true, id: tpId, feasibility });
  } catch (err) {
    console.error('[tournaments] feasibility after delete player failed', err);
    return jsonResponse({ error: 'Failed to compute schedule feasibility' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 13. POST /api/admin/tournaments/:id/generate
// ---------------------------------------------------------------------------

export async function handleGenerateTournamentSchedule(
  tournamentId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const parsed = await parseOptionalJsonObject(request);
  if (!parsed.ok) return jsonResponse({ error: 'Invalid request body' }, 400);
  const { body } = parsed;

  let seed: number;
  if (body.seed === undefined || body.seed === null) {
    seed = randomInt4Seed();
  } else if (
    typeof body.seed !== 'number' ||
    !Number.isInteger(body.seed) ||
    body.seed < 0 ||
    body.seed > MAX_INT4
  ) {
    return jsonResponse(
      { error: `Seed must be a whole number between 0 and ${MAX_INT4}` },
      400,
    );
  } else {
    seed = body.seed;
  }

  if (body.force !== undefined && typeof body.force !== 'boolean') {
    return jsonResponse({ error: 'force must be true or false' }, 400);
  }
  const force = body.force === true;

  const supabase = getSupabase(env);
  const { data: tournament, error: tournamentError } = await supabase
    .from('tournaments')
    .select('id, format, config')
    .eq('id', tournamentId)
    .maybeSingle();

  if (tournamentError) {
    if (tournamentError.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournament) return jsonResponse({ error: 'Tournament not found' }, 404);

  const format: TournamentFormat = isTournamentFormat(tournament.format)
    ? tournament.format
    : 'tabletop_tour';
  const plugin = getFormatPlugin(format);
  if (!plugin.allowsScheduleGeneration) {
    return jsonResponse(
      {
        error: 'This tournament format does not use a preset schedule.',
        code: 'schedule_not_supported',
      },
      400,
    );
  }

  const [gamesRes, playersRes] = await Promise.all([
    supabase
      .from('tournament_games')
      .select('id, game_id, copies, min_players, max_players, scoring_type, display_order, game:games(id, title)')
      .eq('tournament_id', tournamentId)
      .order('display_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('tournament_players')
      .select('id, display_name, is_active, user_id, seed, seat_index, registration:registrations(is_community_host), user:users(is_community_host)')
      .eq('tournament_id', tournamentId),
  ]);

  if (gamesRes.error || playersRes.error) {
    return jsonResponse({ error: 'Failed to load tournament setup' }, 500);
  }

  const gameInputs: TournamentGameInput[] = (
    (gamesRes.data || []) as Array<Record<string, unknown>>
  ).map((row) => {
    const game = unwrapRelation(
      row.game as { id: string; title: string } | Array<{ id: string; title: string }> | null,
    );
    return {
      id: String(row.id),
      game_id: String(row.game_id),
      title: game?.title ?? 'Unknown game',
      copies: Number(row.copies),
      min_players: Number(row.min_players),
      max_players: Number(row.max_players),
      scoring_type: isScoringType(row.scoring_type) ? row.scoring_type : 'individual_vp',
      display_order: Number(row.display_order ?? 0),
    };
  });

  const playerInputs: TournamentPlayerInput[] = (
    (playersRes.data || []) as Array<Record<string, unknown>>
  ).map((row) => {
    const reg = unwrapRelation(
      row.registration as
        | { is_community_host: boolean | null }
        | Array<{ is_community_host: boolean | null }>
        | null,
    );
    const user = unwrapRelation(
      row.user as
        | { is_community_host: boolean | null }
        | Array<{ is_community_host: boolean | null }>
        | null,
    );
    const seatIndex = Number(row.seat_index ?? 1);
    return {
      id: String(row.id),
      display_name: String(row.display_name),
      is_active: Boolean(row.is_active),
      user_id: typeof row.user_id === 'string' ? row.user_id : null,
      seed: normalizeSeedOrNull(row.seed),
      is_community_host: resolvePlayerIsHost(seatIndex, reg, user),
    };
  });

  const config = plugin.normalizeConfig(tournament.config);

  const result = plugin.generateSchedule(gameInputs, playerInputs, config, seed);
  if (!result.ok) {
    const issues = result.feasibility.issues;
    return jsonResponse(
      {
        error: issues[0]?.message ?? result.error ?? 'Unable to generate schedule',
        code: 'schedule_infeasible',
        issues,
      },
      422,
    );
  }

  const { error: rpcError } = await supabase.rpc('save_tournament_schedule', {
    p_tournament_id: tournamentId,
    p_seed: result.schedule.seed,
    p_metrics: result.schedule.metrics,
    p_rounds: result.schedule.rounds,
    p_tables: result.schedule.tables,
    p_assignments: result.schedule.assignments,
    p_force: force,
    p_actor: adminEmail,
  });

  if (rpcError) {
    if (rpcError.message?.includes('SCHEDULE_HAS_SCORES')) {
      return jsonResponse(
        {
          error:
            'Scores have already been recorded. Force regeneration to clear them and re-generate.',
          code: 'schedule_has_scores',
        },
        409,
      );
    }
    if (rpcError.message?.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    console.error('[tournaments] save schedule RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to save generated schedule' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after generate failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 14. POST /api/admin/tournaments/:id/rounds/:roundId/swap
// ---------------------------------------------------------------------------

export async function handleSwapTournamentPlayers(
  tournamentId: string,
  roundId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (
    typeof body.player_a_id !== 'string' ||
    body.player_a_id.trim() === '' ||
    typeof body.player_b_id !== 'string' ||
    body.player_b_id.trim() === ''
  ) {
    return jsonResponse({ error: 'Both player_a_id and player_b_id are required' }, 400);
  }

  const playerAId = body.player_a_id.trim();
  const playerBId = body.player_b_id.trim();

  const supabase = getSupabase(env);
  const [tournamentRes, roundRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_rounds')
      .select('id, tournament_id, round_number')
      .eq('id', roundId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (roundRes.error) {
    if (roundRes.error.code === '22P02') return jsonResponse({ error: 'Round not found' }, 404);
    return jsonResponse({ error: 'Failed to load round' }, 500);
  }
  if (!roundRes.data) return jsonResponse({ error: 'Round not found' }, 404);

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';
  const plugin = getFormatPlugin(format);
  if (!plugin.allowsPlayerSwap) {
    return jsonResponse(
      {
        error: 'Swapping seats is not supported for this tournament format.',
        code: 'swap_not_supported',
      },
      400,
    );
  }

  const config = plugin.normalizeConfig(tournamentRes.data.config);
  const guard = await checkCanModifyRound(supabase, tournamentId, roundId, plugin, config);
  if (!guard.ok) {
    return jsonResponse(guard.body, guard.status);
  }

  const { error: rpcError } = await supabase.rpc('swap_tournament_table_players', {
    p_round_id: roundId,
    p_player_a: playerAId,
    p_player_b: playerBId,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TABLE_ALREADY_SCORED')) {
      return jsonResponse(
        {
          error:
            'Cannot swap players when either table already has scores recorded. Clear scores first.',
          code: 'table_already_scored',
        },
        409,
      );
    }
    if (msg.includes('SAME_PLAYER')) {
      return jsonResponse({ error: 'Select two different players to swap.', code: 'same_player' }, 400);
    }
    if (msg.includes('SAME_TABLE')) {
      return jsonResponse(
        { error: 'Both players are already seated at the same table.', code: 'same_table' },
        400,
      );
    }
    if (msg.includes('PLAYER_NOT_IN_ROUND')) {
      return jsonResponse(
        { error: 'One or both players are not seated in this round.', code: 'player_not_in_round' },
        400,
      );
    }
    if (msg.includes('TOURNAMENT_NOT_FOUND') || msg.includes('TABLE_NOT_FOUND')) {
      return jsonResponse({ error: 'Round or table not found' }, 404);
    }
    if (rpcError.code === '22P02') {
      return jsonResponse({ error: 'Invalid player ID' }, 400);
    }
    console.error('[tournaments] swap RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to swap players' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after swap failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 15. PATCH /api/admin/tournaments/:id/tables/:tableId/scores
// ---------------------------------------------------------------------------

export async function handleSaveTableScores(
  tournamentId: string,
  tableId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (!Array.isArray(body.entries) || body.entries.length === 0) {
    return jsonResponse({ error: 'Score entries are required' }, 400);
  }

  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
    return jsonResponse({ error: 'Notes must be text' }, 400);
  }

  const supabase = getSupabase(env);
  const { data: table, error: tableError } = await supabase
    .from('tournament_tables')
    .select('id, tournament_id, round_id, tournament_game_id, notes, meta')
    .eq('id', tableId)
    .eq('tournament_id', tournamentId)
    .maybeSingle();

  if (tableError) {
    if (tableError.code === '22P02') return jsonResponse({ error: 'Table not found' }, 404);
    return jsonResponse({ error: 'Failed to load table' }, 500);
  }
  if (!table) return jsonResponse({ error: 'Table not found' }, 404);

  const [tournamentRes, gameRes, seatedRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_games')
      .select('id, scoring_type')
      .eq('id', table.tournament_game_id)
      .maybeSingle(),
    supabase.from('tournament_table_players').select('player_id').eq('table_id', tableId),
  ]);

  if (tournamentRes.error || gameRes.error || seatedRes.error) {
    return jsonResponse({ error: 'Failed to load table context' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);
  if (!gameRes.data) return jsonResponse({ error: 'Tournament game not found' }, 404);

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';
  const plugin = getFormatPlugin(format);
  const config = plugin.normalizeConfig(tournamentRes.data.config);

  const guard = await checkCanModifyRound(
    supabase,
    tournamentId,
    String(table.round_id),
    plugin,
    config,
  );
  if (!guard.ok) {
    return jsonResponse(guard.body, guard.status);
  }

  const seatedIds = new Set<string>(
    ((seatedRes.data || []) as Array<{ player_id: string }>).map((r) => String(r.player_id)),
  );
  const rawEntries = body.entries as ScoreInputEntry[];
  const submittedIds = new Set<string>();
  for (const entry of rawEntries) {
    if (!entry || typeof entry.player_id !== 'string' || entry.player_id.trim() === '') {
      return jsonResponse({ error: 'Every score entry must have a valid player_id' }, 400);
    }
    if (submittedIds.has(entry.player_id)) {
      return jsonResponse(
        {
          error: 'Score entries must match the exact players seated at this table.',
          code: 'score_players_mismatch',
        },
        400,
      );
    }
    submittedIds.add(entry.player_id);
  }

  if (
    seatedIds.size === 0 ||
    submittedIds.size !== seatedIds.size ||
    [...submittedIds].some((id) => !seatedIds.has(id))
  ) {
    return jsonResponse(
      {
        error: 'Score entries must match the exact players seated at this table.',
        code: 'score_players_mismatch',
      },
      400,
    );
  }

  const scoringType: ScoringType = isScoringType(gameRes.data.scoring_type)
    ? gameRes.data.scoring_type
    : 'individual_vp';
  const tableMeta = isPlainObject(table.meta) ? (table.meta as TableMeta) : null;

  const scored = plugin.scoreTable(scoringType, rawEntries, config, tableMeta);
  if (!scored.ok) {
    const errorPayload: Record<string, unknown> = { error: scored.error };
    if (format === 'knockout' && scored.error.toLowerCase().includes('tie')) {
      errorPayload.code = 'knockout_cutoff_tie';
    }
    return jsonResponse(errorPayload, 400);
  }

  const resolvedNotes =
    'notes' in body
      ? (typeof body.notes === 'string' ? (body.notes.trim() || null) : null)
      : (typeof table.notes === 'string' ? table.notes : null);

  const { error: rpcError } = await supabase.rpc('save_tournament_table_scores', {
    p_table_id: tableId,
    p_entries: scored.results,
    p_notes: resolvedNotes,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('SCORE_PLAYERS_MISMATCH')) {
      return jsonResponse(
        {
          error: 'Score entries must match the exact players seated at this table.',
          code: 'score_players_mismatch',
        },
        400,
      );
    }
    if (msg.includes('TABLE_NOT_FOUND') || msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Table not found' }, 404);
    }
    console.error('[tournaments] save scores RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to save table scores' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after save scores failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 16. DELETE /api/admin/tournaments/:id/tables/:tableId/scores
// ---------------------------------------------------------------------------

export async function handleClearTableScores(
  tournamentId: string,
  tableId: string,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const supabase = getSupabase(env);
  const [tableRes, tournamentRes] = await Promise.all([
    supabase
      .from('tournament_tables')
      .select('id, round_id, meta')
      .eq('id', tableId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
  ]);

  if (tableRes.error) {
    if (tableRes.error.code === '22P02') return jsonResponse({ error: 'Table not found' }, 404);
    return jsonResponse({ error: 'Failed to load table' }, 500);
  }
  if (!tableRes.data) return jsonResponse({ error: 'Table not found' }, 404);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  const format: TournamentFormat = isTournamentFormat(tournamentRes.data.format)
    ? tournamentRes.data.format
    : 'tabletop_tour';
  const plugin = getFormatPlugin(format);
  const config = plugin.normalizeConfig(tournamentRes.data.config);

  const guard = await checkCanModifyRound(
    supabase,
    tournamentId,
    String(tableRes.data.round_id),
    plugin,
    config,
  );
  if (!guard.ok) {
    return jsonResponse(guard.body, guard.status);
  }

  const { error: rpcError } = await supabase.rpc('clear_tournament_table_scores', {
    p_table_id: tableId,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TABLE_NOT_FOUND') || msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Table not found' }, 404);
    }
    console.error('[tournaments] clear scores RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to clear table scores' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after clear scores failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 17. GET /api/admin/tournaments/:id/export
// ---------------------------------------------------------------------------

function buildRoundCsvColumns(
  rounds: readonly TournamentRoundRecord[],
  useMetaLabels: boolean,
): Array<{ roundNumber: number; header: string }> {
  const usedHeaders = new Set<string>();
  return rounds.map((r) => {
    const rawLabel = useMetaLabels && r.meta?.label?.trim() ? r.meta.label.trim() : `Round ${r.round_number}`;
    const header = usedHeaders.has(rawLabel) ? `${rawLabel} (#${r.round_number})` : rawLabel;
    usedHeaders.add(header);
    return { roundNumber: r.round_number, header };
  });
}

function formatKnockoutPlacement(standing: StandingRow): string {
  if (standing.eliminated_round_label) {
    return standing.eliminated_round_label;
  }
  switch (standing.elimination_status) {
    case 'champion':
      return 'Champion';
    case 'runner_up':
      return 'Runner-Up';
    case 'losers_bracket':
      return 'Losers Bracket';
    case 'active':
      return 'Active';
    case 'eliminated':
      return 'Eliminated';
    default:
      return '';
  }
}

export async function handleExportTournament(tournamentId: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  let detail: TournamentDetailPayload | null;
  try {
    detail = await loadTournamentDetail(supabase, tournamentId);
  } catch (err) {
    console.error('[tournaments] export failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);

  const format = detail.tournament.format;
  let headers: string[];
  let rows: Array<Record<string, string | number>>;

  if (format === 'open_play') {
    headers = [
      'Rank',
      'Player',
      'Status',
      'Qualified',
      'Games Played',
      'Table Wins',
      'Highest Game',
      'Bonuses',
      'Total Score',
    ];
    rows = detail.standings.map((standing) => ({
      Rank: standing.rank,
      Player: standing.display_name,
      Status: standing.is_active ? 'Active' : 'Inactive',
      Qualified: standing.qualified === false ? 'No' : 'Yes',
      'Games Played': standing.rounds_played,
      'Table Wins': standing.table_wins,
      'Highest Game': standing.highest_round_score,
      Bonuses: standing.bonus_count,
      'Total Score': standing.total_score,
    }));
  } else if (format === 'knockout') {
    headers = [
      'Rank',
      'Player',
      'Status',
      'Placement',
      'Match Wins',
      'Losses',
      'Total Score',
    ];
    rows = detail.standings.map((standing) => ({
      Rank: standing.rank,
      Player: standing.display_name,
      Status: standing.is_active ? 'Active' : 'Inactive',
      Placement: formatKnockoutPlacement(standing),
      'Match Wins': standing.table_wins,
      Losses: standing.losses ?? Math.max(0, standing.rounds_played - standing.table_wins),
      'Total Score': standing.total_score,
    }));
  } else if (format === 'round_robin') {
    const roundCols = buildRoundCsvColumns(detail.rounds, true);
    const byePlayerIdsByRound = new Map<number, Set<string>>();
    for (const r of detail.rounds) {
      if (r.meta?.byes && r.meta.byes.length > 0) {
        byePlayerIdsByRound.set(
          r.round_number,
          new Set(r.meta.byes.map((b) => b.player_id)),
        );
      }
    }
    headers = [
      'Rank',
      'Player',
      'Status',
      ...roundCols.map((c) => c.header),
      'Wins',
      'Draws',
      'Losses',
      'Sonneborn-Berger',
      'Total Score',
    ];
    rows = detail.standings.map((standing) => {
      const roundScoreByNumber = new Map<number, number>(
        standing.round_scores.map((rs) => [rs.round_number, rs.round_score]),
      );
      const row: Record<string, string | number> = {
        Rank: standing.rank,
        Player: standing.display_name,
        Status: standing.is_active ? 'Active' : 'Inactive',
      };
      for (const col of roundCols) {
        if (roundScoreByNumber.has(col.roundNumber)) {
          row[col.header] = roundScoreByNumber.get(col.roundNumber)!;
        } else if (byePlayerIdsByRound.get(col.roundNumber)?.has(standing.player_id)) {
          row[col.header] = 'BYE';
        } else {
          row[col.header] = '';
        }
      }
      row.Wins = standing.table_wins;
      row.Draws = standing.ties ?? 0;
      row.Losses = standing.losses ?? 0;
      row['Sonneborn-Berger'] = standing.tiebreaker_value ?? 0;
      row['Total Score'] = standing.total_score;
      return row;
    });
  } else if (format === 'king_of_the_hill') {
    const roundCols = buildRoundCsvColumns(detail.rounds, true);
    headers = [
      'Rank',
      'Player',
      'Status',
      'Current Table',
      ...roundCols.map((c) => c.header),
      'Table Wins',
      'Total Score',
    ];
    rows = detail.standings.map((standing) => {
      const roundScoreByNumber = new Map<number, number>(
        standing.round_scores.map((rs) => [rs.round_number, rs.round_score]),
      );
      const row: Record<string, string | number> = {
        Rank: standing.rank,
        Player: standing.display_name,
        Status: standing.is_active ? 'Active' : 'Inactive',
        'Current Table':
          standing.current_table_number !== null && standing.current_table_number !== undefined
            ? `Table ${standing.current_table_number}`
            : '',
      };
      for (const col of roundCols) {
        row[col.header] = roundScoreByNumber.has(col.roundNumber)
          ? roundScoreByNumber.get(col.roundNumber)!
          : '';
      }
      row['Table Wins'] = standing.table_wins;
      row['Total Score'] = standing.total_score;
      return row;
    });
  } else {
    // tabletop_tour (exact legacy headers) & single_game_open (round.meta?.label || Round N)
    const roundCols = buildRoundCsvColumns(detail.rounds, format === 'single_game_open');
    headers = [
      'Rank',
      'Player',
      'Status',
      ...roundCols.map((c) => c.header),
      'Table Wins',
      'Highest Round',
      'Bonuses',
      'Total Score',
    ];
    rows = detail.standings.map((standing) => {
      const roundScoreByNumber = new Map<number, number>(
        standing.round_scores.map((rs) => [rs.round_number, rs.round_score]),
      );
      const row: Record<string, string | number> = {
        Rank: standing.rank,
        Player: standing.display_name,
        Status: standing.is_active ? 'Active' : 'Inactive',
      };
      for (const col of roundCols) {
        row[col.header] = roundScoreByNumber.has(col.roundNumber)
          ? roundScoreByNumber.get(col.roundNumber)!
          : '';
      }
      row['Table Wins'] = standing.table_wins;
      row['Highest Round'] = standing.highest_round_score;
      row['Bonuses'] = standing.bonus_count;
      row['Total Score'] = standing.total_score;
      return row;
    });
  }

  const csv = toCsv(headers, rows);
  const slug = slugifyFilename(detail.tournament.name, detail.tournament.id);
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="tournament-${slug}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

// ---------------------------------------------------------------------------
// 18. POST /api/admin/tournaments/:id/rounds/next
// ---------------------------------------------------------------------------

export async function handleGenerateNextRound(
  tournamentId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const parsed = await parseOptionalJsonObject(request);
  if (!parsed.ok) return jsonResponse({ error: 'Invalid request body' }, 400);
  const { body } = parsed;

  let seed: number | undefined;
  if (body.seed !== undefined && body.seed !== null) {
    if (
      typeof body.seed !== 'number' ||
      !Number.isInteger(body.seed) ||
      body.seed < 0 ||
      body.seed > MAX_INT4
    ) {
      return jsonResponse(
        { error: `Seed must be a whole number between 0 and ${MAX_INT4}` },
        400,
      );
    }
    seed = body.seed;
  }

  const supabase = getSupabase(env);
  let detail: TournamentDetailPayload | null;
  try {
    detail = await loadTournamentDetail(supabase, tournamentId);
  } catch (err) {
    console.error('[tournaments] load detail before next round failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);

  const plugin = getFormatPlugin(detail.tournament.format);
  if (!plugin.allowsNextRound || !plugin.canGenerateNextRound || !plugin.generateNextRound) {
    return jsonResponse(
      {
        error: 'This tournament format does not support round-by-round progression.',
        code: 'next_round_not_supported',
      },
      400,
    );
  }

  const runtimeState = buildRuntimeState(
    detail.tournament,
    detail.games,
    detail.players,
    detail.rounds,
  );
  const availability = plugin.canGenerateNextRound(runtimeState);
  if (!availability.available) {
    return jsonResponse(
      {
        error: availability.reason ?? 'Cannot generate next round yet',
        code: 'next_round_unavailable',
      },
      409,
    );
  }

  const nextResult = plugin.generateNextRound(runtimeState, seed);
  if (!nextResult.ok) {
    return jsonResponse(
      {
        error: nextResult.error,
        code: 'next_round_infeasible',
        issues: nextResult.issues ?? [],
      },
      422,
    );
  }

  const { error: rpcError } = await supabase.rpc('append_tournament_round', {
    p_tournament_id: tournamentId,
    p_round_number: nextResult.round.round_number,
    p_round_meta: nextResult.round.meta ?? null,
    p_tables: nextResult.round.tables,
    p_assignments: nextResult.round.assignments,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    if (msg.includes('ROUND_SEQUENCE_MISMATCH')) {
      return jsonResponse(
        {
          error: 'The tournament round sequence changed. Refresh and try again.',
          code: 'round_sequence_mismatch',
        },
        409,
      );
    }
    if (msg.includes('PREVIOUS_ROUND_INCOMPLETE')) {
      return jsonResponse(
        {
          error: 'Score all tables in the current round before generating the next round.',
          code: 'previous_round_incomplete',
        },
        409,
      );
    }
    if (
      msg.includes('INVALID_SCHEDULE_GAME') ||
      msg.includes('INVALID_SCHEDULE_TABLE') ||
      msg.includes('INVALID_SCHEDULE_PLAYER')
    ) {
      return jsonResponse({ error: 'Generated round referenced invalid tournament records.' }, 400);
    }
    console.error('[tournaments] append round RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to save next round' }, 500);
  }

  try {
    const updated = await loadTournamentDetail(supabase, tournamentId);
    if (!updated) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(updated, 201);
  } catch (err) {
    console.error('[tournaments] reload after next round failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 19. DELETE /api/admin/tournaments/:id/rounds/:roundId
// ---------------------------------------------------------------------------

export async function handleDeleteLastRound(
  tournamentId: string,
  roundId: string,
  url: URL,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const force = url.searchParams.get('force') === 'true';
  const supabase = getSupabase(env);

  const { error: rpcError } = await supabase.rpc('delete_last_tournament_round', {
    p_tournament_id: tournamentId,
    p_round_id: roundId,
    p_force: force,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    if (msg.includes('ROUND_NOT_FOUND') || rpcError.code === '22P02') {
      return jsonResponse({ error: 'Round not found' }, 404);
    }
    if (msg.includes('NOT_LATEST_ROUND')) {
      return jsonResponse(
        {
          error: 'Only the most recently generated round can be undone.',
          code: 'not_latest_round',
        },
        409,
      );
    }
    if (msg.includes('ROUND_HAS_SCORES')) {
      return jsonResponse(
        {
          error:
            'This round already has scores recorded. Confirm force undo to remove it and its scores.',
          code: 'round_has_scores',
        },
        409,
      );
    }
    console.error('[tournaments] delete last round RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to undo round' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after delete last round failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 20. POST /api/admin/tournaments/:id/players/seeds
// ---------------------------------------------------------------------------

export async function handleSetTournamentPlayerSeeds(
  tournamentId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (!Array.isArray(body.player_ids)) {
    return jsonResponse({ error: 'player_ids must be an array of player IDs' }, 400);
  }

  const playerIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of body.player_ids) {
    if (typeof rawId !== 'string' || rawId.trim() === '') {
      return jsonResponse({ error: 'Every entry in player_ids must be a valid player ID' }, 400);
    }
    const trimmed = rawId.trim();
    if (seen.has(trimmed)) {
      return jsonResponse(
        {
          error: 'Duplicate player IDs are not allowed in seed order.',
          code: 'invalid_seed_players',
        },
        400,
      );
    }
    seen.add(trimmed);
    playerIds.push(trimmed);
  }

  const supabase = getSupabase(env);
  const { error: rpcError } = await supabase.rpc('set_tournament_player_seeds', {
    p_tournament_id: tournamentId,
    p_player_ids: playerIds,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    if (msg.includes('INVALID_SEED_PLAYERS')) {
      return jsonResponse(
        {
          error: 'One or more players do not belong to this tournament or are duplicated.',
          code: 'invalid_seed_players',
        },
        400,
      );
    }
    if (rpcError.code === '22P02') {
      return jsonResponse({ error: 'Invalid tournament or player ID' }, 400);
    }
    console.error('[tournaments] set seeds RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to update player seeds' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after set seeds failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 21. POST /api/admin/tournaments/:id/open-play/tables
// ---------------------------------------------------------------------------

export async function handleLogOpenPlayTable(
  tournamentId: string,
  request: Request,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const body = await parseJsonObject(request);
  if (!body) return jsonResponse({ error: 'Invalid request body' }, 400);

  if (typeof body.tournament_game_id !== 'string' || body.tournament_game_id.trim() === '') {
    return jsonResponse({ error: 'Choose a game for this table' }, 400);
  }
  const tournamentGameId = body.tournament_game_id.trim();

  if (!Array.isArray(body.entries) || body.entries.length === 0) {
    return jsonResponse({ error: 'Score entries are required' }, 400);
  }

  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
    return jsonResponse({ error: 'Notes must be text' }, 400);
  }
  const resolvedNotes =
    typeof body.notes === 'string' ? (body.notes.trim() || null) : null;

  const rawEntries = body.entries as ScoreInputEntry[];
  const submittedIds = new Set<string>();
  for (const entry of rawEntries) {
    if (!entry || typeof entry.player_id !== 'string' || entry.player_id.trim() === '') {
      return jsonResponse({ error: 'Every score entry must have a valid player_id' }, 400);
    }
    if (submittedIds.has(entry.player_id)) {
      return jsonResponse(
        {
          error: 'Each player can only appear once at the same table.',
          code: 'score_players_mismatch',
        },
        400,
      );
    }
    submittedIds.add(entry.player_id);
  }

  const supabase = getSupabase(env);
  const [tournamentRes, gameRes] = await Promise.all([
    supabase.from('tournaments').select('id, format, config').eq('id', tournamentId).maybeSingle(),
    supabase
      .from('tournament_games')
      .select('id, tournament_id, min_players, max_players, scoring_type, game:games(id, title)')
      .eq('id', tournamentGameId)
      .eq('tournament_id', tournamentId)
      .maybeSingle(),
  ]);

  if (tournamentRes.error) {
    if (tournamentRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
  if (!tournamentRes.data) return jsonResponse({ error: 'Tournament not found' }, 404);

  if (tournamentRes.data.format !== 'open_play') {
    return jsonResponse(
      {
        error: 'Ad-hoc table logging is only available for Open Play tournaments.',
        code: 'invalid_format',
      },
      400,
    );
  }

  if (gameRes.error) {
    if (gameRes.error.code === '22P02') {
      return jsonResponse({ error: 'Tournament game not found' }, 404);
    }
    return jsonResponse({ error: 'Failed to load tournament game' }, 500);
  }
  if (!gameRes.data) return jsonResponse({ error: 'Tournament game not found' }, 404);

  const gameMeta = unwrapRelation(
    gameRes.data.game as { id: string; title: string } | Array<{ id: string; title: string }> | null,
  );
  const gameTitle = gameMeta?.title ?? 'This game';
  const minPlayers = Number(gameRes.data.min_players);
  const maxPlayers = Number(gameRes.data.max_players);
  if (rawEntries.length < minPlayers || rawEntries.length > maxPlayers) {
    return jsonResponse(
      {
        error: `"${gameTitle}" requires between ${minPlayers} and ${maxPlayers} players per table (got ${rawEntries.length}).`,
        code: 'player_count_out_of_bounds',
      },
      400,
    );
  }

  const scoringType: ScoringType = isScoringType(gameRes.data.scoring_type)
    ? gameRes.data.scoring_type
    : 'individual_vp';
  const config = openPlayPlugin.normalizeConfig(tournamentRes.data.config);

  const scored = openPlayPlugin.scoreTable(scoringType, rawEntries, config);
  if (!scored.ok) {
    return jsonResponse({ error: scored.error }, 400);
  }

  const { error: rpcError } = await supabase.rpc('log_open_play_table', {
    p_tournament_id: tournamentId,
    p_tournament_game_id: tournamentGameId,
    p_entries: scored.results,
    p_notes: resolvedNotes,
    p_round_meta: { played_at: new Date().toISOString() },
    p_table_meta: null,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    if (msg.includes('INVALID_FORMAT_FOR_OPEN_PLAY')) {
      return jsonResponse(
        {
          error: 'Ad-hoc table logging is only available for Open Play tournaments.',
          code: 'invalid_format',
        },
        400,
      );
    }
    if (msg.includes('INVALID_SCHEDULE_GAME')) {
      return jsonResponse({ error: 'Tournament game not found' }, 404);
    }
    if (msg.includes('INVALID_SCHEDULE_PLAYER')) {
      return jsonResponse(
        {
          error: 'One or more selected players do not belong to this tournament.',
          code: 'invalid_player',
        },
        400,
      );
    }
    if (msg.includes('SCORE_PLAYERS_MISMATCH')) {
      return jsonResponse(
        {
          error: 'Select at least 2 distinct players to log a game.',
          code: 'score_players_mismatch',
        },
        400,
      );
    }
    if (rpcError.code === '22P02') {
      return jsonResponse({ error: 'Invalid player or game ID' }, 400);
    }
    console.error('[tournaments] log open play table RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to log game table' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail, 201);
  } catch (err) {
    console.error('[tournaments] reload after log open play table failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}

// ---------------------------------------------------------------------------
// 22. DELETE /api/admin/tournaments/:id/open-play/tables/:tableId
// ---------------------------------------------------------------------------

export async function handleDeleteOpenPlayTable(
  tournamentId: string,
  tableId: string,
  env: Env,
  adminEmail: string,
): Promise<Response> {
  const supabase = getSupabase(env);
  const { error: rpcError } = await supabase.rpc('delete_open_play_table', {
    p_tournament_id: tournamentId,
    p_table_id: tableId,
    p_actor: adminEmail,
  });

  if (rpcError) {
    const msg = rpcError.message || '';
    if (msg.includes('TOURNAMENT_NOT_FOUND')) {
      return jsonResponse({ error: 'Tournament not found' }, 404);
    }
    if (msg.includes('TABLE_NOT_FOUND') || rpcError.code === '22P02') {
      return jsonResponse({ error: 'Table not found' }, 404);
    }
    if (msg.includes('INVALID_FORMAT_FOR_OPEN_PLAY')) {
      return jsonResponse(
        {
          error: 'Deleting ad-hoc tables is only supported for Open Play tournaments.',
          code: 'invalid_format',
        },
        400,
      );
    }
    console.error('[tournaments] delete open play table RPC failed', rpcError);
    return jsonResponse({ error: 'Failed to delete logged table' }, 500);
  }

  try {
    const detail = await loadTournamentDetail(supabase, tournamentId);
    if (!detail) return jsonResponse({ error: 'Tournament not found' }, 404);
    return jsonResponse(detail);
  } catch (err) {
    console.error('[tournaments] reload after delete open play table failed', err);
    return jsonResponse({ error: 'Failed to load tournament' }, 500);
  }
}
