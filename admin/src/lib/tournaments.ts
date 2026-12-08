import type {
  ScoredEntry,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TabletopTourConfig,
  TournamentDetailPayload,
  TournamentFormat,
  TournamentRoundRecord,
  TournamentStatus,
} from './types';

export const DEFAULT_TABLETOP_TOUR_CONFIG: Readonly<TabletopTourConfig> = {
  min_score: 20,
  max_score: 80,
  bonus_multiplier: 1.5,
  bonus_points: 10,
};

export const SCORING_TYPE_ORDER: readonly ScoringType[] = [
  'individual_vp',
  'individual_rank',
  'single_winner',
  'team_vp',
  'team_win_loss',
];

export const SCORING_TYPE_META: Record<
  ScoringType,
  { label: string; shortLabel: string; description: string }
> = {
  individual_vp: {
    label: 'Individual VP',
    shortLabel: 'VP',
    description:
      'Enter each player’s victory points. Higher VP places higher; scoring ≥ threshold earns the bonus.',
  },
  individual_rank: {
    label: 'Player Ranking',
    shortLabel: 'Rank',
    description:
      'Tap each player’s finishing place (1st, 2nd, …). Ties automatically split points.',
  },
  single_winner: {
    label: 'Single Winner',
    shortLabel: '1 Winner',
    description:
      'Tap the one winner at the table. Winner gets max points; everyone else shares the remaining pool.',
  },
  team_vp: {
    label: 'Team VP',
    shortLabel: 'Team VP',
    description:
      'Group players into teams and enter each team’s VP once, or enter per-player VP directly.',
  },
  team_win_loss: {
    label: 'Team Win / Loss',
    shortLabel: 'Team W/L',
    description:
      'Tap everyone on the winning team. Winners get max points; the losing side shares the rest.',
  },
};

export const TOURNAMENT_FORMAT_META: Record<
  TournamentFormat,
  { label: string; description: string }
> = {
  tabletop_tour: {
    label: 'Tabletop Tour',
    description:
      'Every player plays every selected game once across balanced tables, earning linear rank points plus a high-score bonus.',
  },
};

export const TOURNAMENT_STATUS_META: Record<
  TournamentStatus,
  { label: string; className: string }
> = {
  draft: {
    label: 'Draft',
    className: 'bg-status-draft text-status-draft-foreground',
  },
  scheduled: {
    label: 'Scheduled',
    className: 'bg-status-paid text-status-paid-foreground',
  },
  in_progress: {
    label: 'In Progress',
    className: 'bg-status-pending text-status-pending-foreground',
  },
  completed: {
    label: 'Completed',
    className: 'bg-status-confirmed text-status-confirmed-foreground',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-status-cancelled text-status-cancelled-foreground',
  },
};

const BONUS_EPS = 1e-9;

