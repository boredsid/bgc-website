import { describe, expect, it } from 'vitest';
import { getFormatPlugin, listFormatPlugins, tabletopTourPlugin } from './index';
import type {
  GeneratedSchedule,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';

function makePlayers(
  count: number,
  inactiveCount = 0,
  hostCount = 0,
): TournamentPlayerInput[] {
  const list: TournamentPlayerInput[] = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `p${String(i).padStart(3, '0')}`,
      display_name: i <= hostCount ? `Host ${i}` : `Player ${i}`,
      is_active: true,
      ...(i <= hostCount ? { is_community_host: true } : {}),
    });
  }
  for (let j = 1; j <= inactiveCount; j++) {
    list.push({
      id: `inactive_${j}`,
      display_name: `Dropped ${j}`,
      is_active: false,
    });
  }
  return list;
}

function makeGame(
  idx: number,
  opts: Partial<TournamentGameInput> & {
    min_players: number;
    max_players: number;
    copies: number;
  },
): TournamentGameInput {
  return {
    id: opts.id ?? `tg_${idx}`,
    game_id: opts.game_id ?? `game_${idx}`,
    title: opts.title ?? `Game ${idx}`,
    copies: opts.copies,
    min_players: opts.min_players,
    max_players: opts.max_players,
    scoring_type: opts.scoring_type ?? 'individual_vp',
    display_order: opts.display_order ?? idx,
  };
}

/**
 * Strict end-to-end invariant verifier for Tabletop Tour schedules:
 *  - 3a: Exact N rounds numbered 1..N
 *  - 3b: Every active player plays once per round; no inactive players appear
 *  - 3c: Every active player plays every game exactly once across all rounds
 *  - 3d: Every table respects [min_players, max_players], copy limits,
 *        headcount spread <= 1 per (round, game), sequential fixed physical
 *        table numbering per game copy in (display_order, id) order, and
 *        independently recomputed ScheduleMetrics match exactly.
 */
