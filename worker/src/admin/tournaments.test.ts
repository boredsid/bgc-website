import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('../access-auth', () => ({
  verifyAccessJwt: vi.fn(async () => ({ ok: true, email: 'admin@bgc.in' })),
}));
vi.mock('../guest/auth', () => ({
  resolveRole: vi.fn(async () => ({ email: 'admin@bgc.in', role: 'admin' })),
}));

import { getSupabase } from '../supabase';
import { resolveRole } from '../guest/auth';
import worker from '../index';
import {
  parseGamePlayerBounds,
  toNumberOrNull,
  handleListTournaments,
  handleCreateTournament,
  handleGetTournament,
  handleUpdateTournament,
  handleDeleteTournament,
  handleAddTournamentGame,
  handleUpdateTournamentGame,
  handleDeleteTournamentGame,
  handleSyncTournamentPlayers,
  handleAddTournamentPlayer,
  handleUpdateTournamentPlayer,
  handleDeleteTournamentPlayer,
  handleSetTournamentPlayerSeeds,
  handleGenerateTournamentSchedule,
  handleGenerateNextRound,
  handleDeleteLastRound,
  handleSwapTournamentPlayers,
  handleSaveTableScores,
  handleClearTableScores,
  handleLogOpenPlayTable,
  handleDeleteOpenPlayTable,
  handleExportTournament,
} from './tournaments';

function mockEnv() {
  return {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_KEY: 'service-key',
    UPI_ID: 'bgc@upi',
    APPS_SCRIPT_URL: '',
    APPS_SCRIPT_SECRET: '',
    BGC_SITE_URL: 'https://boardgamecompany.in',
    CF_ACCESS_TEAM_DOMAIN: 'bgc.cloudflareaccess.com',
    CF_ACCESS_AUD: 'aud',
    ADMIN_EMAILS: 'admin@bgc.in',
    ENVIRONMENT: 'development',
    REPLAY_TO_BGC_SECRET: 'secret',
    REPLAY_WORKER_URL: 'https://api.replaycon.in',
    DRIVE_API_KEY: 'key',
    EVENT_PHOTOS_FOLDER_ID: 'folder',
  } as any;
}

const mockCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

interface FakeDb {
  events: Array<Record<string, any>>;
  games: Array<Record<string, any>>;
  users: Array<Record<string, any>>;
  registrations: Array<Record<string, any>>;
  tournaments: Array<Record<string, any>>;
  tournament_games: Array<Record<string, any>>;
  tournament_players: Array<Record<string, any>>;
  tournament_rounds: Array<Record<string, any>>;
  tournament_tables: Array<Record<string, any>>;
  tournament_table_players: Array<Record<string, any>>;
}

interface RpcCall {
  fn: string;
  args: Record<string, any>;
}

interface MockOptions {
  rpcHandler?: (
    fn: string,
    args: Record<string, any>,
    db: FakeDb,
  ) => { data?: any; error?: { message: string; code?: string } | null };
  insertError?: Record<string, { message: string; code?: string }>;
}

