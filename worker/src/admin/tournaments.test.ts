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
  handleGenerateTournamentSchedule,
  handleSwapTournamentPlayers,
  handleSaveTableScores,
  handleClearTableScores,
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
  it('syncs only missing registration seats idempotently and counts active cancelled registrations', async () => {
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
    expect(firstBody.added).toBe(2); // reg1 seat 2 + reg3 seat 1
    expect(firstBody.cancelled_count).toBe(1); // tp2 is active & reg2 is cancelled
    expect(firstBody.players).toHaveLength(4);
    expect(firstBody.players.find((p: any) => p.id === 'tp2')).toMatchObject({
      registration_status: 'cancelled',
      is_community_host: false,
    });
    expect(db.tournament_players.find((p) => p.id === 'tp1')?.display_name).toBe('Asha K.');

    // Second sync is idempotent
    const secondSync = await handleSyncTournamentPlayers(
      't1',
      reqJson('/api/admin/tournaments/t1/players/sync', 'POST', {}),
      mockEnv(),
    );
    expect(secondSync.status).toBe(200);
    const secondBody = await parseJson(secondSync);
    expect(secondBody.added).toBe(0);
    expect(secondBody.cancelled_count).toBe(1);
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
});