function assertValidSchedule(
  schedule: GeneratedSchedule,
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
): void {
  const sortedGames = [...games].sort(
    (a, b) => a.display_order - b.display_order || a.id.localeCompare(b.id),
  );
  const activePlayers = players.filter((p) => p.is_active);
  const activeIds = new Set(activePlayers.map((p) => p.id));
  const gameById = new Map(sortedGames.map((g) => [g.id, g]));
  const n = sortedGames.length;
  const x = activePlayers.length;

  // 3a: Rounds
  expect(schedule.rounds.map((r) => r.round_number)).toEqual(
    Array.from({ length: n }, (_, i) => i + 1),
  );

  // Map tables by (round, table_number) and check uniqueness + game validity
  const tableKey = (r: number, t: number) => `${r}:${t}`;
  const tableMap = new Map<
    string,
    { round_number: number; tournament_game_id: string; table_number: number; copy_number: number }
  >();
  const fixedTableForCopy = new Map<string, number>(); // `${gameId}:${copy}` -> table_number
  const ownerOfTableNumber = new Map<number, string>(); // table_number -> `${gameId}:${copy}`
  const peakCopyPerGame = new Map<string, number>();

  for (const tbl of schedule.tables) {
    expect(tbl.round_number).toBeGreaterThanOrEqual(1);
    expect(tbl.round_number).toBeLessThanOrEqual(n);
    const game = gameById.get(tbl.tournament_game_id);
    expect(game).toBeDefined();
    expect(tbl.copy_number).toBeGreaterThanOrEqual(1);
    expect(tbl.copy_number).toBeLessThanOrEqual(game!.copies);

    const k = tableKey(tbl.round_number, tbl.table_number);
    expect(tableMap.has(k)).toBe(false);
    tableMap.set(k, tbl);

    // Fixed physical table per (game, copy)
    const copyId = `${tbl.tournament_game_id}:${tbl.copy_number}`;
    if (fixedTableForCopy.has(copyId)) {
      expect(fixedTableForCopy.get(copyId)).toBe(tbl.table_number);
    } else {
      fixedTableForCopy.set(copyId, tbl.table_number);
    }
    if (ownerOfTableNumber.has(tbl.table_number)) {
      expect(ownerOfTableNumber.get(tbl.table_number)).toBe(copyId);
    } else {
      ownerOfTableNumber.set(tbl.table_number, copyId);
    }

    const curPeak = peakCopyPerGame.get(tbl.tournament_game_id) ?? 0;
    if (tbl.copy_number > curPeak) {
      peakCopyPerGame.set(tbl.tournament_game_id, tbl.copy_number);
    }
  }

  // Verify physical table numbers are 1..T sequentially following (display_order, id)
  let expectedTableNum = 1;
  for (const g of sortedGames) {
    const peak = peakCopyPerGame.get(g.id) ?? 0;
    expect(peak).toBeGreaterThanOrEqual(1);
    for (let c = 1; c <= peak; c++) {
      expect(fixedTableForCopy.get(`${g.id}:${c}`)).toBe(expectedTableNum);
      expectedTableNum++;
    }
  }
  const totalTablesUsed = expectedTableNum - 1;
  expect(schedule.metrics.total_tables_used).toBe(totalTablesUsed);

  // Verify assignments
  expect(schedule.assignments.length).toBe(n * x);

  const tableOccupants = new Map<string, string[]>();
  const playerRounds = new Map<string, Set<number>>();
  const playerGames = new Map<string, Set<string>>();

  for (const asgn of schedule.assignments) {
    expect(activeIds.has(asgn.player_id)).toBe(true);
    const k = tableKey(asgn.round_number, asgn.table_number);
    const tbl = tableMap.get(k);
    expect(tbl).toBeDefined();

    let occ = tableOccupants.get(k);
    if (!occ) {
      occ = [];
      tableOccupants.set(k, occ);
    }
    occ.push(asgn.player_id);

    let rSet = playerRounds.get(asgn.player_id);
    if (!rSet) {
      rSet = new Set();
      playerRounds.set(asgn.player_id, rSet);
    }
    expect(rSet.has(asgn.round_number)).toBe(false);
    rSet.add(asgn.round_number);

    let gSet = playerGames.get(asgn.player_id);
    if (!gSet) {
      gSet = new Set();
      playerGames.set(asgn.player_id, gSet);
    }
    expect(gSet.has(tbl!.tournament_game_id)).toBe(false);
    gSet.add(tbl!.tournament_game_id);
  }

  // 3b & 3c: Every active player played every round and every game once
  for (const p of activePlayers) {
    expect(playerRounds.get(p.id)?.size).toBe(n);
    expect(playerGames.get(p.id)?.size).toBe(n);
  }

  // 3d: Table sizes within [min_players, max_players], contiguous copy_numbers 1..c, spread <= 1
  const roundGameTables = new Map<string, Array<{ copy: number; size: number }>>();
  for (const [k, tbl] of tableMap.entries()) {
    const occ = tableOccupants.get(k) ?? [];
    const game = gameById.get(tbl.tournament_game_id)!;
    expect(occ.length).toBeGreaterThanOrEqual(game.min_players);
    expect(occ.length).toBeLessThanOrEqual(game.max_players);

    const rgKey = `${tbl.round_number}:${tbl.tournament_game_id}`;
    let list = roundGameTables.get(rgKey);
    if (!list) {
      list = [];
      roundGameTables.set(rgKey, list);
    }
    list.push({ copy: tbl.copy_number, size: occ.length });
  }

  let computedMaxSpread = 0;
  for (const list of roundGameTables.values()) {
    list.sort((a, b) => a.copy - b.copy);
    expect(list.map((e) => e.copy)).toEqual(
      Array.from({ length: list.length }, (_, i) => i + 1),
    );
    const sizes = list.map((e) => e.size);
    const spread = Math.max(...sizes) - Math.min(...sizes);
    expect(spread).toBeLessThanOrEqual(1);
    if (spread > computedMaxSpread) computedMaxSpread = spread;
  }

  // Independently verify pairwise repeat metrics & host co-seatings
  const hostIds = new Set(activePlayers.filter((p) => p.is_community_host).map((p) => p.id));
  const pairCounts = new Map<string, number>();
  let hostCoSeatings = 0;
  for (const occ of tableOccupants.values()) {
    let hostsAtTable = 0;
    for (let i = 0; i < occ.length; i++) {
      if (hostIds.has(occ[i])) hostsAtTable++;
      for (let j = i + 1; j < occ.length; j++) {
        const a = occ[i] < occ[j] ? occ[i] : occ[j];
        const b = occ[i] < occ[j] ? occ[j] : occ[i];
        const pk = `${a}|${b}`;
        pairCounts.set(pk, (pairCounts.get(pk) ?? 0) + 1);
      }
    }
    hostCoSeatings += (hostsAtTable * (hostsAtTable - 1)) / 2;
  }
  let totalRepeatPairings = 0;
  let maxPairMeetings = 0;
  for (const count of pairCounts.values()) {
    if (count > maxPairMeetings) maxPairMeetings = count;
    if (count > 1) totalRepeatPairings += count - 1;
  }

  expect(schedule.metrics.total_copies_available).toBe(
    sortedGames.reduce((s, g) => s + g.copies, 0),
  );
  expect(schedule.metrics.total_table_sessions).toBe(schedule.tables.length);
  expect(schedule.metrics.max_table_spread).toBe(computedMaxSpread);
  expect(schedule.metrics.total_repeat_pairings).toBe(totalRepeatPairings);
  expect(schedule.metrics.max_pair_meetings).toBe(maxPairMeetings);
  expect(schedule.metrics.host_co_seatings).toBe(hostCoSeatings);
  expect(schedule.metrics.solver_ms).toBeGreaterThanOrEqual(0);
}

describe('format registry', () => {
  it('registers tabletop_tour plugin cleanly', () => {
    expect(getFormatPlugin('tabletop_tour')).toBe(tabletopTourPlugin);
    expect(listFormatPlugins()).toContain(tabletopTourPlugin);
    expect(tabletopTourPlugin.format).toBe('tabletop_tour');
    expect(tabletopTourPlugin.label).toBeTruthy();
    expect(tabletopTourPlugin.description).toBeTruthy();
    expect(tabletopTourPlugin.defaultConfig()).toEqual({
      min_score: 20,
      max_score: 80,
      bonus_multiplier: 1.5,
      bonus_points: 10,
    });
    expect(tabletopTourPlugin.validateConfig({}).ok).toBe(true);
    expect(tabletopTourPlugin.validateConfig({ min_score: 100, max_score: 50 }).ok).toBe(false);
  });
});

