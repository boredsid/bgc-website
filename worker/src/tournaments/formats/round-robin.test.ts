import { describe, expect, it } from 'vitest';
import type { StandingsScoreRecord } from '../scoring';
import type {
  GeneratedSchedule,
  RoundRobinConfig,
  RuntimeRound,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';
import {
  DEFAULT_ROUND_ROBIN_CONFIG,
  normalizeRoundRobinConfig,
  roundRobinPlugin,
  validateRoundRobinConfig,
} from './round-robin';

function makePlayers(count: number, inactiveCount = 0): TournamentPlayerInput[] {
  const list: TournamentPlayerInput[] = [];
  for (let i = 1; i <= count; i++) {
    list.push({
      id: `p${String(i).padStart(2, '0')}`,
      display_name: `Player ${i}`,
      is_active: true,
    });
  }
  for (let j = 1; j <= inactiveCount; j++) {
    list.push({
      id: `inactive_${j}`,
      display_name: `Withdrawn ${j}`,
      is_active: false,
    });
  }
  return list;
}

function makeGame(
  idx = 1,
  overrides: Partial<TournamentGameInput> = {},
): TournamentGameInput {
  return {
    id: overrides.id ?? `tg_${idx}`,
    game_id: overrides.game_id ?? `game_${idx}`,
    title: overrides.title ?? `Splendor Duel ${idx}`,
    copies: overrides.copies ?? 4,
    min_players: overrides.min_players ?? 2,
    max_players: overrides.max_players ?? 2,
    scoring_type: overrides.scoring_type ?? 'individual_vp',
    display_order: overrides.display_order ?? idx,
  };
}

function assertValidRoundRobinSchedule(
  schedule: GeneratedSchedule,
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
  config: RoundRobinConfig,
): void {
  const sortedGames = [...games].sort(
    (a, b) => a.display_order - b.display_order || a.id.localeCompare(b.id),
  );
  const gameById = new Map(sortedGames.map((g) => [g.id, g]));
  const activePlayers = players.filter((p) => p.is_active);
  const activeIds = new Set(activePlayers.map((p) => p.id));
  const x = activePlayers.length;

  const baseLogicalRounds = x % 2 === 0 ? x - 1 : x;
  const expectedLogicalRounds = baseLogicalRounds * (config.double_round_robin ? 2 : 1);
  const expectedMeetingsPerPair = config.double_round_robin ? 2 : 1;

  // Rounds are numbered sequentially 1..R
  expect(schedule.rounds.map((r) => r.round_number)).toEqual(
    Array.from({ length: schedule.rounds.length }, (_, i) => i + 1),
  );

  // Track unordered pair counts, ordered pair counts (for double RR side swap), and byes per player
  const unorderedPairCounts = new Map<string, number>();
  const orderedPairCounts = new Map<string, number>();
  const byeCountByPlayer = new Map<string, number>();
  const logicalRoundPlayers = new Map<number, Set<string>>();

  for (const round of schedule.rounds) {
    const rTables = schedule.tables.filter((t) => t.round_number === round.round_number);
    const rAssign = schedule.assignments.filter((a) => a.round_number === round.round_number);
    expect(rTables.length).toBeGreaterThanOrEqual(1);

    // Every table in a wave uses the round's assigned game and respects copy limits
    const logicalRound = round.meta?.logical_round;
    expect(logicalRound).toBeDefined();
    expect(logicalRound!).toBeGreaterThanOrEqual(1);
    expect(logicalRound!).toBeLessThanOrEqual(expectedLogicalRounds);

    const expectedGame = sortedGames[(logicalRound! - 1) % sortedGames.length];
    expect(rTables.length).toBeLessThanOrEqual(expectedGame.copies);

    expect(rTables.map((t) => t.table_number)).toEqual(
      Array.from({ length: rTables.length }, (_, i) => i + 1),
    );
    for (const tbl of rTables) {
      expect(tbl.copy_number).toBe(tbl.table_number);
      expect(tbl.tournament_game_id).toBe(expectedGame.id);
      expect(gameById.has(tbl.tournament_game_id)).toBe(true);
    }

    // No player plays twice in the same wave or logical round
    const seenWave = new Set<string>();
    let seenLogical = logicalRoundPlayers.get(logicalRound!);
    if (!seenLogical) {
      seenLogical = new Set<string>();
      logicalRoundPlayers.set(logicalRound!, seenLogical);
    }

    const byTable = new Map<number, string[]>();
    for (const a of rAssign) {
      expect(activeIds.has(a.player_id)).toBe(true);
      expect(seenWave.has(a.player_id)).toBe(false);
      expect(seenLogical.has(a.player_id)).toBe(false);
      seenWave.add(a.player_id);
      seenLogical.add(a.player_id);

      const list = byTable.get(a.table_number) ?? [];
      list.push(a.player_id);
      byTable.set(a.table_number, list);
    }

    for (const tbl of rTables) {
      const occ = byTable.get(tbl.table_number) ?? [];
      expect(occ).toHaveLength(2);
      const [pA, pB] = occ;
      expect(pA).not.toBe(pB);

      const uKey = pA < pB ? `${pA}|${pB}` : `${pB}|${pA}`;
      unorderedPairCounts.set(uKey, (unorderedPairCounts.get(uKey) ?? 0) + 1);
      const oKey = `${pA}->${pB}`;
      orderedPairCounts.set(oKey, (orderedPairCounts.get(oKey) ?? 0) + 1);
    }

    // Check byes in round meta
    for (const bye of round.meta?.byes ?? []) {
      expect(activeIds.has(bye.player_id)).toBe(true);
      expect(seenLogical.has(bye.player_id)).toBe(false);
      seenLogical.add(bye.player_id);
      byeCountByPlayer.set(bye.player_id, (byeCountByPlayer.get(bye.player_id) ?? 0) + 1);
    }
  }

  // Every logical round accounts for every active player exactly once (playing or bye)
  expect(logicalRoundPlayers.size).toBe(expectedLogicalRounds);
  for (let L = 1; L <= expectedLogicalRounds; L++) {
    expect(logicalRoundPlayers.get(L)?.size).toBe(x);
  }

  // Every unordered pair meets exact once (single RR) or exact twice (double RR)
  const expectedPairs = (x * (x - 1)) / 2;
  expect(unorderedPairCounts.size).toBe(expectedPairs);
  for (const count of unorderedPairCounts.values()) {
    expect(count).toBe(expectedMeetingsPerPair);
  }

  // In double RR, each ordered direction (A->B and B->A) occurs exact once
  if (config.double_round_robin) {
    expect(orderedPairCounts.size).toBe(x * (x - 1));
    for (const count of orderedPairCounts.values()) {
      expect(count).toBe(1);
    }
  }

  // Odd player count: every player gets exact 1 bye (single RR) or 2 byes (double RR)
  if (x % 2 === 1) {
    for (const p of activePlayers) {
      expect(byeCountByPlayer.get(p.id) ?? 0).toBe(expectedMeetingsPerPair);
    }
  } else {
    expect(byeCountByPlayer.size).toBe(0);
  }

  expect(schedule.metrics.max_table_spread).toBe(0);
  expect(schedule.metrics.max_pair_meetings).toBe(expectedMeetingsPerPair);
  expect(schedule.metrics.total_repeat_pairings).toBe(
    config.double_round_robin ? expectedPairs : 0,
  );
  expect(schedule.metrics.total_table_sessions).toBe(schedule.tables.length);
}

function makeMatchScoreRecords(
  roundNumber: number,
  tableNumber: number,
  pA: string,
  pB: string,
  result: 'A' | 'B' | 'draw',
  opts: {
    config?: RoundRobinConfig;
    vpA?: number;
    vpB?: number;
    scoringType?: 'individual_vp' | 'single_winner';
  } = {},
): StandingsScoreRecord[] {
  const cfg = opts.config ?? DEFAULT_ROUND_ROBIN_CONFIG;
  const scoringType = opts.scoringType ?? 'individual_vp';
  const tableId = `tbl_r${roundNumber}_t${tableNumber}`;

  const entries =
    scoringType === 'single_winner'
      ? [
          { player_id: pA, is_winner: result === 'A' },
          { player_id: pB, is_winner: result === 'B' },
        ]
      : [
          {
            player_id: pA,
            raw_vp: opts.vpA ?? (result === 'A' ? 50 : result === 'B' ? 30 : 40),
          },
          {
            player_id: pB,
            raw_vp: opts.vpB ?? (result === 'B' ? 50 : result === 'A' ? 30 : 40),
          },
        ];

  const scored = roundRobinPlugin.scoreTable(scoringType, entries, cfg);
  if (!scored.ok) {
    throw new Error(`Unexpected scoreTable error: ${scored.error}`);
  }

  return scored.results.map((r) => ({
    player_id: r.player_id,
    round_number: roundNumber,
    table_id: tableId,
    table_number: tableNumber,
    tournament_game_id: 'tg_1',
    game_title: 'Splendor Duel',
    scoring_type: scoringType,
    table_rank: r.table_rank,
    round_score: r.round_score,
    bonus_awarded: r.bonus_awarded,
    is_winner: r.is_winner,
    raw_vp: r.raw_vp,
    manual_rank: r.manual_rank,
    team_label: r.team_label,
  }));
}

describe('roundRobinPlugin', () => {
  describe('plugin metadata & config defaults/validation', () => {
    it('exposes exact plugin metadata', () => {
      expect(roundRobinPlugin.format).toBe('round_robin');
      expect(roundRobinPlugin.label).toBe('Round Robin');
      expect(roundRobinPlugin.schedulingMode).toBe('upfront');
      expect(roundRobinPlugin.allowsScheduleGeneration).toBe(true);
      expect(roundRobinPlugin.allowsNextRound).toBe(false);
      expect(roundRobinPlugin.allowsPlayerSwap).toBe(true);
      expect(roundRobinPlugin.supportsSeeding).toBe(false);
      expect(roundRobinPlugin.defaultConfig()).toEqual(DEFAULT_ROUND_ROBIN_CONFIG);
      expect(roundRobinPlugin.defaultConfig()).not.toBe(DEFAULT_ROUND_ROBIN_CONFIG);
    });

    it('validates default, null, undefined, and custom configs', () => {
      expect(validateRoundRobinConfig(undefined)).toEqual({
        ok: true,
        config: DEFAULT_ROUND_ROBIN_CONFIG,
      });
      expect(validateRoundRobinConfig(null)).toEqual({
        ok: true,
        config: DEFAULT_ROUND_ROBIN_CONFIG,
      });
      expect(
        validateRoundRobinConfig({
          double_round_robin: true,
          scoring_mode: 'normalized',
          win_points: 2,
          draw_points: 1,
          loss_points: 0,
          bye_points: 1,
        }),
      ).toEqual({
        ok: true,
        config: {
          ...DEFAULT_ROUND_ROBIN_CONFIG,
          double_round_robin: true,
          scoring_mode: 'normalized',
          win_points: 2,
          draw_points: 1,
          loss_points: 0,
          bye_points: 1,
        },
      });
    });

    it('rejects invalid config values', () => {
      expect(validateRoundRobinConfig('bad').ok).toBe(false);
      expect(validateRoundRobinConfig({ double_round_robin: 'true' }).ok).toBe(false);
      expect(validateRoundRobinConfig({ scoring_mode: 'elo' }).ok).toBe(false);
      expect(validateRoundRobinConfig({ win_points: 1, draw_points: 2, loss_points: 0 }).ok).toBe(
        false,
      );
      expect(validateRoundRobinConfig({ win_points: 3, draw_points: 0, loss_points: 1 }).ok).toBe(
        false,
      );
      expect(validateRoundRobinConfig({ bye_points: -1 }).ok).toBe(false);
      expect(validateRoundRobinConfig({ win_points: Number.NaN }).ok).toBe(false);
      expect(validateRoundRobinConfig({ min_score: 90, max_score: 80 }).ok).toBe(false);
    });

    it('normalizes malformed configs back to defaults', () => {
      expect(normalizeRoundRobinConfig(null)).toEqual(DEFAULT_ROUND_ROBIN_CONFIG);
      expect(
        normalizeRoundRobinConfig({
          double_round_robin: 1,
          scoring_mode: 'unknown',
          win_points: Number.POSITIVE_INFINITY,
        }),
      ).toEqual(DEFAULT_ROUND_ROBIN_CONFIG);
    });
  });

  describe('checkFeasibility', () => {
    it('rejects 0 games, <2 players, and non-2p-capable games', () => {
      const noGames = roundRobinPlugin.checkFeasibility([], makePlayers(4));
      expect(noGames.ok).toBe(false);
      expect(noGames.issues[0].code).toBe('NO_GAMES');

      const tooFew = roundRobinPlugin.checkFeasibility([makeGame()], makePlayers(1));
      expect(tooFew.ok).toBe(false);
      expect(tooFew.issues[0].code).toBe('TOO_FEW_PLAYERS');

      const not2p = roundRobinPlugin.checkFeasibility(
        [makeGame(1, { title: 'Catan', min_players: 3, max_players: 4 })],
        makePlayers(6),
      );
      expect(not2p.ok).toBe(false);
      expect(not2p.issues[0].code).toBe('GAME_NOT_2P_CAPABLE');
      expect(not2p.issues[0].suggestion).toContain('Single-Game Open');
    });

    it('enforces 32-player cap for single RR and 20-player cap for double RR', () => {
      const game = makeGame(1, { copies: 16 });

      expect(roundRobinPlugin.checkFeasibility([game], makePlayers(32)).ok).toBe(true);
      const overSingle = roundRobinPlugin.checkFeasibility([game], makePlayers(33));
      expect(overSingle.ok).toBe(false);
      expect(overSingle.issues[0].code).toBe('TOO_MANY_PLAYERS');

      const doubleCfg: RoundRobinConfig = {
        ...DEFAULT_ROUND_ROBIN_CONFIG,
        double_round_robin: true,
      };
      expect(roundRobinPlugin.checkFeasibility([game], makePlayers(20), doubleCfg).ok).toBe(true);
      const overDouble = roundRobinPlugin.checkFeasibility([game], makePlayers(21), doubleCfg);
      expect(overDouble.ok).toBe(false);
      expect(overDouble.issues[0].code).toBe('TOO_MANY_PLAYERS');
    });

    it('reports wave splitting note when copies < floor(x / 2)', () => {
      // 8 players -> 7 logical rounds, 4 matches/round; 2 copies -> 14 waves!
      const res = roundRobinPlugin.checkFeasibility(
        [makeGame(1, { copies: 2 })],
        makePlayers(8),
      );
      expect(res.ok).toBe(true);
      expect(res.summary?.rounds).toBe(14);
      expect(res.summary?.min_tables_needed).toBe(2);
      expect(res.summary?.note).toBe(
        'Split into 14 waves (2 copies available; 4 copies allows simultaneous rounds)',
      );

      // With 4 copies -> simultaneous rounds, no wave note
      const simultaneous = roundRobinPlugin.checkFeasibility(
        [makeGame(1, { copies: 4 })],
        makePlayers(8),
      );
      expect(simultaneous.ok).toBe(true);
      expect(simultaneous.summary?.rounds).toBe(7);
      expect(simultaneous.summary?.note).toBeUndefined();
    });
  });

  describe('generateSchedule', () => {
    it('satisfies full Round Robin invariants for even and odd counts (single & double)', () => {
      for (const count of [2, 3, 4, 5, 6, 7, 8, 9]) {
        const game = makeGame(1, { copies: 6 });
        const players = makePlayers(count, 1);

        for (const doubleRR of [false, true]) {
          const cfg: RoundRobinConfig = {
            ...DEFAULT_ROUND_ROBIN_CONFIG,
            double_round_robin: doubleRR,
          };
          const res = roundRobinPlugin.generateSchedule([game], players, cfg, 100 + count);
          expect(res.ok).toBe(true);
          if (res.ok) {
            assertValidRoundRobinSchedule(res.schedule, [game], players, cfg);
          }
        }
      }
    });

    it('splits rounds into waves when copies are limited and attaches odd-count bye only to Wave 1', () => {
      // 5 players -> 5 logical rounds, 2 matches + 1 bye per logical round; 1 copy -> 2 waves/round = 10 actual rounds
      const game = makeGame(1, { copies: 1 });
      const players = makePlayers(5);
      const res = roundRobinPlugin.generateSchedule(
        [game],
        players,
        DEFAULT_ROUND_ROBIN_CONFIG,
        42,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        assertValidRoundRobinSchedule(res.schedule, [game], players, DEFAULT_ROUND_ROBIN_CONFIG);
        expect(res.schedule.rounds).toHaveLength(10);
        expect(res.schedule.rounds[0].meta?.label).toBe('Round 1 · Wave 1');
        expect(res.schedule.rounds[0].meta?.wave).toBe(1);
        expect(res.schedule.rounds[0].meta?.byes).toHaveLength(1);
        expect(res.schedule.rounds[1].meta?.label).toBe('Round 1 · Wave 2');
        expect(res.schedule.rounds[1].meta?.wave).toBe(2);
        expect(res.schedule.rounds[1].meta?.byes).toBeUndefined();
      }
    });

    it('rotates across multiple games per logical round and respects each game copy count', () => {
      const games = [
        makeGame(1, { id: 'gA', title: 'Jaipur', copies: 2, display_order: 1 }),
        makeGame(2, { id: 'gB', title: 'Hive', copies: 3, display_order: 2 }),
      ];
      const players = makePlayers(6); // 5 logical rounds, 3 matches/round
      // L=1(gA:2w), L=2(gB:1w), L=3(gA:2w), L=4(gB:1w), L=5(gA:2w) -> 8 actual rounds
      const res = roundRobinPlugin.generateSchedule(
        games,
        players,
        DEFAULT_ROUND_ROBIN_CONFIG,
        7,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        assertValidRoundRobinSchedule(res.schedule, games, players, DEFAULT_ROUND_ROBIN_CONFIG);
        expect(res.schedule.rounds).toHaveLength(8);
      }
    });

    it('is deterministic by seed and completes large schedules in under 5 ms', () => {
      const game = makeGame(1, { copies: 16 });
      const players32 = makePlayers(32);

      const a = roundRobinPlugin.generateSchedule([game], players32, DEFAULT_ROUND_ROBIN_CONFIG, 555);
      const b = roundRobinPlugin.generateSchedule([game], players32, DEFAULT_ROUND_ROBIN_CONFIG, 555);
      const c = roundRobinPlugin.generateSchedule([game], players32, DEFAULT_ROUND_ROBIN_CONFIG, 556);

      expect(a.ok && b.ok && c.ok).toBe(true);
      if (a.ok && b.ok && c.ok) {
        assertValidRoundRobinSchedule(a.schedule, [game], players32, DEFAULT_ROUND_ROBIN_CONFIG);
        expect(a.schedule.assignments).toEqual(b.schedule.assignments);
        expect(a.schedule.assignments).not.toEqual(c.schedule.assignments);
        expect(a.schedule.metrics.solver_ms).toBeLessThan(5);
      }

      const doubleCfg: RoundRobinConfig = {
        ...DEFAULT_ROUND_ROBIN_CONFIG,
        double_round_robin: true,
      };
      const players20 = makePlayers(20);
      const dbl = roundRobinPlugin.generateSchedule([game], players20, doubleCfg, 999);
      expect(dbl.ok).toBe(true);
      if (dbl.ok) {
        assertValidRoundRobinSchedule(dbl.schedule, [game], players20, doubleCfg);
        expect(dbl.schedule.metrics.solver_ms).toBeLessThan(5);
      }
    });
  });

  describe('scoreTable', () => {
    it('awards win/draw/loss match points without bonus and handles VP and rank ties as draws', () => {
      const cfg: RoundRobinConfig = {
        ...DEFAULT_ROUND_ROBIN_CONFIG,
        scoring_mode: 'match_points',
        win_points: 3,
        draw_points: 1,
        loss_points: 0,
      };

      // Clear VP win (even huge blowout gets no breakaway bonus in match_points mode)
      const vpWin = roundRobinPlugin.scoreTable(
        'individual_vp',
        [
          { player_id: 'p01', raw_vp: 100 },
          { player_id: 'p02', raw_vp: 10 },
        ],
        cfg,
      );
      expect(vpWin.ok).toBe(true);
      if (vpWin.ok) {
        expect(vpWin.results[0]).toMatchObject({
          player_id: 'p01',
          raw_vp: 100,
          effective_vp: 100,
          table_rank: 1,
          bonus_awarded: false,
          round_score: 3,
        });
        expect(vpWin.results[1]).toMatchObject({
          player_id: 'p02',
          raw_vp: 10,
          effective_vp: 10,
          table_rank: 2,
          bonus_awarded: false,
          round_score: 0,
        });
      }

      // VP draw -> both get draw_points
      const vpDraw = roundRobinPlugin.scoreTable(
        'individual_vp',
        [
          { player_id: 'p01', raw_vp: 45 },
          { player_id: 'p02', raw_vp: 45 },
        ],
        cfg,
      );
      expect(vpDraw.ok).toBe(true);
      if (vpDraw.ok) {
        expect(vpDraw.results[0].table_rank).toBe(1.5);
        expect(vpDraw.results[0].round_score).toBe(1);
        expect(vpDraw.results[1].round_score).toBe(1);
      }

      // Rank draw -> both get draw_points
      const rankDraw = roundRobinPlugin.scoreTable(
        'individual_rank',
        [
          { player_id: 'p01', manual_rank: 1 },
          { player_id: 'p02', manual_rank: 1 },
        ],
        cfg,
      );
      expect(rankDraw.ok).toBe(true);
      if (rankDraw.ok) {
        expect(rankDraw.results[0].round_score).toBe(1);
        expect(rankDraw.results[1].round_score).toBe(1);
      }
    });

    it('uses standard normalized scoring (including bonus) when scoring_mode is normalized', () => {
      const cfg: RoundRobinConfig = {
        ...DEFAULT_ROUND_ROBIN_CONFIG,
        scoring_mode: 'normalized',
      };
      const res = roundRobinPlugin.scoreTable(
        'individual_vp',
        [
          { player_id: 'p01', raw_vp: 80 },
          { player_id: 'p02', raw_vp: 20 },
        ],
        cfg,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        // avg = 50, 1.5 * 50 = 75 -> p01 gets 80 + 10 = 90
        expect(res.results[0].bonus_awarded).toBe(true);
        expect(res.results[0].round_score).toBe(90);
        expect(res.results[1].round_score).toBe(20);
      }
    });
  });

  describe('computeStandings', () => {
    it('breaks 2-way tie with Head-to-Head even when opponent has higher Sonneborn-Berger', () => {
      // 4 players: A, B, C, D
      // C beats everyone except B -> C has 6 pts (beats A, D)
      // A beats B (3) and D (3), loses to C (0) -> A = 6 pts
      // B beats C (3) and D (3), loses to A (0) -> B = 6 pts? Wait, make C=9? No, let's make D=9, A=6, B=6, C=0?
      // Better: 4 players A, B, C, D:
      // D beats A, C; loses to B -> D = 6? Let's make exact 4-player table:
      // Actually 5 players makes it crystal clear:
      // D beats A, C, E (loses to B) -> D = 9
      // A beats B, E (loses to C, D) -> A = 6, SB(A) = B(6) + E(0) = 6
      // B beats D, C (loses to A, E? no) -> B beats D(9) and E(0), loses to A(6), C(6) -> wait let's keep C=3:
      // Matches:
      //  A beats B (H2H favors A!)
      //  A beats E
      //  B beats D
      //  B beats E
      //  C beats A
      //  D beats A, C, E -> D = 9
      //  C beats B? no, C loses to B? Wait: if C beats A and E (6) then 3-way tie.
      // Let's keep it clean with 4 players + draws:
      //  p01 (A) beats p02 (B), draws p03 (C), loses to p04 (D) -> A = 4 pts
      //  p02 (B) loses to p01 (A), beats p04 (D), draws p03 (C) -> B = 4 pts
      //  p03 (C) draws A, draws B, loses to D -> C = 2 pts
      //  p04 (D) beats A, beats C, loses to B -> D = 6 pts
      // Totals: D=6, A=4, B=4, C=2.
      // SB(A) = B(4) + 0.5*C(2) = 5
      // SB(B) = D(6) + 0.5*C(2) = 7 (higher SB than A!)
      // Tied group at 4 pts = {A, B}; A beat B -> H2H puts A ahead of B despite B having SB 7 > 5!
      const players = makePlayers(4);
      const records: StandingsScoreRecord[] = [
        ...makeMatchScoreRecords(1, 1, 'p01', 'p02', 'A'),
        ...makeMatchScoreRecords(1, 2, 'p03', 'p04', 'B'),
        ...makeMatchScoreRecords(2, 1, 'p01', 'p03', 'draw'),
        ...makeMatchScoreRecords(2, 2, 'p02', 'p04', 'A'),
        ...makeMatchScoreRecords(3, 1, 'p01', 'p04', 'B'),
        ...makeMatchScoreRecords(3, 2, 'p02', 'p03', 'draw'),
      ];

      const standings = roundRobinPlugin.computeStandings({
        games: [makeGame()],
        players,
        rounds: [],
        config: DEFAULT_ROUND_ROBIN_CONFIG,
        scoreRecords: records,
      });

      expect(standings.map((r) => r.player_id)).toEqual(['p04', 'p01', 'p02', 'p03']);
      expect(standings.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
      expect(standings[1]).toMatchObject({
        player_id: 'p01',
        total_score: 4,
        table_wins: 1,
        ties: 1,
        losses: 1,
        tiebreaker_value: 5,
        tiebreaker_label: '1W-1D-1L · SB 5',
      });
      expect(standings[2]).toMatchObject({
        player_id: 'p02',
        total_score: 4,
        table_wins: 1,
        ties: 1,
        losses: 1,
        tiebreaker_value: 7,
        tiebreaker_label: '1W-1D-1L · SB 7',
      });
    });

    it('breaks tied H2H (3-way cycle) with Sonneborn-Berger and skips H2H when not all tied pairs have played', () => {
      // 5 players: D = 9, A/B/C = 6 (cycle A>B>C>A), E = 3
      // D beats B, C, E (loses to A) -> D = 9
      // A beats B, D (loses to C, E) -> A = 6, SB = B(6) + D(9) = 15
      // B beats C, E (loses to A, D) -> B = 6, SB = C(6) + E(3) = 9
      // C beats A, E (loses to B, D) -> C = 6, SB = A(6) + E(3) = 9
      // E beats A (loses to B, C, D) -> E = 3, SB = A(6) = 6
      const players = makePlayers(5);
      const records: StandingsScoreRecord[] = [
        ...makeMatchScoreRecords(1, 1, 'p01', 'p02', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(1, 2, 'p03', 'p05', 'A', { vpA: 55, vpB: 40 }),
        ...makeMatchScoreRecords(2, 1, 'p02', 'p03', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(2, 2, 'p04', 'p05', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(3, 1, 'p03', 'p01', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(3, 2, 'p04', 'p02', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(4, 1, 'p01', 'p04', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(4, 2, 'p02', 'p05', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(5, 1, 'p05', 'p01', 'A', { vpA: 50, vpB: 40 }),
        ...makeMatchScoreRecords(5, 2, 'p04', 'p03', 'A', { vpA: 50, vpB: 40 }),
      ];

      const standings = roundRobinPlugin.computeStandings({
        games: [makeGame()],
        players,
        rounds: [],
        config: DEFAULT_ROUND_ROBIN_CONFIG,
        scoreRecords: records,
      });

      expect(standings[0].player_id).toBe('p04'); // 9 pts
      expect(standings[1].player_id).toBe('p01'); // 6 pts, SB 15
      expect(standings[1].tiebreaker_value).toBe(15);
      // p03 has vp_diff +5 vs p02 vp_diff 0 (both 6 pts, H2H 3, SB 9, 2 wins)
      expect(standings[2].player_id).toBe('p03');
      expect(standings[3].player_id).toBe('p02');
      expect(standings[4].player_id).toBe('p05');

      // Incomplete H2H test: 3 players (p01, p02, p03) tied at 3 pts mid-tournament,
      // p01 beat p02, p02 beat p04 (who has 3 pts? no, give p02 stronger opponent p05=6 pts),
      // p03 beat p04, and p01 has NOT played p03 yet -> H2H MUST NOT be applied; SB decides!
      const midPlayers = makePlayers(5);
      const midRecords: StandingsScoreRecord[] = [
        // p01 beat p02 (3 pts) -> SB(p01) = 3
        ...makeMatchScoreRecords(1, 1, 'p01', 'p02', 'A'),
        // p02 beat p05 (who beats p04 & p03 -> p05 has 6 pts) -> SB(p02) = 6!
        ...makeMatchScoreRecords(2, 1, 'p02', 'p05', 'A'),
        // p03 beat p04 (0 pts) -> SB(p03) = 0
        ...makeMatchScoreRecords(1, 2, 'p03', 'p04', 'A'),
        // p05 beats p04 and p03 -> p05 = 6 pts
        ...makeMatchScoreRecords(2, 2, 'p05', 'p04', 'A'),
        ...makeMatchScoreRecords(3, 1, 'p05', 'p03', 'A'),
      ];
      const midStandings = roundRobinPlugin.computeStandings({
        games: [makeGame()],
        players: midPlayers,
        rounds: [],
        config: DEFAULT_ROUND_ROBIN_CONFIG,
        scoreRecords: midRecords,
      });

      // Totals: p05=6, p02=3 (SB 6), p01=3 (SB 3), p03=3 (SB 0), p04=0.
      // Even though p01 beat p02, {p01, p02, p03} haven't all played each other, so SB ranks p02 > p01 > p03!
      expect(midStandings.map((r) => r.player_id)).toEqual(['p05', 'p02', 'p01', 'p03', 'p04']);
    });

    it('counts bye_points only once a logical round is completed or has a scored table, and trims SB decimals', () => {
      const players = makePlayers(3);
      const cfg: RoundRobinConfig = {
        ...DEFAULT_ROUND_ROBIN_CONFIG,
        bye_points: 3,
      };

      const pendingRounds: RuntimeRound[] = [
        {
          id: 'r1',
          round_number: 1,
          status: 'pending',
          meta: {
            label: 'Round 1',
            logical_round: 1,
            byes: [{ player_id: 'p03', reason: 'Odd player count' }],
          },
          tables: [
            {
              id: 't1',
              round_number: 1,
              tournament_game_id: 'tg_1',
              game_title: 'Splendor Duel',
              scoring_type: 'individual_vp',
              table_number: 1,
              copy_number: 1,
              scored: false,
              meta: null,
              players: [],
            },
          ],
        },
        {
          id: 'r2',
          round_number: 2,
          status: 'pending',
          meta: {
            label: 'Round 2',
            logical_round: 2,
            byes: [{ player_id: 'p02', reason: 'Odd player count' }],
          },
          tables: [],
        },
      ];

      // Before any table is scored, NO bye points are credited
      const before = roundRobinPlugin.computeStandings({
        games: [makeGame()],
        players,
        rounds: pendingRounds,
        config: cfg,
        scoreRecords: [],
      });
      expect(before.every((r) => r.total_score === 0)).toBe(true);
      expect(before.every((r) => r.rank === 1)).toBe(true);
      expect(before[0].tiebreaker_label).toBe('0W-0D-0L · SB 0');

      // Once Round 1 table is scored (draw between p01 and p02), p03 gets Round 1's bye_points (3),
      // while p02 does NOT yet get Round 2's bye_points!
      const r1ScoredRounds: RuntimeRound[] = [
        {
          ...pendingRounds[0],
          status: 'completed',
          tables: [{ ...pendingRounds[0].tables[0], scored: true }],
        },
        pendingRounds[1],
      ];
      const r1Records = makeMatchScoreRecords(1, 1, 'p01', 'p02', 'draw', { config: cfg });

      const afterR1 = roundRobinPlugin.computeStandings({
        games: [makeGame()],
        players,
        rounds: r1ScoredRounds,
        config: cfg,
        scoreRecords: r1Records,
      });

      // p03 = 3 pts (from R1 bye), p01 = 1 pt (draw vs p02 -> SB = 0.5 * 1 = 0.5), p02 = 1 pt (SB = 0.5)
      expect(afterR1[0]).toMatchObject({
        player_id: 'p03',
        rank: 1,
        total_score: 3,
        rounds_played: 0,
        tiebreaker_label: '0W-0D-0L · SB 0',
      });
      expect(afterR1[1]).toMatchObject({
        rank: 2,
        total_score: 1,
        ties: 1,
        tiebreaker_value: 0.5,
        tiebreaker_label: '0W-1D-0L · SB 0.5',
      });
      // p01 and p02 share rank 2
      expect(afterR1[2].rank).toBe(2);
    });

    it('credits Wave 1 bye when Wave 2 of the same logical round is scored first', () => {
      const players = makePlayers(5);
      const cfg: RoundRobinConfig = {
        ...DEFAULT_ROUND_ROBIN_CONFIG,
        bye_points: 2,
      };
      const rounds: RuntimeRound[] = [
        {
          id: 'r1w1',
          round_number: 1,
          status: 'pending',
          meta: {
            label: 'Round 1 · Wave 1',
            logical_round: 1,
            wave: 1,
            byes: [{ player_id: 'p05', reason: 'Odd player count' }],
          },
          tables: [
            {
              id: 't1',
              round_number: 1,
              tournament_game_id: 'tg_1',
              game_title: 'Splendor Duel',
              scoring_type: 'individual_vp',
              table_number: 1,
              copy_number: 1,
              scored: false,
              meta: null,
              players: [],
            },
          ],
        },
        {
          id: 'r1w2',
          round_number: 2,
          status: 'completed',
          meta: {
            label: 'Round 1 · Wave 2',
            logical_round: 1,
            wave: 2,
          },
          tables: [
            {
              id: 't2',
              round_number: 2,
              tournament_game_id: 'tg_1',
              game_title: 'Splendor Duel',
              scoring_type: 'individual_vp',
              table_number: 1,
              copy_number: 1,
              scored: true,
              meta: null,
              players: [],
            },
          ],
        },
      ];

      const records = makeMatchScoreRecords(2, 1, 'p03', 'p04', 'A', { config: cfg });
      const standings = roundRobinPlugin.computeStandings({
        games: [makeGame(1, { copies: 1 })],
        players,
        rounds,
        config: cfg,
        scoreRecords: records,
      });

      const p05 = standings.find((r) => r.player_id === 'p05');
      expect(p05?.total_score).toBe(2);
    });

    it('breaks a 3-way tie using complete Head-to-Head mini-table points and supports single_winner matches', () => {
      // 4 players: p01, p02, p03 all finish at 6 pts; p04 finishes at 0? Wait:
      // Let's make 5 players: p01, p02, p03 all finish at 6 pts, all 3 played each other:
      //   p01 beat p02 and p03 (6 H2H pts), lost to p04 and p05 -> 6 total
      //   p02 beat p03 (3 H2H pts) and p04, lost to p01 and p05 -> 6 total
      //   p03 lost to p01 and p02 (0 H2H pts), beat p04 and p05 -> 6 total
      //   p04 beat p01 and p05, lost to p02 and p03 -> 6 total? Make p05 beat p04 so p05=9, p04=3!
      // Check totals:
      //   p05 beats p01, p02, p04; loses to p03 -> 9 pts
      //   p04 beats p01; loses to p02, p03, p05 -> 3 pts
      //   p01 beats p02, p03; loses to p04, p05 -> 6 pts (H2H among {p01,p02,p03} = 6, SB = 6+6=12)
      //   p02 beats p03, p04; loses to p01, p05 -> 6 pts (H2H = 3, SB = 6+3=9)
      //   p03 beats p04, p05; loses to p01, p02 -> 6 pts (H2H = 0, SB = 3+9=12!)
      // Notice p03 has higher SB (12) than p02 (9), yet H2H mini-table puts p01 (6) > p02 (3) > p03 (0)!
      const players = makePlayers(5);
      const records: StandingsScoreRecord[] = [
        ...makeMatchScoreRecords(1, 1, 'p01', 'p02', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(1, 2, 'p03', 'p04', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(2, 1, 'p01', 'p03', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(2, 2, 'p02', 'p04', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(3, 1, 'p02', 'p03', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(3, 2, 'p05', 'p01', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(4, 1, 'p05', 'p02', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(4, 2, 'p04', 'p01', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(5, 1, 'p03', 'p05', 'A', { scoringType: 'single_winner' }),
        ...makeMatchScoreRecords(5, 2, 'p05', 'p04', 'A', { scoringType: 'single_winner' }),
      ];

      const standings = roundRobinPlugin.computeStandings({
        games: [makeGame(1, { scoring_type: 'single_winner' })],
        players,
        rounds: [],
        config: DEFAULT_ROUND_ROBIN_CONFIG,
        scoreRecords: records,
      });

      expect(standings.map((r) => r.player_id)).toEqual(['p05', 'p01', 'p02', 'p03', 'p04']);
      expect(standings.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    });
  });
});
