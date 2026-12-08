import type { Env } from './index';
import { getSupabase } from './supabase';
import { jsonResponse } from './validation';
import {
  isScoringType,
  isTournamentFormat,
  type RoundScoreSummary,
  type ScoringType,
  type TournamentFormat,
  type TournamentPlayerInput,
} from './tournaments/types';
import {
  computeStandings,
  roundScoreValue,
  type StandingsScoreRecord,
} from './tournaments/scoring';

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

export interface PublicPlayerRoundSlot {
  round_number: number;
  table_number: number;
  copy_number: number;
  game_title: string;
  scoring_type: ScoringType;
  scored: boolean;
  table_rank: number | null;
  round_score: number | null;
  bonus_awarded: boolean;
  is_table_win: boolean;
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
  players: PublicRoundTablePlayer[];
}

export interface PublicRoundOverview {
  round_number: number;
  status: 'pending' | 'in_progress' | 'completed';
  tables: PublicRoundTable[];
}

export interface PublicTournamentLeaderboard {
  id: string;
  name: string;
  format: TournamentFormat;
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
  created_at: string;
  updated_at: string;
  event: PublicLeaderboardEvent | null;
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
  return {
    id: String(row.id),
    name: String(row.name),
    format,
    status: row.status,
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

interface InternalTableMeta {
  id: string;
  round_id: string;
  round_number: number;
  tournament_game_id: string;
  game_title: string;
  scoring_type: ScoringType;
  table_number: number;
  copy_number: number;
  scored: boolean;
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
      .select('id, scoring_type, game:games(title)')
      .eq('tournament_id', tournamentId),
    supabase
      .from('tournament_players')
      .select('id, display_name, is_active')
      .eq('tournament_id', tournamentId),
    supabase
      .from('tournament_rounds')
      .select('id, round_number, status')
      .eq('tournament_id', tournamentId)
      .order('round_number', { ascending: true }),
    supabase
      .from('tournament_tables')
      .select('id, round_id, tournament_game_id, table_number, copy_number, scored_at')
      .eq('tournament_id', tournamentId)
      .order('table_number', { ascending: true }),
    supabase
      .from('tournament_table_players')
      .select(
        'round_id, table_id, player_id, raw_vp, manual_rank, is_winner, team_label, table_rank, bonus_awarded, round_score',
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

  const gameById = new Map<string, { title: string; scoring_type: ScoringType }>();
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
    gameById.set(String(row.id), { title, scoring_type: scoringType });
  }

  const rawRounds = (roundsRes.data || []) as Array<Record<string, unknown>>;
  const rawTables = (tablesRes.data || []) as Array<Record<string, unknown>>;
  const rawPlayers = (playersRes.data || []) as Array<Record<string, unknown>>;
  const rawTablePlayers = (tablePlayersRes.data || []) as Array<Record<string, unknown>>;

  const roundNumberById = new Map<string, number>();
  for (const row of rawRounds) {
    roundNumberById.set(String(row.id), Number(row.round_number));
  }

  const tableById = new Map<string, InternalTableMeta>();
  const tablesByRoundId = new Map<string, InternalTableMeta[]>();
  for (const row of rawTables) {
    const id = String(row.id);
    const roundId = String(row.round_id);
    const tournamentGameId = String(row.tournament_game_id);
    const game = gameById.get(tournamentGameId);
    const meta: InternalTableMeta = {
      id,
      round_id: roundId,
      round_number: roundNumberById.get(roundId) ?? 0,
      tournament_game_id: tournamentGameId,
      game_title: game?.title ?? 'Unknown game',
      scoring_type: game?.scoring_type ?? 'individual_vp',
      table_number: Number(row.table_number),
      copy_number: Number(row.copy_number),
      scored: row.scored_at !== null && row.scored_at !== undefined,
    };
    tableById.set(id, meta);
    let list = tablesByRoundId.get(roundId);
    if (!list) {
      list = [];
      tablesByRoundId.set(roundId, list);
    }
    list.push(meta);
  }

  for (const list of tablesByRoundId.values()) {
    list.sort((a, b) => a.table_number - b.table_number);
  }

  const playerById = new Map<string, { id: string; display_name: string; is_active: boolean }>();
  for (const row of rawPlayers) {
    const id = String(row.id);
    playerById.set(id, {
      id,
      display_name: String(row.display_name),
      is_active: Boolean(row.is_active),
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
      scoreRecords.push({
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
      const nameCmp = compareDisplayNames(a.display_name, b.display_name);
      if (nameCmp !== 0) return nameCmp;
      return a.player_id.localeCompare(b.player_id);
    });
  }

  const eligiblePlayers: TournamentPlayerInput[] = [];
  for (const player of playerById.values()) {
    if (player.is_active || seatedPlayerIds.has(player.id)) {
      eligiblePlayers.push({
        id: player.id,
        display_name: player.display_name,
        is_active: player.is_active,
      });
    }
  }

  const computedStandings = computeStandings(eligiblePlayers, scoreRecords);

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
        const scoreSummary = scoreByTableId.get(assignment.table_id);
        const isScored = Boolean(scoreSummary);
        const tablemates = (tablePlayersByTableId.get(assignment.table_id) ?? [])
          .filter((other) => other.player_id !== row.player_id)
          .map((other) => other.display_name)
          .sort(compareDisplayNames);

        return {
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
      })
      .sort((a, b) => a.round_number - b.round_number || a.table_number - b.table_number);

    return {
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
  });

  const rounds: PublicRoundOverview[] = rawRounds
    .map((row) => {
      const roundId = String(row.id);
      const status: PublicRoundOverview['status'] =
        row.status === 'in_progress' || row.status === 'completed' ? row.status : 'pending';
      const roundTables: PublicRoundTable[] = (tablesByRoundId.get(roundId) ?? []).map((table) => {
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
          players,
        };
      });

      return {
        round_number: Number(row.round_number),
        status,
        tables: roundTables,
      };
    })
    .sort((a, b) => a.round_number - b.round_number);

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
      'id, name, format, status, is_public, created_at, updated_at, event:events(name, date, end_date, is_all_day, venue_name)',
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
      'id, name, format, status, is_public, created_at, updated_at, event:events(name, date, end_date, is_all_day, venue_name)',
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