describe('Tabletop Tour — uniform scenarios & mathematical optimality', () => {
  const cfg = tabletopTourPlugin.defaultConfig();

  it('solves x=12, n=3 (3-4p, 1 copy) cleanly at the exact derangement lower bound', () => {
    const games = [1, 2, 3].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 1 }));
    const players = makePlayers(12);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 42);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(3);
    expect(res.schedule.metrics.total_table_sessions).toBe(9);
    expect(res.schedule.metrics.max_table_spread).toBe(0);
    // Only 3! = 6 game permutations exist for 12 players with 1 table/game ->
    // exact theoretical optimum is 6 twin pairs meeting 3 times (12 repeat pairings).
    expect(res.schedule.metrics.max_pair_meetings).toBe(3);
    expect(res.schedule.metrics.total_repeat_pairings).toBe(12);
  });

  it('solves x=16, n=4 (3-4p, 1 copy) at the exact derangement lower bound (24 repeats)', () => {
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 1 }));
    const players = makePlayers(16);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 101);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(4);
    expect(res.schedule.metrics.total_table_sessions).toBe(16);
    // Derangement bound: each of C(4,2)=6 round pairs forces >= 4 collisions (4 players into 3 games) = 24 exact minimum.
    expect(res.schedule.metrics.total_repeat_pairings).toBe(24);
    expect(res.schedule.metrics.max_pair_meetings).toBe(2);
  });

  it('proves [8, 8, 4, 0] optimality for x=20, n=4, s=3, p=4, k=2 (20 sessions instead of 24)', () => {
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 2 }));
    const players = makePlayers(20);

    const feas = tabletopTourPlugin.checkFeasibility(games, players);
    expect(feas.ok).toBe(true);
    expect(feas.summary?.min_tables_needed).toBe(8);

    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 7);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(8);
    expect(res.schedule.metrics.total_table_sessions).toBe(20);
    expect(res.schedule.metrics.max_table_spread).toBe(0);

    // Verify each game has exact round headcount pattern [8, 8, 4, 0] (sorted desc)
    const tableCounts = new Map<string, number>();
    for (const a of res.schedule.assignments) {
      const k = `${a.round_number}:${a.table_number}`;
      tableCounts.set(k, (tableCounts.get(k) ?? 0) + 1);
    }
    for (const g of games) {
      const roundTotals = [1, 2, 3, 4].map((r) =>
        res.schedule.tables
          .filter((t) => t.round_number === r && t.tournament_game_id === g.id)
          .reduce((sum, t) => sum + (tableCounts.get(`${r}:${t.table_number}`) ?? 0), 0),
      );
      roundTotals.sort((a, b) => b - a);
      expect(roundTotals).toEqual([8, 8, 4, 0]);
    }
  });

  it('solves x=24, n=4 (2-3p, 2 copies -> [6,6,6,6]) with 0 repeat tablemates', () => {
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 2, max_players: 3, copies: 2 }));
    const players = makePlayers(24);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 2026);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(8);
    expect(res.schedule.metrics.total_table_sessions).toBe(32);
    expect(res.schedule.metrics.max_table_spread).toBe(0);
    expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    expect(res.schedule.metrics.max_pair_meetings).toBe(1);
  });

  it('solves x=24, n=4 (3-4p, 4 copies -> [8,8,8,0]) with minimal 8 tables and low repeats', () => {
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 4 }));
    const players = makePlayers(24);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 2026);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(8); // [8, 8, 8, 0] -> only 2 of 4 copies per game
    expect(res.schedule.metrics.total_table_sessions).toBe(24);
    expect(res.schedule.metrics.max_table_spread).toBe(0);
    // On circulant([8,8,8,0]), only 9 derangements exist for 24 players across 2 tables/game (lower bound >= 6).
    expect(res.schedule.metrics.total_repeat_pairings).toBeLessThanOrEqual(10);
    expect(res.schedule.metrics.max_pair_meetings).toBeLessThanOrEqual(2);
  });

  it('solves x=32, n=4 (3-4p, 2 copies -> [8,8,8,8]) with 0 repeat tablemates', () => {
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 2 }));
    const players = makePlayers(32);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 3204);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(8);
    expect(res.schedule.metrics.total_table_sessions).toBe(32);
    expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    expect(res.schedule.metrics.max_pair_meetings).toBe(1);
  });
});