function roundScoreValue(x: number): number {
  const rounded = Math.round(x * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Formats numeric tournament scores up to 2 decimal places, trimming trailing zeroes.
 * Examples: 80 -> "80", 42.5 -> "42.5", 33.3333 -> "33.33", null -> "—".
 */
export function formatScore(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 100) / 100;
  const normalized = rounded === 0 ? 0 : rounded;
  return Number(normalized.toFixed(2)).toString();
}

export function formatOrdinal(n: number): string {
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return formatScore(n);
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (abs % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function formatTableRank(rank: number | null | undefined): string {
  if (rank === null || rank === undefined || !Number.isFinite(rank)) return '—';
  return Number.isInteger(rank) ? formatOrdinal(rank) : `${formatScore(rank)} (tie)`;
}

/**
 * Normalizes a partial Tabletop Tour scoring config with defaults.
 */
export function normalizeTourConfig(
  raw?: Partial<TabletopTourConfig> | null,
): TabletopTourConfig {
  const pick = (key: keyof TabletopTourConfig): number => {
    const v = raw?.[key];
    return typeof v === 'number' && Number.isFinite(v)
      ? v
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
 * Live 4-player scoring summary line shown in config forms.
 */
export function formatFourPlayerBreakdown(config: Partial<TabletopTourConfig>): string {
  const cfg = normalizeTourConfig(config);
  if (!(cfg.max_score > cfg.min_score)) {
    return 'Max score must be greater than min score.';
  }
  const s1 = formatScore(cfg.max_score);
  const s2 = formatScore(cfg.min_score + ((2 - 4) * (cfg.max_score - cfg.min_score)) / (1 - 4));
  const s3 = formatScore(cfg.min_score + ((3 - 4) * (cfg.max_score - cfg.min_score)) / (1 - 4));
  const s4 = formatScore(cfg.min_score);
  const bonus =
    cfg.bonus_points > 0
      ? ` · Bonus: +${formatScore(cfg.bonus_points)} at ≥ ${formatScore(cfg.bonus_multiplier)}× avg`
      : ' · No bonus';
  return `1st: ${s1} · 2nd: ${s2} · 3rd: ${s3} · 4th: ${s4}${bonus}`;
}

/**
 * Parses library player_count strings (e.g. "3-4", "1–5", "2 to 6", "4", "2+")
 * and optional max_players into tournament table bounds (min >= 2).
 */
export function parseGamePlayerBounds(
  playerCount: string | null | undefined,
  maxPlayers: number | null | undefined,
): { min: number; max: number } {
  const fallbackMax =
    typeof maxPlayers === 'number' && Number.isFinite(maxPlayers) && maxPlayers >= 2
      ? Math.round(maxPlayers)
      : null;

  const text = (playerCount ?? '').trim();
  if (text) {
    const rangeMatch = text.match(/(\d+)\s*(?:[-–—]|to)\s*(\d+)/i);
    if (rangeMatch) {
      const lo = Number(rangeMatch[1]);
      const hi = Number(rangeMatch[2]);
      const min = Math.max(2, Math.min(lo, hi));
      const max = Math.max(min, Math.max(lo, hi));
      return { min, max };
    }
    const plusMatch = text.match(/(\d+)\s*\+/);
    if (plusMatch) {
      const lo = Number(plusMatch[1]);
      const min = Math.max(2, lo);
      const max = Math.max(min, fallbackMax ?? Math.max(min, 6));
      return { min, max };
    }
    const singleMatch = text.match(/(\d+)/);
    if (singleMatch) {
      const val = Number(singleMatch[1]);
      const min = Math.max(2, val);
      const max = Math.max(min, fallbackMax ?? min);
      return { min, max };
    }
  }

  if (fallbackMax !== null) {
    return { min: Math.min(2, fallbackMax), max: Math.max(2, fallbackMax) };
  }

  return { min: 2, max: 4 };
}

function normalizeTeamLabel(label: string | null | undefined): string | null {
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function linearBaseScore(rank: number, n: number, config: TabletopTourConfig): number {
  return config.min_score + ((rank - n) * (config.max_score - config.min_score)) / (1 - n);
}

function assignFractionalRanks(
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
  return (
    sumEffectiveVp > 0 &&
    effectiveVp * n + BONUS_EPS >= config.bonus_multiplier * sumEffectiveVp
  );
}

export type PreviewTableScoresResult =
  | {
      ok: true;
      results: ScoredEntry[];
      average_vp: number | null;
      bonus_threshold: number | null;
    }
  | { ok: false; error: string };

/**
 * Pure client-side mirror of worker/src/tournaments/scoring.ts `scoreTable`
 * so TableScoreSheet displays instant rank, average, bonus threshold, and round score.
 */
export function previewTableScores(
  scoringType: ScoringType,
  entries: readonly ScoreInputEntry[],
  config: Partial<TabletopTourConfig> = DEFAULT_TABLETOP_TOUR_CONFIG,
): PreviewTableScoresResult {
  const cfg = normalizeTourConfig(config);
  if (!(cfg.max_score > cfg.min_score)) {
    return { ok: false, error: 'Max score must be greater than min score.' };
  }
  if (!(cfg.bonus_multiplier > 0)) {
    return { ok: false, error: 'Bonus multiplier must be greater than 0.' };
  }
  if (!(cfg.bonus_points >= 0)) {
    return { ok: false, error: 'Bonus points must be 0 or greater.' };
  }
  if (!Array.isArray(entries) || entries.length < 2) {
    return { ok: false, error: 'A table needs at least 2 players to score.' };
  }

  const n = entries.length;
  const seenPlayers = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry.player_id !== 'string' || entry.player_id.trim() === '') {
      return { ok: false, error: 'Every score entry must have a valid player.' };
    }
    if (seenPlayers.has(entry.player_id)) {
      return { ok: false, error: 'Duplicate player in table entries.' };
    }
    seenPlayers.add(entry.player_id);
  }

  if (scoringType === 'individual_vp' || scoringType === 'team_vp') {
    const rawVps = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const vp = entries[i].raw_vp;
      if (typeof vp !== 'number' || !Number.isFinite(vp)) {
        return { ok: false, error: 'Enter a score for every player to preview results.' };
      }
      rawVps[i] = vp;
    }

    const ranks = assignFractionalRanks(rawVps, 'desc');
    let sumVp = 0;
    for (let i = 0; i < n; i++) sumVp += rawVps[i];
    const avgVp = roundScoreValue(sumVp / n);
    const bonusThreshold =
      sumVp > 0 ? roundScoreValue((sumVp / n) * cfg.bonus_multiplier) : null;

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

    return { ok: true, results, average_vp: avgVp, bonus_threshold: bonusThreshold };
  }

  if (scoringType === 'individual_rank') {
    const manualRanks = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const r = entries[i].manual_rank;
      if (typeof r !== 'number' || !Number.isFinite(r) || r < 1 || r > n) {
        return {
          ok: false,
          error: `Pick a rank (1–${n}) for every player to preview results.`,
        };
      }
      manualRanks[i] = r;
    }

    const tableRanks = assignFractionalRanks(manualRanks, 'asc');
    const effectiveVps = tableRanks.map((r) => n - (r - 1));
    let sumVp = 0;
    for (let i = 0; i < n; i++) sumVp += effectiveVps[i];
    const avgVp = roundScoreValue(sumVp / n);
    const bonusThreshold =
      sumVp > 0 ? roundScoreValue((sumVp / n) * cfg.bonus_multiplier) : null;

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

    return { ok: true, results, average_vp: avgVp, bonus_threshold: bonusThreshold };
  }

  if (scoringType === 'single_winner') {
    let winnerCount = 0;
    for (const entry of entries) {
      if (entry.is_winner === true) winnerCount++;
    }
    if (winnerCount !== 1) {
      return {
        ok: false,
        error:
          winnerCount === 0
            ? 'Tap the winner of this table.'
            : 'Pick only 1 winner for Single Winner scoring.',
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

    return { ok: true, results, average_vp: null, bonus_threshold: null };
  }

  // team_win_loss
  let winnerCount = 0;
  for (const entry of entries) {
    if (entry.is_winner === true) winnerCount++;
  }
  if (winnerCount < 1 || winnerCount > n - 1) {
    return {
      ok: false,
      error:
        winnerCount < 1
          ? 'Tap at least 1 player on the winning team.'
          : 'At least 1 player must remain on the losing side.',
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

  return { ok: true, results, average_vp: null, bonus_threshold: null };
}

/**
 * Formats a round's table seating (and scores if scored) into a WhatsApp-friendly message.
 */
export function formatRoundForWhatsApp(
  tournamentName: string,
  round: TournamentRoundRecord,
): string {
  const lines: string[] = [`*${tournamentName} — Round ${round.round_number}*`];
  const gameCounts = new Map<string, number>();
  for (const t of round.tables) {
    gameCounts.set(t.tournament_game_id, (gameCounts.get(t.tournament_game_id) ?? 0) + 1);
  }

  const sortedTables = [...round.tables].sort((a, b) => a.table_number - b.table_number);
  for (const table of sortedTables) {
    lines.push('');
    const multiCopy = (gameCounts.get(table.tournament_game_id) ?? 0) > 1 || table.copy_number > 1;
    const copyTag = multiCopy ? ` (Copy ${table.copy_number})` : '';
    lines.push(`*Table ${table.table_number} · ${table.game_title}*${copyTag}`);
    if (table.scored_at) {
      const ranked = [...table.players].sort((a, b) => {
        const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
        const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
        if (ra !== rb) return ra - rb;
        return a.display_name.localeCompare(b.display_name);
      });
      for (const p of ranked) {
        const bonusStar = p.bonus_awarded ? ' ★' : '';
        const scorePart = p.round_score !== null ? `${formatScore(p.round_score)} pts` : '—';
        const rankPart = p.table_rank !== null ? `${formatTableRank(p.table_rank)}: ` : '';
        lines.push(`• ${rankPart}${p.display_name} — ${scorePart}${bonusStar}`);
      }
    } else {
      for (const p of table.players) {
        lines.push(`• ${p.display_name}`);
      }
    }
  }
  return lines.join('\n');
}

/**
 * Formats tournament standings into a WhatsApp-friendly leaderboard summary.
 */
export function formatStandingsForWhatsApp(
  tournamentName: string,
  standings: readonly StandingRow[],
  roundsCompleted: number,
  roundsTotal: number,
): string {
  const progress =
    roundsTotal > 0 ? ` (${roundsCompleted}/${roundsTotal} rounds)` : '';
  const lines: string[] = [`🏆 *${tournamentName} — Standings${progress}*`];

  const visible = standings.filter((row) => row.is_active || row.rounds_played > 0);
  if (visible.length === 0) {
    lines.push('No standings yet.');
    return lines.join('\n');
  }

  lines.push('');
  for (const row of visible) {
    const medal =
      row.rank === 1
        ? '🥇'
        : row.rank === 2
          ? '🥈'
          : row.rank === 3
            ? '🥉'
            : `${row.rank}.`;
    const extras: string[] = [];
    if (row.table_wins > 0) extras.push(`${row.table_wins}W`);
    if (row.bonus_count > 0) extras.push(`${row.bonus_count}★`);
    const extraStr = extras.length > 0 ? ` (${extras.join(', ')})` : '';
    const inactiveTag = !row.is_active ? ' [withdrawn]' : '';
    lines.push(
      `${medal} ${row.display_name}${inactiveTag} — *${formatScore(row.total_score)} pts*${extraStr}`,
    );
  }
  return lines.join('\n');
}

/**
 * Returns true if the tournament is currently in `scheduled` status and active
 * players or games have changed since the schedule was generated.
 */
export function isScheduleStale(detail: TournamentDetailPayload): boolean {
  if (detail.tournament.status !== 'scheduled') return false;
  if (detail.rounds.length === 0) return false;

  if (detail.rounds.length !== detail.games.length) return true;

  const activePlayerIds = new Set(
    detail.players.filter((p) => p.is_active).map((p) => p.id),
  );
  const gameById = new Map(detail.games.map((g) => [g.id, g]));
  const scheduledGameIds = new Set<string>();

  for (const round of detail.rounds) {
    const roundPlayerIds = new Set<string>();
    for (const table of round.tables) {
      scheduledGameIds.add(table.tournament_game_id);
      const game = gameById.get(table.tournament_game_id);
      if (!game) return true;
      if (table.copy_number > game.copies) return true;
      const seatedCount = table.players.length;
      if (seatedCount < game.min_players || seatedCount > game.max_players) return true;
      for (const tp of table.players) {
        roundPlayerIds.add(tp.player_id);
      }
    }
    if (roundPlayerIds.size !== activePlayerIds.size) return true;
    for (const pid of activePlayerIds) {
      if (!roundPlayerIds.has(pid)) return true;
    }
  }

  if (scheduledGameIds.size !== detail.games.length) return true;
  for (const g of detail.games) {
    if (!scheduledGameIds.has(g.id)) return true;
  }

  return false;
}
