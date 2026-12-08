import { describe, expect, it } from 'vitest';
import {
  computeStandings,
  DEFAULT_TABLETOP_TOUR_CONFIG,
  normalizeTabletopTourConfig,
  roundScoreValue,
  scoreTable,
  validateTabletopTourConfig,
  type StandingsScoreRecord,
} from './scoring';
import type { TabletopTourConfig, TournamentPlayerInput } from './types';

describe('roundScoreValue', () => {
  it('rounds to 4 decimal places and normalizes -0 to 0', () => {
    expect(roundScoreValue(33.3333333)).toBe(33.3333);
    expect(roundScoreValue(66.6666667)).toBe(66.6667);
    expect(roundScoreValue(80)).toBe(80);
    expect(roundScoreValue(-0.00001)).toBe(0);
    expect(Object.is(roundScoreValue(-0.00001), -0)).toBe(false);
    expect(roundScoreValue(-40.12346)).toBe(-40.1235);
  });
});

describe('config normalization & validation', () => {
  it('hydrates defaults from null, undefined, or partial objects', () => {
    expect(normalizeTabletopTourConfig(null)).toEqual(DEFAULT_TABLETOP_TOUR_CONFIG);
    expect(normalizeTabletopTourConfig(undefined)).toEqual(DEFAULT_TABLETOP_TOUR_CONFIG);
    expect(normalizeTabletopTourConfig([])).toEqual(DEFAULT_TABLETOP_TOUR_CONFIG);
    expect(normalizeTabletopTourConfig({ min_score: 10, bonus_points: 15 })).toEqual({
      min_score: 10,
      max_score: 80,
      bonus_multiplier: 1.5,
      bonus_points: 15,
    });
    expect(normalizeTabletopTourConfig({ min_score: Number.NaN, max_score: Infinity })).toEqual(
      DEFAULT_TABLETOP_TOUR_CONFIG,
    );
  });

  it('validates valid configs and defaults missing keys', () => {
    expect(validateTabletopTourConfig(undefined)).toEqual({
      ok: true,
      config: DEFAULT_TABLETOP_TOUR_CONFIG,
    });
    expect(validateTabletopTourConfig({})).toEqual({
      ok: true,
      config: DEFAULT_TABLETOP_TOUR_CONFIG,
    });
    expect(
      validateTabletopTourConfig({
        min_score: -10,
        max_score: 100,
        bonus_multiplier: 2,
        bonus_points: 0,
      }),
    ).toEqual({
      ok: true,
      config: {
        min_score: -10,
        max_score: 100,
        bonus_multiplier: 2,
        bonus_points: 0,
      },
    });
  });

  it('rejects invalid config types and constraint violations', () => {
    expect(validateTabletopTourConfig('bad').ok).toBe(false);
    expect(validateTabletopTourConfig([]).ok).toBe(false);
    expect(validateTabletopTourConfig({ min_score: Number.NaN }).ok).toBe(false);
    expect(validateTabletopTourConfig({ max_score: Infinity }).ok).toBe(false);
    expect(validateTabletopTourConfig({ min_score: 80, max_score: 80 }).ok).toBe(false);
    expect(validateTabletopTourConfig({ min_score: 90, max_score: 80 }).ok).toBe(false);
    expect(validateTabletopTourConfig({ bonus_multiplier: 0 }).ok).toBe(false);
    expect(validateTabletopTourConfig({ bonus_multiplier: -1 }).ok).toBe(false);
    expect(validateTabletopTourConfig({ bonus_points: -5 }).ok).toBe(false);
  });
});

describe('scoreTable — common validation', () => {
  it('rejects tables with fewer than 2 players, duplicate players, or invalid config', () => {
    expect(scoreTable('individual_vp', [{ player_id: 'p1', raw_vp: 10 }]).ok).toBe(false);
    expect(scoreTable('individual_vp', []).ok).toBe(false);
    expect(
      scoreTable('individual_vp', [
        { player_id: 'p1', raw_vp: 10 },
        { player_id: 'p1', raw_vp: 20 },
      ]).ok,
    ).toBe(false);
    expect(
      scoreTable('individual_vp', [
        { player_id: '', raw_vp: 10 },
        { player_id: 'p2', raw_vp: 20 },
      ]).ok,
    ).toBe(false);
    expect(
      scoreTable(
        'individual_vp',
        [
          { player_id: 'p1', raw_vp: 10 },
          { player_id: 'p2', raw_vp: 20 },
        ],
        { min_score: 80, max_score: 20, bonus_multiplier: 1.5, bonus_points: 10 },
      ).ok,
    ).toBe(false);
  });
});

