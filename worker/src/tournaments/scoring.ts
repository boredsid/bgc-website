import {
  isScoringType,
  type RoundScoreSummary,
  type ScoredEntry,
  type ScoreInputEntry,
  type ScoringType,
  type StandingRow,
  type TabletopTourConfig,
  type TournamentPlayerInput,
} from './types';

export const DEFAULT_TABLETOP_TOUR_CONFIG: Readonly<TabletopTourConfig> = {
  min_score: 20,
  max_score: 80,
  bonus_multiplier: 1.5,
  bonus_points: 10,
};

const BONUS_EPS = 1e-9;
const RANK_WIN_EPS = 1e-6;
const STANDINGS_TIE_EPS = 1e-4;
const STANDINGS_TIE_FLOAT_TOL = 1e-12;

export type ConfigValidationResult =
  | { ok: true; config: TabletopTourConfig }
  | { ok: false; error: string };

export type ScoreTableResult =
  | { ok: true; results: ScoredEntry[]; average_vp: number | null }
  | { ok: false; error: string };

export interface StandingsScoreRecord {
  player_id: string;
  round_number: number;
  round_label?: string | null;
  table_id?: string;
  table_number?: number;
  tournament_game_id?: string;
  game_title?: string;
  scoring_type: ScoringType;
  table_rank: number;
  round_score: number;
  bonus_awarded: boolean;
  is_winner?: boolean | null;
  raw_vp?: number | null;
  manual_rank?: number | null;
  team_label?: string | null;
}

/**
 * Rounds a score to 4 decimal places to match Postgres `numeric(10, 4)`
 * and eliminate binary floating-point noise while normalizing `-0` to `0`.
 */
export function roundScoreValue(x: number): number {
  const rounded = Math.round(x * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Hydrates a partial or unknown config object with Tabletop Tour defaults.
 * Non-finite or missing numeric fields fall back to DEFAULT_TABLETOP_TOUR_CONFIG.
 */
export function normalizeTabletopTourConfig(raw: unknown): TabletopTourConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_TABLETOP_TOUR_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const pick = (key: keyof TabletopTourConfig): number => {
    const val = obj[key];
    return typeof val === 'number' && Number.isFinite(val)
      ? val
      : DEFAULT_TABLETOP_TOUR_CONFIG[key];
  };
  return {
    min_score: pick('min_score'),
    max_score: pick('max_score'),
    bonus_multiplier: pick('bonus_multiplier'),
    bonus_points: pick('bonus_points'),
  };
}

/**
 * Validates a Tabletop Tour scoring configuration.
 * Missing (`undefined`) properties default to DEFAULT_TABLETOP_TOUR_CONFIG;
 * explicitly supplied invalid values fail with a plain-English error.
 */
export function validateTabletopTourConfig(raw: unknown): ConfigValidationResult {
  if (raw === undefined || raw === null) {
    return { ok: true, config: { ...DEFAULT_TABLETOP_TOUR_CONFIG } };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Scoring configuration must be an object' };
  }

  const obj = raw as Record<string, unknown>;
  const keys: ReadonlyArray<keyof TabletopTourConfig> = [
    'min_score',
    'max_score',
    'bonus_multiplier',
    'bonus_points',
  ];

  const config: TabletopTourConfig = { ...DEFAULT_TABLETOP_TOUR_CONFIG };
  for (const key of keys) {
    const val = obj[key];
    if (val === undefined) continue;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      return { ok: false, error: `${key} must be a finite number` };
    }
    config[key] = val;
  }

  if (!(config.max_score > config.min_score)) {
    return { ok: false, error: 'max_score must be greater than min_score' };
  }
  if (!(config.bonus_multiplier > 0)) {
    return { ok: false, error: 'bonus_multiplier must be greater than 0' };
  }
  if (!(config.bonus_points >= 0)) {
    return { ok: false, error: 'bonus_points must be 0 or greater' };
  }

  return { ok: true, config };
}

