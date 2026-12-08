import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from './supabase';
import worker from './index';
import {
  handleGetLeaderboard,
  handleGetTournamentLeaderboard,
  type PublicTournamentLeaderboard,
  type PublicTournamentSummary,
} from './leaderboard';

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
    ENVIRONMENT: 'production',
    REPLAY_TO_BGC_SECRET: 'secret',
    REPLAY_WORKER_URL: 'https://api.replaycon.in',
    DRIVE_API_KEY: 'key',
    EVENT_PHOTOS_FOLDER_ID: 'folder',
  } as any;
}

const mockCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface FakeDb {
  events: Array<Record<string, any>>;
  games: Array<Record<string, any>>;
  tournaments: Array<Record<string, any>>;
  tournament_games: Array<Record<string, any>>;
  tournament_players: Array<Record<string, any>>;
  tournament_rounds: Array<Record<string, any>>;
  tournament_tables: Array<Record<string, any>>;
  tournament_table_players: Array<Record<string, any>>;
}

function createFakeSupabase(initial: Partial<FakeDb> = {}) {
  const db: FakeDb = {
    events: [...(initial.events ?? [])],
    games: [...(initial.games ?? [])],
    tournaments: [...(initial.tournaments ?? [])],
    tournament_games: [...(initial.tournament_games ?? [])],
    tournament_players: [...(initial.tournament_players ?? [])],
    tournament_rounds: [...(initial.tournament_rounds ?? [])],
    tournament_tables: [...(initial.tournament_tables ?? [])],
    tournament_table_players: [...(initial.tournament_table_players ?? [])],
  };

  function enrichRow(table: keyof FakeDb, row: Record<string, any>, selectStr: string) {
    const out = { ...row };
    if (table === 'tournaments' && selectStr.includes('event:events')) {
      out.event = db.events.find((e) => e.id === row.event_id) ?? null;
    }
    if (table === 'tournament_games' && selectStr.includes('game:games')) {
      out.game = db.games.find((g) => g.id === row.game_id) ?? null;
    }
    return out;
  }

  function makeBuilder(table: keyof FakeDb) {
    type Filter = (row: Record<string, any>) => boolean;
    const filters: Filter[] = [];
    const orders: Array<{ col: string; ascending: boolean }> = [];
    let selectStr = '*';
    let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
    let invalidUuidError = false;

    const run = async () => {
      if (invalidUuidError) {
        return {
          data: null,
          error: { code: '22P02', message: 'invalid input syntax for type uuid' },
        };
      }

      const matching = db[table].filter((r) => filters.every((f) => f(r)));
      const sorted = [...matching];
      if (orders.length > 0) {
        sorted.sort((a, b) => {
          for (const ord of orders) {
            const av = a[ord.col];
            const bv = b[ord.col];
            if (av === bv) continue;
            if (av === null || av === undefined) return ord.ascending ? 1 : -1;
            if (bv === null || bv === undefined) return ord.ascending ? -1 : 1;
            const cmp =
              typeof av === 'number' && typeof bv === 'number'
                ? av - bv
                : String(av).localeCompare(String(bv));
            if (cmp !== 0) return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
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
      return { data: enriched, error: null };
    };

    const builder: any = {
      select(cols = '*') {
        selectStr = cols;
        return builder;
      },
      eq(col: string, val: any) {
        if (table === 'tournaments' && col === 'id' && (typeof val !== 'string' || !UUID_RE.test(val))) {
          invalidUuidError = true;
        }
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      order(col: string, orderOpts?: { ascending?: boolean }) {
        orders.push({ col, ascending: orderOpts?.ascending !== false });
        return builder;
      },
      maybeSingle() {
        singleMode = 'maybeSingle';
        return run();
      },
      single() {
        singleMode = 'single';
        return run();
      },
      then(resolve: any, reject: any) {
        return run().then(resolve, reject);
      },
    };

    return builder;
  }

  return {
    from(table: keyof FakeDb) {
      return makeBuilder(table);
    },
  };
}

const T_LIVE_OLD = '11111111-1111-4111-8111-111111111111';
const T_LIVE_NEW = '22222222-2222-4222-8222-222222222222';
const T_SCHED = '33333333-3333-4333-8333-333333333333';
const T_COMP_NEW = '44444444-4444-4444-8444-444444444444';
const T_COMP_OLD = '55555555-5555-4555-8555-555555555555';
const T_PRIVATE = '66666666-6666-4666-8666-666666666666';
const T_DRAFT = '77777777-7777-4777-8777-777777777777';
const T_CANCELLED = '88888888-8888-4888-8888-888888888888';

function assertNoPii(payload: unknown, secretValues: string[] = []) {
  const serialized = JSON.stringify(payload);
  const forbiddenKeys = [
    '"phone"',
    '"email"',
    '"user_id"',
    '"registration_id"',
    '"created_by"',
    '"updated_by"',
    '"scored_by"',
    '"notes"',
  ];
  for (const key of forbiddenKeys) {
    expect(serialized).not.toContain(key);
  }
  for (const secret of secretValues) {
    expect(serialized).not.toContain(secret);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Public Tournament Leaderboard API', () => {
  it('returns empty state when no public visible tournaments exist', async () => {
    const supabase = createFakeSupabase({
      tournaments: [
        {
          id: T_PRIVATE,
          event_id: 'ev-1',
          name: 'Private Live',
          format: 'tabletop_tour',
          status: 'in_progress',
          is_public: false,
          created_at: '2026-06-01T10:00:00Z',
          updated_at: '2026-06-01T10:00:00Z',
        },
        {
          id: T_DRAFT,
          event_id: 'ev-1',
          name: 'Public Draft',
          format: 'tabletop_tour',
          status: 'draft',
          is_public: true,
          created_at: '2026-06-01T10:00:00Z',
          updated_at: '2026-06-01T10:00:00Z',
        },
        {
          id: T_CANCELLED,
          event_id: 'ev-1',
          name: 'Public Cancelled',
          format: 'tabletop_tour',
          status: 'cancelled',
          is_public: true,
          created_at: '2026-06-01T10:00:00Z',
          updated_at: '2026-06-01T10:00:00Z',
        },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetLeaderboard(new URL('https://api.boardgamecompany.in/api/leaderboard'), mockEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ tournaments: [], tournament: null });

    const notFoundRes = await handleGetLeaderboard(
      new URL(`https://api.boardgamecompany.in/api/leaderboard?tournament=${T_DRAFT}`),
      mockEnv(),
    );
    expect(notFoundRes.status).toBe(404);
    expect(await notFoundRes.json()).toEqual({ error: 'Tournament not found' });
  });

  it('sorts public tournaments by status priority then newest event date (with created_at fallback) and computes counts', async () => {
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-old-live',
          name: 'May Board Game Day',
          date: '2026-05-01T10:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'Church Street Social',
          venue_area: 'Central',
          is_published: true,
        },
        {
          id: 'ev-new-live',
          name: 'June Tabletop Tour',
          date: '2026-06-15T10:00:00+05:30',
          end_date: '2026-06-16T18:00:00+05:30',
          is_all_day: true,
          venue_name: 'Indiranagar Club',
        },
        {
          id: 'ev-sched',
          name: 'July Preview',
          date: '2026-07-01T11:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'Koramangala Hub',
        },
        {
          id: 'ev-comp-old',
          name: 'March Throwback',
          date: '2026-03-10T10:00:00Z',
          end_date: null,
          is_all_day: false,
          venue_name: null,
        },
      ],
      tournaments: [
        {
          id: T_COMP_OLD,
          event_id: 'ev-comp-old',
          name: 'Old Completed',
          format: 'tabletop_tour',
          status: 'completed',
          is_public: true,
          created_at: '2026-03-01T00:00:00Z',
          updated_at: '2026-03-10T18:00:00Z',
        },
        {
          id: T_SCHED,
          event_id: 'ev-sched',
          name: 'Upcoming Scheduled',
          format: 'tabletop_tour',
          status: 'scheduled',
          is_public: true,
          created_at: '2026-06-20T00:00:00Z',
          updated_at: '2026-06-20T12:00:00Z',
        },
        {
          id: T_LIVE_OLD,
          event_id: 'ev-old-live',
          name: 'Older Live',
          format: 'tabletop_tour',
          status: 'in_progress',
          is_public: true,
          created_at: '2026-05-01T00:00:00Z',
          updated_at: '2026-05-01T12:00:00Z',
        },
        {
          id: T_COMP_NEW,
          event_id: 'missing-event', // falls back to created_at (2026-05-20 > 2026-03-10)
          name: 'Newer Completed Fallback',
          format: 'tabletop_tour',
          status: 'completed',
          is_public: true,
          created_at: '2026-05-20T00:00:00Z',
          updated_at: '2026-05-20T18:00:00Z',
        },
        {
          id: T_LIVE_NEW,
          event_id: 'ev-new-live',
          name: 'Newest Live',
          format: 'tabletop_tour',
          status: 'in_progress',
          is_public: true,
          created_at: '2026-06-10T00:00:00Z',
          updated_at: '2026-06-15T14:00:00Z',
        },
        {
          id: T_PRIVATE,
          event_id: 'ev-new-live',
          name: 'Hidden Private',
          format: 'tabletop_tour',
          status: 'in_progress',
          is_public: false,
          created_at: '2026-06-16T00:00:00Z',
          updated_at: '2026-06-16T00:00:00Z',
        },
        {
          id: T_DRAFT,
          event_id: 'ev-new-live',
          name: 'Hidden Draft',
          format: 'tabletop_tour',
          status: 'draft',
          is_public: true,
          created_at: '2026-06-16T00:00:00Z',
          updated_at: '2026-06-16T00:00:00Z',
        },
        {
          id: T_CANCELLED,
          event_id: 'ev-new-live',
          name: 'Hidden Cancelled',
          format: 'tabletop_tour',
          status: 'cancelled',
          is_public: true,
          created_at: '2026-06-16T00:00:00Z',
          updated_at: '2026-06-16T00:00:00Z',
        },
      ],
      tournament_players: [
        { id: 'p1', tournament_id: T_LIVE_NEW, display_name: 'Asha', is_active: true },
        { id: 'p2', tournament_id: T_LIVE_NEW, display_name: 'Bala', is_active: true },
        { id: 'p3', tournament_id: T_LIVE_NEW, display_name: 'NoShow', is_active: false },
      ],
      tournament_rounds: [
        { id: 'r1', tournament_id: T_LIVE_NEW, round_number: 1, status: 'completed' },
        { id: 'r2', tournament_id: T_LIVE_NEW, round_number: 2, status: 'in_progress' },
      ],
      tournament_tables: [
        {
          id: 'tb1',
          tournament_id: T_LIVE_NEW,
          round_id: 'r1',
          tournament_game_id: 'tg1',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-06-15T12:00:00Z',
        },
        {
          id: 'tb2',
          tournament_id: T_LIVE_NEW,
          round_id: 'r2',
          tournament_game_id: 'tg1',
          table_number: 1,
          copy_number: 1,
          scored_at: null,
        },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetLeaderboard(new URL('https://api.boardgamecompany.in/api/leaderboard'), mockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      tournaments: PublicTournamentSummary[];
      tournament: PublicTournamentLeaderboard | null;
    };

    expect(body.tournaments.map((t) => t.id)).toEqual([
      T_LIVE_NEW,
      T_LIVE_OLD,
      T_SCHED,
      T_COMP_NEW,
      T_COMP_OLD,
    ]);
    expect(body.tournament?.id).toBe(T_LIVE_NEW);

    const first = body.tournaments[0];
    expect(first).toEqual({
      id: T_LIVE_NEW,
      name: 'Newest Live',
      format: 'tabletop_tour',
      status: 'in_progress',
      updated_at: '2026-06-15T14:00:00Z',
      event: {
        name: 'June Tabletop Tour',
        date: '2026-06-15T10:00:00+05:30',
        end_date: '2026-06-16T18:00:00+05:30',
        is_all_day: true,
        venue_name: 'Indiranagar Club',
      },
      player_count: 2,
      rounds_total: 2,
      rounds_completed: 1,
      tables_total: 2,
      tables_scored: 1,
    });
    expect(body.tournaments[3].event).toBeNull();
  });

  it('supports ?tournament=<id> selection and returns 404 for private, draft, cancelled, or unknown IDs', async () => {
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-1',
          name: 'Tour Day',
          date: '2026-06-15T10:00:00Z',
          end_date: null,
          is_all_day: false,
          venue_name: 'BGC Hall',
        },
      ],
      tournaments: [
        {
          id: T_LIVE_NEW,
          event_id: 'ev-1',
          name: 'Live Event',
          format: 'tabletop_tour',
          status: 'in_progress',
          is_public: true,
          created_at: '2026-06-15T09:00:00Z',
          updated_at: '2026-06-15T11:00:00Z',
        },
        {
          id: T_COMP_OLD,
          event_id: 'ev-1',
          name: 'Completed Event',
          format: 'tabletop_tour',
          status: 'completed',
          is_public: true,
          created_at: '2026-05-01T09:00:00Z',
          updated_at: '2026-05-01T18:00:00Z',
        },
        {
          id: T_PRIVATE,
          event_id: 'ev-1',
          name: 'Private Event',
          format: 'tabletop_tour',
          status: 'completed',
          is_public: false,
          created_at: '2026-05-02T09:00:00Z',
          updated_at: '2026-05-02T18:00:00Z',
        },
        {
          id: T_DRAFT,
          event_id: 'ev-1',
          name: 'Draft Event',
          format: 'tabletop_tour',
          status: 'draft',
          is_public: true,
          created_at: '2026-05-03T09:00:00Z',
          updated_at: '2026-05-03T18:00:00Z',
        },
        {
          id: T_CANCELLED,
          event_id: 'ev-1',
          name: 'Cancelled Event',
          format: 'tabletop_tour',
          status: 'cancelled',
          is_public: true,
          created_at: '2026-05-04T09:00:00Z',
          updated_at: '2026-05-04T18:00:00Z',
        },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const selectedRes = await handleGetLeaderboard(
      new URL(`https://api.boardgamecompany.in/api/leaderboard?tournament=${T_COMP_OLD}`),
      mockEnv(),
    );
    expect(selectedRes.status).toBe(200);
    const selectedBody = (await selectedRes.json()) as {
      tournaments: PublicTournamentSummary[];
      tournament: PublicTournamentLeaderboard;
    };
    expect(selectedBody.tournaments.map((t) => t.id)).toEqual([T_LIVE_NEW, T_COMP_OLD]);
    expect(selectedBody.tournament.id).toBe(T_COMP_OLD);

    for (const hiddenId of [T_PRIVATE, T_DRAFT, T_CANCELLED, '99999999-9999-4999-8999-999999999999', 'not-a-uuid']) {
      const res = await handleGetLeaderboard(
        new URL(`https://api.boardgamecompany.in/api/leaderboard?tournament=${hiddenId}`),
        mockEnv(),
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Tournament not found' });
    }
  });

  it('returns full player itineraries with tablemates for scheduled unscored tournaments and excludes unseated no-shows', async () => {
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-1',
          name: 'Tabletop Tour 2026',
          date: '2026-07-10T10:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'HSR Board Game Cafe',
        },
      ],
      games: [
        { id: 'g-1', title: 'Azul' },
        { id: 'g-2', title: 'Cascadia' },
      ],
      tournaments: [
        {
          id: T_SCHED,
          event_id: 'ev-1',
          name: 'BGC Tour #1',
          format: 'tabletop_tour',
          status: 'scheduled',
          is_public: true,
          notes: 'SECRET_TOURNAMENT_NOTE',
          created_by: 'admin-creator@bgc.in',
          updated_by: 'admin-updater@bgc.in',
          created_at: '2026-07-01T10:00:00Z',
          updated_at: '2026-07-05T10:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-1', tournament_id: T_SCHED, game_id: 'g-1', scoring_type: 'individual_vp' },
        { id: 'tg-2', tournament_id: T_SCHED, game_id: 'g-2', scoring_type: 'individual_rank' },
      ],
      tournament_players: [
        {
          id: 'p-zoe',
          tournament_id: T_SCHED,
          display_name: 'Zoe',
          is_active: true,
          phone: '9876543210',
          user_id: 'user-zoe-secret',
          registration_id: 'reg-zoe-secret',
        },
        {
          id: 'p-alice',
          tournament_id: T_SCHED,
          display_name: 'Alice',
          is_active: true,
          phone: '9876543211',
          user_id: 'user-alice-secret',
          registration_id: 'reg-alice-secret',
        },
        {
          id: 'p-bob',
          tournament_id: T_SCHED,
          display_name: 'Bob',
          is_active: true,
          phone: '9876543212',
        },
        {
          id: 'p-noshow',
          tournament_id: T_SCHED,
          display_name: 'Excluded NoShow',
          is_active: false,
          phone: '9999999999',
        },
      ],
      tournament_rounds: [
        { id: 'r-2', tournament_id: T_SCHED, round_number: 2, status: 'pending' },
        { id: 'r-1', tournament_id: T_SCHED, round_number: 1, status: 'pending' },
      ],
      tournament_tables: [
        {
          id: 't-1',
          tournament_id: T_SCHED,
          round_id: 'r-1',
          tournament_game_id: 'tg-1',
          table_number: 1,
          copy_number: 1,
          scored_at: null,
          scored_by: null,
          notes: 'SECRET_TABLE_NOTE',
        },
        {
          id: 't-2',
          tournament_id: T_SCHED,
          round_id: 'r-2',
          tournament_game_id: 'tg-2',
          table_number: 2,
          copy_number: 2,
          scored_at: null,
          scored_by: null,
          notes: null,
        },
      ],
      tournament_table_players: [
        {
          tournament_id: T_SCHED,
          round_id: 'r-1',
          table_id: 't-1',
          player_id: 'p-zoe',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
        {
          tournament_id: T_SCHED,
          round_id: 'r-1',
          table_id: 't-1',
          player_id: 'p-alice',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
        {
          tournament_id: T_SCHED,
          round_id: 'r-1',
          table_id: 't-1',
          player_id: 'p-bob',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
        {
          tournament_id: T_SCHED,
          round_id: 'r-2',
          table_id: 't-2',
          player_id: 'p-alice',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
        {
          tournament_id: T_SCHED,
          round_id: 'r-2',
          table_id: 't-2',
          player_id: 'p-zoe',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetTournamentLeaderboard(T_SCHED, mockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tournament: PublicTournamentLeaderboard };
    const t = body.tournament;

    expect(t.status).toBe('scheduled');
    expect(t.rounds_total).toBe(2);
    expect(t.rounds_completed).toBe(0);
    expect(t.tables_total).toBe(2);
    expect(t.tables_scored).toBe(0);

    // Pre-sort no-show excluded; remaining 3 players tied at rank 1 alphabetically.
    expect(t.standings.map((s) => s.display_name)).toEqual(['Alice', 'Bob', 'Zoe']);
    for (const row of t.standings) {
      expect(row.rank).toBe(1);
      expect(row.total_score).toBe(0);
      expect(row.rounds_played).toBe(0);
      expect(row.table_wins).toBe(0);
      expect(row.highest_round_score).toBe(0);
      expect(row.bonus_count).toBe(0);
    }

    const alice = t.standings[0];
    expect(alice.rounds).toEqual([
      {
        round_number: 1,
        table_number: 1,
        copy_number: 1,
        game_title: 'Azul',
        scoring_type: 'individual_vp',
        scored: false,
        table_rank: null,
        round_score: null,
        bonus_awarded: false,
        is_table_win: false,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        tablemates: ['Bob', 'Zoe'],
      },
      {
        round_number: 2,
        table_number: 2,
        copy_number: 2,
        game_title: 'Cascadia',
        scoring_type: 'individual_rank',
        scored: false,
        table_rank: null,
        round_score: null,
        bonus_awarded: false,
        is_table_win: false,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        tablemates: ['Zoe'],
      },
    ]);

    // Rounds overview sorted by round_number asc, players alphabetically when unscored.
    expect(t.rounds.map((r) => r.round_number)).toEqual([1, 2]);
    expect(t.rounds[0].tables[0].scored).toBe(false);
    expect(t.rounds[0].tables[0].players.map((p) => p.display_name)).toEqual([
      'Alice',
      'Bob',
      'Zoe',
    ]);

    assertNoPii(body, [
      '9876543210',
      '9876543211',
      'user-zoe-secret',
      'reg-zoe-secret',
      'admin-creator@bgc.in',
      'admin-updater@bgc.in',
      'SECRET_TOURNAMENT_NOTE',
      'SECRET_TABLE_NOTE',
    ]);
  });

  it('computes exact standings, tiebreakers, bonus flags, numeric coercion, mixed scored/unscored rounds, and strips all PII', async () => {
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-live',
          name: 'Summer Championship',
          date: '2026-06-20T14:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'BGC Arena',
        },
      ],
      games: [
        { id: 'g-1', title: 'Wingspan' },
        { id: 'g-2', title: 'Codenames' },
        { id: 'g-3', title: 'Ticket to Ride' },
      ],
      tournaments: [
        {
          id: T_LIVE_NEW,
          event_id: 'ev-live',
          name: 'Summer Tabletop Tour',
          format: 'tabletop_tour',
          status: 'in_progress',
          is_public: true,
          notes: 'INTERNAL_ADMIN_NOTE_XYZ',
          created_by: 'creator@bgc.in',
          updated_by: 'updater@bgc.in',
          created_at: '2026-06-18T10:00:00Z',
          updated_at: '2026-06-20T16:30:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-1', tournament_id: T_LIVE_NEW, game_id: 'g-1', scoring_type: 'individual_vp' },
        { id: 'tg-2', tournament_id: T_LIVE_NEW, game_id: 'g-2', scoring_type: 'team_win_loss' },
        { id: 'tg-3', tournament_id: T_LIVE_NEW, game_id: 'g-3', scoring_type: 'individual_rank' },
      ],
      tournament_players: [
        {
          id: 'p-anita',
          tournament_id: T_LIVE_NEW,
          display_name: 'Anita',
          is_active: true,
          phone: '9000000001',
          email: 'anita@example.com',
          user_id: 'u-anita',
          registration_id: 'reg-anita',
        },
        {
          id: 'p-bharat',
          tournament_id: T_LIVE_NEW,
          display_name: 'Bharat',
          is_active: true,
          phone: '9000000002',
          email: 'bharat@example.com',
          user_id: 'u-bharat',
          registration_id: 'reg-bharat',
        },
        {
          id: 'p-chitra',
          tournament_id: T_LIVE_NEW,
          display_name: 'Chitra',
          is_active: true,
          phone: '9000000003',
          email: 'chitra@example.com',
        },
        {
          id: 'p-dev',
          tournament_id: T_LIVE_NEW,
          display_name: 'Dev (Dropped R2)',
          is_active: false, // deactivated after playing Round 1 -> MUST stay in standings!
          phone: '9000000004',
        },
        {
          id: 'p-ghost',
          tournament_id: T_LIVE_NEW,
          display_name: 'Ghost Never Seated',
          is_active: false, // never seated -> MUST be omitted!
          phone: '9000000005',
        },
      ],
      tournament_rounds: [
        { id: 'r-1', tournament_id: T_LIVE_NEW, round_number: 1, status: 'completed' },
        { id: 'r-2', tournament_id: T_LIVE_NEW, round_number: 2, status: 'in_progress' },
      ],
      tournament_tables: [
        // Round 1, Table 2 (deliberately out of order to verify sorting by table_number)
        {
          id: 'tb-r1-2',
          tournament_id: T_LIVE_NEW,
          round_id: 'r-1',
          tournament_game_id: 'tg-2',
          table_number: 2,
          copy_number: 1,
          scored_at: '2026-06-20T15:30:00Z',
          scored_by: 'scorer@bgc.in',
          notes: 'SECRET_R1_T2_NOTE',
        },
        // Round 1, Table 1
        {
          id: 'tb-r1-1',
          tournament_id: T_LIVE_NEW,
          round_id: 'r-1',
          tournament_game_id: 'tg-1',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-06-20T15:15:00Z',
          scored_by: 'scorer@bgc.in',
          notes: 'SECRET_R1_T1_NOTE',
        },
        // Round 2, Table 1 (scored: individual_rank)
        {
          id: 'tb-r2-1',
          tournament_id: T_LIVE_NEW,
          round_id: 'r-2',
          tournament_game_id: 'tg-3',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-06-20T16:20:00Z',
          scored_by: 'scorer@bgc.in',
          notes: null,
        },
        // Round 2, Table 2 (unscored upcoming/live table)
        {
          id: 'tb-r2-2',
          tournament_id: T_LIVE_NEW,
          round_id: 'r-2',
          tournament_game_id: 'tg-1',
          table_number: 2,
          copy_number: 2,
          scored_at: null,
          scored_by: null,
          notes: null,
        },
      ],
      // Use Postgres-style numeric strings ("90.0000", "1.00") to verify numeric coercion!
      tournament_table_players: [
        // R1 T1 (Wingspan, individual_vp): Anita wins with breakaway bonus (90), Chitra 2nd (20)
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-1',
          table_id: 'tb-r1-1',
          player_id: 'p-chitra',
          raw_vp: '30.00',
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: '2.00',
          bonus_awarded: false,
          round_score: '20.0000',
        },
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-1',
          table_id: 'tb-r1-1',
          player_id: 'p-anita',
          raw_vp: '90.00',
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: '1.00',
          bonus_awarded: true,
          round_score: '90.0000',
        },
        // R1 T2 (Codenames, team_win_loss): Bharat wins (80), Dev loses (20)
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-1',
          table_id: 'tb-r1-2',
          player_id: 'p-dev',
          raw_vp: null,
          manual_rank: null,
          is_winner: false,
          team_label: 'Blue',
          table_rank: '2.00',
          bonus_awarded: false,
          round_score: '20.0000',
        },
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-1',
          table_id: 'tb-r1-2',
          player_id: 'p-bharat',
          raw_vp: null,
          manual_rank: null,
          is_winner: true,
          team_label: 'Red',
          table_rank: '1.00',
          bonus_awarded: false,
          round_score: '80.0000',
        },
        // R2 T1 (Ticket to Ride, individual_rank, scored): Chitra 1st (80), Bharat 2nd (20)
        // Now Bharat total = 80+20 = 100 (1 win, high 80), Chitra total = 20+80 = 100 (1 win, high 80) -> TIED at rank 1!
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-2',
          table_id: 'tb-r2-1',
          player_id: 'p-bharat',
          raw_vp: null,
          manual_rank: '2.00',
          is_winner: null,
          team_label: null,
          table_rank: '2.00',
          bonus_awarded: false,
          round_score: '20.0000',
        },
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-2',
          table_id: 'tb-r2-1',
          player_id: 'p-chitra',
          raw_vp: null,
          manual_rank: '1.00',
          is_winner: null,
          team_label: null,
          table_rank: '1.00',
          bonus_awarded: false,
          round_score: '80.0000',
        },
        // R2 T2 (Wingspan, unscored): Anita and Dev seated
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-2',
          table_id: 'tb-r2-2',
          player_id: 'p-dev',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
        {
          tournament_id: T_LIVE_NEW,
          round_id: 'r-2',
          table_id: 'tb-r2-2',
          player_id: 'p-anita',
          raw_vp: null,
          manual_rank: null,
          is_winner: null,
          team_label: null,
          table_rank: null,
          bonus_awarded: false,
          round_score: null,
        },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetLeaderboard(
      new URL('https://api.boardgamecompany.in/api/leaderboard'),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as {
      tournaments: PublicTournamentSummary[];
      tournament: PublicTournamentLeaderboard;
    };

    const t = body.tournament;
    expect(t.rounds_total).toBe(2);
    expect(t.rounds_completed).toBe(1);
    expect(t.tables_total).toBe(4);
    expect(t.tables_scored).toBe(3);

    // Standings:
    // 1 (tie): Bharat (100, 1 win, high 80, 0 bonus)
    // 1 (tie): Chitra (100, 1 win, high 80, 0 bonus)
    // 3:       Anita  (90,  1 win, high 90, 1 bonus)
    // 4:       Dev (Dropped R2) (20, 0 wins, high 20, 0 bonus)
    // Ghost Never Seated omitted!
    expect(
      t.standings.map((s) => ({
        rank: s.rank,
        name: s.display_name,
        total: s.total_score,
        played: s.rounds_played,
        wins: s.table_wins,
        high: s.highest_round_score,
        bonuses: s.bonus_count,
      })),
    ).toEqual([
      { rank: 1, name: 'Bharat', total: 100, played: 2, wins: 1, high: 80, bonuses: 0 },
      { rank: 1, name: 'Chitra', total: 100, played: 2, wins: 1, high: 80, bonuses: 0 },
      { rank: 3, name: 'Anita', total: 90, played: 1, wins: 1, high: 90, bonuses: 1 },
      { rank: 4, name: 'Dev (Dropped R2)', total: 20, played: 1, wins: 0, high: 20, bonuses: 0 },
    ]);

    // Check Anita's mixed scored + unscored round slots
    const anita = t.standings[2];
    expect(anita.rounds).toEqual([
      {
        round_number: 1,
        table_number: 1,
        copy_number: 1,
        game_title: 'Wingspan',
        scoring_type: 'individual_vp',
        scored: true,
        table_rank: 1,
        round_score: 90,
        bonus_awarded: true,
        is_table_win: true,
        raw_vp: 90,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        tablemates: ['Chitra'],
      },
      {
        round_number: 2,
        table_number: 2,
        copy_number: 2,
        game_title: 'Wingspan',
        scoring_type: 'individual_vp',
        scored: false,
        table_rank: null,
        round_score: null,
        bonus_awarded: false,
        is_table_win: false,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        tablemates: ['Dev (Dropped R2)'],
      },
    ]);

    // Check Bharat's team_win_loss and individual_rank slots
    const bharat = t.standings[0];
    expect(bharat.rounds[0]).toMatchObject({
      round_number: 1,
      scoring_type: 'team_win_loss',
      scored: true,
      is_winner: true,
      is_table_win: true,
      team_label: 'Red',
      round_score: 80,
      tablemates: ['Dev (Dropped R2)'],
    });
    expect(bharat.rounds[1]).toMatchObject({
      round_number: 2,
      scoring_type: 'individual_rank',
      scored: true,
      manual_rank: 2,
      table_rank: 2,
      is_table_win: false,
      round_score: 20,
      tablemates: ['Chitra'],
    });

    // Check rounds overview ordering: tables sorted by table_number asc, players by table_rank asc nulls last then display_name asc
    expect(t.rounds.map((r) => ({ round_number: r.round_number, status: r.status }))).toEqual([
      { round_number: 1, status: 'completed' },
      { round_number: 2, status: 'in_progress' },
    ]);
    expect(t.rounds[0].tables.map((tb) => tb.table_number)).toEqual([1, 2]);
    expect(t.rounds[0].tables[0].players.map((p) => p.display_name)).toEqual(['Anita', 'Chitra']);
    expect(t.rounds[0].tables[1].players.map((p) => p.display_name)).toEqual([
      'Bharat',
      'Dev (Dropped R2)',
    ]);
    expect(t.rounds[1].tables[0].scored).toBe(true);
    expect(t.rounds[1].tables[0].players.map((p) => p.display_name)).toEqual(['Chitra', 'Bharat']);
    expect(t.rounds[1].tables[1].scored).toBe(false);
    expect(t.rounds[1].tables[1].players.map((p) => p.display_name)).toEqual([
      'Anita',
      'Dev (Dropped R2)',
    ]);

    assertNoPii(body, [
      '9000000001',
      '9000000002',
      '9000000003',
      '9000000004',
      '9000000005',
      'anita@example.com',
      'bharat@example.com',
      'chitra@example.com',
      'u-anita',
      'u-bharat',
      'reg-anita',
      'reg-bharat',
      'creator@bgc.in',
      'updater@bgc.in',
      'scorer@bgc.in',
      'INTERNAL_ADMIN_NOTE_XYZ',
      'SECRET_R1_T1_NOTE',
      'SECRET_R1_T2_NOTE',
    ]);
  });

  it('routes GET /api/leaderboard and GET /api/leaderboard/:id without auth via worker.fetch and handles 404 cases', async () => {
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-1',
          name: 'Open Event',
          date: '2026-06-25T10:00:00Z',
          end_date: null,
          is_all_day: false,
          venue_name: 'Main Hall',
        },
      ],
      tournaments: [
        {
          id: T_COMP_NEW,
          event_id: 'ev-1',
          name: 'Completed Public Tour',
          format: 'tabletop_tour',
          status: 'completed',
          is_public: true,
          notes: 'SECRET_NOTE',
          created_by: 'admin@bgc.in',
          updated_by: 'admin@bgc.in',
          created_at: '2026-06-25T09:00:00Z',
          updated_at: '2026-06-25T18:00:00Z',
        },
        {
          id: T_PRIVATE,
          event_id: 'ev-1',
          name: 'Private Tour',
          format: 'tabletop_tour',
          status: 'completed',
          is_public: false,
          created_at: '2026-06-25T09:00:00Z',
          updated_at: '2026-06-25T18:00:00Z',
        },
        {
          id: T_DRAFT,
          event_id: 'ev-1',
          name: 'Draft Tour',
          format: 'tabletop_tour',
          status: 'draft',
          is_public: true,
          created_at: '2026-06-25T09:00:00Z',
          updated_at: '2026-06-25T18:00:00Z',
        },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);
    const env = mockEnv();

    // Unauthenticated GET /api/leaderboard works in production mode (no CF Access JWT)
    const listRes = await worker.fetch(
      new Request('https://api.boardgamecompany.in/api/leaderboard', {
        method: 'GET',
        headers: { Origin: 'https://boardgamecompany.in' },
      }),
      env,
      mockCtx,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get('Access-Control-Allow-Origin')).toBe('https://boardgamecompany.in');
    expect(listRes.headers.get('Cache-Control')).toBe('no-store');
    const listBody = (await listRes.json()) as {
      tournaments: PublicTournamentSummary[];
      tournament: PublicTournamentLeaderboard;
    };
    expect(listBody.tournaments).toHaveLength(1);
    expect(listBody.tournament.id).toBe(T_COMP_NEW);
    assertNoPii(listBody, ['SECRET_NOTE', 'admin@bgc.in']);

    // Unauthenticated GET /api/leaderboard/:id -> 200
    const singleRes = await worker.fetch(
      new Request(`https://api.boardgamecompany.in/api/leaderboard/${T_COMP_NEW}`, {
        method: 'GET',
      }),
      env,
      mockCtx,
    );
    expect(singleRes.status).toBe(200);
    expect(singleRes.headers.get('Cache-Control')).toBe('no-store');
    const singleBody = (await singleRes.json()) as { tournament: PublicTournamentLeaderboard };
    expect(singleBody.tournament.id).toBe(T_COMP_NEW);
    assertNoPii(singleBody, ['SECRET_NOTE', 'admin@bgc.in']);

    // 404 cases: private, draft, unknown UUID, invalid UUID (22P02), nested path, malformed encoding, wrong HTTP method
    for (const badPath of [
      `/api/leaderboard/${T_PRIVATE}`,
      `/api/leaderboard/${T_DRAFT}`,
      '/api/leaderboard/99999999-9999-4999-8999-999999999999',
      '/api/leaderboard/not-a-valid-uuid',
      `/api/leaderboard/${T_COMP_NEW}/extra`,
      '/api/leaderboard/%E0%A4%A',
    ]) {
      const res = await worker.fetch(
        new Request(`https://api.boardgamecompany.in${badPath}`, { method: 'GET' }),
        env,
        mockCtx,
      );
      expect(res.status, `expected 404 for ${badPath}`).toBe(404);
    }

    const postRes = await worker.fetch(
      new Request('https://api.boardgamecompany.in/api/leaderboard', { method: 'POST' }),
      env,
      mockCtx,
    );
    expect(postRes.status).toBe(404);
  });
});