describe('scoreTable — Type i: individual_vp', () => {
  it('scores distinct VPs linearly on 4-player table and preserves input order', () => {
    const res = scoreTable('individual_vp', [
      { player_id: 'p3', raw_vp: 50 },
      { player_id: 'p1', raw_vp: 70 },
      { player_id: 'p4', raw_vp: 40 },
      { player_id: 'p2', raw_vp: 60 },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.average_vp).toBe(55);
    expect(res.results.map((r) => [r.player_id, r.table_rank, r.bonus_awarded, r.round_score])).toEqual([
      ['p3', 3, false, 40],
      ['p1', 1, false, 80],
      ['p4', 4, false, 20],
      ['p2', 2, false, 60],
    ]);
  });

  it('assigns fractional ranks on ties and preserves constant base-score sum', () => {
    const res = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 60 },
      { player_id: 'p2', raw_vp: 60 },
      { player_id: 'p3', raw_vp: 50 },
      { player_id: 'p4', raw_vp: 40 },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.results.map((r) => [r.table_rank, r.round_score])).toEqual([
      [1.5, 70],
      [1.5, 70],
      [3, 40],
      [4, 20],
    ]);
    const sum = res.results.reduce((s, r) => s + r.round_score, 0);
    expect(sum).toBe(200);
  });

  it('handles 3-way tie for 2nd and 4-way tie for 1st', () => {
    const tie3 = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 60 },
      { player_id: 'p2', raw_vp: 50 },
      { player_id: 'p3', raw_vp: 50 },
      { player_id: 'p4', raw_vp: 50 },
    ]);
    expect(tie3.ok).toBe(true);
    if (!tie3.ok) return;
    expect(tie3.results.map((r) => [r.table_rank, r.round_score])).toEqual([
      [1, 80],
      [3, 40],
      [3, 40],
      [3, 40],
    ]);

    const tieAll = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 50 },
      { player_id: 'p2', raw_vp: 50 },
      { player_id: 'p3', raw_vp: 50 },
      { player_id: 'p4', raw_vp: 50 },
    ]);
    expect(tieAll.ok).toBe(true);
    if (!tieAll.ok) return;
    expect(tieAll.results.map((r) => [r.table_rank, r.round_score])).toEqual([
      [2.5, 50],
      [2.5, 50],
      [2.5, 50],
      [2.5, 50],
    ]);
  });

  it('awards bonus at exact 1.5x average boundary (including repeating-decimal averages)', () => {
    // Sum = 10, n = 3 -> avg = 3.3333..., 1.5 * avg = 5 exact
    const res = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 5 },
      { player_id: 'p2', raw_vp: 3 },
      { player_id: 'p3', raw_vp: 2 },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.average_vp).toBe(3.3333);
    expect(res.results[0].bonus_awarded).toBe(true);
    expect(res.results[0].round_score).toBe(90);
    expect(res.results[1].bonus_awarded).toBe(false);
    expect(res.results[1].round_score).toBe(50);
    expect(res.results[2].bonus_awarded).toBe(false);
    expect(res.results[2].round_score).toBe(20);
  });

  it('does not award bonus when sum of effective_vp is 0 or negative, and handles multiple bonuses', () => {
    const zeroSum = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 0 },
      { player_id: 'p2', raw_vp: 0 },
      { player_id: 'p3', raw_vp: 0 },
    ]);
    expect(zeroSum.ok).toBe(true);
    if (!zeroSum.ok) return;
    expect(zeroSum.results.every((r) => !r.bonus_awarded)).toBe(true);

    const negSum = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 5 },
      { player_id: 'p2', raw_vp: -10 },
      { player_id: 'p3', raw_vp: -15 },
    ]);
    expect(negSum.ok).toBe(true);
    if (!negSum.ok) return;
    expect(negSum.results.every((r) => !r.bonus_awarded)).toBe(true);

    // Two players dominate: [100, 100, 10, 10], sum=220, avg=55, 1.5*avg=82.5 -> both earn bonus
    const multiBonus = scoreTable('individual_vp', [
      { player_id: 'p1', raw_vp: 100 },
      { player_id: 'p2', raw_vp: 100 },
      { player_id: 'p3', raw_vp: 10 },
      { player_id: 'p4', raw_vp: 10 },
    ]);
    expect(multiBonus.ok).toBe(true);
    if (!multiBonus.ok) return;
    expect(multiBonus.results.map((r) => [r.bonus_awarded, r.round_score])).toEqual([
      [true, 80],
      [true, 80],
      [false, 30],
      [false, 30],
    ]);
  });

  it('supports custom config and rejects missing raw_vp', () => {
    const cfg: TabletopTourConfig = {
      min_score: 10,
      max_score: 100,
      bonus_multiplier: 2,
      bonus_points: 15,
    };
    const res = scoreTable(
      'individual_vp',
      [
        { player_id: 'p1', raw_vp: 80 },
        { player_id: 'p2', raw_vp: 20 },
        { player_id: 'p3', raw_vp: 10 },
        { player_id: 'p4', raw_vp: 10 },
      ],
      cfg,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // sum=120, avg=30, 2*avg=60 -> p1 qualifies: 100 + 15 = 115
    expect(res.results[0].round_score).toBe(115);
    expect(res.results[1].round_score).toBe(70);
    expect(res.results[2].round_score).toBe(25);
    expect(res.results[3].round_score).toBe(25);

    expect(
      scoreTable('individual_vp', [
        { player_id: 'p1', raw_vp: 10 },
        { player_id: 'p2', raw_vp: null },
      ]).ok,
    ).toBe(false);
  });
});