function normalizeTeamLabel(label: string | null | undefined): string | null {
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function linearBaseScore(rank: number, n: number, config: TabletopTourConfig): number {
  return config.min_score + ((rank - n) * (config.max_score - config.min_score)) / (1 - n);
}

/**
 * Computes average (fractional) 1-based ranks for an array of numeric keys.
 * Equal keys receive the arithmetic mean of the 1-based positions they span.
 */
export function assignFractionalRanks(
  values: readonly number[],
  direction: 'desc' | 'asc',
): number[] {
  const n = values.length;
  const indexed = values.map((value, idx) => ({ value, idx }));
  indexed.sort((a, b) => {
    const diff = direction === 'desc' ? b.value - a.value : a.value - b.value;
    return diff !== 0 ? diff : a.idx - b.idx;
  });

  const ranks = new Array<number>(n);
  let start = 0;
  while (start < n) {
    let end = start;
    while (end + 1 < n && indexed[end + 1].value === indexed[start].value) {
      end++;
    }
    const avgRank = (start + 1 + (end + 1)) / 2;
    for (let k = start; k <= end; k++) {
      ranks[indexed[k].idx] = avgRank;
    }
    start = end + 1;
  }
  return ranks;
}

function isBonusAwarded(
  effectiveVp: number,
  sumEffectiveVp: number,
  n: number,
  config: TabletopTourConfig,
): boolean {
  return sumEffectiveVp > 0 && effectiveVp * n + BONUS_EPS >= config.bonus_multiplier * sumEffectiveVp;
}

/**
 * Scores a single tournament table under one of the 5 supported scoring types.
 * Returns ScoredEntry rows in the exact same order as `entries`.
 */
export function scoreTable(
  scoringType: ScoringType,
  entries: readonly ScoreInputEntry[],
  config: TabletopTourConfig = DEFAULT_TABLETOP_TOUR_CONFIG,
): ScoreTableResult {
  if (!isScoringType(scoringType)) {
    return { ok: false, error: `Unsupported scoring type: ${String(scoringType)}` };
  }

  const cfgCheck = validateTabletopTourConfig(config);
  if (!cfgCheck.ok) {
    return { ok: false, error: cfgCheck.error };
  }
  const cfg = cfgCheck.config;

  if (!Array.isArray(entries) || entries.length < 2) {
    return { ok: false, error: 'A table must have at least 2 players to score' };
  }

  const n = entries.length;
  const seenPlayers = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry.player_id !== 'string' || entry.player_id.trim() === '') {
      return { ok: false, error: 'Every score entry must have a valid player_id' };
    }
    if (seenPlayers.has(entry.player_id)) {
      return { ok: false, error: `Duplicate player_id in table entries: ${entry.player_id}` };
    }
    seenPlayers.add(entry.player_id);
  }

  if (scoringType === 'individual_vp' || scoringType === 'team_vp') {
    const rawVps = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const vp = entries[i].raw_vp;
      if (typeof vp !== 'number' || !Number.isFinite(vp)) {
        return {
          ok: false,
          error: `Every player must have a finite raw_vp for ${scoringType} scoring`,
        };
      }
      rawVps[i] = vp;
    }

    const ranks = assignFractionalRanks(rawVps, 'desc');
    let sumVp = 0;
    for (let i = 0; i < n; i++) sumVp += rawVps[i];

    const results: ScoredEntry[] = entries.map((entry, i) => {
      const tableRank = roundScoreValue(ranks[i]);
      const effectiveVp = rawVps[i];
      const bonus = isBonusAwarded(effectiveVp, sumVp, n, cfg);
      const base = linearBaseScore(tableRank, n, cfg);
      const roundScore = roundScoreValue(base + (bonus ? cfg.bonus_points : 0));
      return {
        player_id: entry.player_id,
        raw_vp: rawVps[i],
        manual_rank: null,
        is_winner: null,
        team_label: scoringType === 'team_vp' ? normalizeTeamLabel(entry.team_label) : null,
        effective_vp: effectiveVp,
        table_rank: tableRank,
        bonus_awarded: bonus,
        round_score: roundScore,
      };
    });

    return {
      ok: true,
      results,
      average_vp: roundScoreValue(sumVp / n),
    };
  }

  if (scoringType === 'individual_rank') {
    const manualRanks = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const r = entries[i].manual_rank;
      if (typeof r !== 'number' || !Number.isFinite(r) || r < 1 || r > n) {
        return {
          ok: false,
          error: `Every player must have a finite manual_rank between 1 and ${n}`,
        };
      }
      manualRanks[i] = r;
    }

    const tableRanks = assignFractionalRanks(manualRanks, 'asc');
    const effectiveVps = tableRanks.map((r) => n - (r - 1));
    let sumVp = 0;
    for (let i = 0; i < n; i++) sumVp += effectiveVps[i];

    const results: ScoredEntry[] = entries.map((entry, i) => {
      const tableRank = roundScoreValue(tableRanks[i]);
      const effectiveVp = effectiveVps[i];
      const bonus = isBonusAwarded(effectiveVp, sumVp, n, cfg);
      const base = linearBaseScore(tableRank, n, cfg);
      const roundScore = roundScoreValue(base + (bonus ? cfg.bonus_points : 0));
      return {
        player_id: entry.player_id,
        raw_vp: null,
        manual_rank: manualRanks[i],
        is_winner: null,
        team_label: null,
        effective_vp: effectiveVp,
        table_rank: tableRank,
        bonus_awarded: bonus,
        round_score: roundScore,
      };
    });

    return {
      ok: true,
      results,
      average_vp: roundScoreValue(sumVp / n),
    };
  }

  if (scoringType === 'single_winner') {
    let winnerCount = 0;
    for (const entry of entries) {
      if (
        entry.is_winner !== undefined &&
        entry.is_winner !== null &&
        typeof entry.is_winner !== 'boolean'
      ) {
        return { ok: false, error: 'is_winner must be a boolean' };
      }
      if (entry.is_winner === true) winnerCount++;
    }

    if (winnerCount !== 1) {
      return {
        ok: false,
        error:
          winnerCount === 0
            ? 'Exactly 1 player must be marked as the winner'
            : 'Single-winner scoring requires exactly 1 winner (use team_win_loss for multiple winners)',
      };
    }

    const winnerScore = roundScoreValue(cfg.max_score);
    const loserRank = roundScoreValue((2 + n) / 2);
    const loserScore = roundScoreValue(
      ((n / 2) * (cfg.max_score + cfg.min_score) - cfg.max_score) / (n - 1),
    );

    const results: ScoredEntry[] = entries.map((entry) => {
      const isWinner = entry.is_winner === true;
      return {
        player_id: entry.player_id,
        raw_vp: null,
        manual_rank: null,
        is_winner: isWinner,
        team_label: null,
        effective_vp: null,
        table_rank: isWinner ? 1 : loserRank,
        bonus_awarded: false,
        round_score: isWinner ? winnerScore : loserScore,
      };
    });

    return { ok: true, results, average_vp: null };
  }

  // scoringType === 'team_win_loss'
  let winnerCount = 0;
  for (const entry of entries) {
    if (
      entry.is_winner !== undefined &&
      entry.is_winner !== null &&
      typeof entry.is_winner !== 'boolean'
    ) {
      return { ok: false, error: 'is_winner must be a boolean' };
    }
    if (entry.is_winner === true) winnerCount++;
  }

  if (winnerCount < 1 || winnerCount > n - 1) {
    return {
      ok: false,
      error:
        winnerCount < 1
          ? 'At least 1 player must be marked as a winner for team_win_loss scoring'
          : 'At least 1 player must be on the losing side for team_win_loss scoring',
    };
  }

  const k = winnerCount;
  const winnerRank = roundScoreValue((1 + k) / 2);
  const loserRank = roundScoreValue((k + 1 + n) / 2);
  const winnerScore = roundScoreValue(cfg.max_score);
  const loserScore = roundScoreValue(
    ((n / 2) * (cfg.max_score + cfg.min_score) - cfg.max_score * k) / (n - k),
  );

  const results: ScoredEntry[] = entries.map((entry) => {
    const isWinner = entry.is_winner === true;
    return {
      player_id: entry.player_id,
      raw_vp: null,
      manual_rank: null,
      is_winner: isWinner,
      team_label: normalizeTeamLabel(entry.team_label),
      effective_vp: null,
      table_rank: isWinner ? winnerRank : loserRank,
      bonus_awarded: false,
      round_score: isWinner ? winnerScore : loserScore,
    };
  });

  return { ok: true, results, average_vp: null };
}