describe('Tabletop Tour — heterogeneous & 2-player even-only games', () => {
  const cfg = tabletopTourPlugin.defaultConfig();

  it('solves x=14, n=3 with 2-4, 3-5, and 2-2 even-only games optimally', () => {
    const games = [
      makeGame(1, { title: 'Azul', min_players: 2, max_players: 4, copies: 3, display_order: 2 }),
      makeGame(2, { title: 'Catan', min_players: 3, max_players: 5, copies: 2, display_order: 0 }),
      makeGame(3, { title: 'Patchwork', min_players: 2, max_players: 2, copies: 4, display_order: 1 }),
    ];
    const players = makePlayers(14);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 99);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    assertValidSchedule(res.schedule, games, players);
    // Exact theoretical lower bound: peak=1+3+2=6, sessions=3+7+4=14, spread=0
    expect(res.schedule.metrics.total_tables_used).toBe(6);
    expect(res.schedule.metrics.total_table_sessions).toBe(14);
    expect(res.schedule.metrics.max_table_spread).toBe(0);
  });

  it('solves mixed 2-6, 3-4, 2-2, 4-5 across multiple player counts', () => {
    const games = [
      makeGame(1, { title: 'Wingspan', min_players: 2, max_players: 6, copies: 2 }),
      makeGame(2, { title: 'Splendor', min_players: 3, max_players: 4, copies: 2 }),
      makeGame(3, { title: '7 Wonders Duel', min_players: 2, max_players: 2, copies: 4 }),
      makeGame(4, { title: 'Dune', min_players: 4, max_players: 5, copies: 2 }),
    ];

    for (const x of [16, 18, 20]) {
      const players = makePlayers(x);
      const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 500 + x);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      assertValidSchedule(res.schedule, games, players);
    }
  });
});

describe('Tabletop Tour — edge cases', () => {
  const cfg = tabletopTourPlugin.defaultConfig();

  it('handles n=1 single-game tournament (single & multi-copy)', () => {
    const gamesSingle = [makeGame(1, { min_players: 2, max_players: 4, copies: 1 })];
    const players4 = makePlayers(4);
    const r1 = tabletopTourPlugin.generateSchedule(gamesSingle, players4, cfg, 1);
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      assertValidSchedule(r1.schedule, gamesSingle, players4);
      expect(r1.schedule.metrics.total_tables_used).toBe(1);
      expect(r1.schedule.metrics.total_repeat_pairings).toBe(0);
    }

    const gamesMulti = [makeGame(1, { min_players: 3, max_players: 4, copies: 3 })];
    const players10 = makePlayers(10);
    const r2 = tabletopTourPlugin.generateSchedule(gamesMulti, players10, cfg, 2);
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      assertValidSchedule(r2.schedule, gamesMulti, players10);
      expect(r2.schedule.metrics.total_tables_used).toBe(3);
      expect(r2.schedule.metrics.max_table_spread).toBe(1); // 4, 3, 3
    }
  });

  it('handles x=2 minimum player count', () => {
    const games = [1, 2, 3].map((i) => makeGame(i, { min_players: 2, max_players: 4, copies: 1 }));
    const players = makePlayers(2);
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 3);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_repeat_pairings).toBe(2);
    expect(res.schedule.metrics.max_pair_meetings).toBe(3);
  });

  it('handles exact tight capacity and odd player counts', () => {
    // Exact tight capacity: 4 + 4 + 4 = 12 === x (every game at 100% capacity in every round)
    const tightGames = [
      makeGame(1, { min_players: 3, max_players: 4, copies: 1 }),
      makeGame(2, { min_players: 3, max_players: 4, copies: 1 }),
      makeGame(3, { min_players: 2, max_players: 2, copies: 2 }),
    ];
    const players12 = makePlayers(12);
    const rTight = tabletopTourPlugin.generateSchedule(tightGames, players12, cfg, 11);
    expect(rTight.ok).toBe(true);
    if (rTight.ok) {
      assertValidSchedule(rTight.schedule, tightGames, players12);
      expect(rTight.schedule.metrics.total_tables_used).toBe(4);
      expect(rTight.schedule.metrics.total_copies_available).toBe(4);
    }

    // Odd player counts: x=7 (n=2), x=9 (n=3), x=17 (n=4)
    const g2 = [1, 2].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 1 }));
    const r7 = tabletopTourPlugin.generateSchedule(g2, makePlayers(7), cfg, 12);
    expect(r7.ok).toBe(true);
    if (r7.ok) assertValidSchedule(r7.schedule, g2, makePlayers(7));

    const g4 = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 5, copies: 2 }));
    const players17 = makePlayers(17, 3); // includes 3 inactive players
    const r17 = tabletopTourPlugin.generateSchedule(g4, players17, cfg, 13);
    expect(r17.ok).toBe(true);
    if (r17.ok) assertValidSchedule(r17.schedule, g4, players17);
  });
});