describe('scoreTable — Type ii: individual_rank', () => {
  it('converts 4-player ranks to effective_vp = n - (rank - 1) and awards bonus to solo 1st', () => {
    const res = scoreTable('individual_rank', [
      { player_id: 'p1', manual_rank: 1 },
      { player_id: 'p2', manual_rank: 2 },
      { player_id: 'p3', manual_rank: 3 },
      { player_id: 'p4', manual_rank: 4 },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // effective_vp = [4, 3, 2, 1], avg = 2.5, 1.5*2.5 = 3.75 -> 1st gets bonus!
    expect(res.average_vp).toBe(2.5);
    expect(res.results.map((r) => [r.table_rank, r.effective_vp, r.bonus_awarded, r.round_score])).toEqual([
      [1, 4, true, 90],
      [2, 3, false, 60],
      [3, 2, false, 40],
      [4, 1, false, 20],
    ]);
  });

  it('handles 2-player (no bonus), 3-player (exact boundary bonus), and tied manual ranks', () => {
    // 2p: effective_vp = [2, 1], avg = 1.5, 1.5*1.5 = 2.25 -> no bonus
    const twoP = scoreTable('individual_rank', [
      { player_id: 'p1', manual_rank: 1 },
      { player_id: 'p2', manual_rank: 2 },
    ]);
    expect(twoP.ok).toBe(true);
    if (!twoP.ok) return;
    expect(twoP.results.map((r) => [r.bonus_awarded, r.round_score])).toEqual([
      [false, 80],
      [false, 20],
    ]);

    // 3p: effective_vp = [3, 2, 1], avg = 2, 1.5*2 = 3 -> exact boundary bonus!
    const threeP = scoreTable('individual_rank', [
      { player_id: 'p1', manual_rank: 1 },
      { player_id: 'p2', manual_rank: 2 },
      { player_id: 'p3', manual_rank: 3 },
    ]);
    expect(threeP.ok).toBe(true);
    if (!threeP.ok) return;
    expect(threeP.results[0].bonus_awarded).toBe(true);
    expect(threeP.results[0].round_score).toBe(90);

    // Tied 1st in 4p: [1, 1, 3, 4] -> ranks [1.5, 1.5, 3, 4], effective_vp [3.5, 3.5, 2, 1] -> no bonus
    const tied1st = scoreTable('individual_rank', [
      { player_id: 'p1', manual_rank: 1 },
      { player_id: 'p2', manual_rank: 1 },
      { player_id: 'p3', manual_rank: 3 },
      { player_id: 'p4', manual_rank: 4 },
    ]);
    expect(tied1st.ok).toBe(true);
    if (!tied1st.ok) return;
    expect(tied1st.results.map((r) => [r.table_rank, r.effective_vp, r.bonus_awarded, r.round_score])).toEqual([
      [1.5, 3.5, false, 70],
      [1.5, 3.5, false, 70],
      [3, 2, false, 40],
      [4, 1, false, 20],
    ]);

    // Non-canonical ties [1, 2, 2, 3] normalize to [1, 2.5, 2.5, 4]
    const normTies = scoreTable('individual_rank', [
      { player_id: 'p1', manual_rank: 1 },
      { player_id: 'p2', manual_rank: 2 },
      { player_id: 'p3', manual_rank: 2 },
      { player_id: 'p4', manual_rank: 3 },
    ]);
    expect(normTies.ok).toBe(true);
    if (!normTies.ok) return;
    expect(normTies.results.map((r) => r.table_rank)).toEqual([1, 2.5, 2.5, 4]);
  });

  it('rejects out-of-range or missing manual_rank', () => {
    expect(
      scoreTable('individual_rank', [
        { player_id: 'p1', manual_rank: 0 },
        { player_id: 'p2', manual_rank: 2 },
      ]).ok,
    ).toBe(false);
    expect(
      scoreTable('individual_rank', [
        { player_id: 'p1', manual_rank: 1 },
        { player_id: 'p2', manual_rank: 3 },
      ]).ok,
    ).toBe(false);
  });
});

describe('scoreTable — Type iii: single_winner', () => {
  it('awards max_score to solo winner and equalized share to losers across table sizes', () => {
    // n=4: winner 80 (rank 1), losers 40 (rank 3)
    const r4 = scoreTable('single_winner', [
      { player_id: 'p1', is_winner: false },
      { player_id: 'p2', is_winner: true },
      { player_id: 'p3', is_winner: false },
      { player_id: 'p4' },
    ]);
    expect(r4.ok).toBe(true);
    if (!r4.ok) return;
    expect(r4.average_vp).toBeNull();
    expect(
      r4.results.map((r) => [r.is_winner, r.table_rank, r.effective_vp, r.bonus_awarded, r.round_score]),
    ).toEqual([
      [false, 3, null, false, 40],
      [true, 1, null, false, 80],
      [false, 3, null, false, 40],
      [false, 3, null, false, 40],
    ]);

    // n=3: winner 80, losers 35 (rank 2.5)
    const r3 = scoreTable('single_winner', [
      { player_id: 'p1', is_winner: true },
      { player_id: 'p2', is_winner: false },
      { player_id: 'p3', is_winner: false },
    ]);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.results.map((r) => [r.table_rank, r.round_score])).toEqual([
      [1, 80],
      [2.5, 35],
      [2.5, 35],
    ]);

    // n=5: winner 80, losers 42.5 (rank 3.5)
    const r5 = scoreTable('single_winner', [
      { player_id: 'p1', is_winner: true },
      { player_id: 'p2', is_winner: false },
      { player_id: 'p3', is_winner: false },
      { player_id: 'p4', is_winner: false },
      { player_id: 'p5', is_winner: false },
    ]);
    expect(r5.ok).toBe(true);
    if (!r5.ok) return;
    expect(r5.results[1].table_rank).toBe(3.5);
    expect(r5.results[1].round_score).toBe(42.5);
  });

  it('rejects 0 or 2+ winners', () => {
    expect(
      scoreTable('single_winner', [
        { player_id: 'p1', is_winner: false },
        { player_id: 'p2', is_winner: false },
      ]).ok,
    ).toBe(false);
    expect(
      scoreTable('single_winner', [
        { player_id: 'p1', is_winner: true },
        { player_id: 'p2', is_winner: true },
        { player_id: 'p3', is_winner: false },
      ]).ok,
    ).toBe(false);
  });
});

describe('scoreTable — Type iv: team_vp', () => {
  it('gives teammates identical fractional rank, base score, and bonus when dominating', () => {
    const normal = scoreTable('team_vp', [
      { player_id: 'p1', raw_vp: 100, team_label: ' Red ' },
      { player_id: 'p2', raw_vp: 100, team_label: 'Red' },
      { player_id: 'p3', raw_vp: 60, team_label: 'Blue' },
      { player_id: 'p4', raw_vp: 60, team_label: '' },
    ]);
    expect(normal.ok).toBe(true);
    if (!normal.ok) return;
    expect(normal.average_vp).toBe(80);
    expect(
      normal.results.map((r) => [r.team_label, r.table_rank, r.bonus_awarded, r.round_score]),
    ).toEqual([
      ['Red', 1.5, false, 70],
      ['Red', 1.5, false, 70],
      ['Blue', 3.5, false, 30],
      [null, 3.5, false, 30],
    ]);

    // Blowout: [120, 120, 40, 40] -> avg=80, threshold=120 -> both winning teammates earn bonus
    const blowout = scoreTable('team_vp', [
      { player_id: 'p1', raw_vp: 120, team_label: 'A' },
      { player_id: 'p2', raw_vp: 120, team_label: 'A' },
      { player_id: 'p3', raw_vp: 40, team_label: 'B' },
      { player_id: 'p4', raw_vp: 40, team_label: 'B' },
    ]);
    expect(blowout.ok).toBe(true);
    if (!blowout.ok) return;
    expect(blowout.results.map((r) => [r.bonus_awarded, r.round_score])).toEqual([
      [true, 80],
      [true, 80],
      [false, 30],
      [false, 30],
    ]);
  });
});

describe('scoreTable — Type v: team_win_loss', () => {
  it('computes exact winner/loser ranks and scores for symmetric & asymmetric teams', () => {
    // 2v2: winners 80 (rank 1.5), losers 20 (rank 3.5)
    const r2v2 = scoreTable('team_win_loss', [
      { player_id: 'p1', is_winner: true, team_label: 'A' },
      { player_id: 'p2', is_winner: true, team_label: 'A' },
      { player_id: 'p3', is_winner: false, team_label: 'B' },
      { player_id: 'p4', is_winner: false, team_label: 'B' },
    ]);
    expect(r2v2.ok).toBe(true);
    if (!r2v2.ok) return;
    expect(r2v2.average_vp).toBeNull();
    expect(r2v2.results.map((r) => [r.is_winner, r.table_rank, r.round_score, r.bonus_awarded])).toEqual([
      [true, 1.5, 80, false],
      [true, 1.5, 80, false],
      [false, 3.5, 20, false],
      [false, 3.5, 20, false],
    ]);

    // 2v3 (n=5, k=2): winners 80 (rank 1.5), losers (250 - 160)/3 = 30 (rank 4)
    const r2v3 = scoreTable('team_win_loss', [
      { player_id: 'p1', is_winner: true },
      { player_id: 'p2', is_winner: true },
      { player_id: 'p3', is_winner: false },
      { player_id: 'p4', is_winner: false },
      { player_id: 'p5', is_winner: false },
    ]);
    expect(r2v3.ok).toBe(true);
    if (!r2v3.ok) return;
    expect(r2v3.results.map((r) => [r.table_rank, r.round_score])).toEqual([
      [1.5, 80],
      [1.5, 80],
      [4, 30],
      [4, 30],
      [4, 30],
    ]);

    // 3v1 (n=4, k=3): winners 80 (rank 2), solo loser (200 - 240)/1 = -40 (rank 4)
    const r3v1 = scoreTable('team_win_loss', [
      { player_id: 'p1', is_winner: true },
      { player_id: 'p2', is_winner: true },
      { player_id: 'p3', is_winner: true },
      { player_id: 'p4', is_winner: false },
    ]);
    expect(r3v1.ok).toBe(true);
    if (!r3v1.ok) return;
    expect(r3v1.results.map((r) => [r.table_rank, r.round_score])).toEqual([
      [2, 80],
      [2, 80],
      [2, 80],
      [4, -40],
    ]);
  });

  it('rejects 0 winners or all winners', () => {
    expect(
      scoreTable('team_win_loss', [
        { player_id: 'p1', is_winner: false },
        { player_id: 'p2', is_winner: false },
      ]).ok,
    ).toBe(false);
    expect(
      scoreTable('team_win_loss', [
        { player_id: 'p1', is_winner: true },
        { player_id: 'p2', is_winner: true },
      ]).ok,
    ).toBe(false);
  });
});

describe('computeStandings', () => {
  const players: TournamentPlayerInput[] = [
    { id: 'p1', display_name: 'Charlie', is_active: true, user_id: 'u1' },
    { id: 'p2', display_name: 'Alice', is_active: true, user_id: 'u2' },
    { id: 'p3', display_name: 'Bob', is_active: true, user_id: null },
    { id: 'p4', display_name: 'Diana', is_active: false, user_id: 'u4' },
  ];

  it('aggregates across all 5 scoring types and counts tied-1st / team wins accurately', () => {
    const records: StandingsScoreRecord[] = [
      // Round 1: individual_vp with 2-way tie for 1st (rank 1.5 -> both get table win!)
      { player_id: 'p1', table_id: 't1', round_number: 1, scoring_type: 'individual_vp', table_rank: 1.5, round_score: 70, bonus_awarded: false },
      { player_id: 'p2', table_id: 't1', round_number: 1, scoring_type: 'individual_vp', table_rank: 1.5, round_score: 70, bonus_awarded: false },
      { player_id: 'p3', table_id: 't1', round_number: 1, scoring_type: 'individual_vp', table_rank: 3, round_score: 40, bonus_awarded: false },
      { player_id: 'p4', table_id: 't1', round_number: 1, scoring_type: 'individual_vp', table_rank: 4, round_score: 20, bonus_awarded: false },
      // Round 2: team_win_loss (p2 & p3 win)
      { player_id: 'p1', table_id: 't2', round_number: 2, scoring_type: 'team_win_loss', table_rank: 3.5, round_score: 20, bonus_awarded: false, is_winner: false },
      { player_id: 'p2', table_id: 't2', round_number: 2, scoring_type: 'team_win_loss', table_rank: 1.5, round_score: 80, bonus_awarded: false, is_winner: true },
      { player_id: 'p3', table_id: 't2', round_number: 2, scoring_type: 'team_win_loss', table_rank: 1.5, round_score: 80, bonus_awarded: false, is_winner: true },
      { player_id: 'p4', table_id: 't2', round_number: 2, scoring_type: 'team_win_loss', table_rank: 3.5, round_score: 20, bonus_awarded: false, is_winner: false },
    ];

    const standings = computeStandings(players, records);
    expect(
      standings.map((s) => ({
        rank: s.rank,
        id: s.player_id,
        total: s.total_score,
        wins: s.table_wins,
        high: s.highest_round_score,
        active: s.is_active,
      })),
    ).toEqual([
      { rank: 1, id: 'p2', total: 150, wins: 2, high: 80, active: true },
      { rank: 2, id: 'p3', total: 120, wins: 1, high: 80, active: true },
      { rank: 3, id: 'p1', total: 90, wins: 1, high: 70, active: true },
      { rank: 4, id: 'p4', total: 40, wins: 0, high: 20, active: false },
    ]);
  });

  it('applies full tiebreaker cascade and standard competition ranking (1, 1, 3)', () => {
    const tiePlayers: TournamentPlayerInput[] = [
      { id: 'a', display_name: 'Zara', is_active: true },
      { id: 'b', display_name: 'Amy', is_active: true },
      { id: 'c', display_name: 'Ben', is_active: true },
      { id: 'd', display_name: 'Cara', is_active: true },
      { id: 'e', display_name: 'Dan', is_active: true },
      { id: 'f', display_name: 'Eli', is_active: true },
    ];

    // All 6 score total = 100:
    // a & b: 2 table wins, high=60, bonus=1 -> EXACT tie -> rank 1, 1 (Amy before Zara alphabetically)
    // c: 1 table win, high=90, bonus=0 -> rank 3 (competition skip!)
    // d: 1 table win, high=80, bonus=1 -> rank 4 (loses on highest_round_score to c)
    // e: 1 table win, high=80, bonus=0 -> rank 5 (loses on bonus_count to d)
    // f: 0 rounds played -> total=0 -> rank 6
    const recs: StandingsScoreRecord[] = [
      // a
      { player_id: 'a', table_id: 'ta1', round_number: 1, scoring_type: 'individual_vp', table_rank: 1, round_score: 60, bonus_awarded: true },
      { player_id: 'a', table_id: 'ta2', round_number: 2, scoring_type: 'single_winner', table_rank: 1, round_score: 40, bonus_awarded: false, is_winner: true },
      // b (identical stats to a, within 1e-4 rounding diff: 60.0001 + 40 = 100.0001)
      { player_id: 'b', table_id: 'tb1', round_number: 1, scoring_type: 'individual_vp', table_rank: 1, round_score: 60.0001, bonus_awarded: true },
      { player_id: 'b', table_id: 'tb2', round_number: 2, scoring_type: 'single_winner', table_rank: 1, round_score: 40, bonus_awarded: false, is_winner: true },
      // c: 1 win, high=90, bonus=0
      { player_id: 'c', table_id: 'tc1', round_number: 1, scoring_type: 'single_winner', table_rank: 1, round_score: 90, bonus_awarded: false, is_winner: true },
      { player_id: 'c', table_id: 'tc2', round_number: 2, scoring_type: 'single_winner', table_rank: 3, round_score: 10, bonus_awarded: false, is_winner: false },
      // d: 1 win, high=80, bonus=1
      { player_id: 'd', table_id: 'td1', round_number: 1, scoring_type: 'individual_vp', table_rank: 1, round_score: 80, bonus_awarded: true },
      { player_id: 'd', table_id: 'td2', round_number: 2, scoring_type: 'single_winner', table_rank: 3, round_score: 20, bonus_awarded: false, is_winner: false },
      // e: 1 win, high=80, bonus=0
      { player_id: 'e', table_id: 'te1', round_number: 1, scoring_type: 'single_winner', table_rank: 1, round_score: 80, bonus_awarded: false, is_winner: true },
      { player_id: 'e', table_id: 'te2', round_number: 2, scoring_type: 'single_winner', table_rank: 3, round_score: 20, bonus_awarded: false, is_winner: false },
    ];

    const standings = computeStandings(tiePlayers, recs);
    expect(standings.map((s) => [s.rank, s.display_name, s.table_wins, s.bonus_count, s.rounds_played])).toEqual([
      [1, 'Amy', 2, 1, 2],
      [1, 'Zara', 2, 1, 2],
      [3, 'Ben', 1, 0, 2],
      [4, 'Cara', 1, 1, 2],
      [5, 'Dan', 1, 0, 2],
      [6, 'Eli', 0, 0, 0],
    ]);
  });

  it('distinguishes scores differing by more than 1e-4 and preserves negative highest_round_score', () => {
    const p: TournamentPlayerInput[] = [
      { id: 'x', display_name: 'X', is_active: true },
      { id: 'y', display_name: 'Y', is_active: true },
      { id: 'z', display_name: 'Z', is_active: true },
    ];
    const recs: StandingsScoreRecord[] = [
      { player_id: 'x', table_id: 't1', round_number: 1, scoring_type: 'individual_vp', table_rank: 1, round_score: 50.0002, bonus_awarded: false },
      { player_id: 'y', table_id: 't2', round_number: 1, scoring_type: 'individual_vp', table_rank: 1, round_score: 50.0, bonus_awarded: false },
      { player_id: 'z', table_id: 't3', round_number: 1, scoring_type: 'team_win_loss', table_rank: 4, round_score: -40, bonus_awarded: false, is_winner: false },
    ];

    const standings = computeStandings(p, recs);
    expect(standings.map((s) => [s.rank, s.player_id, s.highest_round_score])).toEqual([
      [1, 'x', 50.0002],
      [2, 'y', 50],
      [3, 'z', -40],
    ]);
  });
});
