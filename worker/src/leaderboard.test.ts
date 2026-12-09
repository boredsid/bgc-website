import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from './supabase';
import worker from './index';
import {
  extractPublicFormatMeta,
  handleGetLeaderboard,
  handleGetTournamentLeaderboard,
  type PublicTournamentLeaderboard,
  type PublicTournamentSummary,
} from './leaderboard';
import type { TournamentFormat } from './tournaments/types';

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
    '"config"',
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

  it('extracts safe public format_meta and guarantees zero PII across all 6 tournament formats', async () => {
    const formats: Array<{
      id: string;
      format: TournamentFormat;
      config: Record<string, unknown>;
      expectedMeta: Record<string, unknown>;
    }> = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        format: 'tabletop_tour',
        config: { min_score: 20, max_score: 80, internal_note: 'SECRET_CFG_TT' },
        expectedMeta: { scheduling_mode: 'upfront' },
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        format: 'single_game_open',
        config: { rounds: 4, include_final_table: true, final_table_size: 4, internal_note: 'SECRET_CFG_SGO' },
        expectedMeta: { scheduling_mode: 'upfront', rounds_configured: 4, include_final_table: true },
      },
      {
        id: '10000000-0000-4000-8000-000000000003',
        format: 'round_robin',
        config: { scoring_mode: 'match_points', double_round_robin: true, internal_note: 'SECRET_CFG_RR' },
        expectedMeta: { scheduling_mode: 'upfront', scoring_mode: 'match_points', double_round_robin: true },
      },
      {
        id: '10000000-0000-4000-8000-000000000004',
        format: 'king_of_the_hill',
        config: {
          rounds: 5,
          ranking_mode: 'final_table_position',
          promote_count: 1,
          relegate_count: 2,
          seeding: 'manual',
          internal_note: 'SECRET_CFG_KOTH',
        },
        expectedMeta: {
          scheduling_mode: 'round_by_round',
          rounds_configured: 5,
          ranking_mode: 'final_table_position',
          promote_count: 1,
          relegate_count: 2,
        },
      },
      {
        id: '10000000-0000-4000-8000-000000000005',
        format: 'open_play',
        config: {
          scoring_mode: 'win_points',
          best_k_games: 3,
          min_games_to_qualify: 2,
          allow_repeat_games: false,
          internal_note: 'SECRET_CFG_OP',
        },
        expectedMeta: {
          scheduling_mode: 'ad_hoc',
          scoring_mode: 'win_points',
          best_k_games: 3,
          min_games_to_qualify: 2,
          allow_repeat_games: false,
        },
      },
      {
        id: '10000000-0000-4000-8000-000000000006',
        format: 'knockout',
        config: {
          bracket_type: 'double_elimination',
          pod_size: 4, // normalized to 2 for double_elimination
          advance_per_table: 2, // normalized to 1 for double_elimination
          third_place_match: false,
          bracket_reset: true,
          seeding: 'manual',
          internal_note: 'SECRET_CFG_KO',
        },
        expectedMeta: {
          scheduling_mode: 'round_by_round',
          bracket_type: 'double_elimination',
          pod_size: 2,
          advance_per_table: 1,
          third_place_match: false,
          bracket_reset: true,
        },
      },
    ];

    for (const entry of formats) {
      expect(extractPublicFormatMeta(entry.format, entry.config)).toEqual(entry.expectedMeta);

      const supabase = createFakeSupabase({
        events: [
          {
            id: 'ev-1',
            name: `Event for ${entry.format}`,
            date: '2026-08-01T10:00:00Z',
            end_date: null,
            is_all_day: false,
            venue_name: 'BGC HQ',
          },
        ],
        games: [{ id: 'g-1', title: 'Azul' }],
        tournaments: [
          {
            id: entry.id,
            event_id: 'ev-1',
            name: `Tour ${entry.format}`,
            format: entry.format,
            status: 'in_progress',
            config: entry.config,
            is_public: true,
            notes: `SECRET_TOUR_NOTE_${entry.format}`,
            created_by: 'creator@bgc.in',
            updated_by: 'updater@bgc.in',
            created_at: '2026-08-01T09:00:00Z',
            updated_at: '2026-08-01T10:00:00Z',
          },
        ],
        tournament_games: [
          {
            id: 'tg-1',
            tournament_id: entry.id,
            game_id: 'g-1',
            copies: 2,
            min_players: 2,
            max_players: 4,
            scoring_type: 'individual_vp',
            display_order: 0,
          },
        ],
        tournament_players: [
          {
            id: 'p-1',
            tournament_id: entry.id,
            display_name: 'Asha',
            is_active: true,
            seed: 1,
            phone: '9888888881',
            email: 'asha@secret.in',
            user_id: 'uid-asha-secret',
            registration_id: 'reg-asha-secret',
          },
          {
            id: 'p-2',
            tournament_id: entry.id,
            display_name: 'Bala',
            is_active: true,
            seed: 2,
            phone: '9888888882',
            email: 'bala@secret.in',
            user_id: 'uid-bala-secret',
            registration_id: 'reg-bala-secret',
          },
        ],
        tournament_rounds: [
          {
            id: 'r-1',
            tournament_id: entry.id,
            round_number: 1,
            status: 'in_progress',
            meta: {
              label: 'Round 1',
              notes: 'SECRET_ROUND_META_NOTE',
              email: 'leak-round@bgc.in',
            },
          },
        ],
        tournament_tables: [
          {
            id: 'tb-1',
            tournament_id: entry.id,
            round_id: 'r-1',
            tournament_game_id: 'tg-1',
            table_number: 1,
            copy_number: 1,
            scored_at: null,
            scored_by: 'scorer@bgc.in',
            notes: 'SECRET_TABLE_NOTE',
            meta: {
              notes: 'SECRET_TABLE_META_NOTE',
              scored_by: 'leak-table@bgc.in',
            },
          },
        ],
        tournament_table_players: [
          {
            tournament_id: entry.id,
            round_id: 'r-1',
            table_id: 'tb-1',
            player_id: 'p-1',
            raw_vp: null,
            manual_rank: null,
            is_winner: null,
            team_label: null,
            effective_vp: null,
            table_rank: null,
            bonus_awarded: false,
            round_score: null,
          },
          {
            tournament_id: entry.id,
            round_id: 'r-1',
            table_id: 'tb-1',
            player_id: 'p-2',
            raw_vp: null,
            manual_rank: null,
            is_winner: null,
            team_label: null,
            effective_vp: null,
            table_rank: null,
            bonus_awarded: false,
            round_score: null,
          },
        ],
      });
      vi.mocked(getSupabase).mockReturnValue(supabase as any);

      const res = await handleGetTournamentLeaderboard(entry.id, mockEnv());
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const body = (await res.json()) as { tournament: PublicTournamentLeaderboard };

      expect(body.tournament.format).toBe(entry.format);
      expect(body.tournament.format_meta).toEqual(entry.expectedMeta);
      expect(body.tournament.rounds[0].meta).toEqual({ label: 'Round 1' });
      expect(body.tournament.rounds[0].tables[0].meta).toBeNull();

      assertNoPii(body, [
        `SECRET_TOUR_NOTE_${entry.format}`,
        String(entry.config.internal_note),
        'SECRET_ROUND_META_NOTE',
        'SECRET_TABLE_NOTE',
        'SECRET_TABLE_META_NOTE',
        'creator@bgc.in',
        'updater@bgc.in',
        'scorer@bgc.in',
        'leak-round@bgc.in',
        'leak-table@bgc.in',
        '9888888881',
        '9888888882',
        'asha@secret.in',
        'bala@secret.in',
        'uid-asha-secret',
        'uid-bala-secret',
        'reg-asha-secret',
        'reg-bala-secret',
      ]);
    }
  });

  it('computes round_robin Match Points standings with W-D-L, Sonneborn–Berger, and resolved byes', async () => {
    const T_RR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-rr',
          name: 'Patchwork 1v1 League',
          date: '2026-08-10T10:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'Indiranagar Club',
        },
      ],
      games: [{ id: 'g-pw', title: 'Patchwork' }],
      tournaments: [
        {
          id: T_RR,
          event_id: 'ev-rr',
          name: 'Patchwork Round Robin',
          format: 'round_robin',
          status: 'completed',
          config: {
            double_round_robin: false,
            scoring_mode: 'match_points',
            win_points: 3,
            draw_points: 1,
            loss_points: 0,
            bye_points: 0,
          },
          is_public: true,
          notes: 'SECRET_RR_NOTE',
          created_by: 'admin@bgc.in',
          created_at: '2026-08-01T10:00:00Z',
          updated_at: '2026-08-10T16:00:00Z',
        },
      ],
      tournament_games: [
        {
          id: 'tg-pw',
          tournament_id: T_RR,
          game_id: 'g-pw',
          copies: 2,
          min_players: 2,
          max_players: 2,
          scoring_type: 'individual_vp',
          display_order: 0,
        },
      ],
      tournament_players: [
        { id: 'p-asha', tournament_id: T_RR, display_name: 'Asha', is_active: true, phone: '9111111111' },
        { id: 'p-bala', tournament_id: T_RR, display_name: 'Bala', is_active: true, phone: '9111111112' },
        { id: 'p-chitra', tournament_id: T_RR, display_name: 'Chitra', is_active: true, phone: '9111111113' },
      ],
      tournament_rounds: [
        {
          id: 'r-1',
          tournament_id: T_RR,
          round_number: 1,
          status: 'completed',
          meta: {
            label: 'Round 1',
            logical_round: 1,
            byes: [{ player_id: 'p-chitra', reason: 'Odd player count' }],
          },
        },
        {
          id: 'r-2',
          tournament_id: T_RR,
          round_number: 2,
          status: 'completed',
          meta: {
            label: 'Round 2',
            logical_round: 2,
            byes: [{ player_id: 'p-bala', reason: 'Odd player count' }],
          },
        },
        {
          id: 'r-3',
          tournament_id: T_RR,
          round_number: 3,
          status: 'completed',
          meta: {
            label: 'Round 3',
            logical_round: 3,
            byes: [{ player_id: 'p-asha', reason: 'Odd player count' }],
          },
        },
      ],
      tournament_tables: [
        {
          id: 'tb-1',
          tournament_id: T_RR,
          round_id: 'r-1',
          tournament_game_id: 'tg-pw',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-10T11:00:00Z',
          scored_by: 'admin@bgc.in',
          meta: null,
        },
        {
          id: 'tb-2',
          tournament_id: T_RR,
          round_id: 'r-2',
          tournament_game_id: 'tg-pw',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-10T12:00:00Z',
          scored_by: 'admin@bgc.in',
          meta: null,
        },
        {
          id: 'tb-3',
          tournament_id: T_RR,
          round_id: 'r-3',
          tournament_game_id: 'tg-pw',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-10T13:00:00Z',
          scored_by: 'admin@bgc.in',
          meta: null,
        },
      ],
      tournament_table_players: [
        // R1: Asha beats Bala (3-0)
        { tournament_id: T_RR, round_id: 'r-1', table_id: 'tb-1', player_id: 'p-asha', raw_vp: 25, table_rank: 1, round_score: 3, bonus_awarded: false },
        { tournament_id: T_RR, round_id: 'r-1', table_id: 'tb-1', player_id: 'p-bala', raw_vp: 12, table_rank: 2, round_score: 0, bonus_awarded: false },
        // R2: Chitra beats Asha (3-0)
        { tournament_id: T_RR, round_id: 'r-2', table_id: 'tb-2', player_id: 'p-chitra', raw_vp: 30, table_rank: 1, round_score: 3, bonus_awarded: false },
        { tournament_id: T_RR, round_id: 'r-2', table_id: 'tb-2', player_id: 'p-asha', raw_vp: 18, table_rank: 2, round_score: 0, bonus_awarded: false },
        // R3: Chitra draws Bala (1-1)
        { tournament_id: T_RR, round_id: 'r-3', table_id: 'tb-3', player_id: 'p-chitra', raw_vp: 20, table_rank: 1.5, round_score: 1, bonus_awarded: false },
        { tournament_id: T_RR, round_id: 'r-3', table_id: 'tb-3', player_id: 'p-bala', raw_vp: 20, table_rank: 1.5, round_score: 1, bonus_awarded: false },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetTournamentLeaderboard(T_RR, mockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tournament: PublicTournamentLeaderboard };
    const t = body.tournament;

    expect(t.format).toBe('round_robin');
    expect(t.format_meta).toEqual({
      scheduling_mode: 'upfront',
      scoring_mode: 'match_points',
      double_round_robin: false,
    });

    // Standings:
    // 1. Chitra: 4 pts (1W-1D-0L), SB = Asha(3) + 0.5*Bala(1) = 3.5
    // 2. Asha:   3 pts (1W-0D-1L), SB = Bala(1) = 1
    // 3. Bala:   1 pt  (0W-1D-1L), SB = 0.5*Chitra(4) = 2
    expect(
      t.standings.map((s) => ({
        rank: s.rank,
        name: s.display_name,
        total: s.total_score,
        wins: s.table_wins,
        ties: s.ties,
        losses: s.losses,
        sb: s.tiebreaker_value,
        label: s.tiebreaker_label,
      })),
    ).toEqual([
      { rank: 1, name: 'Chitra', total: 4, wins: 1, ties: 1, losses: 0, sb: 3.5, label: '1W-1D-0L · SB 3.5' },
      { rank: 2, name: 'Asha', total: 3, wins: 1, ties: 0, losses: 1, sb: 1, label: '1W-0D-1L · SB 1' },
      { rank: 3, name: 'Bala', total: 1, wins: 0, ties: 1, losses: 1, sb: 2, label: '0W-1D-1L · SB 2' },
    ]);

    // Player round slots carry round_label
    expect(t.standings[0].rounds.map((r) => r.round_label)).toEqual(['Round 2', 'Round 3']);

    // Byes resolved with display_name
    expect(t.rounds[0].byes).toEqual([
      { player_id: 'p-chitra', display_name: 'Chitra', reason: 'Odd player count' },
    ]);
    expect(t.rounds[1].byes).toEqual([
      { player_id: 'p-bala', display_name: 'Bala', reason: 'Odd player count' },
    ]);
    expect(t.rounds[2].byes).toEqual([
      { player_id: 'p-asha', display_name: 'Asha', reason: 'Odd player count' },
    ]);

    assertNoPii(body, ['SECRET_RR_NOTE', 'admin@bgc.in', '9111111111', '9111111112', '9111111113']);
  });

  it('computes open_play Best-K standings, counted flags, qualification labels, and format_meta', async () => {
    const T_OP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-op',
          name: 'Sunday Open Play',
          date: '2026-08-15T10:00:00+05:30',
          end_date: null,
          is_all_day: true,
          venue_name: 'Koramangala Hall',
        },
      ],
      games: [
        { id: 'g-1', title: 'Wingspan' },
        { id: 'g-2', title: 'Azul' },
        { id: 'g-3', title: 'Cascadia' },
      ],
      tournaments: [
        {
          id: T_OP,
          event_id: 'ev-op',
          name: 'Convention Ladder',
          format: 'open_play',
          status: 'in_progress',
          config: {
            scoring_mode: 'normalized',
            best_k_games: 2,
            min_games_to_qualify: 2,
            allow_repeat_games: true,
          },
          is_public: true,
          notes: 'SECRET_OP_NOTE',
          created_at: '2026-08-15T09:00:00Z',
          updated_at: '2026-08-15T15:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-1', tournament_id: T_OP, game_id: 'g-1', copies: 1, min_players: 2, max_players: 5, scoring_type: 'individual_vp', display_order: 0 },
        { id: 'tg-2', tournament_id: T_OP, game_id: 'g-2', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 1 },
        { id: 'tg-3', tournament_id: T_OP, game_id: 'g-3', copies: 1, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 2 },
      ],
      tournament_players: [
        { id: 'p-asha', tournament_id: T_OP, display_name: 'Asha', is_active: true, phone: '9222222221' },
        { id: 'p-bala', tournament_id: T_OP, display_name: 'Bala', is_active: true, phone: '9222222222' },
        { id: 'p-chitra', tournament_id: T_OP, display_name: 'Chitra', is_active: true, phone: '9222222223' },
        { id: 'p-dev', tournament_id: T_OP, display_name: 'Dev', is_active: true, phone: '9222222224' },
      ],
      tournament_rounds: [
        { id: 'r-1', tournament_id: T_OP, round_number: 1, status: 'completed', meta: { label: 'Game 1', played_at: '2026-08-15T11:00:00Z' } },
        { id: 'r-2', tournament_id: T_OP, round_number: 2, status: 'completed', meta: { label: 'Game 2', played_at: '2026-08-15T12:00:00Z' } },
        { id: 'r-3', tournament_id: T_OP, round_number: 3, status: 'completed', meta: { label: 'Game 3', played_at: '2026-08-15T13:00:00Z' } },
        { id: 'r-4', tournament_id: T_OP, round_number: 4, status: 'completed', meta: { label: 'Game 4', played_at: '2026-08-15T14:00:00Z' } },
      ],
      tournament_tables: [
        { id: 'tb-1', tournament_id: T_OP, round_id: 'r-1', tournament_game_id: 'tg-1', table_number: 1, copy_number: 1, scored_at: '2026-08-15T11:30:00Z' },
        { id: 'tb-2', tournament_id: T_OP, round_id: 'r-2', tournament_game_id: 'tg-2', table_number: 1, copy_number: 1, scored_at: '2026-08-15T12:30:00Z' },
        { id: 'tb-3', tournament_id: T_OP, round_id: 'r-3', tournament_game_id: 'tg-3', table_number: 1, copy_number: 1, scored_at: '2026-08-15T13:30:00Z' },
        { id: 'tb-4', tournament_id: T_OP, round_id: 'r-4', tournament_game_id: 'tg-1', table_number: 1, copy_number: 1, scored_at: '2026-08-15T14:30:00Z' },
      ],
      tournament_table_players: [
        // Game 1: Bala (60) > Asha (20)
        { tournament_id: T_OP, round_id: 'r-1', table_id: 'tb-1', player_id: 'p-bala', raw_vp: 70, table_rank: 1, round_score: 60, bonus_awarded: false },
        { tournament_id: T_OP, round_id: 'r-1', table_id: 'tb-1', player_id: 'p-asha', raw_vp: 45, table_rank: 2, round_score: 20, bonus_awarded: false },
        // Game 2: Asha (80) > Bala (20)
        { tournament_id: T_OP, round_id: 'r-2', table_id: 'tb-2', player_id: 'p-asha', raw_vp: 85, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_OP, round_id: 'r-2', table_id: 'tb-2', player_id: 'p-bala', raw_vp: 50, table_rank: 2, round_score: 20, bonus_awarded: false },
        // Game 3: Asha (90, bonus) > Dev (20)
        { tournament_id: T_OP, round_id: 'r-3', table_id: 'tb-3', player_id: 'p-asha', raw_vp: 120, table_rank: 1, round_score: 90, bonus_awarded: true },
        { tournament_id: T_OP, round_id: 'r-3', table_id: 'tb-3', player_id: 'p-dev', raw_vp: 40, table_rank: 2, round_score: 20, bonus_awarded: false },
        // Game 4: Chitra (90, bonus) > Dev (20) — Chitra only has 1 game so unqualified!
        { tournament_id: T_OP, round_id: 'r-4', table_id: 'tb-4', player_id: 'p-chitra', raw_vp: 110, table_rank: 1, round_score: 90, bonus_awarded: true },
        { tournament_id: T_OP, round_id: 'r-4', table_id: 'tb-4', player_id: 'p-dev', raw_vp: 35, table_rank: 2, round_score: 20, bonus_awarded: false },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetTournamentLeaderboard(T_OP, mockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tournament: PublicTournamentLeaderboard };
    const t = body.tournament;

    expect(t.format).toBe('open_play');
    expect(t.format_meta).toEqual({
      scheduling_mode: 'ad_hoc',
      scoring_mode: 'normalized',
      best_k_games: 2,
      min_games_to_qualify: 2,
      allow_repeat_games: true,
    });

    // Qualified players sort ahead of unqualified Chitra even though Chitra scored 90 > Bala(80) and Dev(40).
    expect(
      t.standings.map((s) => ({
        rank: s.rank,
        name: s.display_name,
        total: s.total_score,
        played: s.rounds_played,
        qualified: s.qualified,
        countedRounds: s.counted_round_numbers,
        label: s.tiebreaker_label,
      })),
    ).toEqual([
      { rank: 1, name: 'Asha', total: 170, played: 3, qualified: true, countedRounds: [2, 3], label: 'Best 2 of 3' },
      { rank: 2, name: 'Bala', total: 80, played: 2, qualified: true, countedRounds: [1, 2], label: 'Best 2 of 2' },
      { rank: 3, name: 'Dev', total: 40, played: 2, qualified: true, countedRounds: [3, 4], label: 'Best 2 of 2' },
      { rank: 4, name: 'Chitra', total: 90, played: 1, qualified: false, countedRounds: [4], label: 'Needs 1 more' },
    ]);

    // Verify Asha's per-round counted flags: Game 1 dropped, Games 2 & 3 counted
    const asha = t.standings[0];
    expect(
      asha.rounds.map((r) => ({
        round_number: r.round_number,
        round_label: r.round_label,
        score: r.round_score,
        counted: r.counted,
      })),
    ).toEqual([
      { round_number: 1, round_label: 'Game 1', score: 20, counted: false },
      { round_number: 2, round_label: 'Game 2', score: 80, counted: true },
      { round_number: 3, round_label: 'Game 3', score: 90, counted: true },
    ]);

    assertNoPii(body, ['SECRET_OP_NOTE', '9222222221', '9222222222', '9222222223', '9222222224']);
  });

  it('computes king_of_the_hill final_table_position standings and exposes Table 1 is_hill + movements meta', async () => {
    const T_KOTH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-koth',
          name: 'King of the Hill Night',
          date: '2026-08-20T18:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'HSR Cafe',
        },
      ],
      games: [{ id: 'g-catan', title: 'Catan' }],
      tournaments: [
        {
          id: T_KOTH,
          event_id: 'ev-koth',
          name: 'Catan Hill Climb',
          format: 'king_of_the_hill',
          status: 'completed',
          config: {
            rounds: 2,
            promote_count: 1,
            relegate_count: 1,
            ranking_mode: 'final_table_position',
            seeding: 'manual',
          },
          is_public: true,
          notes: 'SECRET_KOTH_NOTE',
          created_at: '2026-08-20T10:00:00Z',
          updated_at: '2026-08-20T22:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-catan', tournament_id: T_KOTH, game_id: 'g-catan', copies: 2, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0 },
      ],
      tournament_players: [
        { id: 'p-asha', tournament_id: T_KOTH, display_name: 'Asha', is_active: true, seed: 1, phone: '9333333331' },
        { id: 'p-bala', tournament_id: T_KOTH, display_name: 'Bala', is_active: true, seed: 2, phone: '9333333332' },
        { id: 'p-chitra', tournament_id: T_KOTH, display_name: 'Chitra', is_active: true, seed: 3, phone: '9333333333' },
        { id: 'p-dev', tournament_id: T_KOTH, display_name: 'Dev', is_active: true, seed: 4, phone: '9333333334' },
      ],
      tournament_rounds: [
        { id: 'r-1', tournament_id: T_KOTH, round_number: 1, status: 'completed', meta: { label: 'Round 1' } },
        { id: 'r-2', tournament_id: T_KOTH, round_number: 2, status: 'completed', meta: { label: 'Round 2 (Final)', is_final: true } },
      ],
      tournament_tables: [
        {
          id: 'tb-r1-1',
          tournament_id: T_KOTH,
          round_id: 'r-1',
          tournament_game_id: 'tg-catan',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-20T19:30:00Z',
          meta: { is_hill: true },
        },
        {
          id: 'tb-r1-2',
          tournament_id: T_KOTH,
          round_id: 'r-1',
          tournament_game_id: 'tg-catan',
          table_number: 2,
          copy_number: 2,
          scored_at: '2026-08-20T19:30:00Z',
          meta: null,
        },
        {
          id: 'tb-r2-1',
          tournament_id: T_KOTH,
          round_id: 'r-2',
          tournament_game_id: 'tg-catan',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-20T21:00:00Z',
          meta: { is_hill: true, movements: { 'p-asha': 'stayed', 'p-chitra': 'promoted' } },
        },
        {
          id: 'tb-r2-2',
          tournament_id: T_KOTH,
          round_id: 'r-2',
          tournament_game_id: 'tg-catan',
          table_number: 2,
          copy_number: 2,
          scored_at: '2026-08-20T21:00:00Z',
          meta: { movements: { 'p-bala': 'relegated', 'p-dev': 'stayed' } },
        },
      ],
      tournament_table_players: [
        // R1 T1 (Hill): Asha beats Bala
        { tournament_id: T_KOTH, round_id: 'r-1', table_id: 'tb-r1-1', player_id: 'p-asha', raw_vp: 10, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_KOTH, round_id: 'r-1', table_id: 'tb-r1-1', player_id: 'p-bala', raw_vp: 7, table_rank: 2, round_score: 20, bonus_awarded: false },
        // R1 T2: Chitra beats Dev
        { tournament_id: T_KOTH, round_id: 'r-1', table_id: 'tb-r1-2', player_id: 'p-chitra', raw_vp: 10, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_KOTH, round_id: 'r-1', table_id: 'tb-r1-2', player_id: 'p-dev', raw_vp: 6, table_rank: 2, round_score: 20, bonus_awarded: false },
        // R2 T1 (Hill): Chitra (promoted) upsets Asha -> Chitra 160, Asha 100
        { tournament_id: T_KOTH, round_id: 'r-2', table_id: 'tb-r2-1', player_id: 'p-chitra', raw_vp: 10, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_KOTH, round_id: 'r-2', table_id: 'tb-r2-1', player_id: 'p-asha', raw_vp: 8, table_rank: 2, round_score: 20, bonus_awarded: false },
        // R2 T2: Bala wins with bonus (90) -> Bala cumulative 110 > Asha 100, yet Asha finishes 2nd because Table 1 beats Table 2!
        { tournament_id: T_KOTH, round_id: 'r-2', table_id: 'tb-r2-2', player_id: 'p-bala', raw_vp: 10, table_rank: 1, round_score: 90, bonus_awarded: true },
        { tournament_id: T_KOTH, round_id: 'r-2', table_id: 'tb-r2-2', player_id: 'p-dev', raw_vp: 4, table_rank: 2, round_score: 20, bonus_awarded: false },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetTournamentLeaderboard(T_KOTH, mockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tournament: PublicTournamentLeaderboard };
    const t = body.tournament;

    expect(t.format).toBe('king_of_the_hill');
    expect(t.format_meta).toEqual({
      scheduling_mode: 'round_by_round',
      rounds_configured: 2,
      ranking_mode: 'final_table_position',
      promote_count: 1,
      relegate_count: 1,
    });

    expect(
      t.standings.map((s) => ({
        rank: s.rank,
        name: s.display_name,
        total: s.total_score,
        table: s.current_table_number,
        label: s.tiebreaker_label,
      })),
    ).toEqual([
      { rank: 1, name: 'Chitra', total: 160, table: 1, label: 'Table 1 · 1st 👑' },
      { rank: 2, name: 'Asha', total: 100, table: 1, label: 'Table 1 · 2nd' },
      { rank: 3, name: 'Bala', total: 110, table: 2, label: 'Table 2 · 1st' },
      { rank: 4, name: 'Dev', total: 40, table: 2, label: 'Table 2 · 2nd' },
    ]);

    expect(t.rounds[0].tables[0].meta).toEqual({ is_hill: true });
    expect(t.rounds[1].tables[0].meta).toEqual({
      is_hill: true,
      movements: { 'p-asha': 'stayed', 'p-chitra': 'promoted' },
    });
    expect(t.rounds[1].tables[1].meta).toEqual({
      movements: { 'p-bala': 'relegated', 'p-dev': 'stayed' },
    });

    assertNoPii(body, ['SECRET_KOTH_NOTE', '9333333331', '9333333332', '9333333333', '9333333334']);
  });

  it('supports knockout with Round 1 bye player inclusion, unscored slot_order preservation, Champion/Runner-Up statuses, and bracket meta', async () => {
    const T_KO_LIVE = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
    const T_KO_DONE = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';

    // 1. Live Round 1: Zara has a Round 1 bye (and is not seated yet; even if inactive, bye keeps her in standings!),
    //    and unscored match W-R1-M2 preserves slot_order ['p-yash', 'p-arun'] instead of alphabetical ['Arun', 'Yash'].
    const liveSupabase = createFakeSupabase({
      events: [
        {
          id: 'ev-ko',
          name: 'Knockout Cup',
          date: '2026-08-25T14:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'BGC Arena',
        },
      ],
      games: [{ id: 'g-splendor', title: 'Splendor Duel' }],
      tournaments: [
        {
          id: T_KO_LIVE,
          event_id: 'ev-ko',
          name: 'Splendor Duel Bracket',
          format: 'knockout',
          status: 'in_progress',
          config: {
            bracket_type: 'single_elimination',
            pod_size: 2,
            advance_per_table: 1,
            third_place_match: false,
            bracket_reset: true,
            seeding: 'manual',
          },
          is_public: true,
          notes: 'SECRET_KO_LIVE_NOTE',
          created_at: '2026-08-25T10:00:00Z',
          updated_at: '2026-08-25T14:30:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-sd', tournament_id: T_KO_LIVE, game_id: 'g-splendor', copies: 2, min_players: 2, max_players: 2, scoring_type: 'single_winner', display_order: 0 },
      ],
      tournament_players: [
        { id: 'p-zara', tournament_id: T_KO_LIVE, display_name: 'Zara', is_active: false, seed: 1, phone: '9444444441', user_id: 'u-zara' },
        { id: 'p-yash', tournament_id: T_KO_LIVE, display_name: 'Yash', is_active: true, seed: 2, phone: '9444444442', user_id: 'u-yash' },
        { id: 'p-arun', tournament_id: T_KO_LIVE, display_name: 'Arun', is_active: true, seed: 3, phone: '9444444443', user_id: 'u-arun' },
      ],
      tournament_rounds: [
        {
          id: 'r-1',
          tournament_id: T_KO_LIVE,
          round_number: 1,
          status: 'in_progress',
          meta: {
            label: 'Semifinals',
            is_final: false,
            bracket_phase: 'se_1',
            bracket_size: 4,
            total_wb_rounds: 2,
            byes: [
              {
                player_id: 'p-zara',
                bracket: 'winners',
                target_match_id: 'W-R2-M1',
                target_slot: 0,
                reason: 'Top seed bye',
              },
            ],
          },
        },
      ],
      tournament_tables: [
        {
          id: 'tb-r1-1',
          tournament_id: T_KO_LIVE,
          round_id: 'r-1',
          tournament_game_id: 'tg-sd',
          table_number: 1,
          copy_number: 1,
          scored_at: null,
          meta: {
            bracket: 'winners',
            match_id: 'W-R1-M2',
            match_index: 1,
            bracket_round: 1,
            feeds_winner_to: { match_id: 'W-R2-M1', slot: 1 },
            feeds_loser_to: null,
            advances_count: 1,
            slot_order: ['p-yash', 'p-arun'],
          },
        },
      ],
      tournament_table_players: [
        // Deliberately inserted Arun before Yash to verify slot_order wins over insertion AND alphabetical order
        { tournament_id: T_KO_LIVE, round_id: 'r-1', table_id: 'tb-r1-1', player_id: 'p-arun', is_winner: null, table_rank: null, round_score: null, bonus_awarded: false },
        { tournament_id: T_KO_LIVE, round_id: 'r-1', table_id: 'tb-r1-1', player_id: 'p-yash', is_winner: null, table_rank: null, round_score: null, bonus_awarded: false },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(liveSupabase as any);

    const liveRes = await handleGetTournamentLeaderboard(T_KO_LIVE, mockEnv());
    expect(liveRes.status).toBe(200);
    const liveBody = (await liveRes.json()) as { tournament: PublicTournamentLeaderboard };
    const liveT = liveBody.tournament;

    expect(liveT.format).toBe('knockout');
    expect(liveT.format_meta).toEqual({
      scheduling_mode: 'round_by_round',
      bracket_type: 'single_elimination',
      pod_size: 2,
      advance_per_table: 1,
      third_place_match: false,
      bracket_reset: true,
    });

    // Bye player Zara is resolved in round.byes AND included in standings as active!
    expect(liveT.rounds[0].byes).toEqual([
      {
        player_id: 'p-zara',
        display_name: 'Zara',
        bracket: 'winners',
        target_match_id: 'W-R2-M1',
        target_slot: 0,
        reason: 'Top seed bye',
      },
    ]);
    expect(liveT.standings.map((s) => ({ name: s.display_name, status: s.elimination_status }))).toEqual([
      { name: 'Zara', status: 'active' },
      { name: 'Yash', status: 'active' },
      { name: 'Arun', status: 'active' },
    ]);

    // Unscored match preserves slot_order ['p-yash', 'p-arun'] (Yash top seed, Arun bottom seed)
    expect(liveT.rounds[0].tables[0].players.map((p) => p.display_name)).toEqual(['Yash', 'Arun']);
    expect(liveT.rounds[0].tables[0].meta).toEqual({
      bracket: 'winners',
      match_id: 'W-R1-M2',
      match_index: 1,
      bracket_round: 1,
      feeds_winner_to: { match_id: 'W-R2-M1', slot: 1 },
      feeds_loser_to: null,
      advances_count: 1,
      slot_order: ['p-yash', 'p-arun'],
    });
    assertNoPii(liveBody, ['SECRET_KO_LIVE_NOTE', '9444444441', '9444444442', '9444444443', 'u-zara', 'u-yash', 'u-arun']);

    // 2. Completed bracket: Arun wins Semifinal, Zara beats Arun in Final -> Champion / Runner-Up / Semifinals
    const doneSupabase = createFakeSupabase({
      events: [
        {
          id: 'ev-ko',
          name: 'Knockout Cup',
          date: '2026-08-25T14:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'BGC Arena',
        },
      ],
      games: [{ id: 'g-splendor', title: 'Splendor Duel' }],
      tournaments: [
        {
          id: T_KO_DONE,
          event_id: 'ev-ko',
          name: 'Splendor Duel Bracket',
          format: 'knockout',
          status: 'completed',
          config: {
            bracket_type: 'single_elimination',
            pod_size: 2,
            advance_per_table: 1,
            third_place_match: false,
            bracket_reset: true,
            seeding: 'manual',
          },
          is_public: true,
          created_at: '2026-08-25T10:00:00Z',
          updated_at: '2026-08-25T17:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-sd', tournament_id: T_KO_DONE, game_id: 'g-splendor', copies: 2, min_players: 2, max_players: 2, scoring_type: 'single_winner', display_order: 0 },
      ],
      tournament_players: [
        { id: 'p-zara', tournament_id: T_KO_DONE, display_name: 'Zara', is_active: true, seed: 1, phone: '9444444441' },
        { id: 'p-yash', tournament_id: T_KO_DONE, display_name: 'Yash', is_active: true, seed: 2, phone: '9444444442' },
        { id: 'p-arun', tournament_id: T_KO_DONE, display_name: 'Arun', is_active: true, seed: 3, phone: '9444444443' },
      ],
      tournament_rounds: [
        {
          id: 'r-1',
          tournament_id: T_KO_DONE,
          round_number: 1,
          status: 'completed',
          meta: {
            label: 'Semifinals',
            is_final: false,
            bracket_phase: 'se_1',
            bracket_size: 4,
            total_wb_rounds: 2,
            byes: [{ player_id: 'p-zara', bracket: 'winners', target_match_id: 'W-R2-M1', target_slot: 0 }],
          },
        },
        {
          id: 'r-2',
          tournament_id: T_KO_DONE,
          round_number: 2,
          status: 'completed',
          meta: {
            label: 'Final',
            is_final: true,
            bracket_phase: 'se_2',
            bracket_size: 4,
            total_wb_rounds: 2,
            byes: [],
          },
        },
      ],
      tournament_tables: [
        {
          id: 'tb-r1-1',
          tournament_id: T_KO_DONE,
          round_id: 'r-1',
          tournament_game_id: 'tg-sd',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-25T15:00:00Z',
          meta: {
            bracket: 'winners',
            match_id: 'W-R1-M2',
            match_index: 1,
            bracket_round: 1,
            feeds_winner_to: { match_id: 'W-R2-M1', slot: 1 },
            feeds_loser_to: null,
            advances_count: 1,
            slot_order: ['p-yash', 'p-arun'],
          },
        },
        {
          id: 'tb-r2-1',
          tournament_id: T_KO_DONE,
          round_id: 'r-2',
          tournament_game_id: 'tg-sd',
          table_number: 1,
          copy_number: 1,
          scored_at: '2026-08-25T16:30:00Z',
          meta: {
            bracket: 'winners',
            match_id: 'W-R2-M1',
            match_index: 0,
            bracket_round: 2,
            feeds_winner_to: null,
            feeds_loser_to: null,
            advances_count: 1,
            slot_order: ['p-zara', 'p-arun'],
          },
        },
      ],
      tournament_table_players: [
        { tournament_id: T_KO_DONE, round_id: 'r-1', table_id: 'tb-r1-1', player_id: 'p-arun', is_winner: true, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_KO_DONE, round_id: 'r-1', table_id: 'tb-r1-1', player_id: 'p-yash', is_winner: false, table_rank: 2, round_score: 20, bonus_awarded: false },
        { tournament_id: T_KO_DONE, round_id: 'r-2', table_id: 'tb-r2-1', player_id: 'p-zara', is_winner: true, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_KO_DONE, round_id: 'r-2', table_id: 'tb-r2-1', player_id: 'p-arun', is_winner: false, table_rank: 2, round_score: 20, bonus_awarded: false },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(doneSupabase as any);

    const doneRes = await handleGetTournamentLeaderboard(T_KO_DONE, mockEnv());
    expect(doneRes.status).toBe(200);
    const doneBody = (await doneRes.json()) as { tournament: PublicTournamentLeaderboard };
    const doneT = doneBody.tournament;

    expect(
      doneT.standings.map((s) => ({
        rank: s.rank,
        name: s.display_name,
        status: s.elimination_status,
        label: s.eliminated_round_label,
      })),
    ).toEqual([
      { rank: 1, name: 'Zara', status: 'champion', label: 'Champion' },
      { rank: 2, name: 'Arun', status: 'runner_up', label: 'Runner-Up' },
      { rank: 3, name: 'Yash', status: 'eliminated', label: 'Semifinals' },
    ]);

    // Scored Final match sorts by table_rank (winner first) and carries bracket meta with feeds_winner_to: null
    expect(doneT.rounds[1].tables[0].players.map((p) => p.display_name)).toEqual(['Zara', 'Arun']);
    expect(doneT.rounds[1].tables[0].meta?.feeds_winner_to).toBeNull();
    assertNoPii(doneBody, ['9444444441', '9444444442', '9444444443']);
  });

  it('computes single_game_open Final Table ranking priority over cumulative heat scores', async () => {
    const T_SGO = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const supabase = createFakeSupabase({
      events: [
        {
          id: 'ev-sgo',
          name: 'Wingspan Open',
          date: '2026-08-30T11:00:00+05:30',
          end_date: null,
          is_all_day: false,
          venue_name: 'Church Street Social',
        },
      ],
      games: [{ id: 'g-ws', title: 'Wingspan' }],
      tournaments: [
        {
          id: T_SGO,
          event_id: 'ev-sgo',
          name: 'Wingspan Open 2026',
          format: 'single_game_open',
          status: 'completed',
          config: {
            rounds: 2,
            include_final_table: true,
            final_table_size: 2,
          },
          is_public: true,
          notes: 'SECRET_SGO_NOTE',
          created_at: '2026-08-30T09:00:00Z',
          updated_at: '2026-08-30T17:00:00Z',
        },
      ],
      tournament_games: [
        { id: 'tg-ws', tournament_id: T_SGO, game_id: 'g-ws', copies: 2, min_players: 2, max_players: 4, scoring_type: 'individual_vp', display_order: 0 },
      ],
      tournament_players: [
        { id: 'p-asha', tournament_id: T_SGO, display_name: 'Asha', is_active: true, phone: '9555555551' },
        { id: 'p-bala', tournament_id: T_SGO, display_name: 'Bala', is_active: true, phone: '9555555552' },
        { id: 'p-chitra', tournament_id: T_SGO, display_name: 'Chitra', is_active: true, phone: '9555555553' },
        { id: 'p-dev', tournament_id: T_SGO, display_name: 'Dev', is_active: true, phone: '9555555554' },
      ],
      tournament_rounds: [
        { id: 'r-1', tournament_id: T_SGO, round_number: 1, status: 'completed', meta: { label: 'Heat 1' } },
        { id: 'r-2', tournament_id: T_SGO, round_number: 2, status: 'completed', meta: { label: 'Heat 2' } },
        { id: 'r-3', tournament_id: T_SGO, round_number: 3, status: 'completed', meta: { label: 'Final Table', is_final: true } },
      ],
      tournament_tables: [
        { id: 'tb-h1-1', tournament_id: T_SGO, round_id: 'r-1', tournament_game_id: 'tg-ws', table_number: 1, copy_number: 1, scored_at: '2026-08-30T12:00:00Z' },
        { id: 'tb-h1-2', tournament_id: T_SGO, round_id: 'r-1', tournament_game_id: 'tg-ws', table_number: 2, copy_number: 2, scored_at: '2026-08-30T12:00:00Z' },
        { id: 'tb-h2-1', tournament_id: T_SGO, round_id: 'r-2', tournament_game_id: 'tg-ws', table_number: 1, copy_number: 1, scored_at: '2026-08-30T14:00:00Z' },
        { id: 'tb-h2-2', tournament_id: T_SGO, round_id: 'r-2', tournament_game_id: 'tg-ws', table_number: 2, copy_number: 2, scored_at: '2026-08-30T14:00:00Z' },
        { id: 'tb-ft-1', tournament_id: T_SGO, round_id: 'r-3', tournament_game_id: 'tg-ws', table_number: 1, copy_number: 1, scored_at: '2026-08-30T16:30:00Z' },
      ],
      tournament_table_players: [
        // Heat 1: Asha dominates with bonus (90) > Bala (20); Chitra (80) > Dev (20)
        { tournament_id: T_SGO, round_id: 'r-1', table_id: 'tb-h1-1', player_id: 'p-asha', raw_vp: 110, table_rank: 1, round_score: 90, bonus_awarded: true },
        { tournament_id: T_SGO, round_id: 'r-1', table_id: 'tb-h1-1', player_id: 'p-bala', raw_vp: 50, table_rank: 2, round_score: 20, bonus_awarded: false },
        { tournament_id: T_SGO, round_id: 'r-1', table_id: 'tb-h1-2', player_id: 'p-chitra', raw_vp: 85, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_SGO, round_id: 'r-1', table_id: 'tb-h1-2', player_id: 'p-dev', raw_vp: 55, table_rank: 2, round_score: 20, bonus_awarded: false },
        // Heat 2: Asha wins with bonus (90) > Dev (20); Bala (80) > Chitra (40)
        // After heats: Asha 180, Chitra 120, Bala 100, Dev 40 -> Asha & Chitra advance to Final Table
        { tournament_id: T_SGO, round_id: 'r-2', table_id: 'tb-h2-1', player_id: 'p-asha', raw_vp: 115, table_rank: 1, round_score: 90, bonus_awarded: true },
        { tournament_id: T_SGO, round_id: 'r-2', table_id: 'tb-h2-1', player_id: 'p-dev', raw_vp: 50, table_rank: 2, round_score: 20, bonus_awarded: false },
        { tournament_id: T_SGO, round_id: 'r-2', table_id: 'tb-h2-2', player_id: 'p-bala', raw_vp: 88, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_SGO, round_id: 'r-2', table_id: 'tb-h2-2', player_id: 'p-chitra', raw_vp: 72, table_rank: 2, round_score: 40, bonus_awarded: false },
        // Final Table: Chitra upsets Asha! Chitra gets 80 (total 200), Asha gets 40 (total 220).
        // Final Table finish MUST override cumulative total (220 > 200)!
        { tournament_id: T_SGO, round_id: 'r-3', table_id: 'tb-ft-1', player_id: 'p-chitra', raw_vp: 98, table_rank: 1, round_score: 80, bonus_awarded: false },
        { tournament_id: T_SGO, round_id: 'r-3', table_id: 'tb-ft-1', player_id: 'p-asha', raw_vp: 84, table_rank: 2, round_score: 40, bonus_awarded: false },
      ],
    });
    vi.mocked(getSupabase).mockReturnValue(supabase as any);

    const res = await handleGetTournamentLeaderboard(T_SGO, mockEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { tournament: PublicTournamentLeaderboard };
    const t = body.tournament;

    expect(t.format).toBe('single_game_open');
    expect(t.format_meta).toEqual({
      scheduling_mode: 'upfront',
      rounds_configured: 2,
      include_final_table: true,
    });

    expect(
      t.standings.map((s) => ({
        rank: s.rank,
        name: s.display_name,
        total: s.total_score,
        label: s.tiebreaker_label ?? null,
      })),
    ).toEqual([
      { rank: 1, name: 'Chitra', total: 200, label: 'Final Table · 1st' },
      { rank: 2, name: 'Asha', total: 220, label: 'Final Table · 2nd' },
      { rank: 3, name: 'Bala', total: 100, label: null },
      { rank: 4, name: 'Dev', total: 40, label: null },
    ]);

    expect(t.standings[0].rounds.map((r) => r.round_label)).toEqual(['Heat 1', 'Heat 2', 'Final Table']);
    expect(t.rounds[2].meta).toEqual({ label: 'Final Table', is_final: true });
    assertNoPii(body, ['SECRET_SGO_NOTE', '9555555551', '9555555552', '9555555553', '9555555554']);
  });
});
