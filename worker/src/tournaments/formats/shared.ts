import {
  DEFAULT_TABLETOP_TOUR_CONFIG,
  validateTabletopTourConfig,
} from '../scoring';
import type {
  FeasibilityIssue,
  NormalizedScoringConfig,
  RuntimeRound,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function pickSeed(seed?: number): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (Math.trunc(seed) >>> 0) & 0x7fffffff;
  }
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] >>> 0) & 0x7fffffff;
}

export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function sortGames(games: readonly TournamentGameInput[]): TournamentGameInput[] {
  return [...games].sort((a, b) => {
    if (a.display_order !== b.display_order) return a.display_order - b.display_order;
    return a.id.localeCompare(b.id);
  });
}

export function sortActivePlayers(
  players: readonly TournamentPlayerInput[],
): TournamentPlayerInput[] {
  return players.filter((p) => p.is_active).sort((a, b) => a.id.localeCompare(b.id));
}

export function sortSeededPlayers(
  players: readonly TournamentPlayerInput[],
  seeding: 'random' | 'manual',
  rng: () => number,
): TournamentPlayerInput[] {
  const active = sortActivePlayers(players);
  if (seeding === 'random') {
    return shuffleInPlace([...active], rng);
  }
  return [...active].sort((a, b) => {
    const sa = typeof a.seed === 'number' && Number.isFinite(a.seed) ? a.seed : Number.POSITIVE_INFINITY;
    const sb = typeof b.seed === 'number' && Number.isFinite(b.seed) ? b.seed : Number.POSITIVE_INFINITY;
    if (sa !== sb) return sa - sb;
    const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
      sensitivity: 'base',
    });
    if (nameCmp !== 0) return nameCmp;
    return a.id.localeCompare(b.id);
  });
}