describe('Tabletop Tour — infeasible diagnostics & helpful suggestions', () => {
  const cfg = tabletopTourPlugin.defaultConfig();

  it('reports NO_GAMES and TOO_FEW_PLAYERS', () => {
    const f1 = tabletopTourPlugin.checkFeasibility([], makePlayers(8));
    expect(f1.ok).toBe(false);
    expect(f1.issues.some((i) => i.code === 'NO_GAMES')).toBe(true);
    expect(f1.issues[0].suggestion).toBeTruthy();

    const g = [makeGame(1, { min_players: 2, max_players: 4, copies: 1 })];
    const f2 = tabletopTourPlugin.checkFeasibility(g, makePlayers(1, 5));
    expect(f2.ok).toBe(false);
    expect(f2.issues.some((i) => i.code === 'TOO_FEW_PLAYERS')).toBe(true);
  });

  it('reports PLAYERS_BELOW_GAME_MIN, GAME_CAPACITY_EXCEEDED, and TOTAL_ROUND_CAPACITY_INSUFFICIENT', () => {
    const gMin = [
      makeGame(1, { title: 'Root', min_players: 4, max_players: 6, copies: 1 }),
      makeGame(2, { title: 'Azul', min_players: 2, max_players: 4, copies: 1 }),
    ];
    const fMin = tabletopTourPlugin.checkFeasibility(gMin, makePlayers(3));
    expect(fMin.ok).toBe(false);
    expect(fMin.issues.some((i) => i.code === 'PLAYERS_BELOW_GAME_MIN' && i.tournament_game_id === 'tg_1')).toBe(true);

    const gCap = [
      makeGame(1, { title: 'Tight', min_players: 2, max_players: 4, copies: 1 }),
      makeGame(2, { title: 'Huge', min_players: 2, max_players: 10, copies: 2 }),
    ];
    // n=2, Tight max all rounds = 2*4*1 = 8 < 10
    const fCap = tabletopTourPlugin.checkFeasibility(gCap, makePlayers(10));
    expect(fCap.ok).toBe(false);
    expect(fCap.issues.some((i) => i.code === 'GAME_CAPACITY_EXCEEDED' && i.tournament_game_id === 'tg_1')).toBe(true);

    // Global round capacity: 3 games x 4 max x 1 copy = 12 per round < 13 players (wait: 13 > 12 also exceeds game cap 3*4=12).
    // Use 4 games x 3 max x 1 copy = 12 per round, n=4 -> per-game max across 4 rounds = 12; wait:
    // For global round capacity < x WITHOUT per-game capacity exceeded:
    // n=4, each game has p=4, k=1 -> per-game across 4 rounds = 16, sum per round = 16.
    // Make n=5, each game p=3, k=1 -> per-game across 5 rounds = 15, sum per round = 15.
    // Actually per-round cap = sum(p_i*k_i), per-game cap = n*p_i*k_i.
    // If Game 1 has p=6,k=1 (all-round=12), Game 2 has p=2,k=1 (all-round=4) -> per-round=8, x=9 hits Game 2 too.
    // If n=3, Game 1: p=4,k=1 (all-round=12), Game 2: p=4,k=1 (all-round=12), Game 3: p=2,k=2 (all-round=12):
    // Per-round sum = 4 + 4 + 4 = 12, x = 13 -> all-round = 12 < 13 too.
    // Wait: if ALL games have p_i*k_i = c, then sum(p_i*k_i) = n*c = per-game cap.
    // With heterogeneous games: n=3, Game 1: p=6,k=1 (all-round 18), Game 2: p=6,k=1 (18), Game 3: p=5,k=1 (15) -> per-round=17, wait 17 > 15!
    // Can sum_i (p_i*k_i) < x <= min_i (n * p_i * k_i)?
    // By averaging: sum_i (p_i*k_i) >= n * min_i(p_i*k_i), so sum_i(p_i*k_i) >= min_i(n*p_i*k_i) ALWAYS!
    // Still, TOTAL_ROUND_CAPACITY_INSUFFICIENT triggers alongside GAME_CAPACITY_EXCEEDED whenever x > sum(p_i*k_i)!
    const gGlobal = [
      makeGame(1, { min_players: 2, max_players: 4, copies: 1 }),
      makeGame(2, { min_players: 2, max_players: 4, copies: 1 }),
    ];
    const fGlobal = tabletopTourPlugin.checkFeasibility(gGlobal, makePlayers(10));
    expect(fGlobal.ok).toBe(false);
    expect(fGlobal.issues.some((i) => i.code === 'TOTAL_ROUND_CAPACITY_INSUFFICIENT')).toBe(true);
  });

  it('catches per-game subset-sum impossibility (odd x with 2-player game, gap at x=5)', () => {
    const gamesOdd = [
      makeGame(1, { title: 'Jaipur', min_players: 2, max_players: 2, copies: 4 }),
      makeGame(2, { title: 'Azul', min_players: 2, max_players: 4, copies: 3 }),
      makeGame(3, { title: 'Ticket', min_players: 2, max_players: 5, copies: 3 }),
    ];
    const fOdd = tabletopTourPlugin.checkFeasibility(gamesOdd, makePlayers(13));
    expect(fOdd.ok).toBe(false);
    const issue = fOdd.issues.find((i) => i.code === 'GAME_HEADCOUNT_IMPOSSIBLE');
    expect(issue?.tournament_game_id).toBe('tg_1');
    expect(issue?.suggestion).toMatch(/divisible by 2/i);

    // n=1, x=5 with 3-4 players per table (valid counts are {0,3,4,6,7,8})
    const fGap = tabletopTourPlugin.checkFeasibility(
      [makeGame(1, { title: 'Catan', min_players: 3, max_players: 4, copies: 2 })],
      makePlayers(5),
    );
    expect(fGap.ok).toBe(false);
    expect(fGap.issues.some((i) => i.code === 'GAME_HEADCOUNT_IMPOSSIBLE')).toBe(true);
  });

  it('catches joint round-balance impossibility even when every single game passes individually', () => {
    // n=3, x=9:
    // Game 1 (3-3, k=1) must be [3,3,3]
    // Game 2 (3-3, k=1) must be [3,3,3]
    // Game 3 (4-5, k=1) must be [5,4,0] (individually valid: 5+4+0=9!)
    // Jointly impossible because remaining row sums are [3,3,3] which Game 3 cannot accept!
    const games = [
      makeGame(1, { title: 'Exact3A', min_players: 3, max_players: 3, copies: 1 }),
      makeGame(2, { title: 'Exact3B', min_players: 3, max_players: 3, copies: 1 }),
      makeGame(3, { title: 'FourOrFive', min_players: 4, max_players: 5, copies: 1 }),
    ];
    const players = makePlayers(9);
    const feas = tabletopTourPlugin.checkFeasibility(games, players);
    expect(feas.ok).toBe(false);
    expect(feas.issues.some((i) => i.code === 'NO_VALID_ROUND_BALANCE')).toBe(true);

    const gen = tabletopTourPlugin.generateSchedule(games, players, cfg, 1);
    expect(gen.ok).toBe(false);
    if (!gen.ok) {
      expect(gen.feasibility.issues[0].code).toBe('NO_VALID_ROUND_BALANCE');
    }
  });

  it('rejects invalid game definitions and invalid scoring config', () => {
    const badGames = [
      makeGame(1, { title: 'BadMin', min_players: 1, max_players: 4, copies: 1 }),
      makeGame(2, { title: 'BadMax', min_players: 4, max_players: 3, copies: 1 }),
      makeGame(3, { title: 'BadCopies', min_players: 2, max_players: 4, copies: 0 }),
    ];
    const feas = tabletopTourPlugin.checkFeasibility(badGames, makePlayers(8));
    expect(feas.ok).toBe(false);
    const codes = new Set(feas.issues.map((i) => i.code));
    expect(codes.has('INVALID_GAME_MIN_PLAYERS')).toBe(true);
    expect(codes.has('INVALID_GAME_MAX_PLAYERS')).toBe(true);
    expect(codes.has('INVALID_GAME_COPIES')).toBe(true);

    const goodGames = [makeGame(1, { min_players: 2, max_players: 4, copies: 1 })];
    const badCfgRes = tabletopTourPlugin.generateSchedule(
      goodGames,
      makePlayers(4),
      { min_score: 80, max_score: 20, bonus_multiplier: 1.5, bonus_points: 10 },
      1,
    );
    expect(badCfgRes.ok).toBe(false);
    if (!badCfgRes.ok) {
      expect(badCfgRes.feasibility.issues[0].code).toBe('INVALID_CONFIG');
    }
  });
});