function createFakeSupabase(initial: Partial<FakeDb> = {}, opts: MockOptions = {}) {
  const db: FakeDb = {
    events: [...(initial.events ?? [])],
    games: [...(initial.games ?? [])],
    users: [...(initial.users ?? [])],
    registrations: [...(initial.registrations ?? [])],
    tournaments: [...(initial.tournaments ?? [])],
    tournament_games: [...(initial.tournament_games ?? [])],
    tournament_players: [...(initial.tournament_players ?? [])],
    tournament_rounds: [...(initial.tournament_rounds ?? [])],
    tournament_tables: [...(initial.tournament_tables ?? [])],
    tournament_table_players: [...(initial.tournament_table_players ?? [])],
  };

  let idSeq = 1;
  const rpcCalls: RpcCall[] = [];

  function enrichRow(table: keyof FakeDb, row: Record<string, any>, selectStr: string) {
    const out = { ...row };
    if (table === 'tournaments' && selectStr.includes('event:events')) {
      out.event = db.events.find((e) => e.id === row.event_id) ?? null;
    }
    if (table === 'tournament_games' && selectStr.includes('game:games')) {
      out.game = db.games.find((g) => g.id === row.game_id) ?? null;
    }
    if (table === 'tournament_players' && selectStr.includes('registration:registrations')) {
      const reg = db.registrations.find((r) => r.id === row.registration_id);
      out.registration = reg
        ? { payment_status: reg.payment_status, is_community_host: reg.is_community_host ?? false }
        : null;
    }
    if ((table === 'tournament_players' || table === 'registrations') && selectStr.includes('user:users')) {
      const user = db.users.find((u) => u.id === row.user_id);
      out.user = user
        ? { is_community_host: user.is_community_host ?? false }
        : null;
    }
    return out;
  }

  function makeBuilder(table: keyof FakeDb) {
    type Filter = (row: Record<string, any>) => boolean;
    const filters: Filter[] = [];
    const orders: Array<{ col: string; ascending: boolean }> = [];
    let selectStr = '*';
    let selectOpts: { count?: string; head?: boolean } | undefined;
    let action: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let writePayload: any = null;
    let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';

    const run = async () => {
      const rows = db[table];

      if (action === 'insert') {
        if (opts.insertError?.[table]) {
          return { data: null, error: opts.insertError[table] };
        }
        const incoming = Array.isArray(writePayload) ? writePayload : [writePayload];
        const inserted: Array<Record<string, any>> = [];
        for (const item of incoming) {
          if (table === 'tournament_games') {
            const dup = rows.find(
              (r) => r.tournament_id === item.tournament_id && r.game_id === item.game_id,
            );
            if (dup) {
              return { data: null, error: { code: '23505', message: 'duplicate key value' } };
            }
          }
          const now = new Date().toISOString();
          const created = {
            id: item.id ?? `${table}-${idSeq++}`,
            created_at: now,
            updated_at: now,
            ...item,
          };
          rows.push(created);
          inserted.push(enrichRow(table, created, selectStr));
        }
        if (singleMode === 'single') return { data: inserted[0] ?? null, error: null };
        if (singleMode === 'maybeSingle') return { data: inserted[0] ?? null, error: null };
        return { data: inserted, error: null };
      }

      const matching = rows.filter((r) => filters.every((f) => f(r)));

      if (action === 'update') {
        const updated: Array<Record<string, any>> = [];
        for (const r of matching) {
          Object.assign(r, writePayload);
          updated.push(enrichRow(table, r, selectStr));
        }
        if (singleMode === 'maybeSingle') return { data: updated[0] ?? null, error: null };
        if (singleMode === 'single') return { data: updated[0] ?? null, error: null };
        return { data: updated, error: null };
      }

      if (action === 'delete') {
        const keep = rows.filter((r) => !filters.every((f) => f(r)));
        db[table] = keep;
        return { data: null, error: null };
      }

      // select
      const sorted = [...matching];
      if (orders.length > 0) {
        sorted.sort((a, b) => {
          for (const ord of orders) {
            const av = a[ord.col];
            const bv = b[ord.col];
            if (av === bv) continue;
            if (av === null || av === undefined) return ord.ascending ? 1 : -1;
            if (bv === null || bv === undefined) return ord.ascending ? -1 : 1;
            const cmp = typeof av === 'number' && typeof bv === 'number'
              ? av - bv
              : String(av).localeCompare(String(bv));
            if (cmp !== 0) return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }

      if (selectOpts?.head) {
        return { data: null, count: sorted.length, error: null };
      }

      const enriched = sorted.map((r) => enrichRow(table, r, selectStr));
      if (singleMode === 'maybeSingle') {
        return { data: enriched[0] ?? null, error: null };
      }
      if (singleMode === 'single') {
        return enriched[0]
          ? { data: enriched[0], error: null }
          : { data: null, error: { message: 'Row not found' } };
      }
      return { data: enriched, count: enriched.length, error: null };
    };

    const builder: any = {
      select(cols = '*', options?: { count?: string; head?: boolean }) {
        selectStr = cols;
        selectOpts = options;
        return builder;
      },
      insert(payload: any) {
        action = 'insert';
        writePayload = payload;
        return builder;
      },
      update(payload: any) {
        action = 'update';
        writePayload = payload;
        return builder;
      },
      delete() {
        action = 'delete';
        return builder;
      },
      eq(col: string, val: any) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      not(col: string, op: string, val: any) {
        if (op === 'is' && val === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined);
        }
        return builder;
      },
      order(col: string, orderOpts?: { ascending?: boolean }) {
        orders.push({ col, ascending: orderOpts?.ascending !== false });
        return builder;
      },
      single() {
        singleMode = 'single';
        return run();
      },
      maybeSingle() {
        singleMode = 'maybeSingle';
        return run();
      },
      then(resolve: any, reject: any) {
        return run().then(resolve, reject);
      },
    };

    return builder;
  }

  const client = {
    from: (table: keyof FakeDb) => makeBuilder(table),
    rpc: async (fn: string, args: Record<string, any>) => {
      rpcCalls.push({ fn, args });
      if (opts.rpcHandler) {
        const res = opts.rpcHandler(fn, args, db);
        return { data: res.data ?? null, error: res.error ?? null };
      }

      const now = new Date().toISOString();

      if (fn === 'append_tournament_round') {
        const tournament = db.tournaments.find((t) => t.id === args.p_tournament_id);
        if (!tournament) return { data: null, error: { message: 'TOURNAMENT_NOT_FOUND' } };
        const existingRounds = db.tournament_rounds.filter(
          (r) => r.tournament_id === args.p_tournament_id,
        );
        const maxRound = existingRounds.reduce((m, r) => Math.max(m, Number(r.round_number)), 0);
        if (args.p_round_number !== maxRound + 1) {
          return { data: null, error: { message: 'ROUND_SEQUENCE_MISMATCH' } };
        }
        if (maxRound > 0) {
          const prevRound = existingRounds.find((r) => Number(r.round_number) === maxRound);
          const unscored = db.tournament_tables.some(
            (tb) => tb.round_id === prevRound?.id && !tb.scored_at,
          );
          if (unscored) {
            return { data: null, error: { message: 'PREVIOUS_ROUND_INCOMPLETE' } };
          }
        }

        const tables: Array<Record<string, any>> = args.p_tables ?? [];
        const assignments: Array<Record<string, any>> = args.p_assignments ?? [];
        const roundId = `tournament_rounds-${idSeq++}`;
        db.tournament_rounds.push({
          id: roundId,
          tournament_id: args.p_tournament_id,
          round_number: args.p_round_number,
          status: tables.length === 0 ? 'completed' : 'pending',
          meta: args.p_round_meta ?? null,
          created_at: now,
        });

        const tableIdByNumber = new Map<number, string>();
        for (const t of tables) {
          const tableId = `tournament_tables-${idSeq++}`;
          tableIdByNumber.set(t.table_number, tableId);
          db.tournament_tables.push({
            id: tableId,
            tournament_id: args.p_tournament_id,
            round_id: roundId,
            tournament_game_id: t.tournament_game_id,
            table_number: t.table_number,
            copy_number: t.copy_number,
            scored_at: null,
            scored_by: null,
            notes: null,
            meta: t.meta ?? null,
            created_at: now,
            updated_at: now,
          });
        }

        for (const a of assignments) {
          const tableId = tableIdByNumber.get(a.table_number);
          if (!tableId) return { data: null, error: { message: 'INVALID_SCHEDULE_TABLE' } };
          db.tournament_table_players.push({
            id: `tournament_table_players-${idSeq++}`,
            tournament_id: args.p_tournament_id,
            round_id: roundId,
            table_id: tableId,
            player_id: a.player_id,
            raw_vp: null,
            manual_rank: null,
            is_winner: null,
            team_label: null,
            effective_vp: null,
            table_rank: null,
            bonus_awarded: false,
            round_score: null,
            created_at: now,
            updated_at: now,
          });
        }

        if (tournament.status === 'draft') tournament.status = 'scheduled';
        tournament.updated_by = args.p_actor ?? null;
        tournament.updated_at = now;
        return {
          data: {
            round_id: roundId,
            round_number: args.p_round_number,
            tables_created: tables.length,
            assignments_created: assignments.length,
          },
          error: null,
        };
      }

      if (fn === 'delete_last_tournament_round') {
        const tournament = db.tournaments.find((t) => t.id === args.p_tournament_id);
        if (!tournament) return { data: null, error: { message: 'TOURNAMENT_NOT_FOUND' } };
        const round = db.tournament_rounds.find(
          (r) => r.id === args.p_round_id && r.tournament_id === args.p_tournament_id,
        );
        if (!round) return { data: null, error: { message: 'ROUND_NOT_FOUND' } };
        const maxRound = db.tournament_rounds
          .filter((r) => r.tournament_id === args.p_tournament_id)
          .reduce((m, r) => Math.max(m, Number(r.round_number)), 0);
        if (Number(round.round_number) !== maxRound) {
          return { data: null, error: { message: 'NOT_LATEST_ROUND' } };
        }
        const hasScores = db.tournament_tables.some(
          (tb) => tb.round_id === round.id && tb.scored_at !== null && tb.scored_at !== undefined,
        );
        if (!args.p_force && hasScores) {
          return { data: null, error: { message: 'ROUND_HAS_SCORES' } };
        }

        db.tournament_rounds = db.tournament_rounds.filter((r) => r.id !== round.id);
        db.tournament_tables = db.tournament_tables.filter((tb) => tb.round_id !== round.id);
        db.tournament_table_players = db.tournament_table_players.filter(
          (tp) => tp.round_id !== round.id,
        );

        const roundsRemaining = db.tournament_rounds.filter(
          (r) => r.tournament_id === args.p_tournament_id,
        ).length;
        const scoredRemaining = db.tournament_tables.filter(
          (tb) =>
            tb.tournament_id === args.p_tournament_id &&
            tb.scored_at !== null &&
            tb.scored_at !== undefined,
        ).length;
        if (
          roundsRemaining === 0 &&
          (tournament.status === 'scheduled' || tournament.status === 'in_progress')
        ) {
          tournament.status = 'draft';
        } else if (scoredRemaining === 0 && tournament.status === 'in_progress') {
          tournament.status = 'scheduled';
        }
        tournament.updated_by = args.p_actor ?? null;
        tournament.updated_at = now;
        return {
          data: { deleted_round_id: round.id, tournament_status: tournament.status },
          error: null,
        };
      }

      if (fn === 'set_tournament_player_seeds') {
        const tournament = db.tournaments.find((t) => t.id === args.p_tournament_id);
        if (!tournament) return { data: null, error: { message: 'TOURNAMENT_NOT_FOUND' } };
        const ids: string[] = args.p_player_ids ?? [];
        const unique = new Set(ids);
        const tournamentPlayers = db.tournament_players.filter(
          (p) => p.tournament_id === args.p_tournament_id,
        );
        const tpById = new Map(tournamentPlayers.map((p) => [p.id, p]));
        if (unique.size !== ids.length || ids.some((id) => !tpById.has(id))) {
          return { data: null, error: { message: 'INVALID_SEED_PLAYERS' } };
        }
        for (const p of tournamentPlayers) {
          p.seed = null;
          p.updated_at = now;
        }
        ids.forEach((id, idx) => {
          const p = tpById.get(id)!;
          p.seed = idx + 1;
          p.updated_at = now;
        });
        tournament.updated_by = args.p_actor ?? null;
        tournament.updated_at = now;
        return { data: ids.length, error: null };
      }

      if (fn === 'log_open_play_table') {
        const tournament = db.tournaments.find((t) => t.id === args.p_tournament_id);
        if (!tournament) return { data: null, error: { message: 'TOURNAMENT_NOT_FOUND' } };
        if (tournament.format !== 'open_play') {
          return { data: null, error: { message: 'INVALID_FORMAT_FOR_OPEN_PLAY' } };
        }
        const game = db.tournament_games.find(
          (g) =>
            g.id === args.p_tournament_game_id && g.tournament_id === args.p_tournament_id,
        );
        if (!game) return { data: null, error: { message: 'INVALID_SCHEDULE_GAME' } };
        const entries: Array<Record<string, any>> = args.p_entries ?? [];
        const distinctIds = new Set(entries.map((e) => e.player_id));
        if (entries.length < 2 || distinctIds.size !== entries.length) {
          return { data: null, error: { message: 'SCORE_PLAYERS_MISMATCH' } };
        }
        const playerIds = new Set(
          db.tournament_players
            .filter((p) => p.tournament_id === args.p_tournament_id)
            .map((p) => p.id),
        );
        if (entries.some((e) => !playerIds.has(e.player_id))) {
          return { data: null, error: { message: 'INVALID_SCHEDULE_PLAYER' } };
        }

        const nextRound =
          db.tournament_rounds
            .filter((r) => r.tournament_id === args.p_tournament_id)
            .reduce((m, r) => Math.max(m, Number(r.round_number)), 0) + 1;
        const roundId = `tournament_rounds-${idSeq++}`;
        const tableId = `tournament_tables-${idSeq++}`;
        db.tournament_rounds.push({
          id: roundId,
          tournament_id: args.p_tournament_id,
          round_number: nextRound,
          status: 'completed',
          meta: args.p_round_meta ?? { label: `Game #${nextRound}` },
          created_at: now,
        });
        db.tournament_tables.push({
          id: tableId,
          tournament_id: args.p_tournament_id,
          round_id: roundId,
          tournament_game_id: args.p_tournament_game_id,
          table_number: 1,
          copy_number: 1,
          scored_at: now,
          scored_by: args.p_actor ?? null,
          notes: args.p_notes ?? null,
          meta: args.p_table_meta ?? null,
          created_at: now,
          updated_at: now,
        });
        for (const e of entries) {
          db.tournament_table_players.push({
            id: `tournament_table_players-${idSeq++}`,
            tournament_id: args.p_tournament_id,
            round_id: roundId,
            table_id: tableId,
            player_id: e.player_id,
            raw_vp: e.raw_vp ?? null,
            manual_rank: e.manual_rank ?? null,
            is_winner: e.is_winner ?? null,
            team_label: e.team_label ?? null,
            effective_vp: e.effective_vp ?? null,
            table_rank: e.table_rank,
            bonus_awarded: Boolean(e.bonus_awarded),
            round_score: e.round_score,
            created_at: now,
            updated_at: now,
          });
        }
        if (tournament.status === 'draft' || tournament.status === 'scheduled') {
          tournament.status = 'in_progress';
        }
        tournament.updated_by = args.p_actor ?? null;
        tournament.updated_at = now;
        return {
          data: {
            round_id: roundId,
            round_number: nextRound,
            table_id: tableId,
            tournament_status: tournament.status,
          },
          error: null,
        };
      }

      if (fn === 'delete_open_play_table') {
        const tournament = db.tournaments.find((t) => t.id === args.p_tournament_id);
        if (!tournament) return { data: null, error: { message: 'TOURNAMENT_NOT_FOUND' } };
        if (tournament.format !== 'open_play') {
          return { data: null, error: { message: 'INVALID_FORMAT_FOR_OPEN_PLAY' } };
        }
        const table = db.tournament_tables.find(
          (tb) => tb.id === args.p_table_id && tb.tournament_id === args.p_tournament_id,
        );
        if (!table) return { data: null, error: { message: 'TABLE_NOT_FOUND' } };
        const roundId = table.round_id;
        db.tournament_rounds = db.tournament_rounds.filter((r) => r.id !== roundId);
        db.tournament_tables = db.tournament_tables.filter((tb) => tb.round_id !== roundId);
        db.tournament_table_players = db.tournament_table_players.filter(
          (tp) => tp.round_id !== roundId,
        );
        const scoredRemaining = db.tournament_tables.filter(
          (tb) =>
            tb.tournament_id === args.p_tournament_id &&
            tb.scored_at !== null &&
            tb.scored_at !== undefined,
        ).length;
        if (scoredRemaining === 0 && tournament.status === 'in_progress') {
          tournament.status = tournament.is_public ? 'scheduled' : 'draft';
        }
        tournament.updated_by = args.p_actor ?? null;
        tournament.updated_at = now;
        return {
          data: {
            deleted_table_id: args.p_table_id,
            deleted_round_id: roundId,
            tournament_status: tournament.status,
          },
          error: null,
        };
      }

      if (fn === 'apply_tournament_roster_changes') {
        const tournament = db.tournaments.find((t) => t.id === args.p_tournament_id);
        if (!tournament) return { data: null, error: { message: 'TOURNAMENT_NOT_FOUND' } };
        const tournamentTables = db.tournament_tables.filter(
          (tb) => tb.tournament_id === args.p_tournament_id,
        );
        const started = tournamentTables.some((tb) => tb.scored_at);
        if (args.p_expect_started !== null && started !== args.p_expect_started) {
          return { data: null, error: { message: 'TOURNAMENT_STATE_CHANGED' } };
        }
        const removeIds: string[] = args.p_remove_player_ids ?? [];
        if (removeIds.length > 0 && started) {
          return { data: null, error: { message: 'ROSTER_REMOVE_AFTER_START' } };
        }
        const before = db.tournament_players.length;
        db.tournament_players = db.tournament_players.filter(
          (p) => !(p.tournament_id === args.p_tournament_id && removeIds.includes(p.id)),
        );
        db.tournament_table_players = db.tournament_table_players.filter(
          (tp) => !removeIds.includes(tp.player_id),
        );
        const removed = before - db.tournament_players.length;

        const playerIds: string[] = [];
        for (const np of args.p_new_players ?? []) {
          const id = `tournament_players-${idSeq++}`;
          db.tournament_players.push({
            id,
            tournament_id: args.p_tournament_id,
            user_id: np.user_id ?? null,
            registration_id: np.registration_id ?? null,
            seat_index: np.seat_index ?? 1,
            display_name: np.display_name,
            phone: np.phone ?? null,
            source: np.source ?? 'walk_in',
            is_active: true,
            seed: null,
            created_at: now,
            updated_at: now,
          });
          playerIds.push(id);
        }

        const roundNumberOf = (roundId: string) =>
          Number(db.tournament_rounds.find((r) => r.id === roundId)?.round_number ?? 0);
        for (const seat of args.p_seats ?? []) {
          const table = tournamentTables.find((tb) => tb.id === seat.table_id);
          if (!table) return { data: null, error: { message: 'INVALID_SEAT_TABLE' } };
          const roundNumber = roundNumberOf(table.round_id);
          const roundStarted = tournamentTables.some(
            (tb) => tb.scored_at && roundNumberOf(tb.round_id) >= roundNumber,
          );
          if (roundStarted) return { data: null, error: { message: 'LATE_SEAT_ROUND_STARTED' } };
          const game = db.tournament_games.find((g) => g.id === table.tournament_game_id);
          const seated = db.tournament_table_players.filter((tp) => tp.table_id === table.id);
          if (seated.length >= Number(game?.max_players ?? 0)) {
            return { data: null, error: { message: 'LATE_SEAT_TABLE_FULL' } };
          }
          db.tournament_table_players.push({
            id: `tournament_table_players-${idSeq++}`,
            tournament_id: args.p_tournament_id,
            round_id: table.round_id,
            table_id: table.id,
            player_id: playerIds[seat.player_index],
            raw_vp: null,
            manual_rank: null,
            is_winner: null,
            team_label: null,
            effective_vp: null,
            table_rank: null,
            bonus_awarded: false,
            round_score: null,
            created_at: now,
            updated_at: now,
          });
        }

        return {
          data: { started, removed, player_ids: playerIds, seated: (args.p_seats ?? []).length },
          error: null,
        };
      }

      return { data: { ok: true }, error: null };
    },
  };

  return { client, db, rpcCalls };
}

function reqJson(path: string, method: string, body?: unknown) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function parseJson(res: Response): Promise<any> {
  return JSON.parse(await res.text());
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

describe('parseGamePlayerBounds', () => {
  it('parses standard ranges, en-dashes, pluses, singles, and clamps min >= 2', () => {
    expect(parseGamePlayerBounds('2-4', 4)).toEqual({ min_players: 2, max_players: 4 });
    expect(parseGamePlayerBounds('3–5', null)).toEqual({ min_players: 3, max_players: 5 });
    expect(parseGamePlayerBounds('1-4', 4)).toEqual({ min_players: 2, max_players: 4 });
    expect(parseGamePlayerBounds('4', null)).toEqual({ min_players: 4, max_players: 4 });
    expect(parseGamePlayerBounds('2-6+', null)).toEqual({ min_players: 2, max_players: 6 });
    expect(parseGamePlayerBounds('1', null)).toEqual({ min_players: 2, max_players: 2 });
    expect(parseGamePlayerBounds('4+', 6)).toEqual({ min_players: 4, max_players: 6 });
    expect(parseGamePlayerBounds(null, null)).toEqual({ min_players: 2, max_players: 4 });
    expect(parseGamePlayerBounds(null, 5)).toEqual({ min_players: 2, max_players: 5 });
    expect(parseGamePlayerBounds('various', null)).toEqual({ min_players: 2, max_players: 4 });
  });
});

describe('toNumberOrNull', () => {
  it('safely coerces Postgres numeric strings and rejects non-finite values', () => {
    expect(toNumberOrNull('80.0000')).toBe(80);
    expect(toNumberOrNull('45.5')).toBe(45.5);
    expect(toNumberOrNull(0)).toBe(0);
    expect(toNumberOrNull(null)).toBeNull();
    expect(toNumberOrNull(undefined)).toBeNull();
    expect(toNumberOrNull('')).toBeNull();
    expect(toNumberOrNull('not-a-number')).toBeNull();
    expect(toNumberOrNull(Number.NaN)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// List & Create & Get
// ---------------------------------------------------------------------------

describe('handleListTournaments', () => {
  it('returns tournaments ordered newest-first with aggregated counts and optional event_id filter', async () => {
    const { client } = createFakeSupabase({
      events: [
        { id: 'e1', name: 'Board Game Sunday', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Indiranagar', is_published: true },
        { id: 'e2', name: 'Euro Night', date: '2026-12-15T18:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Hall', venue_area: 'Koramangala', is_published: true },
      ],
      tournaments: [
        { id: 't1', event_id: 'e1', name: 'Tour 1', format: 'tabletop_tour', status: 'in_progress', config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }, is_public: true, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z' },
        { id: 't2', event_id: 'e2', name: 'Tour 2', format: 'tabletop_tour', status: 'draft', config: {}, is_public: false, created_at: '2026-12-05T10:00:00Z', updated_at: '2026-12-05T10:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0 },
        { id: 'tg2', tournament_id: 't1', game_id: 'g2', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 1 },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't1', display_name: 'Asha', is_active: true },
        { id: 'p2', tournament_id: 't1', display_name: 'Bala', is_active: true },
        { id: 'p3', tournament_id: 't1', display_name: 'Dropped', is_active: false },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't1', round_number: 1, status: 'completed' },
        { id: 'r2', tournament_id: 't1', round_number: 2, status: 'in_progress' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't1', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T16:00:00Z' },
        { id: 'tb2', tournament_id: 't1', round_id: 'r2', tournament_game_id: 'tg2', table_number: 1, copy_number: 1, scored_at: null },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleListTournaments(new URL('http://localhost/api/admin/tournaments'), mockEnv());
    expect(res.status).toBe(200);
    const data = await parseJson(res);
    expect(data.tournaments.map((t: any) => t.id)).toEqual(['t2', 't1']);
    const t1 = data.tournaments[1];
    expect(t1.event.name).toBe('Board Game Sunday');
    expect(t1.game_count).toBe(2);
    expect(t1.active_player_count).toBe(2);
    expect(t1.rounds_total).toBe(2);
    expect(t1.rounds_completed).toBe(1);
    expect(t1.tables_total).toBe(2);
    expect(t1.tables_scored).toBe(1);

    const filteredRes = await handleListTournaments(
      new URL('http://localhost/api/admin/tournaments?event_id=e1'),
      mockEnv(),
    );
    const filtered = await parseJson(filteredRes);
    expect(filtered.tournaments).toHaveLength(1);
    expect(filtered.tournaments[0].id).toBe('t1');
  });
});

describe('handleCreateTournament', () => {
  it('creates with default name and expands multi-seat confirmed non-host registrations', async () => {
    const { client, db } = createFakeSupabase({
      events: [{ id: 'e1', name: 'Winter Meetup' }],
      registrations: [
        { id: 'reg1', event_id: 'e1', user_id: 'u1', name: 'Asha', phone: '9876543210', seats: 3, payment_status: 'confirmed', is_community_host: false, created_at: '2026-12-01T10:00:00Z' },
        { id: 'reg2', event_id: 'e1', user_id: 'u2', name: 'Host Sid', phone: '9876543211', seats: 1, payment_status: 'confirmed', is_community_host: true, created_at: '2026-12-01T10:01:00Z' },
        { id: 'reg3', event_id: 'e1', user_id: 'u3', name: 'Pending Dev', phone: '9876543212', seats: 1, payment_status: 'pending', is_community_host: false, created_at: '2026-12-01T10:02:00Z' },
        { id: 'reg4', event_id: 'e1', user_id: 'u4', name: 'Cancelled Carl', phone: '9876543213', seats: 2, payment_status: 'cancelled', is_community_host: false, created_at: '2026-12-01T10:03:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', { event_id: 'e1', name: '   ' }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(201);
    const data = await parseJson(res);
    expect(data.tournament.name).toBe('Winter Meetup — Tabletop Tour');
    expect(data.tournament.format).toBe('tabletop_tour');
    expect(data.tournament.created_by).toBe('admin@bgc.in');
    expect(data.imported_players).toBe(3);

    expect(db.tournament_players).toHaveLength(3);
    expect(db.tournament_players[0]).toMatchObject({
      registration_id: 'reg1',
      seat_index: 1,
      display_name: 'Asha',
      user_id: 'u1',
      phone: '9876543210',
      source: 'registration',
      is_active: true,
    });
    expect(db.tournament_players[1]).toMatchObject({
      registration_id: 'reg1',
      seat_index: 2,
      display_name: 'Asha +1',
      user_id: null,
      phone: null,
    });
    expect(db.tournament_players[2]).toMatchObject({
      registration_id: 'reg1',
      seat_index: 3,
      display_name: 'Asha +2',
      user_id: null,
      phone: null,
    });
  });

  it('returns 404 when event does not exist and 400 on invalid config', async () => {
    const { client } = createFakeSupabase({ events: [{ id: 'e1', name: 'Event 1' }] });
    (getSupabase as any).mockReturnValue(client);

    const missingEvent = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', { event_id: 'missing' }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(missingEvent.status).toBe(404);

    const badConfig = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', {
        event_id: 'e1',
        config: { min_score: 90, max_score: 50 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badConfig.status).toBe(400);
    expect((await parseJson(badConfig)).error).toContain('max_score');
  });

  it('respects include_hosts and include_pending options when importing registrations', async () => {
    const { client, db } = createFakeSupabase({
      events: [{ id: 'e1', name: 'Board Game Bash' }],
      registrations: [
        { id: 'reg1', event_id: 'e1', user_id: 'u1', name: 'Host Sid', phone: '9876543211', seats: 1, payment_status: 'confirmed', is_community_host: true },
        { id: 'reg2', event_id: 'e1', user_id: 'u2', name: 'Pending Dev', phone: '9876543212', seats: 1, payment_status: 'pending', is_community_host: false },
        { id: 'reg3', event_id: 'e1', user_id: 'u3', name: 'Cancelled Carl', phone: '9876543213', seats: 1, payment_status: 'cancelled', is_community_host: false },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', {
        event_id: 'e1',
        name: 'Custom Cup',
        include_hosts: true,
        include_pending: true,
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(201);
    const data = await parseJson(res);
    expect(data.tournament.name).toBe('Custom Cup');
    expect(data.imported_players).toBe(2);
    expect(db.tournament_players.map((p) => p.display_name)).toEqual(['Host Sid', 'Pending Dev']);
  });
});

// ---------------------------------------------------------------------------
// Games CRUD
// ---------------------------------------------------------------------------

describe('tournament games CRUD', () => {
  it('adds a game with parsed player bounds and auto display_order, and rejects duplicates with 409', async () => {
    const { client } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: {} }],
      games: [{ id: 'g1', title: 'Wingspan', player_count: '1-5', max_players: 5, complexity: 'medium' }],
      tournament_games: [
        { id: 'tg0', tournament_id: 't1', game_id: 'g0', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 2 },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleAddTournamentGame(
      't1',
      reqJson('/api/admin/tournaments/t1/games', 'POST', { game_id: 'g1' }),
      mockEnv(),
    );
    expect(res.status).toBe(201);
    const data = await parseJson(res);
    expect(data.game).toMatchObject({
      game_id: 'g1',
      title: 'Wingspan',
      copies: 1,
      min_players: 2,
      max_players: 5,
      scoring_type: 'individual_vp',
      display_order: 3,
      has_scored_tables: false,
    });
    expect(data.feasibility).toBeDefined();

    const dupRes = await handleAddTournamentGame(
      't1',
      reqJson('/api/admin/tournaments/t1/games', 'POST', { game_id: 'g1' }),
      mockEnv(),
    );
    expect(dupRes.status).toBe(409);
    expect((await parseJson(dupRes)).code).toBe('duplicate_game');
  });

  it('blocks scoring_type change and delete when game has scored tables (409)', async () => {
    const { client, db } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'in_progress', config: {} }],
      games: [{ id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4, complexity: 'light' }],
      tournament_games: [
        { id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0 },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't1', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const changeTypeRes = await handleUpdateTournamentGame(
      't1',
      'tg1',
      reqJson('/api/admin/tournaments/t1/games/tg1', 'PATCH', { scoring_type: 'single_winner' }),
      mockEnv(),
    );
    expect(changeTypeRes.status).toBe(409);
    expect((await parseJson(changeTypeRes)).code).toBe('game_has_scored_tables');

    // Same scoring_type + copies change should still succeed
    const sameTypeRes = await handleUpdateTournamentGame(
      't1',
      'tg1',
      reqJson('/api/admin/tournaments/t1/games/tg1', 'PATCH', { scoring_type: 'individual_vp', copies: 2 }),
      mockEnv(),
    );
    expect(sameTypeRes.status).toBe(200);
    expect((await parseJson(sameTypeRes)).game.copies).toBe(2);

    const deleteBlocked = await handleDeleteTournamentGame('t1', 'tg1', mockEnv());
    expect(deleteBlocked.status).toBe(409);
    expect((await parseJson(deleteBlocked)).code).toBe('game_has_scored_tables');

    // Once scores are cleared, deletion succeeds
    db.tournament_tables[0].scored_at = null;
    const deleteOk = await handleDeleteTournamentGame('t1', 'tg1', mockEnv());
    expect(deleteOk.status).toBe(200);
    expect(await parseJson(deleteOk)).toMatchObject({ success: true, id: 'tg1' });
  });
});

// ---------------------------------------------------------------------------
// Players sync & CRUD
// ---------------------------------------------------------------------------

describe('tournament players sync and CRUD', () => {
  it('before the start, sync refreshes the roster: adds new seats, drops cancelled ones, keeps renames', async () => {
    const { client, db } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: {} }],
      registrations: [
        { id: 'reg1', event_id: 'e1', user_id: 'u1', name: 'Asha', phone: '9876543210', seats: 2, payment_status: 'confirmed', is_community_host: false },
        { id: 'reg2', event_id: 'e1', user_id: 'u2', name: 'Cancelled Bob', phone: '9876543211', seats: 1, payment_status: 'cancelled', is_community_host: false },
        { id: 'reg3', event_id: 'e1', user_id: 'u3', name: 'Newcomer', phone: '9876543212', seats: 1, payment_status: 'confirmed', is_community_host: false },
      ],
      tournament_players: [
        // Existing seat 1 renamed by admin — must NOT be overwritten
        { id: 'tp1', tournament_id: 't1', registration_id: 'reg1', seat_index: 1, display_name: 'Asha K.', user_id: 'u1', phone: '9876543210', source: 'registration', is_active: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'tp2', tournament_id: 't1', registration_id: 'reg2', seat_index: 1, display_name: 'Cancelled Bob', user_id: 'u2', phone: '9876543211', source: 'registration', is_active: true, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'tp-walk', tournament_id: 't1', registration_id: null, seat_index: 1, display_name: 'Walk-in Wes', user_id: null, phone: null, source: 'walk_in', is_active: true, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const firstSync = await handleSyncTournamentPlayers(
      't1',
      new Request('http://localhost/api/admin/tournaments/t1/players/sync', { method: 'POST' }),
      mockEnv(),
    );
    expect(firstSync.status).toBe(200);
    const firstBody = await parseJson(firstSync);
    expect(firstBody.mode).toBe('refresh');
    expect(firstBody.added).toBe(2); // reg1 seat 2 + reg3 seat 1
    expect(firstBody.removed).toBe(1); // cancelled Bob
    expect(firstBody.cancelled_count).toBe(0);
    expect(firstBody.seating).toBeNull();
    expect(firstBody.players.map((p: any) => p.display_name).sort()).toEqual(
      ['Asha +1', 'Asha K.', 'Newcomer', 'Walk-in Wes'].sort(),
    );
    expect(db.tournament_players.find((p) => p.id === 'tp1')?.display_name).toBe('Asha K.');
    expect(db.tournament_players.some((p) => p.id === 'tp2')).toBe(false);

    // Second sync is idempotent
    const secondSync = await handleSyncTournamentPlayers(
      't1',
      reqJson('/api/admin/tournaments/t1/players/sync', 'POST', {}),
      mockEnv(),
    );
    expect(secondSync.status).toBe(200);
    const secondBody = await parseJson(secondSync);
    expect(secondBody.added).toBe(0);
    expect(secondBody.removed).toBe(0);
  });

  it('before the start, unticking hosts / pending on a later sync removes those seats', async () => {
    const { client, db } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: {} }],
      registrations: [
        { id: 'reg-c', event_id: 'e1', user_id: 'u1', name: 'Confirmed Cara', phone: '9876543210', seats: 1, payment_status: 'confirmed', is_community_host: false },
        { id: 'reg-h', event_id: 'e1', user_id: 'u2', name: 'Host Hari', phone: '9876543211', seats: 1, payment_status: 'confirmed', is_community_host: true },
        { id: 'reg-p', event_id: 'e1', user_id: 'u3', name: 'Pending Pia', phone: '9876543212', seats: 2, payment_status: 'pending', is_community_host: false },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const withAll = await handleSyncTournamentPlayers(
      't1',
      reqJson('/api/admin/tournaments/t1/players/sync', 'POST', { include_hosts: true, include_pending: true }),
      mockEnv(),
    );
    expect((await parseJson(withAll)).added).toBe(4);

    const confirmedOnly = await handleSyncTournamentPlayers(
      't1',
      reqJson('/api/admin/tournaments/t1/players/sync', 'POST', {}),
      mockEnv(),
    );
    const body = await parseJson(confirmedOnly);
    expect(body.added).toBe(0);
    expect(body.removed).toBe(3); // host + both pending seats
    expect(db.tournament_players.map((p) => p.display_name)).toEqual(['Confirmed Cara']);
  });

  it('after scoring starts, sync only adds — nobody is removed', async () => {
    const { client, db } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'KOTH', format: 'king_of_the_hill', status: 'in_progress', config: {} }],
      registrations: [
        { id: 'reg-h', event_id: 'e1', user_id: 'u2', name: 'Host Hari', phone: '9876543211', seats: 1, payment_status: 'confirmed', is_community_host: true },
        { id: 'reg-x', event_id: 'e1', user_id: 'u4', name: 'Cancelled Cy', phone: '9876543213', seats: 1, payment_status: 'cancelled', is_community_host: false },
        { id: 'reg-n', event_id: 'e1', user_id: 'u5', name: 'New Nia', phone: '9876543214', seats: 1, payment_status: 'confirmed', is_community_host: false },
      ],
      tournament_players: [
        { id: 'tp-h', tournament_id: 't1', registration_id: 'reg-h', seat_index: 1, display_name: 'Host Hari', source: 'registration', is_active: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'tp-x', tournament_id: 't1', registration_id: 'reg-x', seat_index: 1, display_name: 'Cancelled Cy', source: 'registration', is_active: true, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
      tournament_rounds: [{ id: 'r1', tournament_id: 't1', round_number: 1, status: 'completed', created_at: '2026-12-01T00:00:00Z' }],
      tournament_tables: [{ id: 'tb1', tournament_id: 't1', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-01T01:00:00Z', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleSyncTournamentPlayers(
      't1',
      reqJson('/api/admin/tournaments/t1/players/sync', 'POST', {}),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    const body = await parseJson(res);
    expect(body.mode).toBe('add_only');
    expect(body.added).toBe(1);
    expect(body.removed).toBe(0);
    expect(body.cancelled_count).toBe(1);
    expect(body.seating).toBeNull(); // not a Tabletop Tour
    expect(db.tournament_players.map((p) => p.id)).toEqual(
      expect.arrayContaining(['tp-h', 'tp-x']),
    );
  });

  it('adds walk-in player, links user_id by phone, updates phone, and guards deleting scored players', async () => {
    const { client, db } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: {} }],
      users: [
        { id: 'u-match', phone: '9876543210' },
        { id: 'u-other', phone: '9123456789' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const badPhone = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', { display_name: 'Walk-in', phone: '123' }),
      mockEnv(),
    );
    expect(badPhone.status).toBe(400);

    const addRes = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', {
        display_name: '  Priya  ',
        phone: '+91 98765-43210',
      }),
      mockEnv(),
    );
    expect(addRes.status).toBe(201);
    const added = await parseJson(addRes);
    expect(added.player).toMatchObject({
      display_name: 'Priya',
      phone: '9876543210',
      user_id: 'u-match',
      source: 'walk_in',
      seat_index: 1,
      is_active: true,
    });

    const tpId = added.player.id;

    // Update phone to another user -> links new user_id
    const updRes = await handleUpdateTournamentPlayer(
      't1',
      tpId,
      reqJson(`/api/admin/tournaments/t1/players/${tpId}`, 'PATCH', { phone: '9123456789' }),
      mockEnv(),
    );
    expect(updRes.status).toBe(200);
    expect((await parseJson(updRes)).player).toMatchObject({
      phone: '9123456789',
      user_id: 'u-other',
    });

    // Clear phone
    const clearRes = await handleUpdateTournamentPlayer(
      't1',
      tpId,
      reqJson(`/api/admin/tournaments/t1/players/${tpId}`, 'PATCH', { phone: '' }),
      mockEnv(),
    );
    expect(clearRes.status).toBe(200);
    expect((await parseJson(clearRes)).player.phone).toBeNull();

    // Scored player cannot be deleted
    db.tournament_table_players.push({
      id: 'ttp1',
      tournament_id: 't1',
      round_id: 'r1',
      table_id: 'tb1',
      player_id: tpId,
      round_score: '80.0000',
    });
    const delBlocked = await handleDeleteTournamentPlayer('t1', tpId, mockEnv());
    expect(delBlocked.status).toBe(409);
    expect((await parseJson(delBlocked)).code).toBe('player_has_scores');

    // Unscored player deletes cleanly
    db.tournament_table_players = [];
    const delOk = await handleDeleteTournamentPlayer('t1', tpId, mockEnv());
    expect(delOk.status).toBe(200);
    expect(await parseJson(delOk)).toMatchObject({ success: true, id: tpId });
  });
});

// ---------------------------------------------------------------------------
// Late joiners in a running Tabletop Tour
// ---------------------------------------------------------------------------

describe('late joiners in a running Tabletop Tour', () => {
  const ts = '2026-12-01T00:00:00Z';

  // 6 players, 3 games, 3 rounds of two 3-player tables. Round 1 is scored.
  function runningTour(opts: { round2Scored?: boolean; cascadiaMax?: number } = {}) {
    const games = [
      { id: 'g-azul', title: 'Azul' },
      { id: 'g-brass', title: 'Brass' },
      { id: 'g-cascadia', title: 'Cascadia' },
    ];
    const tournament_games = [
      { id: 'tg-a', tournament_id: 't1', game_id: 'g-azul', copies: 2, min_players: 3, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: ts },
      { id: 'tg-b', tournament_id: 't1', game_id: 'g-brass', copies: 2, min_players: 3, max_players: 4, scoring_type: 'individual_vp', display_order: 1, created_at: ts },
      { id: 'tg-c', tournament_id: 't1', game_id: 'g-cascadia', copies: 2, min_players: 3, max_players: opts.cascadiaMax ?? 4, scoring_type: 'individual_vp', display_order: 2, created_at: ts },
    ];
    const players = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((id, i) => ({
      id, tournament_id: 't1', registration_id: null, seat_index: 1, display_name: `Player ${i + 1}`,
      source: 'walk_in', is_active: true, created_at: `2026-12-01T00:0${i}:00Z`, updated_at: ts,
    }));
    const rounds = [1, 2, 3].map((n) => ({
      id: `r${n}`, tournament_id: 't1', round_number: n,
      status: n === 1 ? 'completed' : n === 2 && opts.round2Scored ? 'in_progress' : 'pending', created_at: ts,
    }));
    // [round, table, game, players]
    const layout: Array<[number, number, string, string[]]> = [
      [1, 1, 'tg-a', ['p1', 'p2', 'p3']],
      [1, 2, 'tg-b', ['p4', 'p5', 'p6']],
      [2, 1, 'tg-b', ['p1', 'p2', 'p4']],
      [2, 2, 'tg-c', ['p3', 'p5', 'p6']],
      [3, 1, 'tg-c', ['p1', 'p4', 'p5']],
      [3, 2, 'tg-a', ['p2', 'p3', 'p6']],
    ];
    const tournament_tables = layout.map(([r, t, g]) => ({
      id: `tb${r}${t}`, tournament_id: 't1', round_id: `r${r}`, tournament_game_id: g,
      table_number: t, copy_number: 1,
      scored_at: r === 1 || (r === 2 && t === 1 && opts.round2Scored) ? '2026-12-01T01:00:00Z' : null,
      created_at: ts, updated_at: ts,
    }));
    const tournament_table_players = layout.flatMap(([r, t, , ps]) =>
      ps.map((pid) => ({
        id: `ttp-${r}${t}-${pid}`, tournament_id: 't1', round_id: `r${r}`, table_id: `tb${r}${t}`, player_id: pid,
        round_score: tournament_tables.find((tb) => tb.id === `tb${r}${t}`)!.scored_at ? '10' : null,
        table_rank: tournament_tables.find((tb) => tb.id === `tb${r}${t}`)!.scored_at ? '1' : null,
        bonus_awarded: false, created_at: ts, updated_at: ts,
      })),
    );
    return createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'in_progress', config: {} }],
      games,
      tournament_games,
      tournament_players: players,
      tournament_rounds: rounds,
      tournament_tables,
      tournament_table_players,
    });
  }

  it('seats a walk-in in every round after the last scored one, without moving anyone', async () => {
    const { client, db } = runningTour();
    (getSupabase as any).mockReturnValue(client);
    const seatedBefore = db.tournament_table_players.map((tp) => `${tp.table_id}:${tp.player_id}`);

    const res = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', { display_name: 'Late Lou' }),
      mockEnv(),
    );
    expect(res.status).toBe(201);
    const body = await parseJson(res);
    const louId = body.player.id;

    expect(body.seating.from_round).toBe(2);
    const lou = body.seating.players[0];
    expect(lou.player_id).toBe(louId);
    expect(lou.full_rounds).toEqual([]);
    expect(lou.seats.map((s: any) => s.round_number)).toEqual([2, 3]);
    // Two different games across the two rounds.
    expect(new Set(lou.seats.map((s: any) => s.tournament_game_id)).size).toBe(2);

    // Nobody already seated was touched; Lou was added on top.
    const seatedAfter = db.tournament_table_players.map((tp) => `${tp.table_id}:${tp.player_id}`);
    expect(seatedAfter).toEqual(expect.arrayContaining(seatedBefore));
    expect(db.tournament_table_players.filter((tp) => tp.player_id === louId)).toHaveLength(2);
    expect(db.tournament_table_players.some((tp) => tp.player_id === louId && tp.round_id === 'r1')).toBe(false);

    // Lou has no scores yet, so the missed round counts as 0.
    const standing = body.detail.standings.find((s: any) => s.player_id === louId);
    expect(standing.total_score).toBe(0);
  });

  it('skips a round that is part-way scored and reports rounds with no open seat', async () => {
    const { client } = runningTour({ round2Scored: true, cascadiaMax: 3 });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', { display_name: 'Late Lou' }),
      mockEnv(),
    );
    expect(res.status).toBe(201);
    const body = await parseJson(res);
    expect(body.seating.from_round).toBe(3);
    // Round 3: Cascadia table is full (max 3), so Lou goes to the Azul table.
    expect(body.seating.players[0].seats).toEqual([
      expect.objectContaining({ round_number: 3, table_number: 2, game_title: 'Azul' }),
    ]);
  });

  it('honours a later start round and refuses one that has already started', async () => {
    const { client } = runningTour();
    (getSupabase as any).mockReturnValue(client);

    const tooEarly = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', { display_name: 'Late Lou', seat_from_round: 1 }),
      mockEnv(),
    );
    expect(tooEarly.status).toBe(409);
    expect((await parseJson(tooEarly)).code).toBe('round_already_started');

    const fromThree = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', { display_name: 'Late Lou', seat_from_round: 3 }),
      mockEnv(),
    );
    expect(fromThree.status).toBe(201);
    const body = await parseJson(fromThree);
    expect(body.seating.from_round).toBe(3);
    expect(body.seating.players[0].seats.map((s: any) => s.round_number)).toEqual([3]);
  });

  it('a sync after the start seats new registrations the same way', async () => {
    const { client, db } = runningTour();
    db.registrations.push(
      { id: 'reg-n', event_id: 'e1', user_id: null, name: 'New Nia', phone: '9876543214', seats: 2, payment_status: 'confirmed', is_community_host: false },
    );
    (getSupabase as any).mockReturnValue(client);

    const res = await handleSyncTournamentPlayers(
      't1',
      reqJson('/api/admin/tournaments/t1/players/sync', 'POST', {}),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    const body = await parseJson(res);
    expect(body.mode).toBe('add_only');
    expect(body.added).toBe(2);
    expect(body.removed).toBe(0);
    expect(body.seating.players.map((p: any) => p.display_name)).toEqual(['New Nia', 'New Nia +1']);
    for (const p of body.seating.players) {
      expect(p.seats.map((s: any) => s.round_number)).toEqual([2, 3]);
    }
    // Each table stays within its game's max (4).
    const counts = new Map<string, number>();
    for (const tp of db.tournament_table_players) counts.set(tp.table_id, (counts.get(tp.table_id) ?? 0) + 1);
    for (const n of counts.values()) expect(n).toBeLessThanOrEqual(4);
  });

  it('retries when a score lands between planning and saving', async () => {
    let calls = 0;
    const { client } = runningTour();
    const realRpc = client.rpc;
    client.rpc = async (fn: string, args: Record<string, any>) => {
      if (fn === 'apply_tournament_roster_changes' && calls++ === 0) {
        return { data: null, error: { message: 'LATE_SEAT_ROUND_STARTED' } };
      }
      return realRpc(fn, args);
    };
    (getSupabase as any).mockReturnValue(client);

    const res = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', { display_name: 'Late Lou' }),
      mockEnv(),
    );
    expect(res.status).toBe(201);
    expect(calls).toBe(2);
  });

  it('seats a late-joining community host walk-in onto a table without an existing host', async () => {
    const { client, db } = runningTour();
    // Mark p1 (seated at tb21 and tb31) as a community host, and add a walk-in host matched by phone.
    db.users.push(
      { id: 'u-host-1', phone: '9876500001', is_community_host: true },
      { id: 'u-host-late', phone: '9876500002', is_community_host: true },
    );
    db.tournament_players[0].user_id = 'u-host-1';
    // Make tb21 and tb31 emptier (size 2) than tb22 and tb32 (size 3) so a non-host would pick
    // table 1 in both rounds, whereas a community host must pick table 2 to avoid sharing with p1.
    db.tournament_table_players = db.tournament_table_players.filter(
      (tp) => tp.id !== 'ttp-21-p4' && tp.id !== 'ttp-31-p4',
    );
    (getSupabase as any).mockReturnValue(client);

    const res = await handleAddTournamentPlayer(
      't1',
      reqJson('/api/admin/tournaments/t1/players', 'POST', {
        display_name: 'Host Maya',
        phone: '9876500002',
      }),
      mockEnv(),
    );
    expect(res.status).toBe(201);
    const body = await parseJson(res);
    expect(body.player.is_community_host).toBe(true);
    expect(body.seating.players[0].seats.map((s: any) => s.table_id)).toEqual(['tb22', 'tb32']);
  });
});

// ---------------------------------------------------------------------------
// Schedule generation
// ---------------------------------------------------------------------------

describe('handleGenerateTournamentSchedule', () => {
  it('returns 422 with issues when tournament setup is infeasible', async () => {
    const { client, rpcCalls } = createFakeSupabase({
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: {} }],
      games: [{ id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4 }],
      tournament_games: [
        { id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0 },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't1', display_name: 'Solo', is_active: true },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleGenerateTournamentSchedule(
      't1',
      new Request('http://localhost/api/admin/tournaments/t1/generate', { method: 'POST' }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(422);
    const data = await parseJson(res);
    expect(data.code).toBe('schedule_infeasible');
    expect(Array.isArray(data.issues)).toBe(true);
    expect(data.issues.length).toBeGreaterThan(0);
    expect(rpcCalls).toHaveLength(0);
  });

  it('calls save_tournament_schedule RPC on valid setup and maps SCHEDULE_HAS_SCORES to 409', async () => {
    const seedDb = () => ({
      events: [{ id: 'e1', name: 'Event 1', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Venue', venue_area: 'Area', is_published: true }],
      tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
      games: [
        { id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4, complexity: 'light' },
        { id: 'g2', title: 'Cascadia', player_count: '2-4', max_players: 4, complexity: 'light' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
        { id: 'tg2', tournament_id: 't1', game_id: 'g2', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 1, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't1', display_name: 'Alice', is_active: true, source: 'registration', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't1', display_name: 'Bob', is_active: true, source: 'registration', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't1', display_name: 'Cara', is_active: true, source: 'registration', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
        { id: 'p4', tournament_id: 't1', display_name: 'Dan', is_active: true, source: 'registration', seat_index: 1, created_at: '2026-12-01T00:03:00Z', updated_at: '2026-12-01T00:03:00Z' },
      ],
    });

    // 409 SCHEDULE_HAS_SCORES
    const conflictMock = createFakeSupabase(seedDb(), {
      rpcHandler: () => ({ error: { message: 'SCHEDULE_HAS_SCORES' } }),
    });
    (getSupabase as any).mockReturnValue(conflictMock.client);

    const conflictRes = await handleGenerateTournamentSchedule(
      't1',
      reqJson('/api/admin/tournaments/t1/generate', 'POST', { seed: 42 }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(conflictRes.status).toBe(409);
    expect((await parseJson(conflictRes)).code).toBe('schedule_has_scores');

    // 200 success
    const okMock = createFakeSupabase(seedDb(), {
      rpcHandler: (_fn, args, db) => {
        db.tournaments[0].status = 'scheduled';
        db.tournaments[0].schedule_seed = args.p_seed;
        db.tournaments[0].schedule_metrics = args.p_metrics;
        return { data: { rounds_created: args.p_rounds.length } };
      },
    });
    (getSupabase as any).mockReturnValue(okMock.client);

    const okRes = await handleGenerateTournamentSchedule(
      't1',
      reqJson('/api/admin/tournaments/t1/generate', 'POST', { seed: 42, force: true }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(okRes.status).toBe(200);
    expect(okMock.rpcCalls).toHaveLength(1);
    expect(okMock.rpcCalls[0].fn).toBe('save_tournament_schedule');
    expect(okMock.rpcCalls[0].args).toMatchObject({
      p_tournament_id: 't1',
      p_seed: 42,
      p_force: true,
      p_actor: 'admin@bgc.in',
    });
    expect(okMock.rpcCalls[0].args.p_rounds).toHaveLength(2);
    expect(okMock.rpcCalls[0].args.p_tables).toHaveLength(2);
    expect(okMock.rpcCalls[0].args.p_assignments).toHaveLength(8);

    const detail = await parseJson(okRes);
    expect(detail.tournament.status).toBe('scheduled');
    expect(detail.feasibility.ok).toBe(true);

    // Omitting seed generates a valid Postgres int4 seed
    const noSeedMock = createFakeSupabase(seedDb());
    (getSupabase as any).mockReturnValue(noSeedMock.client);
    const noSeedRes = await handleGenerateTournamentSchedule(
      't1',
      new Request('http://localhost/api/admin/tournaments/t1/generate', { method: 'POST' }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(noSeedRes.status).toBe(200);
    const generatedSeed = noSeedMock.rpcCalls[0].args.p_seed;
    expect(Number.isInteger(generatedSeed)).toBe(true);
    expect(generatedSeed).toBeGreaterThanOrEqual(0);
    expect(generatedSeed).toBeLessThanOrEqual(2_147_483_647);
  });

  it('separates community hosts from both host seats and users.is_community_host, excluding +1 guests', async () => {
    const dbMock = createFakeSupabase(
      {
        events: [{ id: 'e1', name: 'Event 1', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Venue', venue_area: 'Area', is_published: true }],
        tournaments: [{ id: 't1', event_id: 'e1', name: 'Tour', format: 'tabletop_tour', status: 'draft', config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }],
        games: [
          { id: 'g1', title: 'Azul', player_count: '3-4', max_players: 4, complexity: 'light' },
          { id: 'g2', title: 'Cascadia', player_count: '3-4', max_players: 4, complexity: 'light' },
        ],
        tournament_games: [
          { id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1, min_players: 3, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
          { id: 'tg2', tournament_id: 't1', game_id: 'g2', copies: 1, min_players: 3, max_players: 4, scoring_type: 'individual_vp', display_order: 1, created_at: '2026-12-01T00:00:00Z' },
        ],
        users: [
          { id: 'u-host-reg', is_community_host: true },
          { id: 'u-host-walkin', is_community_host: true },
          { id: 'u-regular', is_community_host: false },
        ],
        registrations: [
          { id: 'reg-host', event_id: 'e1', user_id: 'u-host-reg', seats: 2, payment_status: 'confirmed', is_community_host: true },
          { id: 'reg-reg', event_id: 'e1', user_id: 'u-regular', seats: 1, payment_status: 'confirmed', is_community_host: false },
        ],
        tournament_players: [
          // Host 1 via host registration (seat 1)
          { id: 'p1', tournament_id: 't1', user_id: 'u-host-reg', registration_id: 'reg-host', seat_index: 1, display_name: 'Host Sid', is_active: true, source: 'registration', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
          // +1 guest of Host Sid (seat 2) — must NOT be counted as a host
          { id: 'p2', tournament_id: 't1', user_id: null, registration_id: 'reg-host', seat_index: 2, display_name: 'Host Sid +1', is_active: true, source: 'registration', created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
          // Host 2 via walk-in linked to users.is_community_host = true
          { id: 'p3', tournament_id: 't1', user_id: 'u-host-walkin', registration_id: null, seat_index: 1, display_name: 'Host Rhea', is_active: true, source: 'walk_in', created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
          { id: 'p4', tournament_id: 't1', user_id: 'u-regular', registration_id: 'reg-reg', seat_index: 1, display_name: 'Player 4', is_active: true, source: 'registration', created_at: '2026-12-01T00:03:00Z', updated_at: '2026-12-01T00:03:00Z' },
          { id: 'p5', tournament_id: 't1', user_id: null, registration_id: null, seat_index: 1, display_name: 'Player 5', is_active: true, source: 'walk_in', created_at: '2026-12-01T00:04:00Z', updated_at: '2026-12-01T00:04:00Z' },
          { id: 'p6', tournament_id: 't1', user_id: null, registration_id: null, seat_index: 1, display_name: 'Player 6', is_active: true, source: 'walk_in', created_at: '2026-12-01T00:05:00Z', updated_at: '2026-12-01T00:05:00Z' },
        ],
      },
      {
        rpcHandler: (_fn, args, db) => {
          db.tournaments[0].status = 'scheduled';
          db.tournaments[0].schedule_seed = args.p_seed;
          db.tournaments[0].schedule_metrics = args.p_metrics;
          return { data: { rounds_created: args.p_rounds.length } };
        },
      },
    );
    (getSupabase as any).mockReturnValue(dbMock.client);

    const res = await handleGenerateTournamentSchedule(
      't1',
      reqJson('/api/admin/tournaments/t1/generate', 'POST', { seed: 77 }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(200);
    const data = await parseJson(res);
    const byId = new Map<string, any>(data.players.map((p: any) => [p.id, p]));
    expect(byId.get('p1').is_community_host).toBe(true);
    expect(byId.get('p2').is_community_host).toBe(false);
    expect(byId.get('p3').is_community_host).toBe(true);
    expect(byId.get('p4').is_community_host).toBe(false);

    // Exactly 2 hosts across 2 tables per round -> 0 host overlaps in every round!
    const savedArgs = dbMock.rpcCalls[0].args;
    expect(savedArgs.p_metrics.host_co_seatings).toBe(0);
    for (const r of [1, 2]) {
      const p1Table = savedArgs.p_assignments.find((a: any) => a.round_number === r && a.player_id === 'p1')?.table_number;
      const p3Table = savedArgs.p_assignments.find((a: any) => a.round_number === r && a.player_id === 'p3')?.table_number;
      expect(p1Table).toBeDefined();
      expect(p3Table).toBeDefined();
      expect(p1Table).not.toBe(p3Table);
    }
  });
});

// ---------------------------------------------------------------------------
// Scores, Recompute Config, Swap, Delete, Export
// ---------------------------------------------------------------------------

function createScoredFixture(opts: MockOptions = {}) {
  return createFakeSupabase(
    {
      events: [
        { id: 'e1', name: 'BGC Open 2026', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Indiranagar', is_published: true },
      ],
      tournaments: [
        {
          id: 't1',
          event_id: 'e1',
          name: 'BGC Open — Tabletop Tour',
          format: 'tabletop_tour',
          status: 'in_progress',
          config: { min_score: 20, max_score: 80, bonus_multiplier: 1.5, bonus_points: 10 },
          schedule_seed: 42,
          schedule_metrics: null,
          is_public: true,
          notes: null,
          created_by: 'admin@bgc.in',
          updated_by: 'admin@bgc.in',
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
        },
      ],
      games: [
        { id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4, complexity: 'light' },
        { id: 'g2', title: 'Splendor', player_count: '2-4', max_players: 4, complexity: 'light' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't1', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
        { id: 'tg2', tournament_id: 't1', game_id: 'g2', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 1, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't1', user_id: 'u1', registration_id: null, seat_index: 1, display_name: 'Alice', phone: null, source: 'walk_in', is_active: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't1', user_id: 'u2', registration_id: null, seat_index: 1, display_name: 'Bob', phone: null, source: 'walk_in', is_active: true, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't1', user_id: null, registration_id: null, seat_index: 1, display_name: 'Cara', phone: null, source: 'walk_in', is_active: false, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't1', round_number: 1, status: 'completed', created_at: '2026-12-01T00:00:00Z' },
        { id: 'r2', tournament_id: 't1', round_number: 2, status: 'pending', created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't1', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'tb2', tournament_id: 't1', round_id: 'r2', tournament_game_id: 'tg2', table_number: 1, copy_number: 1, scored_at: null, scored_by: null, notes: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_table_players: [
        // Postgres numeric values intentionally represented as strings to verify coercion!
        { id: 'ttp1', tournament_id: 't1', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: '90.00', manual_rank: null, is_winner: null, team_label: null, effective_vp: '90.0000', table_rank: '1.00', bonus_awarded: true, round_score: '90.0000', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't1', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: '40.00', manual_rank: null, is_winner: null, team_label: null, effective_vp: '40.0000', table_rank: '2.00', bonus_awarded: false, round_score: '50.0000', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp3', tournament_id: 't1', round_id: 'r1', table_id: 'tb1', player_id: 'p3', raw_vp: '20.00', manual_rank: null, is_winner: null, team_label: null, effective_vp: '20.0000', table_rank: '3.00', bonus_awarded: false, round_score: '20.0000', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp4', tournament_id: 't1', round_id: 'r2', table_id: 'tb2', player_id: 'p1', raw_vp: null, manual_rank: null, is_winner: null, team_label: null, effective_vp: null, table_rank: null, bonus_awarded: false, round_score: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'ttp5', tournament_id: 't1', round_id: 'r2', table_id: 'tb2', player_id: 'p2', raw_vp: null, manual_rank: null, is_winner: null, team_label: null, effective_vp: null, table_rank: null, bonus_awarded: false, round_score: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
    },
    opts,
  );
}

describe('handleSaveTableScores and handleClearTableScores', () => {
  it('validates player match and scoring inputs, then calls save_tournament_table_scores with computed scores', async () => {
    const { client, rpcCalls } = createScoredFixture();
    (getSupabase as any).mockReturnValue(client);

    // Player mismatch -> 400
    const mismatchRes = await handleSaveTableScores(
      't1',
      'tb2',
      reqJson('/api/admin/tournaments/t1/tables/tb2/scores', 'PATCH', {
        entries: [{ player_id: 'p1', raw_vp: 50 }],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(mismatchRes.status).toBe(400);
    expect((await parseJson(mismatchRes)).code).toBe('score_players_mismatch');

    // Missing raw_vp -> 400
    const badScoreRes = await handleSaveTableScores(
      't1',
      'tb2',
      reqJson('/api/admin/tournaments/t1/tables/tb2/scores', 'PATCH', {
        entries: [
          { player_id: 'p1', raw_vp: 60 },
          { player_id: 'p2', raw_vp: null },
        ],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badScoreRes.status).toBe(400);

    // Valid save: 2 players, VP 90 vs 30 (avg 60, 1.5*60 = 90 -> p1 gets bonus!)
    const saveRes = await handleSaveTableScores(
      't1',
      'tb2',
      reqJson('/api/admin/tournaments/t1/tables/tb2/scores', 'PATCH', {
        entries: [
          { player_id: 'p1', raw_vp: 90 },
          { player_id: 'p2', raw_vp: 30 },
        ],
        notes: 'Close finish',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(saveRes.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe('save_tournament_table_scores');
    expect(rpcCalls[0].args.p_table_id).toBe('tb2');
    expect(rpcCalls[0].args.p_notes).toBe('Close finish');
    expect(rpcCalls[0].args.p_actor).toBe('admin@bgc.in');
    expect(rpcCalls[0].args.p_entries).toEqual([
      {
        player_id: 'p1',
        raw_vp: 90,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        effective_vp: 90,
        table_rank: 1,
        bonus_awarded: true,
        round_score: 90,
      },
      {
        player_id: 'p2',
        raw_vp: 30,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        effective_vp: 30,
        table_rank: 2,
        bonus_awarded: false,
        round_score: 20,
      },
    ]);
  });

  it('clears table scores via clear_tournament_table_scores RPC', async () => {
    const { client, rpcCalls } = createScoredFixture();
    (getSupabase as any).mockReturnValue(client);

    const res = await handleClearTableScores('t1', 'tb1', mockEnv(), 'admin@bgc.in');
    expect(res.status).toBe(200);
    expect(rpcCalls).toEqual([
      { fn: 'clear_tournament_table_scores', args: { p_table_id: 'tb1', p_actor: 'admin@bgc.in' } },
    ]);
  });
});

describe('handleUpdateTournament config recomputation', () => {
  it('recomputes existing scored tables via recompute_tournament_scores RPC when config changes', async () => {
    const { client, rpcCalls } = createScoredFixture({
      rpcHandler: (_fn, args, db) => {
        db.tournaments[0].config = args.p_config;
        for (const entry of args.p_entries) {
          const row = db.tournament_table_players.find((tp) => tp.id === entry.table_player_id);
          if (row) {
            row.effective_vp = entry.effective_vp;
            row.table_rank = entry.table_rank;
            row.bonus_awarded = entry.bonus_awarded;
            row.round_score = entry.round_score;
          }
        }
        return { data: args.p_entries.length };
      },
    });
    (getSupabase as any).mockReturnValue(client);

    // Change min_score=10, max_score=100, bonus_points=20 (p1 had VP 90 of 150 total, avg 50 -> 90 >= 75 bonus!)
    const res = await handleUpdateTournament(
      't1',
      reqJson('/api/admin/tournaments/t1', 'PATCH', {
        name: 'Renamed Tour',
        config: { min_score: 10, max_score: 100, bonus_points: 20 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe('recompute_tournament_scores');
    expect(rpcCalls[0].args.p_tournament_id).toBe('t1');
    expect(rpcCalls[0].args.p_config).toEqual({
      min_score: 10,
      max_score: 100,
      bonus_multiplier: 1.5,
      bonus_points: 20,
    });
    expect(rpcCalls[0].args.p_entries).toEqual([
      { table_player_id: 'ttp1', effective_vp: 90, table_rank: 1, bonus_awarded: true, round_score: 120 },
      { table_player_id: 'ttp2', effective_vp: 40, table_rank: 2, bonus_awarded: false, round_score: 55 },
      { table_player_id: 'ttp3', effective_vp: 20, table_rank: 3, bonus_awarded: false, round_score: 10 },
    ]);

    const detail = await parseJson(res);
    expect(detail.tournament.name).toBe('Renamed Tour');
    expect(detail.standings[0]).toMatchObject({ player_id: 'p1', total_score: 120, bonus_count: 1 });
    expect(detail.standings[1]).toMatchObject({ player_id: 'p2', total_score: 55 });
    expect(detail.standings[2]).toMatchObject({ player_id: 'p3', total_score: 10 });
  });

  it('rejects empty PATCH body with 400', async () => {
    const { client } = createScoredFixture();
    (getSupabase as any).mockReturnValue(client);
    const res = await handleUpdateTournament(
      't1',
      reqJson('/api/admin/tournaments/t1', 'PATCH', { unknown_field: true }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(400);
  });
});

describe('handleSwapTournamentPlayers', () => {
  it('maps TABLE_ALREADY_SCORED to 409, SAME_TABLE to 400, and returns 200 on success', async () => {
    const scoredMock = createScoredFixture({
      rpcHandler: () => ({ error: { message: 'TABLE_ALREADY_SCORED' } }),
    });
    (getSupabase as any).mockReturnValue(scoredMock.client);

    const conflictRes = await handleSwapTournamentPlayers(
      't1',
      'r1',
      reqJson('/api/admin/tournaments/t1/rounds/r1/swap', 'POST', {
        player_a_id: 'p1',
        player_b_id: 'p2',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(conflictRes.status).toBe(409);
    expect((await parseJson(conflictRes)).code).toBe('table_already_scored');

    const sameTableMock = createScoredFixture({
      rpcHandler: () => ({ error: { message: 'SAME_TABLE' } }),
    });
    (getSupabase as any).mockReturnValue(sameTableMock.client);

    const badRes = await handleSwapTournamentPlayers(
      't1',
      'r2',
      reqJson('/api/admin/tournaments/t1/rounds/r2/swap', 'POST', {
        player_a_id: 'p1',
        player_b_id: 'p2',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badRes.status).toBe(400);
    expect((await parseJson(badRes)).code).toBe('same_table');

    const okMock = createScoredFixture();
    (getSupabase as any).mockReturnValue(okMock.client);

    const okRes = await handleSwapTournamentPlayers(
      't1',
      'r2',
      reqJson('/api/admin/tournaments/t1/rounds/r2/swap', 'POST', {
        player_a_id: 'p1',
        player_b_id: 'p2',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(okRes.status).toBe(200);
    expect(okMock.rpcCalls).toEqual([
      {
        fn: 'swap_tournament_table_players',
        args: { p_round_id: 'r2', p_player_a: 'p1', p_player_b: 'p2', p_actor: 'admin@bgc.in' },
      },
    ]);
  });
});

describe('handleDeleteTournament', () => {
  it('blocks deleting an in_progress tournament without force=true (409) and allows with force=true', async () => {
    const { client, db } = createScoredFixture();
    (getSupabase as any).mockReturnValue(client);

    const blocked = await handleDeleteTournament(
      't1',
      new URL('http://localhost/api/admin/tournaments/t1'),
      mockEnv(),
    );
    expect(blocked.status).toBe(409);
    expect((await parseJson(blocked)).code).toBe('tournament_has_scores');
    expect(db.tournaments).toHaveLength(1);

    const forced = await handleDeleteTournament(
      't1',
      new URL('http://localhost/api/admin/tournaments/t1?force=true'),
      mockEnv(),
    );
    expect(forced.status).toBe(200);
    expect(await parseJson(forced)).toEqual({ success: true, id: 't1' });
    expect(db.tournaments).toHaveLength(0);
  });

  it('allows deleting a draft tournament without force', async () => {
    const { client, db } = createFakeSupabase({
      tournaments: [{ id: 't-draft', event_id: 'e1', name: 'Draft', format: 'tabletop_tour', status: 'draft', config: {} }],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleDeleteTournament(
      't-draft',
      new URL('http://localhost/api/admin/tournaments/t-draft'),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(await parseJson(res)).toEqual({ success: true, id: 't-draft' });
    expect(db.tournaments).toHaveLength(0);
  });
});

describe('handleGetTournament & handleExportTournament', () => {
  it('loads detail with coerced numeric fields and exports expected CSV headers and values', async () => {
    const { client } = createScoredFixture();
    (getSupabase as any).mockReturnValue(client);

    const detailRes = await handleGetTournament('t1', mockEnv());
    expect(detailRes.status).toBe(200);
    const detail = await parseJson(detailRes);
    expect(detail.games[0].has_scored_tables).toBe(true);
    expect(detail.games[1].has_scored_tables).toBe(false);
    expect(detail.rounds[0].tables[0].round_number).toBe(1);
    expect(detail.rounds[0].tables[0].players[0].round_score).toBe(90);
    expect(typeof detail.rounds[0].tables[0].players[0].round_score).toBe('number');

    const exportRes = await handleExportTournament('t1', mockEnv());
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(exportRes.headers.get('Content-Disposition')).toBe(
      'attachment; filename="tournament-bgc-open-tabletop-tour.csv"',
    );

    const csv = await exportRes.text();
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(
      'Rank,Player,Status,Round 1,Round 2,Table Wins,Highest Round,Bonuses,Total Score',
    );
    expect(lines[1]).toBe('1,Alice,Active,90,,1,90,1,90');
    expect(lines[2]).toBe('2,Bob,Active,50,,0,50,0,50');
    expect(lines[3]).toBe('3,Cara,Inactive,20,,0,20,0,20');
  });
});

describe('worker router wiring for /api/admin/tournaments', () => {
  it('routes nested paths ahead of /:id and returns 405 for unsupported methods', async () => {
    const { client } = createScoredFixture();
    (getSupabase as any).mockReturnValue(client);

    const exportRes = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t1/export', { method: 'GET' }),
      mockEnv(),
      mockCtx,
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');

    const wrongMethodExport = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t1/export', { method: 'POST' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongMethodExport.status).toBe(405);

    const wrongMethodSync = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t1/players/sync', { method: 'GET' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongMethodSync.status).toBe(405);

    const wrongMethodScores = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t1/tables/tb1/scores', { method: 'POST' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongMethodScores.status).toBe(405);

    const wrongMethodRoot = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments', { method: 'DELETE' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongMethodRoot.status).toBe(405);
  });

  it('keeps guest admins blocked (403) from /api/admin/tournaments', async () => {
    (resolveRole as any).mockResolvedValueOnce({
      email: 'guest@partner.in',
      role: 'guest',
      eventIds: ['e1'],
    });
    const prodEnv = { ...mockEnv(), ENVIRONMENT: 'production' };
    const res = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments', {
        method: 'GET',
        headers: { 'Cf-Access-Jwt-Assertion': 'valid-token' },
      }),
      prodEnv,
      mockCtx,
    );
    expect(res.status).toBe(403);
  });

  it('routes new multi-format endpoints ahead of wildcard matchers and enforces HTTP methods', async () => {
    const { client } = createFakeSupabase({
      events: [{ id: 'e1', name: 'Open Day', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4, complexity: 'light' }],
      tournaments: [
        { id: 't-op', event_id: 'e1', name: 'Open Play Ladder', format: 'open_play', status: 'draft', config: {}, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-op', game_id: 'g1', copies: 2, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-op', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-op', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    // POST /players/seeds routed before /players/:tpId
    const seedsRes = await worker.fetch(
      reqJson('/api/admin/tournaments/t-op/players/seeds', 'POST', { player_ids: ['p2', 'p1'] }),
      mockEnv(),
      mockCtx,
    );
    expect(seedsRes.status).toBe(200);
    const seedsDetail = await parseJson(seedsRes);
    expect(seedsDetail.players.find((p: any) => p.id === 'p2').seed).toBe(1);
    expect(seedsDetail.players.find((p: any) => p.id === 'p1').seed).toBe(2);

    // Wrong method on /players/seeds returns 405 (not routed to /players/:tpId)
    const wrongSeeds = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t-op/players/seeds', { method: 'GET' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongSeeds.status).toBe(405);

    // DELETE /rounds/next returns 405 (matched by /rounds/next before /rounds/:roundId)
    const wrongNext = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t-op/rounds/next', { method: 'DELETE' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongNext.status).toBe(405);

    // POST /rounds/:roundId returns 405
    const wrongRoundMethod = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t-op/rounds/r1', { method: 'POST' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongRoundMethod.status).toBe(405);

    // POST /open-play/tables and DELETE /open-play/tables/:tableId
    const logRes = await worker.fetch(
      reqJson('/api/admin/tournaments/t-op/open-play/tables', 'POST', {
        tournament_game_id: 'tg1',
        entries: [
          { player_id: 'p1', raw_vp: 50 },
          { player_id: 'p2', raw_vp: 30 },
        ],
      }),
      mockEnv(),
      mockCtx,
    );
    expect(logRes.status).toBe(201);
    const logged = await parseJson(logRes);
    const tableId = logged.rounds[0].tables[0].id;

    const wrongOpenPlayGet = await worker.fetch(
      new Request('http://localhost/api/admin/tournaments/t-op/open-play/tables', { method: 'GET' }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongOpenPlayGet.status).toBe(405);

    const wrongOpenPlayTablePost = await worker.fetch(
      new Request(`http://localhost/api/admin/tournaments/t-op/open-play/tables/${tableId}`, {
        method: 'POST',
      }),
      mockEnv(),
      mockCtx,
    );
    expect(wrongOpenPlayTablePost.status).toBe(405);

    const delTableRes = await worker.fetch(
      new Request(`http://localhost/api/admin/tournaments/t-op/open-play/tables/${tableId}`, {
        method: 'DELETE',
      }),
      mockEnv(),
      mockCtx,
    );
    expect(delTableRes.status).toBe(200);
    expect((await parseJson(delTableRes)).rounds).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Multi-format creation, config validation, and config recomputation
// ---------------------------------------------------------------------------

describe('multi-format creation, config validation & recomputation', () => {
  it('auto-names and validates configs for all 5 new formats', async () => {
    const { client } = createFakeSupabase({
      events: [{ id: 'e1', name: 'BGC Con' }],
    });
    (getSupabase as any).mockReturnValue(client);

    const expectedLabels: Array<[string, string, Record<string, unknown>]> = [
      ['single_game_open', 'BGC Con — Single-Game Open', { rounds: 3, include_final_table: true }],
      ['round_robin', 'BGC Con — Round Robin', { double_round_robin: false, scoring_mode: 'match_points', win_points: 3, draw_points: 1, loss_points: 0 }],
      ['king_of_the_hill', 'BGC Con — King of the Hill', { rounds: 4, promote_count: 1, relegate_count: 1, seeding: 'manual' }],
      ['open_play', 'BGC Con — Open Play', { scoring_mode: 'win_points', win_points: 3, participation_points: 1, best_k_games: 3, min_games_to_qualify: 2 }],
      ['knockout', 'BGC Con — Knockout Brackets', { bracket_type: 'single_elimination', pod_size: 2, advance_per_table: 1, third_place_match: true }],
    ];

    for (const [format, expectedName, config] of expectedLabels) {
      const res = await handleCreateTournament(
        reqJson('/api/admin/tournaments', 'POST', { event_id: 'e1', format, config }),
        mockEnv(),
        'admin@bgc.in',
      );
      expect(res.status).toBe(201);
      const data = await parseJson(res);
      expect(data.tournament.format).toBe(format);
      expect(data.tournament.name).toBe(expectedName);
      expect(data.tournament.config).toMatchObject(config);
    }

    // Invalid format-specific configs rejected with 400
    const badSgo = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', {
        event_id: 'e1',
        format: 'single_game_open',
        config: { rounds: 99 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badSgo.status).toBe(400);

    const badRr = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', {
        event_id: 'e1',
        format: 'round_robin',
        config: { win_points: 1, draw_points: 3 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badRr.status).toBe(400);

    const badOp = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', {
        event_id: 'e1',
        format: 'open_play',
        config: { win_points: 1, participation_points: 2 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badOp.status).toBe(400);

    const badKo = await handleCreateTournament(
      reqJson('/api/admin/tournaments', 'POST', {
        event_id: 'e1',
        format: 'knockout',
        config: { bracket_type: 'double_elimination', pod_size: 4, advance_per_table: 1 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(badKo.status).toBe(400);
  });

  it('recomputes Round Robin scored tables using format plugin when config changes', async () => {
    const { client, rpcCalls } = createFakeSupabase(
      {
        events: [{ id: 'e1', name: 'Chess Night', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
        games: [{ id: 'g1', title: 'Hive', player_count: '2', max_players: 2, complexity: 'light' }],
        tournaments: [
          {
            id: 't-rr',
            event_id: 'e1',
            name: 'Hive RR',
            format: 'round_robin',
            status: 'in_progress',
            config: { scoring_mode: 'match_points', win_points: 3, draw_points: 1, loss_points: 0, bye_points: 0 },
            is_public: true,
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-01T00:00:00Z',
          },
        ],
        tournament_games: [
          { id: 'tg1', tournament_id: 't-rr', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
        ],
        tournament_players: [
          { id: 'p1', tournament_id: 't-rr', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
          { id: 'p2', tournament_id: 't-rr', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        ],
        tournament_rounds: [
          { id: 'r1', tournament_id: 't-rr', round_number: 1, status: 'completed', meta: { label: 'Round 1', logical_round: 1 }, created_at: '2026-12-01T00:00:00Z' },
        ],
        tournament_tables: [
          { id: 'tb1', tournament_id: 't-rr', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        ],
        tournament_table_players: [
          { id: 'ttp1', tournament_id: 't-rr', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 10, manual_rank: null, is_winner: null, team_label: null, effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 3, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
          { id: 'ttp2', tournament_id: 't-rr', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 5, manual_rank: null, is_winner: null, team_label: null, effective_vp: 5, table_rank: 2, bonus_awarded: false, round_score: 0, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        ],
      },
      {
        rpcHandler: (_fn, args, db) => {
          db.tournaments[0].config = args.p_config;
          for (const entry of args.p_entries) {
            const row = db.tournament_table_players.find((tp) => tp.id === entry.table_player_id);
            if (row) {
              row.effective_vp = entry.effective_vp;
              row.table_rank = entry.table_rank;
              row.bonus_awarded = entry.bonus_awarded;
              row.round_score = entry.round_score;
            }
          }
          return { data: args.p_entries.length };
        },
      },
    );
    (getSupabase as any).mockReturnValue(client);

    const res = await handleUpdateTournament(
      't-rr',
      reqJson('/api/admin/tournaments/t-rr', 'PATCH', {
        config: { win_points: 5, loss_points: 1 },
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(200);
    expect(rpcCalls[0].fn).toBe('recompute_tournament_scores');
    expect(rpcCalls[0].args.p_entries).toEqual([
      { table_player_id: 'ttp1', effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 5 },
      { table_player_id: 'ttp2', effective_vp: 5, table_rank: 2, bonus_awarded: false, round_score: 1 },
    ]);
    const detail = await parseJson(res);
    expect(detail.standings[0]).toMatchObject({ player_id: 'p1', total_score: 5, table_wins: 1, losses: 0 });
    expect(detail.standings[1]).toMatchObject({ player_id: 'p2', total_score: 1, table_wins: 0, losses: 1 });
  });

  it('passes tournament config to feasibility checks when adding games or players', async () => {
    const { client } = createFakeSupabase({
      tournaments: [
        {
          id: 't-ko',
          event_id: 'e1',
          name: 'Pod Knockout',
          format: 'knockout',
          status: 'draft',
          config: { bracket_type: 'single_elimination', pod_size: 4, advance_per_table: 1 },
        },
      ],
      games: [
        { id: 'g1', title: 'Hive', player_count: '2', max_players: 2, complexity: 'light' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-ko', display_name: 'P1', is_active: true },
        { id: 'p2', tournament_id: 't-ko', display_name: 'P2', is_active: true },
        { id: 'p3', tournament_id: 't-ko', display_name: 'P3', is_active: true },
        { id: 'p4', tournament_id: 't-ko', display_name: 'P4', is_active: true },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    // Adding a 2-player game to a pod_size=4 Knockout flags POD_SIZE_OUT_OF_BOUNDS via normalized config
    const res = await handleAddTournamentGame(
      't-ko',
      reqJson('/api/admin/tournaments/t-ko/games', 'POST', { game_id: 'g1' }),
      mockEnv(),
    );
    expect(res.status).toBe(201);
    const data = await parseJson(res);
    expect(data.feasibility.ok).toBe(false);
    expect(data.feasibility.issues.some((i: any) => i.code === 'POD_SIZE_OUT_OF_BOUNDS')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Multi-format schedule generation & manual seeding
// ---------------------------------------------------------------------------

describe('multi-format schedule generation & manual seeding', () => {
  it('rejects POST /generate on open_play with 400 schedule_not_supported', async () => {
    const { client, rpcCalls } = createFakeSupabase({
      tournaments: [
        { id: 't-op', event_id: 'e1', name: 'Open Play', format: 'open_play', status: 'draft', config: {} },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleGenerateTournamentSchedule(
      't-op',
      reqJson('/api/admin/tournaments/t-op/generate', 'POST', {}),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(res.status).toBe(400);
    expect((await parseJson(res)).code).toBe('schedule_not_supported');
    expect(rpcCalls).toHaveLength(0);
  });

  it('generates schedules for round_robin, king_of_the_hill (with manual seeds), and knockout', async () => {
    // 1. Round Robin (3 players -> 3 rounds with odd-player byes in meta)
    const rrMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'RR Event', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Jaipur', player_count: '2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-rr', event_id: 'e1', name: 'Jaipur RR', format: 'round_robin', status: 'draft', config: { scoring_mode: 'match_points' }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-rr', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-rr', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-rr', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-rr', display_name: 'Cara', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(rrMock.client);

    const rrRes = await handleGenerateTournamentSchedule(
      't-rr',
      reqJson('/api/admin/tournaments/t-rr/generate', 'POST', { seed: 7 }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(rrRes.status).toBe(200);
    expect(rrMock.rpcCalls[0].fn).toBe('save_tournament_schedule');
    expect(rrMock.rpcCalls[0].args.p_rounds).toHaveLength(3);
    expect(rrMock.rpcCalls[0].args.p_rounds[0].meta.byes).toHaveLength(1);

    // 2. King of the Hill with manual seeding (4 players, 2 tables of 2)
    const kothMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'Hill Event', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Catan', player_count: '2-2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-koth', event_id: 'e1', name: 'Hill Cup', format: 'king_of_the_hill', status: 'draft', config: { rounds: 3, promote_count: 1, relegate_count: 1, seeding: 'manual' }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-koth', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-koth', display_name: 'Alice', is_active: true, seed: 4, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-koth', display_name: 'Bob', is_active: true, seed: 3, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-koth', display_name: 'Cara', is_active: true, seed: 2, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
        { id: 'p4', tournament_id: 't-koth', display_name: 'Dan', is_active: true, seed: 1, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:03:00Z', updated_at: '2026-12-01T00:03:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(kothMock.client);

    const kothRes = await handleGenerateTournamentSchedule(
      't-koth',
      reqJson('/api/admin/tournaments/t-koth/generate', 'POST', { seed: 12 }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(kothRes.status).toBe(200);
    expect(kothMock.rpcCalls[0].args.p_rounds).toHaveLength(1);
    expect(kothMock.rpcCalls[0].args.p_tables[0].meta).toEqual({ is_hill: true });
    // Seeds 1 (p4) and 2 (p3) must sit at Table 1 (The Hill)
    const table1Players = kothMock.rpcCalls[0].args.p_assignments
      .filter((a: any) => a.table_number === 1)
      .map((a: any) => a.player_id);
    expect(table1Players).toEqual(['p4', 'p3']);

    // 3. Knockout (4 players 1v1 manual seeding: 1v4 and 2v3)
    const koMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'KO Event', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Splendor Duel', player_count: '2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-ko', event_id: 'e1', name: 'KO Cup', format: 'knockout', status: 'draft', config: { bracket_type: 'single_elimination', pod_size: 2, advance_per_table: 1, seeding: 'manual' }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-ko', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-ko', display_name: 'Seed1', is_active: true, seed: 1, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-ko', display_name: 'Seed2', is_active: true, seed: 2, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-ko', display_name: 'Seed3', is_active: true, seed: 3, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
        { id: 'p4', tournament_id: 't-ko', display_name: 'Seed4', is_active: true, seed: 4, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:03:00Z', updated_at: '2026-12-01T00:03:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(koMock.client);

    const koRes = await handleGenerateTournamentSchedule(
      't-ko',
      reqJson('/api/admin/tournaments/t-ko/generate', 'POST', { seed: 99 }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(koRes.status).toBe(200);
    expect(koMock.rpcCalls[0].args.p_rounds[0].meta.label).toBe('Semifinals');
    const match1 = koMock.rpcCalls[0].args.p_assignments
      .filter((a: any) => a.table_number === 1)
      .map((a: any) => a.player_id);
    const match2 = koMock.rpcCalls[0].args.p_assignments
      .filter((a: any) => a.table_number === 2)
      .map((a: any) => a.player_id);
    expect(match1).toEqual(['p1', 'p4']);
    expect(match2).toEqual(['p2', 'p3']);
  });

  it('supports single-player seed updates and bulk manual seeding via POST /players/seeds', async () => {
    const { client, rpcCalls } = createFakeSupabase({
      events: [{ id: 'e1', name: 'Event', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      tournaments: [
        { id: 't1', event_id: 'e1', name: 'KO', format: 'knockout', status: 'draft', config: { seeding: 'manual' }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't1', display_name: 'Alice', is_active: true, seed: null, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't1', display_name: 'Bob', is_active: true, seed: null, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't1', display_name: 'Cara', is_active: true, seed: null, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    // Invalid seed on PATCH /players/:tpId
    const badSeed = await handleUpdateTournamentPlayer(
      't1',
      'p1',
      reqJson('/api/admin/tournaments/t1/players/p1', 'PATCH', { seed: 0 }),
      mockEnv(),
    );
    expect(badSeed.status).toBe(400);
    expect((await parseJson(badSeed)).error).toBe('Seed must be a positive whole number or blank');

    // Valid seed on PATCH /players/:tpId
    const setOne = await handleUpdateTournamentPlayer(
      't1',
      'p1',
      reqJson('/api/admin/tournaments/t1/players/p1', 'PATCH', { seed: 2 }),
      mockEnv(),
    );
    expect(setOne.status).toBe(200);
    expect((await parseJson(setOne)).player.seed).toBe(2);

    // Bulk seeding assigns 1..N and clears omitted players
    const bulkRes = await handleSetTournamentPlayerSeeds(
      't1',
      reqJson('/api/admin/tournaments/t1/players/seeds', 'POST', { player_ids: ['p3', 'p2'] }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(bulkRes.status).toBe(200);
    expect(rpcCalls[0]).toEqual({
      fn: 'set_tournament_player_seeds',
      args: { p_tournament_id: 't1', p_player_ids: ['p3', 'p2'], p_actor: 'admin@bgc.in' },
    });
    const detail = await parseJson(bulkRes);
    expect(detail.players.find((p: any) => p.id === 'p3').seed).toBe(1);
    expect(detail.players.find((p: any) => p.id === 'p2').seed).toBe(2);
    expect(detail.players.find((p: any) => p.id === 'p1').seed).toBeNull();

    // Duplicate player ID rejected 400
    const dupRes = await handleSetTournamentPlayerSeeds(
      't1',
      reqJson('/api/admin/tournaments/t1/players/seeds', 'POST', { player_ids: ['p1', 'p1'] }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(dupRes.status).toBe(400);
    expect((await parseJson(dupRes)).code).toBe('invalid_seed_players');

    // Unknown player ID mapped from RPC INVALID_SEED_PLAYERS -> 400
    const unknownRes = await handleSetTournamentPlayerSeeds(
      't1',
      reqJson('/api/admin/tournaments/t1/players/seeds', 'POST', { player_ids: ['p1', 'p-missing'] }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(unknownRes.status).toBe(400);
    expect((await parseJson(unknownRes)).code).toBe('invalid_seed_players');
  });
});

// ---------------------------------------------------------------------------
// Round-by-round progression, Undo Last Round & Downstream Edit Protection
// ---------------------------------------------------------------------------

describe('round-by-round progression, undo last round & downstream edit guard', () => {
  function createKothRound1Fixture(allScored: boolean) {
    return createFakeSupabase({
      events: [{ id: 'e1', name: 'Hill Night', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Azul', player_count: '2-2', max_players: 2, complexity: 'light' }],
      tournaments: [
        {
          id: 't-koth',
          event_id: 'e1',
          name: 'Hill Night — King of the Hill',
          format: 'king_of_the_hill',
          status: 'in_progress',
          config: { rounds: 3, promote_count: 1, relegate_count: 1, ranking_mode: 'final_table_position', seeding: 'manual' },
          schedule_seed: 42,
          is_public: true,
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-koth', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-koth', display_name: 'Alice', is_active: true, seed: 1, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-koth', display_name: 'Bob', is_active: true, seed: 2, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-koth', display_name: 'Cara', is_active: true, seed: 3, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
        { id: 'p4', tournament_id: 't-koth', display_name: 'Dan', is_active: true, seed: 4, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:03:00Z', updated_at: '2026-12-01T00:03:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-koth', round_number: 1, status: allScored ? 'completed' : 'in_progress', meta: { label: 'Round 1' }, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-koth', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: { is_hill: true }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'tb2', tournament_id: 't-koth', round_id: 'r1', tournament_game_id: 'tg1', table_number: 2, copy_number: 2, scored_at: allScored ? '2026-12-10T15:05:00Z' : null, scored_by: allScored ? 'admin@bgc.in' : null, notes: null, meta: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:05:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-koth', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 80, manual_rank: null, is_winner: null, team_label: null, effective_vp: 80, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-koth', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 60, manual_rank: null, is_winner: null, team_label: null, effective_vp: 60, table_rank: 2, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp3', tournament_id: 't-koth', round_id: 'r1', table_id: 'tb2', player_id: 'p3', raw_vp: allScored ? 90 : null, manual_rank: null, is_winner: null, team_label: null, effective_vp: allScored ? 90 : null, table_rank: allScored ? 1 : null, bonus_awarded: false, round_score: allScored ? 80 : null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:05:00Z' },
        { id: 'ttp4', tournament_id: 't-koth', round_id: 'r1', table_id: 'tb2', player_id: 'p4', raw_vp: allScored ? 50 : null, manual_rank: null, is_winner: null, team_label: null, effective_vp: allScored ? 50 : null, table_rank: allScored ? 2 : null, bonus_awarded: false, round_score: allScored ? 20 : null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:05:00Z' },
      ],
    });
  }

  it('blocks POST /rounds/next with 409 when previous round is incomplete, succeeds when complete, and enforces downstream edit guard', async () => {
    // Incomplete Round 1 -> 409 next_round_unavailable
    const incompleteMock = createKothRound1Fixture(false);
    (getSupabase as any).mockReturnValue(incompleteMock.client);

    const blockedRes = await handleGenerateNextRound(
      't-koth',
      reqJson('/api/admin/tournaments/t-koth/rounds/next', 'POST', {}),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(blockedRes.status).toBe(409);
    expect((await parseJson(blockedRes)).code).toBe('next_round_unavailable');

    // Complete Round 1 -> 201 appends Round 2 with promotion/relegation
    const readyMock = createKothRound1Fixture(true);
    (getSupabase as any).mockReturnValue(readyMock.client);

    const nextRes = await handleGenerateNextRound(
      't-koth',
      reqJson('/api/admin/tournaments/t-koth/rounds/next', 'POST', {}),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(nextRes.status).toBe(201);
    const detail = await parseJson(nextRes);
    expect(detail.rounds).toHaveLength(2);
    expect(detail.rounds[1].round_number).toBe(2);
    expect(detail.undo_last_round_available).toBe(true);
    // p3 (Table 2 winner) promoted to Table 1 with p1 (Table 1 winner); p2 relegated to Table 2 with p4
    const r2Table1 = detail.rounds[1].tables.find((t: any) => t.table_number === 1);
    expect(r2Table1.meta.is_hill).toBe(true);
    expect(r2Table1.players.map((p: any) => p.player_id).sort()).toEqual(['p1', 'p3']);

    // Downstream-round edit protection: editing/clearing/swapping Round 1 is now blocked with 409!
    const editR1Res = await handleSaveTableScores(
      't-koth',
      'tb1',
      reqJson('/api/admin/tournaments/t-koth/tables/tb1/scores', 'PATCH', {
        entries: [
          { player_id: 'p1', raw_vp: 50 },
          { player_id: 'p2', raw_vp: 70 },
        ],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(editR1Res.status).toBe(409);
    expect((await parseJson(editR1Res)).code).toBe('downstream_round_exists');

    const clearR1Res = await handleClearTableScores('t-koth', 'tb1', mockEnv(), 'admin@bgc.in');
    expect(clearR1Res.status).toBe(409);
    expect((await parseJson(clearR1Res)).code).toBe('downstream_round_exists');

    const swapR1Res = await handleSwapTournamentPlayers(
      't-koth',
      'r1',
      reqJson('/api/admin/tournaments/t-koth/rounds/r1/swap', 'POST', {
        player_a_id: 'p1',
        player_b_id: 'p3',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(swapR1Res.status).toBe(409);
    expect((await parseJson(swapR1Res)).code).toBe('downstream_round_exists');

    // Undo Round 1 (not latest) -> 409 not_latest_round
    const delNonLatest = await handleDeleteLastRound(
      't-koth',
      'r1',
      new URL('http://localhost/api/admin/tournaments/t-koth/rounds/r1'),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(delNonLatest.status).toBe(409);
    expect((await parseJson(delNonLatest)).code).toBe('not_latest_round');

    // Mark Round 2 table as scored -> Undo without force returns 409 round_has_scores
    const r2Id = detail.rounds[1].id;
    readyMock.db.tournament_tables.find((t) => t.round_id === r2Id)!.scored_at =
      '2026-12-10T16:00:00Z';

    const delScoredBlocked = await handleDeleteLastRound(
      't-koth',
      r2Id,
      new URL(`http://localhost/api/admin/tournaments/t-koth/rounds/${r2Id}`),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(delScoredBlocked.status).toBe(409);
    expect((await parseJson(delScoredBlocked)).code).toBe('round_has_scores');

    // Undo Round 2 with ?force=true -> 200 succeeds and removes Round 2
    const delScoredForced = await handleDeleteLastRound(
      't-koth',
      r2Id,
      new URL(`http://localhost/api/admin/tournaments/t-koth/rounds/${r2Id}?force=true`),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(delScoredForced.status).toBe(200);
    const afterUndo = await parseJson(delScoredForced);
    expect(afterUndo.rounds).toHaveLength(1);
    expect(afterUndo.next_round.available).toBe(true);
  });

  it('tracks undo_last_round_available for Single-Game Open only when Final Table exists, and rejects Knockout cutoff ties', async () => {
    const sgoMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'Catan Open', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Catan', player_count: '2-4', max_players: 4, complexity: 'medium' }],
      tournaments: [
        { id: 't-sgo', event_id: 'e1', name: 'Catan Open', format: 'single_game_open', status: 'in_progress', config: { rounds: 1, include_final_table: true, final_table_size: 2 }, is_public: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-sgo', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-sgo', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-sgo', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-sgo', display_name: 'Cara', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-sgo', round_number: 1, status: 'completed', meta: { label: 'Heat 1' }, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-sgo', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-sgo', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 10, manual_rank: null, is_winner: null, team_label: null, effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-sgo', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 8, manual_rank: null, is_winner: null, team_label: null, effective_vp: 8, table_rank: 2, bonus_awarded: false, round_score: 50, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp3', tournament_id: 't-sgo', round_id: 'r1', table_id: 'tb1', player_id: 'p3', raw_vp: 5, manual_rank: null, is_winner: null, team_label: null, effective_vp: 5, table_rank: 3, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(sgoMock.client);

    // Before Final Table: undo_last_round_available must be false, next_round available
    const beforeRes = await handleGetTournament('t-sgo', mockEnv());
    const before = await parseJson(beforeRes);
    expect(before.undo_last_round_available).toBe(false);
    expect(before.next_round).toMatchObject({ available: true, label: 'Final Table', is_final: true });

    // Generate Final Table -> undo_last_round_available flips to true
    const finalRes = await handleGenerateNextRound(
      't-sgo',
      reqJson('/api/admin/tournaments/t-sgo/rounds/next', 'POST', {}),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(finalRes.status).toBe(201);
    const after = await parseJson(finalRes);
    expect(after.undo_last_round_available).toBe(true);
    expect(after.rounds[1].meta).toEqual({ label: 'Final Table', is_final: true });

    // Knockout cutoff tie returns 400 with code knockout_cutoff_tie
    const koMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'KO', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Hive', player_count: '2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-ko', event_id: 'e1', name: 'KO', format: 'knockout', status: 'scheduled', config: { bracket_type: 'single_elimination', pod_size: 2, advance_per_table: 1 }, is_public: false, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-ko', game_id: 'g1', copies: 1, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-ko', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-ko', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-ko', round_number: 1, status: 'pending', meta: { label: 'Final', is_final: true }, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-ko', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: null, scored_by: null, notes: null, meta: { bracket: 'winners', advances_count: 1 }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-ko', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: null, manual_rank: null, is_winner: null, team_label: null, effective_vp: null, table_rank: null, bonus_awarded: false, round_score: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'ttp2', tournament_id: 't-ko', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: null, manual_rank: null, is_winner: null, team_label: null, effective_vp: null, table_rank: null, bonus_awarded: false, round_score: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(koMock.client);

    const tieRes = await handleSaveTableScores(
      't-ko',
      'tb1',
      reqJson('/api/admin/tournaments/t-ko/tables/tb1/scores', 'PATCH', {
        entries: [
          { player_id: 'p1', raw_vp: 50 },
          { player_id: 'p2', raw_vp: 50 },
        ],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(tieRes.status).toBe(400);
    expect((await parseJson(tieRes)).code).toBe('knockout_cutoff_tie');
  });
});

// ---------------------------------------------------------------------------
// Open Play Ad-hoc Table Logging & Deletion
// ---------------------------------------------------------------------------

describe('Open Play ad-hoc table logging & deletion', () => {
  function createOpenPlayFixture() {
    return createFakeSupabase({
      events: [{ id: 'e1', name: 'Con Day', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Hall', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Catan', player_count: '3-4', max_players: 4, complexity: 'medium' }],
      tournaments: [
        {
          id: 't-op',
          event_id: 'e1',
          name: 'Con Day — Open Play',
          format: 'open_play',
          status: 'draft',
          config: { scoring_mode: 'win_points', win_points: 3, participation_points: 1, min_games_to_qualify: 2 },
          is_public: false,
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
        },
        {
          id: 't-tt',
          event_id: 'e1',
          name: 'Tabletop Tour',
          format: 'tabletop_tour',
          status: 'draft',
          config: {},
          is_public: false,
          created_at: '2026-12-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-op', game_id: 'g1', copies: 2, min_players: 3, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-op', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-op', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-op', display_name: 'Cara', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
        { id: 'p4', tournament_id: 't-op', display_name: 'Dan', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:03:00Z', updated_at: '2026-12-01T00:03:00Z' },
        { id: 'p5', tournament_id: 't-op', display_name: 'Eve', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:04:00Z', updated_at: '2026-12-01T00:04:00Z' },
      ],
    });
  }

  it('validates format & game min/max bounds, logs scored ad-hoc tables, and deletes logged tables', async () => {
    const { client, rpcCalls } = createOpenPlayFixture();
    (getSupabase as any).mockReturnValue(client);

    // Non-open_play tournament -> 400 invalid_format
    const wrongFormat = await handleLogOpenPlayTable(
      't-tt',
      reqJson('/api/admin/tournaments/t-tt/open-play/tables', 'POST', {
        tournament_game_id: 'tg1',
        entries: [
          { player_id: 'p1', raw_vp: 10 },
          { player_id: 'p2', raw_vp: 8 },
          { player_id: 'p3', raw_vp: 6 },
        ],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(wrongFormat.status).toBe(400);
    expect((await parseJson(wrongFormat)).code).toBe('invalid_format');

    // Too few players (min_players=3, got 2) -> 400 player_count_out_of_bounds
    const tooFew = await handleLogOpenPlayTable(
      't-op',
      reqJson('/api/admin/tournaments/t-op/open-play/tables', 'POST', {
        tournament_game_id: 'tg1',
        entries: [
          { player_id: 'p1', raw_vp: 10 },
          { player_id: 'p2', raw_vp: 8 },
        ],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(tooFew.status).toBe(400);
    expect((await parseJson(tooFew)).code).toBe('player_count_out_of_bounds');

    // Too many players (max_players=4, got 5) -> 400 player_count_out_of_bounds
    const tooMany = await handleLogOpenPlayTable(
      't-op',
      reqJson('/api/admin/tournaments/t-op/open-play/tables', 'POST', {
        tournament_game_id: 'tg1',
        entries: [
          { player_id: 'p1', raw_vp: 10 },
          { player_id: 'p2', raw_vp: 9 },
          { player_id: 'p3', raw_vp: 8 },
          { player_id: 'p4', raw_vp: 7 },
          { player_id: 'p5', raw_vp: 6 },
        ],
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(tooMany.status).toBe(400);
    expect((await parseJson(tooMany)).code).toBe('player_count_out_of_bounds');

    // Valid log (3 players, win_points=3, participation_points=1) -> 201
    const logRes = await handleLogOpenPlayTable(
      't-op',
      reqJson('/api/admin/tournaments/t-op/open-play/tables', 'POST', {
        tournament_game_id: 'tg1',
        entries: [
          { player_id: 'p1', raw_vp: 10 },
          { player_id: 'p2', raw_vp: 7 },
          { player_id: 'p3', raw_vp: 5 },
        ],
        notes: 'Table near window',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(logRes.status).toBe(201);
    expect(rpcCalls[0].fn).toBe('log_open_play_table');
    expect(rpcCalls[0].args.p_notes).toBe('Table near window');
    expect(typeof rpcCalls[0].args.p_round_meta.played_at).toBe('string');
    expect(rpcCalls[0].args.p_entries.map((e: any) => e.round_score)).toEqual([3, 1, 1]);

    const detail = await parseJson(logRes);
    expect(detail.tournament.status).toBe('in_progress');
    expect(detail.rounds).toHaveLength(1);
    const loggedTableId = detail.rounds[0].tables[0].id;
    expect(detail.standings.find((s: any) => s.player_id === 'p1')).toMatchObject({
      total_score: 3,
      qualified: false,
      rounds_played: 1,
    });

    // Swapping seats is rejected on open_play with 400
    const swapRes = await handleSwapTournamentPlayers(
      't-op',
      detail.rounds[0].id,
      reqJson(`/api/admin/tournaments/t-op/rounds/${detail.rounds[0].id}/swap`, 'POST', {
        player_a_id: 'p1',
        player_b_id: 'p2',
      }),
      mockEnv(),
      'admin@bgc.in',
    );
    expect(swapRes.status).toBe(400);
    expect((await parseJson(swapRes)).code).toBe('swap_not_supported');

    // Delete logged table -> 200 and reverts status to draft
    const delRes = await handleDeleteOpenPlayTable('t-op', loggedTableId, mockEnv(), 'admin@bgc.in');
    expect(delRes.status).toBe(200);
    const afterDel = await parseJson(delRes);
    expect(afterDel.rounds).toHaveLength(0);
    expect(afterDel.tournament.status).toBe('draft');

    // Deleting missing table -> 404
    const missingDel = await handleDeleteOpenPlayTable('t-op', 'tb-missing', mockEnv(), 'admin@bgc.in');
    expect(missingDel.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Format-aware CSV Export
// ---------------------------------------------------------------------------

describe('format-aware CSV export', () => {
  it('exports Round Robin CSV with W-D-L, Sonneborn-Berger, and round meta labels', async () => {
    const { client } = createFakeSupabase({
      events: [{ id: 'e1', name: 'RR', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Hive', player_count: '2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-rr', event_id: 'e1', name: 'Hive League', format: 'round_robin', status: 'completed', config: { scoring_mode: 'match_points', win_points: 3, draw_points: 1, loss_points: 0, bye_points: 0 }, is_public: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-rr', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-rr', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-rr', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
        { id: 'p3', tournament_id: 't-rr', display_name: 'Cara', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:02:00Z', updated_at: '2026-12-01T00:02:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-rr', round_number: 1, status: 'completed', meta: { label: 'Round 1 · Wave 1', logical_round: 1, byes: [{ player_id: 'p3' }] }, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-rr', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-rr', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 10, manual_rank: null, is_winner: null, team_label: null, effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 3, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-rr', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 5, manual_rank: null, is_winner: null, team_label: null, effective_vp: 5, table_rank: 2, bonus_awarded: false, round_score: 0, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleExportTournament('t-rr', mockEnv());
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split('\n');
    expect(lines[0]).toBe('Rank,Player,Status,Round 1 · Wave 1,Wins,Draws,Losses,Sonneborn-Berger,Total Score');
    expect(lines[1]).toBe('1,Alice,Active,3,1,0,0,0,3');
    expect(lines.some((l) => l.includes('Cara,Active,BYE,0,0,0,0,0'))).toBe(true);
  });

  it('exports Open Play CSV with Qualified column and without per-game columns', async () => {
    const { client } = createFakeSupabase({
      events: [{ id: 'e1', name: 'Con', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Hall', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Azul', player_count: '2-4', max_players: 4, complexity: 'light' }],
      tournaments: [
        { id: 't-op', event_id: 'e1', name: 'Open Play', format: 'open_play', status: 'in_progress', config: { scoring_mode: 'normalized', min_games_to_qualify: 2 }, is_public: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-op', game_id: 'g1', copies: 2, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-op', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-op', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-op', round_number: 1, status: 'completed', meta: { label: 'Game #1' }, created_at: '2026-12-01T00:00:00Z' },
        { id: 'r2', tournament_id: 't-op', round_number: 2, status: 'completed', meta: { label: 'Game #2' }, created_at: '2026-12-01T00:05:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-op', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'tb2', tournament_id: 't-op', round_id: 'r2', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:30:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:05:00Z', updated_at: '2026-12-10T15:30:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-op', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 80, manual_rank: null, is_winner: null, team_label: null, effective_vp: 80, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-op', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 60, manual_rank: null, is_winner: null, team_label: null, effective_vp: 60, table_rank: 2, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp3', tournament_id: 't-op', round_id: 'r2', table_id: 'tb2', player_id: 'p1', raw_vp: 90, manual_rank: null, is_winner: null, team_label: null, effective_vp: 90, table_rank: 1, bonus_awarded: true, round_score: 90, created_at: '2026-12-01T00:05:00Z', updated_at: '2026-12-10T15:30:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleExportTournament('t-op', mockEnv());
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split('\n');
    expect(lines[0]).toBe(
      'Rank,Player,Status,Qualified,Games Played,Table Wins,Highest Game,Bonuses,Total Score',
    );
    expect(lines[1]).toBe('1,Alice,Active,Yes,2,2,90,1,170');
    expect(lines[2]).toBe('2,Bob,Active,No,1,0,20,0,20');
  });

  it('exports Knockout CSV with Placement, Match Wins, Losses, and Total Score', async () => {
    const { client } = createFakeSupabase({
      events: [{ id: 'e1', name: 'KO', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Hive', player_count: '2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-ko', event_id: 'e1', name: 'KO Finals', format: 'knockout', status: 'completed', config: { bracket_type: 'single_elimination', pod_size: 2, advance_per_table: 1 }, is_public: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-ko', game_id: 'g1', copies: 1, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-ko', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-ko', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-ko', round_number: 1, status: 'completed', meta: { label: 'Final', is_final: true, bracket_size: 2 }, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-ko', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: { bracket: 'winners', match_id: 'W-1-1', feeds_winner_to: null, advances_count: 1 }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-ko', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 10, manual_rank: null, is_winner: null, team_label: null, effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-ko', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 6, manual_rank: null, is_winner: null, team_label: null, effective_vp: 6, table_rank: 2, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(client);

    const res = await handleExportTournament('t-ko', mockEnv());
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split('\n');
    expect(lines[0]).toBe('Rank,Player,Status,Placement,Match Wins,Losses,Total Score');
    expect(lines[1]).toBe('1,Alice,Active,Champion,1,0,80');
    expect(lines[2]).toBe('2,Bob,Active,Runner-Up,0,1,20');
  });

  it('exports King of the Hill CSV with Current Table and Single-Game Open CSV with Heat/Final labels', async () => {
    const kothMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'Hill', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Azul', player_count: '2-2', max_players: 2, complexity: 'light' }],
      tournaments: [
        { id: 't-koth', event_id: 'e1', name: 'Hill', format: 'king_of_the_hill', status: 'in_progress', config: { rounds: 2 }, is_public: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-koth', game_id: 'g1', copies: 2, min_players: 2, max_players: 2, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-koth', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-koth', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-koth', round_number: 1, status: 'completed', meta: { label: 'Round 1' }, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-koth', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: { is_hill: true }, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-koth', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 80, manual_rank: null, is_winner: null, team_label: null, effective_vp: 80, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-koth', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 50, manual_rank: null, is_winner: null, team_label: null, effective_vp: 50, table_rank: 2, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(kothMock.client);

    const kothCsv = await (await handleExportTournament('t-koth', mockEnv())).text();
    const kothLines = kothCsv.trim().split('\n');
    expect(kothLines[0]).toBe('Rank,Player,Status,Current Table,Round 1,Table Wins,Total Score');
    expect(kothLines[1]).toBe('1,Alice,Active,Table 1,80,1,80');

    const sgoMock = createFakeSupabase({
      events: [{ id: 'e1', name: 'Open', date: '2026-12-10T14:00:00+05:30', end_date: null, is_all_day: false, venue_name: 'Cafe', venue_area: 'Area', is_published: true }],
      games: [{ id: 'g1', title: 'Catan', player_count: '2-4', max_players: 4, complexity: 'medium' }],
      tournaments: [
        { id: 't-sgo', event_id: 'e1', name: 'Catan Open', format: 'single_game_open', status: 'completed', config: { rounds: 1, include_final_table: true }, is_public: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_games: [
        { id: 'tg1', tournament_id: 't-sgo', game_id: 'g1', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0, created_at: '2026-12-01T00:00:00Z' },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: 't-sgo', display_name: 'Alice', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'p2', tournament_id: 't-sgo', display_name: 'Bob', is_active: true, source: 'walk_in', seat_index: 1, created_at: '2026-12-01T00:01:00Z', updated_at: '2026-12-01T00:01:00Z' },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: 't-sgo', round_number: 1, status: 'completed', meta: { label: 'Heat 1' }, created_at: '2026-12-01T00:00:00Z' },
        { id: 'r2', tournament_id: 't-sgo', round_number: 2, status: 'completed', meta: { label: 'Final Table', is_final: true }, created_at: '2026-12-01T00:05:00Z' },
      ],
      tournament_tables: [
        { id: 'tb1', tournament_id: 't-sgo', round_id: 'r1', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T15:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'tb2', tournament_id: 't-sgo', round_id: 'r2', tournament_game_id: 'tg1', table_number: 1, copy_number: 1, scored_at: '2026-12-10T16:00:00Z', scored_by: 'admin@bgc.in', notes: null, meta: null, created_at: '2026-12-01T00:05:00Z', updated_at: '2026-12-10T16:00:00Z' },
      ],
      tournament_table_players: [
        { id: 'ttp1', tournament_id: 't-sgo', round_id: 'r1', table_id: 'tb1', player_id: 'p1', raw_vp: 10, manual_rank: null, is_winner: null, team_label: null, effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp2', tournament_id: 't-sgo', round_id: 'r1', table_id: 'tb1', player_id: 'p2', raw_vp: 8, manual_rank: null, is_winner: null, team_label: null, effective_vp: 8, table_rank: 2, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-10T15:00:00Z' },
        { id: 'ttp3', tournament_id: 't-sgo', round_id: 'r2', table_id: 'tb2', player_id: 'p1', raw_vp: 9, manual_rank: null, is_winner: null, team_label: null, effective_vp: 9, table_rank: 2, bonus_awarded: false, round_score: 20, created_at: '2026-12-01T00:05:00Z', updated_at: '2026-12-10T16:00:00Z' },
        { id: 'ttp4', tournament_id: 't-sgo', round_id: 'r2', table_id: 'tb2', player_id: 'p2', raw_vp: 10, manual_rank: null, is_winner: null, team_label: null, effective_vp: 10, table_rank: 1, bonus_awarded: false, round_score: 80, created_at: '2026-12-01T00:05:00Z', updated_at: '2026-12-10T16:00:00Z' },
      ],
    });
    (getSupabase as any).mockReturnValue(sgoMock.client);

    const sgoCsv = await (await handleExportTournament('t-sgo', mockEnv())).text();
    const sgoLines = sgoCsv.trim().split('\n');
    expect(sgoLines[0]).toBe('Rank,Player,Status,Heat 1,Final Table,Table Wins,Highest Round,Bonuses,Total Score');
    // Bob won Final Table, so Bob ranks #1 ahead of Alice!
    expect(sgoLines[1]).toBe('1,Bob,Active,20,80,1,80,0,100');
    expect(sgoLines[2]).toBe('2,Alice,Active,80,20,1,80,0,100');
  });
});