export function extractNormalizedScoring(raw: unknown): NormalizedScoringConfig {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_TABLETOP_TOUR_CONFIG };
  }
  const pick = (key: keyof NormalizedScoringConfig): number => {
    const val = raw[key];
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

export function validateNormalizedScoring(
  raw: Record<string, unknown>,
): { ok: true; scoring: NormalizedScoringConfig } | { ok: false; error: string } {
  const res = validateTabletopTourConfig({
    min_score: raw.min_score,
    max_score: raw.max_score,
    bonus_multiplier: raw.bonus_multiplier,
    bonus_points: raw.bonus_points,
  });
  if (!res.ok) return res;
  return { ok: true, scoring: res.config };
}

export type BalancedTablesResult =
  | { ok: true; tablesCount: number; sizes: number[]; spread: number }
  | { ok: false; issue: FeasibilityIssue };

/**
 * Splits `playerCount` players into the minimum valid number of balanced tables
 * (`c = ceil(x / maxPlayers)`), placing larger tables first (spread 0 or 1).
 */
export function computeBalancedTableSizes(
  playerCount: number,
  game: TournamentGameInput,
): BalancedTablesResult {
  const { min_players: sMin, max_players: pMax, copies, title, id } = game;

  if (playerCount < sMin) {
    const need = sMin - playerCount;
    return {
      ok: false,
      issue: {
        code: 'TOO_FEW_PLAYERS_FOR_GAME',
        tournament_game_id: id,
        message: `"${title}" requires at least ${sMin} players per table, but only ${playerCount} active player${playerCount === 1 ? ' is' : 's are'} in the roster.`,
        suggestion: `Add ${need} more active player${need === 1 ? '' : 's'} or lower "${title}"'s minimum players to ${Math.max(2, playerCount)}.`,
      },
    };
  }

  const tablesCount = Math.ceil(playerCount / pMax);
  const maxCapacity = copies * pMax;
  if (tablesCount > copies) {
    const extraCopies = tablesCount - copies;
    return {
      ok: false,
      issue: {
        code: 'INSUFFICIENT_COPIES',
        tournament_game_id: id,
        message: `"${title}" needs ${tablesCount} tables for ${playerCount} players (max ${pMax}/table), but only ${copies} cop${copies === 1 ? 'y is' : 'ies are'} available (capacity ${maxCapacity}).`,
        suggestion: `Add ${extraCopies} more cop${extraCopies === 1 ? 'y' : 'ies'} of "${title}" (to ${tablesCount}) or reduce active players to ${maxCapacity}.`,
      },
    };
  }

  if (playerCount < tablesCount * sMin) {
    const needToAdd = tablesCount * sMin - playerCount;
    const prevCapacity = (tablesCount - 1) * pMax;
    const dropCount = playerCount - prevCapacity;
    return {
      ok: false,
      issue: {
        code: 'UNEVEN_TABLE_SPLIT',
        tournament_game_id: id,
        message: `${playerCount} active players cannot split evenly into valid tables for "${title}" (${sMin}–${pMax} players/table requires at least ${tablesCount * sMin} players across ${tablesCount} tables).`,
        suggestion:
          prevCapacity >= sMin
            ? `Add ${needToAdd} more player${needToAdd === 1 ? '' : 's'} (to ${playerCount + needToAdd}), remove ${dropCount} player${dropCount === 1 ? '' : 's'} (to ${prevCapacity}), or lower "${title}"'s min players to ${Math.floor(playerCount / tablesCount)}.`
            : `Add ${needToAdd} more player${needToAdd === 1 ? '' : 's'} (to ${playerCount + needToAdd}) or lower "${title}"'s min players to ${Math.floor(playerCount / tablesCount)}.`,
      },
    };
  }

  const base = Math.floor(playerCount / tablesCount);
  const rem = playerCount % tablesCount;
  const sizes: number[] = [];
  for (let t = 0; t < tablesCount; t++) {
    sizes.push(t < rem ? base + 1 : base);
  }
  return {
    ok: true,
    tablesCount,
    sizes,
    spread: rem === 0 ? 0 : 1,
  };
}

function pairPenalty(meetings: number): number {
  if (meetings <= 1) return 0;
  const excess = meetings - 1;
  return excess * excess * excess;
}

export interface OptimizedMultiRoundSeating {
  /** roundTables[roundIndex][tableIndex] = array of player indices (0..numPlayers-1) */
  roundTables: number[][][];
  totalRepeatPairings: number;
  maxPairMeetings: number;
}

/**
 * Multi-start greedy seating + Move-A intra-round table swaps minimizing
 * convex repeat-tablemate penalty E = sum_{u<v} max(0, meet[u][v] - 1)^3.
 * Designed for Single-Game Open heats; runs well under 1 ms for <= 64 players.
 */
export function optimizeIntraRoundSeating(
  numPlayers: number,
  roundTableSizes: readonly (readonly number[])[],
  rng: () => number,
  options: { numStarts?: number; maxEvalsPerStart?: number } = {},
): OptimizedMultiRoundSeating {
  const numRounds = roundTableSizes.length;
  const numStarts = options.numStarts ?? 4;
  const maxEvalsPerStart = options.maxEvalsPerStart ?? 1_500;

  let bestRoundTables: number[][][] | null = null;
  let bestEnergy = Number.POSITIVE_INFINITY;
  let bestMeet: Uint16Array | null = null;

  for (let start = 0; start < numStarts; start++) {
    const meet = new Uint16Array(numPlayers * numPlayers);
    const roundTables: number[][][] = [];
    const playerTableInRound: Int32Array[] = [];

    // Greedy round-by-round construction minimizing immediate repeat meetings.
    for (let r = 0; r < numRounds; r++) {
      const sizes = roundTableSizes[r];
      const numTables = sizes.length;
      const tables: number[][] = sizes.map(() => []);
      const tableOf = new Int32Array(numPlayers);
      const order = Array.from({ length: numPlayers }, (_, idx) => idx);
      shuffleInPlace(order, rng);

      for (let oi = 0; oi < order.length; oi++) {
        const u = order[oi];
        let chosenTable = -1;
        let chosenDelta = Number.POSITIVE_INFINITY;
        const startOffset = Math.floor(rng() * numTables);
        for (let step = 0; step < numTables; step++) {
          const ti = (startOffset + step) % numTables;
          const occ = tables[ti];
          if (occ.length >= sizes[ti]) continue;
          let delta = 0;
          const rowOff = u * numPlayers;
          for (let k = 0; k < occ.length; k++) {
            const c = meet[rowOff + occ[k]];
            delta += pairPenalty(c + 1) - pairPenalty(c);
          }
          if (delta < chosenDelta) {
            chosenDelta = delta;
            chosenTable = ti;
            if (delta === 0) break;
          }
        }
        const occ = tables[chosenTable];
        const rowOff = u * numPlayers;
        for (let k = 0; k < occ.length; k++) {
          const v = occ[k];
          meet[rowOff + v]++;
          meet[v * numPlayers + u]++;
        }
        occ.push(u);
        tableOf[u] = chosenTable;
      }

      roundTables.push(tables);
      playerTableInRound.push(tableOf);
    }

    let energy = 0;
    for (let u = 0; u < numPlayers; u++) {
      const rowOff = u * numPlayers;
      for (let v = u + 1; v < numPlayers; v++) {
        energy += pairPenalty(meet[rowOff + v]);
      }
    }

    // Move-A local search: swap two players across two tables in the same round.
    const swappableRounds: number[] = [];
    for (let r = 0; r < numRounds; r++) {
      if (roundTableSizes[r].length >= 2) swappableRounds.push(r);
    }

    if (energy > 0 && swappableRounds.length > 0) {
      let plateauSteps = 0;
      for (let evals = 0; evals < maxEvalsPerStart && energy > 0; evals++) {
        const r = swappableRounds[Math.floor(rng() * swappableRounds.length)];
        const tables = roundTables[r];
        const tA = Math.floor(rng() * tables.length);
        let tB = Math.floor(rng() * (tables.length - 1));
        if (tB >= tA) tB++;

        const occA = tables[tA];
        const occB = tables[tB];
        const posA = Math.floor(rng() * occA.length);
        const posB = Math.floor(rng() * occB.length);
        const u = occA[posA];
        const v = occB[posB];

        let delta = 0;
        const uOff = u * numPlayers;
        const vOff = v * numPlayers;
        for (let k = 0; k < occA.length; k++) {
          if (k === posA) continue;
          const w = occA[k];
          const cu = meet[uOff + w];
          delta += pairPenalty(cu - 1) - pairPenalty(cu);
          const cv = meet[vOff + w];
          delta += pairPenalty(cv + 1) - pairPenalty(cv);
        }
        for (let k = 0; k < occB.length; k++) {
          if (k === posB) continue;
          const w = occB[k];
          const cv = meet[vOff + w];
          delta += pairPenalty(cv - 1) - pairPenalty(cv);
          const cu = meet[uOff + w];
          delta += pairPenalty(cu + 1) - pairPenalty(cu);
        }

        if (delta < 0 || (delta === 0 && plateauSteps < 40)) {
          if (delta === 0) plateauSteps++;
          else plateauSteps = 0;

          for (let k = 0; k < occA.length; k++) {
            if (k === posA) continue;
            const w = occA[k];
            meet[uOff + w]--;
            meet[w * numPlayers + u]--;
            meet[vOff + w]++;
            meet[w * numPlayers + v]++;
          }
          for (let k = 0; k < occB.length; k++) {
            if (k === posB) continue;
            const w = occB[k];
            meet[vOff + w]--;
            meet[w * numPlayers + v]--;
            meet[uOff + w]++;
            meet[w * numPlayers + u]++;
          }

          occA[posA] = v;
          occB[posB] = u;
          playerTableInRound[r][u] = tB;
          playerTableInRound[r][v] = tA;
          energy += delta;
        }
      }
    }

    if (energy < bestEnergy) {
      bestEnergy = energy;
      bestRoundTables = roundTables;
      bestMeet = meet;
      if (bestEnergy === 0) break;
    }
  }

  let totalRepeatPairings = 0;
  let maxPairMeetings = 0;
  const finalMeet = bestMeet!;
  for (let u = 0; u < numPlayers; u++) {
    const rowOff = u * numPlayers;
    for (let v = u + 1; v < numPlayers; v++) {
      const m = finalMeet[rowOff + v];
      if (m > maxPairMeetings) maxPairMeetings = m;
      if (m > 1) totalRepeatPairings += m - 1;
    }
  }

  return {
    roundTables: bestRoundTables!,
    totalRepeatPairings,
    maxPairMeetings,
  };
}

/**
 * Helper for round-by-round formats: blocks score edits/clears on `roundNumber`
 * if any higher-numbered round already exists.
 */
export function guardDownstreamRounds(
  roundNumber: number,
  rounds: readonly RuntimeRound[],
): { ok: true } | { ok: false; error: string } {
  const later = rounds.find((r) => r.round_number > roundNumber);
  if (!later) return { ok: true };
  const label = later.meta?.label?.trim() || `Round ${later.round_number}`;
  return {
    ok: false,
    error: `${label} has already been generated from these results. Undo ${label} first if you need to change a Round ${roundNumber} score.`,
  };
}