describe('Tabletop Tour — seed determinism & re-shuffle diversity', () => {
  const cfg = tabletopTourPlugin.defaultConfig();
  const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 2 }));
  const players = makePlayers(20);

  it('reproduces byte-identical schedules for the same seed', () => {
    const a = tabletopTourPlugin.generateSchedule(games, players, cfg, 123456);
    const b = tabletopTourPlugin.generateSchedule(games, players, cfg, 123456);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    expect(a.schedule.seed).toBe(123456);
    expect(a.schedule.rounds).toEqual(b.schedule.rounds);
    expect(a.schedule.tables).toEqual(b.schedule.tables);
    expect(a.schedule.assignments).toEqual(b.schedule.assignments);
  });

  it('auto-generates a reproducible 32-bit seed when omitted and diversifies across seeds', () => {
    const auto = tabletopTourPlugin.generateSchedule(games, players, cfg);
    expect(auto.ok).toBe(true);
    if (!auto.ok) return;
    expect(Number.isInteger(auto.schedule.seed)).toBe(true);
    expect(auto.schedule.seed).toBeGreaterThanOrEqual(0);
    expect(auto.schedule.seed).toBeLessThanOrEqual(0xffffffff);

    const replay = tabletopTourPlugin.generateSchedule(games, players, cfg, auto.schedule.seed);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.schedule.assignments).toEqual(auto.schedule.assignments);

    const s1 = tabletopTourPlugin.generateSchedule(games, players, cfg, 111);
    const s2 = tabletopTourPlugin.generateSchedule(games, players, cfg, 222);
    expect(s1.ok && s2.ok).toBe(true);
    if (!s1.ok || !s2.ok) return;
    expect(s1.schedule.assignments).not.toEqual(s2.schedule.assignments);
  });

  it('consistently produces valid 0-repeat schedules across 10 seeds for x=24, n=4 (2-3p)', () => {
    const g24 = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 2, max_players: 3, copies: 2 }));
    const p24 = makePlayers(24);
    for (let seed = 1; seed <= 10; seed++) {
      const res = tabletopTourPlugin.generateSchedule(g24, p24, cfg, seed * 7919);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      assertValidSchedule(res.schedule, g24, p24);
      expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    }
  });
});