function withinTieEpsilon(a: number, b: number): boolean {
  return Math.abs(a - b) <= STANDINGS_TIE_EPS + STANDINGS_TIE_FLOAT_TOL;
}

function compareDescWithTieEps(a: number, b: number): number {
  if (withinTieEpsilon(a, b)) return 0;
  return b - a;
}

function tableGroupKey(record: StandingsScoreRecord): string {
  if (record.table_id !== undefined && record.table_id !== '') {
    return record.table_id;
  }
  return `r:${record.round_number}:t:${record.table_number ?? 0}`;
}

/**
 * Dynamically aggregates tournament standings from player rows and table score records.
 *
 * Tie-breaking order:
 *   1. total_score DESC
 *   2. table_wins DESC
 *   3. highest_round_score DESC
 *   4. bonus_count DESC
 *   5. display_name ASC (deterministic alphabetical display ordering)
 *
 * Standard competition ranking (1, 1, 3) is assigned whenever all 4 numeric
 * tiebreakers agree within 1e-4.
 */
export function computeStandings(
  players: readonly TournamentPlayerInput[],
  records: readonly StandingsScoreRecord[],
): StandingRow[] {
  // Determine minimum table_rank per table for VP / rank scoring types.
  const tableMinRank = new Map<string, number>();
  for (const rec of records) {
    if (rec.scoring_type === 'single_winner' || rec.scoring_type === 'team_win_loss') {
      continue;
    }
    const key = tableGroupKey(rec);
    const cur = tableMinRank.get(key);
    if (cur === undefined || rec.table_rank < cur) {
      tableMinRank.set(key, rec.table_rank);
    }
  }

  // Group records by player_id.
  const playerRecords = new Map<string, StandingsScoreRecord[]>();
  for (const rec of records) {
    let list = playerRecords.get(rec.player_id);
    if (!list) {
      list = [];
      playerRecords.set(rec.player_id, list);
    }
    list.push(rec);
  }

  const rows: StandingRow[] = players.map((player) => {
    const recs = playerRecords.get(player.id) ?? [];
    const sortedRecs = [...recs].sort((a, b) => {
      if (a.round_number !== b.round_number) return a.round_number - b.round_number;
      return (a.table_number ?? 0) - (b.table_number ?? 0);
    });

    let totalScore = 0;
    let tableWins = 0;
    let bonusCount = 0;
    let highestRoundScore = 0;

    const roundScores: RoundScoreSummary[] = sortedRecs.map((rec, idx) => {
      const isTableWin =
        rec.scoring_type === 'single_winner' || rec.scoring_type === 'team_win_loss'
          ? rec.is_winner === true
          : Math.abs(rec.table_rank - (tableMinRank.get(tableGroupKey(rec)) ?? Infinity)) <=
            RANK_WIN_EPS;

      totalScore += rec.round_score;
      if (isTableWin) tableWins++;
      if (rec.bonus_awarded) bonusCount++;
      if (idx === 0 || rec.round_score > highestRoundScore) {
        highestRoundScore = rec.round_score;
      }

      const summary: RoundScoreSummary = {
        round_number: rec.round_number,
        table_rank: rec.table_rank,
        round_score: roundScoreValue(rec.round_score),
        bonus_awarded: rec.bonus_awarded,
        is_table_win: isTableWin,
      };
      if (rec.round_label !== undefined) summary.round_label = rec.round_label;
      if (rec.table_id !== undefined) summary.table_id = rec.table_id;
      if (rec.table_number !== undefined) summary.table_number = rec.table_number;
      if (rec.tournament_game_id !== undefined) {
        summary.tournament_game_id = rec.tournament_game_id;
      }
      if (rec.game_title !== undefined) summary.game_title = rec.game_title;
      if (rec.scoring_type !== undefined) summary.scoring_type = rec.scoring_type;
      if (rec.raw_vp !== undefined) summary.raw_vp = rec.raw_vp;
      if (rec.manual_rank !== undefined) summary.manual_rank = rec.manual_rank;
      if (rec.is_winner !== undefined) summary.is_winner = rec.is_winner;
      if (rec.team_label !== undefined) summary.team_label = rec.team_label;
      return summary;
    });

    return {
      rank: 1,
      player_id: player.id,
      user_id: player.user_id ?? null,
      display_name: player.display_name,
      is_active: player.is_active,
      total_score: roundScoreValue(totalScore),
      rounds_played: roundScores.length,
      table_wins: tableWins,
      highest_round_score: roundScores.length > 0 ? roundScoreValue(highestRoundScore) : 0,
      bonus_count: bonusCount,
      round_scores: roundScores,
    };
  });

  rows.sort((a, b) => {
    const scoreCmp = compareDescWithTieEps(a.total_score, b.total_score);
    if (scoreCmp !== 0) return scoreCmp;
    if (a.table_wins !== b.table_wins) return b.table_wins - a.table_wins;
    const highCmp = compareDescWithTieEps(a.highest_round_score, b.highest_round_score);
    if (highCmp !== 0) return highCmp;
    if (a.bonus_count !== b.bonus_count) return b.bonus_count - a.bonus_count;
    const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
      sensitivity: 'base',
    });
    if (nameCmp !== 0) return nameCmp;
    const exactNameCmp = a.display_name.localeCompare(b.display_name);
    if (exactNameCmp !== 0) return exactNameCmp;
    return a.player_id.localeCompare(b.player_id);
  });

  for (let i = 0; i < rows.length; i++) {
    if (i === 0) {
      rows[i].rank = 1;
      continue;
    }
    const prev = rows[i - 1];
    const cur = rows[i];
    const tied =
      withinTieEpsilon(cur.total_score, prev.total_score) &&
      cur.table_wins === prev.table_wins &&
      withinTieEpsilon(cur.highest_round_score, prev.highest_round_score) &&
      cur.bonus_count === prev.bonus_count;
    cur.rank = tied ? prev.rank : i + 1;
  }

  return rows;
}