describe('Tabletop Tour — performance benchmarks', () => {
  const cfg = tabletopTourPlugin.defaultConfig();

  it('solves x=48, n=6 fast (< 15ms) with 0 repeats', () => {
    const games = [1, 2, 3, 4, 5, 6].map((i) =>
      makeGame(i, { min_players: 3, max_players: 4, copies: 3 }),
    );
    const players = makePlayers(48);

    const t0 = performance.now();
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 4806);
    const elapsed = performance.now() - t0;

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    expect(elapsed).toBeLessThan(15);
  });

  it('solves x=80, n=8 fast (< 15ms) with optimal tables and 0 repeats', () => {
    const games = [1, 2, 3, 4, 5, 6, 7, 8].map((i) =>
      makeGame(i, { min_players: 3, max_players: 4, copies: 4 }),
    );
    const players = makePlayers(80);

    const t0 = performance.now();
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 8008);
    const elapsed = performance.now() - t0;

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.total_tables_used).toBe(24); // 3 copies per game x 8 games
    expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    expect(elapsed).toBeLessThan(15);
  });

  it('solves x=60, n=6 heterogeneous fast (< 15ms)', () => {
    const games = [
      makeGame(1, { title: 'Duel', min_players: 2, max_players: 2, copies: 8 }),
      makeGame(2, { title: 'Azul', min_players: 2, max_players: 4, copies: 4 }),
      makeGame(3, { title: 'Catan', min_players: 3, max_players: 4, copies: 4 }),
      makeGame(4, { title: 'Wingspan', min_players: 3, max_players: 5, copies: 3 }),
      makeGame(5, { title: 'Dune', min_players: 4, max_players: 5, copies: 3 }),
      makeGame(6, { title: 'Heat', min_players: 2, max_players: 6, copies: 3 }),
    ];
    const players = makePlayers(60);

    const t0 = performance.now();
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 6006);
    const elapsed = performance.now() - t0;

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertValidSchedule(res.schedule, games, players);
    expect(elapsed).toBeLessThan(15);
  });
});

describe('Tabletop Tour — community host separation', () => {
  const cfg = tabletopTourPlugin.defaultConfig();

  function hostsPerTableByRound(
    schedule: GeneratedSchedule,
    players: readonly TournamentPlayerInput[],
  ): Map<number, Map<number, number>> {
    const hostIds = new Set(players.filter((p) => p.is_community_host).map((p) => p.id));
    const byRound = new Map<number, Map<number, number>>();
    for (const tbl of schedule.tables) {
      let rMap = byRound.get(tbl.round_number);
      if (!rMap) {
        rMap = new Map();
        byRound.set(tbl.round_number, rMap);
      }
      rMap.set(tbl.table_number, 0);
    }
    for (const asgn of schedule.assignments) {
      if (!hostIds.has(asgn.player_id)) continue;
      const rMap = byRound.get(asgn.round_number)!;
      rMap.set(asgn.table_number, (rMap.get(asgn.table_number) ?? 0) + 1);
    }
    return byRound;
  }

  it('places 1 host per table across every round when H === T_r with 1 copy per game', () => {
    // 4 games x 1 copy (max 4), 16 players, 4 hosts -> every table gets exactly 1 host
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 4, max_players: 4, copies: 1 }));
    const players = makePlayers(16, 0, 4);

    for (const seed of [1, 42, 777, 9999]) {
      const res = tabletopTourPlugin.generateSchedule(games, players, cfg, seed);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      assertValidSchedule(res.schedule, games, players);
      expect(res.schedule.metrics.host_co_seatings).toBe(0);

      const byRound = hostsPerTableByRound(res.schedule, players);
      for (const rMap of byRound.values()) {
        for (const h of rMap.values()) {
          expect(h).toBe(1);
        }
      }
    }
  });

  it('achieves 0 host overlaps AND 0 repeat tablemates across multi-copy tables', () => {
    // 4 games x 2 copies (2-3p), 24 players = 8 tables/round, 6 hosts
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 2, max_players: 3, copies: 2 }));
    const players = makePlayers(24, 0, 6);

    for (let seed = 1; seed <= 10; seed++) {
      const res = tabletopTourPlugin.generateSchedule(games, players, cfg, seed * 3571);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      assertValidSchedule(res.schedule, games, players);
      expect(res.schedule.metrics.host_co_seatings).toBe(0);
      expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    }
  });

  it('spreads hosts evenly when H > tables per round (exact theoretical minimum)', () => {
    // 4 games x 1 copy (max 4), 16 players = 4 tables/round, 6 hosts
    // Per round optimal split: [2, 2, 1, 1] -> 2 host pairs/round x 4 rounds = 8
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 4, max_players: 4, copies: 1 }));
    const players = makePlayers(16, 0, 6);

    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 2026);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.host_co_seatings).toBe(8);

    const byRound = hostsPerTableByRound(res.schedule, players);
    for (const rMap of byRound.values()) {
      const counts = Array.from(rMap.values()).sort((a, b) => a - b);
      expect(counts).toEqual([1, 1, 2, 2]);
    }
  });

  it('hits the exact per-game Pigeonhole floor on heterogeneous games', () => {
    // n=4, x=24, H=5 hosts:
    // Game 1 (max 6, 1 copy): 4 total sessions -> 5 hosts must share 1 table once (1 pair)
    // Games 2-4 (max 4, 2 copies): 8 total sessions each -> 0 host overlaps possible
    const games = [
      makeGame(1, { title: 'Heat', min_players: 4, max_players: 6, copies: 1 }),
      makeGame(2, { title: 'Catan', min_players: 3, max_players: 4, copies: 2 }),
      makeGame(3, { title: 'Azul', min_players: 2, max_players: 4, copies: 2 }),
      makeGame(4, { title: 'Splendor', min_players: 2, max_players: 4, copies: 2 }),
    ];
    const players = makePlayers(24, 0, 5);

    for (const seed of [11, 22, 33, 44]) {
      const res = tabletopTourPlugin.generateSchedule(games, players, cfg, seed);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      assertValidSchedule(res.schedule, games, players);
      expect(res.schedule.metrics.host_co_seatings).toBe(1);
    }
  });

  it('handles sparse-round matrices ([8,8,8,0]) and multi-copy game spreading cleanly', () => {
    // 4 games x 2 copies (3-4p), 24 players -> Phase 1 packs [8, 8, 8, 0] (6 tables/round, 3 active games/round)
    const sparseGames = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 2 }));
    const players24 = makePlayers(24, 0, 4);
    const resSparse = tabletopTourPlugin.generateSchedule(sparseGames, players24, cfg, 505);
    expect(resSparse.ok).toBe(true);
    if (resSparse.ok) {
      assertValidSchedule(resSparse.schedule, sparseGames, players24);
      expect(resSparse.schedule.metrics.host_co_seatings).toBe(0);
      expect(resSparse.schedule.metrics.total_repeat_pairings).toBeLessThanOrEqual(10);
    }

    // 4 games x 2 copies (2-3p), 24 players -> [6, 6, 6, 6] (8 tables/round), 4 hosts -> 0 overlaps & 0 repeats
    const denseGames = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 2, max_players: 3, copies: 2 }));
    const resDense = tabletopTourPlugin.generateSchedule(denseGames, players24, cfg, 505);
    expect(resDense.ok).toBe(true);
    if (resDense.ok) {
      assertValidSchedule(resDense.schedule, denseGames, players24);
      expect(resDense.schedule.metrics.host_co_seatings).toBe(0);
      expect(resDense.schedule.metrics.total_repeat_pairings).toBe(0);
    }
  });

  it('handles n=1 multi-copy, 1-host, and all-host edge cases cleanly', () => {
    const oneGame = [makeGame(1, { min_players: 3, max_players: 4, copies: 3 })];
    const rSingle = tabletopTourPlugin.generateSchedule(oneGame, makePlayers(12, 0, 3), cfg, 7);
    expect(rSingle.ok).toBe(true);
    if (rSingle.ok) {
      assertValidSchedule(rSingle.schedule, oneGame, makePlayers(12, 0, 3));
      expect(rSingle.schedule.metrics.host_co_seatings).toBe(0);
    }

    const fourGames = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 1 }));
    const oneHost = makePlayers(12, 0, 1);
    const rOne = tabletopTourPlugin.generateSchedule(fourGames, oneHost, cfg, 9);
    expect(rOne.ok).toBe(true);
    if (rOne.ok) {
      assertValidSchedule(rOne.schedule, fourGames, oneHost);
      expect(rOne.schedule.metrics.host_co_seatings).toBe(0);
    }

    const allHosts = makePlayers(12, 0, 12);
    const rAll = tabletopTourPlugin.generateSchedule(fourGames, allHosts, cfg, 9);
    expect(rAll.ok).toBe(true);
    if (rAll.ok) {
      assertValidSchedule(rAll.schedule, fourGames, allHosts);
      // Phase 1 minimizes sessions: [4, 4, 4, 0] -> 3 tables of 4 per round -> 3 * C(4,2) * 4 = 72
      expect(rAll.schedule.metrics.host_co_seatings).toBe(72);
    }
  });

  it('stays deterministic per seed and diverse across seeds with hosts', () => {
    const games = [1, 2, 3, 4].map((i) => makeGame(i, { min_players: 3, max_players: 4, copies: 2 }));
    const players = makePlayers(24, 0, 6);

    const a = tabletopTourPlugin.generateSchedule(games, players, cfg, 12345);
    const b = tabletopTourPlugin.generateSchedule(games, players, cfg, 12345);
    const c = tabletopTourPlugin.generateSchedule(games, players, cfg, 54321);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!a.ok || !b.ok || !c.ok) return;

    expect(a.schedule.assignments).toEqual(b.schedule.assignments);
    expect(a.schedule.assignments).not.toEqual(c.schedule.assignments);
    expect(a.schedule.metrics.host_co_seatings).toBe(0);
    expect(c.schedule.metrics.host_co_seatings).toBe(0);
  });

  it('solves x=80, n=8 with 16 hosts fast (< 15ms) with 0 host overlaps and 0 repeats', () => {
    const games = [1, 2, 3, 4, 5, 6, 7, 8].map((i) =>
      makeGame(i, { min_players: 3, max_players: 4, copies: 4 }),
    );
    const players = makePlayers(80, 0, 16);

    const t0 = performance.now();
    const res = tabletopTourPlugin.generateSchedule(games, players, cfg, 8016);
    const elapsed = performance.now() - t0;

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    assertValidSchedule(res.schedule, games, players);
    expect(res.schedule.metrics.host_co_seatings).toBe(0);
    expect(res.schedule.metrics.total_repeat_pairings).toBe(0);
    expect(elapsed).toBeLessThan(15);
  });
});
