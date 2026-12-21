import {
  computeStandings,
  DEFAULT_TABLETOP_TOUR_CONFIG,
  normalizeTabletopTourConfig,
  scoreTable as scoreTableNormalized,
  validateTabletopTourConfig,
} from '../scoring';
import type {
  FeasibilityIssue,
  FeasibilityResult,
  GeneratedSchedule,
  ScheduleMetrics,
  ScoreInputEntry,
  ScoringType,
  StandingRow,
  TabletopTourConfig,
  TournamentGameInput,
  TournamentPlayerInput,
} from '../types';
import type {
  ScheduleGenerationResult,
  StandingsComputationInput,
  TournamentFormatPlugin,
} from './types';

const INF = 0x3fffffff;
const MAX_BNB_NODES = 15_000;
const PHASE3_NUM_STARTS = 4;
const PHASE3_MAX_EVALS_PER_START = 5_500;
const PHASE3_MAX_PLATEAU_STEPS = 65;

interface HeadcountOption {
  m: number;
  copies: number;
  spread: number;
}

interface GameModel {
  game: TournamentGameInput;
  options: HeadcountOption[];
  optionByM: Array<HeadcountOption | undefined>;
  maxM: number;
  dpMinPeak: Int32Array;
  dpMinSess: Int32Array;
  dpAtMinPeak: Int32Array;
  minPeak: number;
  minSessAtMinPeakScore: number;
  optimalColumn: number[];
}

interface MatrixSolution {
  matrix: number[][]; // [round][gameIndex]
  peakCopies: number;
  totalSessions: number;
  totalSpread: number;
  peakPerGame: number[];
}

function pickSeed(seed?: number): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (Math.trunc(seed) >>> 0) & 0x7fffffff;
  }
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] >>> 0) & 0x7fffffff;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function sortGames(games: readonly TournamentGameInput[]): TournamentGameInput[] {
  return [...games].sort((a, b) => {
    if (a.display_order !== b.display_order) return a.display_order - b.display_order;
    return a.id.localeCompare(b.id);
  });
}

function sortActivePlayers(players: readonly TournamentPlayerInput[]): TournamentPlayerInput[] {
  return players
    .filter((p) => p.is_active)
    .sort((a, b) => a.id.localeCompare(b.id));
}

function buildGameModel(game: TournamentGameInput, n: number, x: number): GameModel {
  const sMin = game.min_players;
  const pMax = game.max_players;
  const kCopies = game.copies;

  const options: HeadcountOption[] = [{ m: 0, copies: 0, spread: 0 }];
  const optionByM = new Array<HeadcountOption | undefined>(x + 1);
  optionByM[0] = options[0];

  const upper = Math.min(x, pMax * kCopies);
  for (let m = sMin; m <= upper; m++) {
    const c = Math.ceil(m / pMax);
    if (c <= kCopies && m >= c * sMin) {
      const opt: HeadcountOption = {
        m,
        copies: c,
        spread: m % c === 0 ? 0 : 1,
      };
      options.push(opt);
      optionByM[m] = opt;
    }
  }

  const maxM = options[options.length - 1].m;
  const W = x + 1;
  const B = n * n + 1;
  const size = (n + 1) * W;

  const dpMinPeak = new Int32Array(size);
  const dpMinSess = new Int32Array(size);
  dpMinPeak.fill(INF);
  dpMinSess.fill(INF);
  dpMinPeak[0] = 0;
  dpMinSess[0] = 0;

  for (let r = 1; r <= n; r++) {
    const rowOff = r * W;
    const prevOff = (r - 1) * W;
    for (let s = 0; s <= x; s++) {
      let bestPeak = INF;
      let bestSess = INF;
      for (let oi = 0; oi < options.length; oi++) {
        const opt = options[oi];
        if (opt.m > s) break;
        const pIdx = prevOff + (s - opt.m);
        const prevPeak = dpMinPeak[pIdx];
        if (prevPeak === INF) continue;
        const candPeak = opt.copies > prevPeak ? opt.copies : prevPeak;
        if (candPeak < bestPeak) bestPeak = candPeak;
        const candSess = dpMinSess[pIdx] + opt.copies * B + opt.spread;
        if (candSess < bestSess) bestSess = candSess;
      }
      dpMinPeak[rowOff + s] = bestPeak;
      dpMinSess[rowOff + s] = bestSess;
    }
  }

  const minPeak = dpMinPeak[n * W + x];
  const dpAtMinPeak = new Int32Array(size);
  dpAtMinPeak.fill(INF);
  let optimalColumn: number[] = [];

  if (minPeak < INF) {
    const parentM = new Int32Array(size);
    parentM.fill(-1);
    dpAtMinPeak[0] = 0;

    for (let r = 1; r <= n; r++) {
      const rowOff = r * W;
      const prevOff = (r - 1) * W;
      for (let s = 0; s <= x; s++) {
        let bestScore = INF;
        let chosenM = -1;
        for (let oi = 0; oi < options.length; oi++) {
          const opt = options[oi];
          if (opt.m > s) break;
          if (opt.copies > minPeak) continue;
          const prevScore = dpAtMinPeak[prevOff + (s - opt.m)];
          if (prevScore === INF) continue;
          const candScore = prevScore + opt.copies * B + opt.spread;
          if (candScore < bestScore) {
            bestScore = candScore;
            chosenM = opt.m;
          }
        }
        dpAtMinPeak[rowOff + s] = bestScore;
        parentM[rowOff + s] = chosenM;
      }
    }

    // Backtrack an exact single-column optimal vector.
    optimalColumn = new Array<number>(n);
    let rem = x;
    for (let r = n; r >= 1; r--) {
      const m = parentM[r * W + rem];
      optimalColumn[r - 1] = m;
      rem -= m;
    }
    optimalColumn.sort((a, b) => b - a);
  }

  return {
    game,
    options,
    optionByM,
    maxM,
    dpMinPeak,
    dpMinSess,
    dpAtMinPeak,
    minPeak,
    minSessAtMinPeakScore: minPeak < INF ? dpAtMinPeak[n * W + x] : INF,
    optimalColumn,
  };
}

function evaluateMatrix(matrix: number[][], models: readonly GameModel[]): MatrixSolution {
  const n = models.length;
  let peakCopies = 0;
  let totalSessions = 0;
  let totalSpread = 0;
  const peakPerGame = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    let colPeak = 0;
    const lookup = models[i].optionByM;
    for (let r = 0; r < n; r++) {
      const opt = lookup[matrix[r][i]]!;
      if (opt.copies > colPeak) colPeak = opt.copies;
      totalSessions += opt.copies;
      totalSpread += opt.spread;
    }
    peakPerGame[i] = colPeak;
    peakCopies += colPeak;
  }

  return { matrix, peakCopies, totalSessions, totalSpread, peakPerGame };
}

function isStrictlyBetterCost(
  peakA: number,
  sessA: number,
  spreadA: number,
  peakB: number,
  sessB: number,
  spreadB: number,
): boolean {
  if (peakA !== peakB) return peakA < peakB;
  if (sessA !== sessB) return sessA < sessB;
  return spreadA < spreadB;
}

function cloneMatrix(matrix: number[][]): number[][] {
  return matrix.map((row) => [...row]);
}

/**
 * Improves a valid headcount matrix using 2x2 alternating-rectangle moves
 * that preserve all row sums and all column sums simultaneously.
 */
function polishMatrix2x2(
  matrix: number[][],
  models: readonly GameModel[],
): MatrixSolution {
  const n = models.length;
  const colPeak = new Array<number>(n);
  const colSess = new Array<number>(n);
  const colSpread = new Array<number>(n);

  const recomputeCol = (c: number): [number, number, number] => {
    let pk = 0;
    let ss = 0;
    let sp = 0;
    const lookup = models[c].optionByM;
    for (let r = 0; r < n; r++) {
      const opt = lookup[matrix[r][c]]!;
      if (opt.copies > pk) pk = opt.copies;
      ss += opt.copies;
      sp += opt.spread;
    }
    return [pk, ss, sp];
  };

  for (let c = 0; c < n; c++) {
    const [pk, ss, sp] = recomputeCol(c);
    colPeak[c] = pk;
    colSess[c] = ss;
    colSpread[c] = sp;
  }

  for (let pass = 0; pass < 100; pass++) {
    let improved = false;

    for (let c1 = 0; c1 < n; c1++) {
      for (let c2 = c1 + 1; c2 < n; c2++) {
        const opts1 = models[c1].options;
        const lookup1 = models[c1].optionByM;
        const lookup2 = models[c2].optionByM;

        for (let r1 = 0; r1 < n; r1++) {
          for (let r2 = r1 + 1; r2 < n; r2++) {
            const oldA1 = matrix[r1][c1];
            const oldA2 = matrix[r2][c1];
            const oldB1 = matrix[r1][c2];
            const oldB2 = matrix[r2][c2];

            const sumC1 = oldA1 + oldA2;
            const sumC2 = oldB1 + oldB2;
            const sumR1 = oldA1 + oldB1;

            const oldPeak = colPeak[c1] + colPeak[c2];
            const oldSess = colSess[c1] + colSess[c2];
            const oldSpread = colSpread[c1] + colSpread[c2];

            let bestCand: [number, number, number, number] | null = null;
            let bestPeak = oldPeak;
            let bestSess = oldSess;
            let bestSpread = oldSpread;
            let bestStats1: [number, number, number] | null = null;
            let bestStats2: [number, number, number] | null = null;

            for (let oi = 0; oi < opts1.length; oi++) {
              const a1 = opts1[oi].m;
              if (a1 === oldA1) continue;
              const a2 = sumC1 - a1;
              if (a2 < 0 || a2 >= lookup1.length || !lookup1[a2]) continue;
              const b1 = sumR1 - a1;
              if (b1 < 0 || b1 >= lookup2.length || !lookup2[b1]) continue;
              const b2 = sumC2 - b1;
              if (b2 < 0 || b2 >= lookup2.length || !lookup2[b2]) continue;

              matrix[r1][c1] = a1;
              matrix[r2][c1] = a2;
              matrix[r1][c2] = b1;
              matrix[r2][c2] = b2;

              const st1 = recomputeCol(c1);
              const st2 = recomputeCol(c2);
              const candPeak = st1[0] + st2[0];
              const candSess = st1[1] + st2[1];
              const candSpread = st1[2] + st2[2];

              if (
                isStrictlyBetterCost(
                  candPeak,
                  candSess,
                  candSpread,
                  bestPeak,
                  bestSess,
                  bestSpread,
                )
              ) {
                bestPeak = candPeak;
                bestSess = candSess;
                bestSpread = candSpread;
                bestCand = [a1, a2, b1, b2];
                bestStats1 = st1;
                bestStats2 = st2;
              }
            }

            if (bestCand && bestStats1 && bestStats2) {
              matrix[r1][c1] = bestCand[0];
              matrix[r2][c1] = bestCand[1];
              matrix[r1][c2] = bestCand[2];
              matrix[r2][c2] = bestCand[3];
              colPeak[c1] = bestStats1[0];
              colSess[c1] = bestStats1[1];
              colSpread[c1] = bestStats1[2];
              colPeak[c2] = bestStats2[0];
              colSess[c2] = bestStats2[1];
              colSpread[c2] = bestStats2[2];
              improved = true;
            } else {
              matrix[r1][c1] = oldA1;
              matrix[r2][c1] = oldA2;
              matrix[r1][c2] = oldB1;
              matrix[r2][c2] = oldB2;
            }
          }
        }
      }
    }

    if (!improved) break;
  }

  return evaluateMatrix(matrix, models);
}

/**
 * Fast constructive + row-balance + 2x2 local-search solver.
 * Serves both as an instant incumbent generator for Branch-and-Bound
 * and as a scalable fallback for large heterogeneous instances.
 */
function heuristicSolveMatrix(
  models: readonly GameModel[],
  n: number,
  x: number,
): MatrixSolution | null {
  // Deterministic local PRNG so Phase 1 is reproducible independent of seating seed.
  const rng = createMulberry32(0x9e3779b9 ^ (n * 1009 + x * 97));
  const gameOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    const colA = models[a].optimalColumn;
    const colB = models[b].optimalColumn;
    const spanA = colA[0] - colA[n - 1];
    const spanB = colB[0] - colB[n - 1];
    if (spanB !== spanA) return spanB - spanA;
    return models[a].options.length - models[b].options.length;
  });

  const buildInitial = (randomizeTies: boolean): { matrix: number[][]; rowSum: number[] } => {
    const matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const rowSum = new Array<number>(n).fill(0);
    const order = randomizeTies ? shuffleInPlace([...gameOrder], rng) : gameOrder;

    for (const gi of order) {
      const col = models[gi].optimalColumn;
      const rowsByLoad = Array.from({ length: n }, (_, r) => r);
      if (randomizeTies) shuffleInPlace(rowsByLoad, rng);
      rowsByLoad.sort((a, b) => rowSum[a] - rowSum[b]);
      for (let k = 0; k < n; k++) {
        const r = rowsByLoad[k];
        matrix[r][gi] = col[k];
        rowSum[r] += col[k];
      }
    }
    return { matrix, rowSum };
  };

  const totalImbalance = (rowSum: readonly number[]): number => {
    let sum = 0;
    for (let r = 0; r < n; r++) sum += Math.abs(rowSum[r] - x);
    return sum;
  };

  const balanceWithinColumns = (matrix: number[][], rowSum: number[]): number => {
    let imb = totalImbalance(rowSum);
    for (let iter = 0; iter < 64 && imb > 0; iter++) {
      let bestDelta = 0;
      let bestR1 = -1;
      let bestR2 = -1;
      let bestCol = -1;

      for (let r1 = 0; r1 < n; r1++) {
        if (rowSum[r1] <= x) continue;
        for (let r2 = 0; r2 < n; r2++) {
          if (rowSum[r2] >= x) continue;
          const oldErr = Math.abs(rowSum[r1] - x) + Math.abs(rowSum[r2] - x);
          for (let c = 0; c < n; c++) {
            const diff = matrix[r1][c] - matrix[r2][c];
            if (diff <= 0) continue;
            const newErr =
              Math.abs(rowSum[r1] - diff - x) + Math.abs(rowSum[r2] + diff - x);
            const delta = newErr - oldErr;
            if (delta < bestDelta) {
              bestDelta = delta;
              bestR1 = r1;
              bestR2 = r2;
              bestCol = c;
            }
          }
        }
      }

      if (bestDelta < 0) {
        const tmp = matrix[bestR1][bestCol];
        matrix[bestR1][bestCol] = matrix[bestR2][bestCol];
        matrix[bestR2][bestCol] = tmp;
        const diff = tmp - matrix[bestR1][bestCol];
        rowSum[bestR1] -= diff;
        rowSum[bestR2] += diff;
        imb += bestDelta;
      } else {
        break;
      }
    }
    return imb;
  };

  let bestValid: MatrixSolution | null = null;

  for (let restart = 0; restart < 6; restart++) {
    const { matrix, rowSum } = buildInitial(restart > 0);
    let imb = balanceWithinColumns(matrix, rowSum);

    if (imb === 0) {
      // Every column still equals its single-column DP optimum -> globally optimal!
      return evaluateMatrix(matrix, models);
    }

    // Column-sum-preserving 2-entry moves to drive imbalance to 0.
    for (let step = 0; step < 300 && imb > 0; step++) {
      let bestMove: {
        rHi: number;
        rLo: number;
        c: number;
        a: number;
        b: number;
        deltaImb: number;
        cost: number;
      } | null = null;

      for (let rHi = 0; rHi < n; rHi++) {
        if (rowSum[rHi] <= x) continue;
        for (let rLo = 0; rLo < n; rLo++) {
          if (rowSum[rLo] >= x) continue;
          const oldErr = Math.abs(rowSum[rHi] - x) + Math.abs(rowSum[rLo] - x);

          for (let c = 0; c < n; c++) {
            const oldHi = matrix[rHi][c];
            const oldLo = matrix[rLo][c];
            const pairSum = oldHi + oldLo;
            const opts = models[c].options;
            const lookup = models[c].optionByM;

            for (let oi = 0; oi < opts.length; oi++) {
              const a = opts[oi].m;
              if (a === oldHi || a > pairSum) continue;
              const b = pairSum - a;
              if (b >= lookup.length) continue;
              const optB = lookup[b];
              if (!optB) continue;

              const shift = oldHi - a;
              const newErr =
                Math.abs(rowSum[rHi] - shift - x) + Math.abs(rowSum[rLo] + shift - x);
              const deltaImb = newErr - oldErr;
              if (deltaImb >= 0) continue;

              const optA = opts[oi];
              const cost =
                Math.max(optA.copies, optB.copies) * 1000 +
                (optA.copies + optB.copies) * 10 +
                (optA.spread + optB.spread);

              if (
                !bestMove ||
                deltaImb < bestMove.deltaImb ||
                (deltaImb === bestMove.deltaImb && cost < bestMove.cost)
              ) {
                bestMove = { rHi, rLo, c, a, b, deltaImb, cost };
              }
            }
          }
        }
      }

      if (bestMove) {
        const shift = matrix[bestMove.rHi][bestMove.c] - bestMove.a;
        matrix[bestMove.rHi][bestMove.c] = bestMove.a;
        matrix[bestMove.rLo][bestMove.c] = bestMove.b;
        rowSum[bestMove.rHi] -= shift;
        rowSum[bestMove.rLo] += shift;
        imb += bestMove.deltaImb;
      } else {
        // Escape local minimum with a random valid column-sum-preserving 2-entry tweak.
        const c = Math.floor(rng() * n);
        const r1 = Math.floor(rng() * n);
        let r2 = Math.floor(rng() * (n - 1));
        if (r2 >= r1) r2++;
        const pairSum = matrix[r1][c] + matrix[r2][c];
        const opts = models[c].options;
        const lookup = models[c].optionByM;
        const cands: Array<[number, number]> = [];
        for (let oi = 0; oi < opts.length; oi++) {
          const a = opts[oi].m;
          if (a === matrix[r1][c] || a > pairSum) continue;
          const b = pairSum - a;
          if (b < lookup.length && lookup[b]) cands.push([a, b]);
        }
        if (cands.length > 0) {
          const [a, b] = cands[Math.floor(rng() * cands.length)];
          const shift = matrix[r1][c] - a;
          matrix[r1][c] = a;
          matrix[r2][c] = b;
          rowSum[r1] -= shift;
          rowSum[r2] += shift;
          imb = totalImbalance(rowSum);
        }
      }
    }

    if (imb === 0) {
      const polished = polishMatrix2x2(matrix, models);
      if (
        !bestValid ||
        isStrictlyBetterCost(
          polished.peakCopies,
          polished.totalSessions,
          polished.totalSpread,
          bestValid.peakCopies,
          bestValid.totalSessions,
          bestValid.totalSpread,
        )
      ) {
        bestValid = polished;
      }
    }
  }

  return bestValid;
}

/**
 * Phase 1: Computes an optimal n x n headcount matrix M with row sums = x,
 * column sums = x, and M[r][i] in V_i, lexicographically minimizing:
 *   1. peakCopies   = sum_i max_r copies(M[r][i])
 *   2. totalSessions = sum_{r,i} copies(M[r][i])
 *   3. totalSpread  = sum_{r,i} spread(M[r][i])
 */
function solveHeadcountMatrix(
  models: readonly GameModel[],
  n: number,
  x: number,
): MatrixSolution | null {
  if (n === 1) {
    if (!models[0].optionByM[x]) return null;
    return evaluateMatrix([[x]], models);
  }

  // Uniform fast path: when every game has identical (min, max, copies),
  // a circulant matrix of the exact DP-optimal single column hits the exact
  // theoretical global lower bound in O(n^2).
  const g0 = models[0].game;
  const allIdentical = models.every(
    (m) =>
      m.game.min_players === g0.min_players &&
      m.game.max_players === g0.max_players &&
      m.game.copies === g0.copies,
  );
  if (allIdentical) {
    const vec = models[0].optimalColumn;
    const matrix = Array.from({ length: n }, (_, r) =>
      Array.from({ length: n }, (_, i) => vec[(r + i) % n]),
    );
    return evaluateMatrix(matrix, models);
  }

  const W = x + 1;
  const B = n * n + 1;

  // Global theoretical lower bound across all columns independently.
  let globalMinPeak = 0;
  let globalMinSessSpread = 0;
  for (let i = 0; i < n; i++) {
    globalMinPeak += models[i].minPeak;
    globalMinSessSpread += models[i].minSessAtMinPeakScore;
  }

  // Stage 3: Fast constructive + 2x2 heuristic incumbent.
  let bestSol = heuristicSolveMatrix(models, n, x);
  if (
    bestSol &&
    bestSol.peakCopies === globalMinPeak &&
    bestSol.totalSessions * B + bestSol.totalSpread === globalMinSessSpread
  ) {
    return bestSol;
  }

  // Stage 4: Exact Symmetry-Broken Branch-and-Bound with strict 15,000-node budget.
  // Order most-constrained game first.
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    if (models[a].options.length !== models[b].options.length) {
      return models[a].options.length - models[b].options.length;
    }
    const capA = models[a].game.max_players * models[a].game.copies;
    const capB = models[b].game.max_players * models[b].game.copies;
    if (capA !== capB) return capA - capB;
    if (models[b].minPeak !== models[a].minPeak) return models[b].minPeak - models[a].minPeak;
    return a - b;
  });

  const ordModels = order.map((origIdx) => models[origIdx]);

  // Suffix row-sum reachability & suffix lower bounds.
  const suffixCanRowSum: Uint8Array[] = Array.from({ length: n + 1 }, () => new Uint8Array(x + 1));
  suffixCanRowSum[n][0] = 1;
  const suffixMaxRow = new Int32Array(n + 1);
  const suffixMinPeak = new Int32Array(n + 1);
  const suffixAtMinPeakScore = new Int32Array(n + 1);

  for (let idx = n - 1; idx >= 0; idx--) {
    const model = ordModels[idx];
    suffixMaxRow[idx] = suffixMaxRow[idx + 1] + model.maxM;
    suffixMinPeak[idx] = suffixMinPeak[idx + 1] + model.minPeak;
    suffixAtMinPeakScore[idx] =
      suffixAtMinPeakScore[idx + 1] + model.minSessAtMinPeakScore;

    const nextReach = suffixCanRowSum[idx + 1];
    const curReach = suffixCanRowSum[idx];
    const opts = model.options;
    for (let s = 0; s <= x; s++) {
      if (!nextReach[s]) continue;
      for (let oi = 0; oi < opts.length; oi++) {
        const ns = s + opts[oi].m;
        if (ns > x) break;
        curReach[ns] = 1;
      }
    }
  }

  // If x itself cannot be formed by a single row across all games, impossible.
  if (!suffixCanRowSum[0][x]) {
    return null;
  }

  // Order candidates per column to find optimal solutions rapidly.
  const orderedCandidates: HeadcountOption[][] = ordModels.map((model) => {
    const minPk = model.minPeak;
    return [...model.options].sort((a, b) => {
      const aWithinMinPk = a.copies <= minPk ? 0 : 1;
      const bWithinMinPk = b.copies <= minPk ? 0 : 1;
      if (aWithinMinPk !== bWithinMinPk) return aWithinMinPk - bWithinMinPk;
      // Prefer dense non-zero packing (lower copies per player), with 0 tried after full tables.
      const effA = a.m === 0 ? 0.5 : a.copies / a.m;
      const effB = b.m === 0 ? 0.5 : b.copies / b.m;
      if (Math.abs(effA - effB) > 1e-9) return effA - effB;
      if (a.spread !== b.spread) return a.spread - b.spread;
      return b.m - a.m;
    });
  });

  let bestPeak = bestSol ? bestSol.peakCopies : INF;
  let bestSessSpread = bestSol ? bestSol.totalSessions * B + bestSol.totalSpread : INF;
  let bestMatrix: number[][] | null = bestSol ? cloneMatrix(bestSol.matrix) : null;

  const curMatrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const remRow = new Int32Array(n);
  remRow.fill(x);
  const symPrev: Int32Array[] = Array.from({ length: n }, () => new Int32Array(n));

  const prepareColSymmetry = (idx: number): void => {
    const sp = symPrev[idx];
    for (let r = 0; r < n; r++) {
      let prev = -1;
      for (let p = r - 1; p >= 0; p--) {
        if (remRow[p] === remRow[r]) {
          prev = p;
          break;
        }
      }
      sp[r] = prev;
    }
  };

  prepareColSymmetry(0);

  let nodes = 0;
  let foundGlobalOpt = false;
  const lastModel = ordModels[n - 1];

  const dfs = (
    idx: number,
    r: number,
    colSum: number,
    colPeak: number,
    colSess: number,
    colSpread: number,
    curPeak: number,
    curSess: number,
    curSpread: number,
  ): void => {
    if (foundGlobalOpt || ++nodes > MAX_BNB_NODES) return;

    // Last column is completely forced by remaining row sums.
    if (idx === n - 1) {
      let lastPeak = 0;
      let lastSess = 0;
      let lastSpread = 0;
      const lookup = lastModel.optionByM;
      for (let rr = 0; rr < n; rr++) {
        const m = remRow[rr];
        const opt = lookup[m];
        if (!opt) return;
        if (opt.copies > lastPeak) lastPeak = opt.copies;
        lastSess += opt.copies;
        lastSpread += opt.spread;
      }

      const totalPeak = curPeak + lastPeak;
      const totalSessSpread = (curSess + lastSess) * B + (curSpread + lastSpread);
      if (
        totalPeak < bestPeak ||
        (totalPeak === bestPeak && totalSessSpread < bestSessSpread)
      ) {
        bestPeak = totalPeak;
        bestSessSpread = totalSessSpread;
        const decoded = Array.from({ length: n }, () => new Array<number>(n).fill(0));
        for (let rr = 0; rr < n; rr++) {
          for (let c = 0; c < n - 1; c++) {
            decoded[rr][order[c]] = curMatrix[rr][c];
          }
          decoded[rr][order[n - 1]] = remRow[rr];
        }
        bestMatrix = decoded;

        if (bestPeak === globalMinPeak && bestSessSpread === globalMinSessSpread) {
          foundGlobalOpt = true;
        }
      }
      return;
    }

    // Finished filling column `idx`: advance to `idx + 1`.
    if (r === n) {
      prepareColSymmetry(idx + 1);
      dfs(
        idx + 1,
        0,
        0,
        0,
        0,
        0,
        curPeak + colPeak,
        curSess + colSess,
        curSpread + colSpread,
      );
      return;
    }

    const model = ordModels[idx];
    const remR = n - r;
    const remP = x - colSum;
    const nextSuffixMax = suffixMaxRow[idx + 1];
    const nextSuffixCan = suffixCanRowSum[idx + 1];
    const nextSuffixPeak = suffixMinPeak[idx + 1];
    const nextSuffixScore = suffixAtMinPeakScore[idx + 1];
    const sp = symPrev[idx][r];
    const upperSym = sp === -1 ? x : curMatrix[sp][idx];

    // Last row of column `idx` is forced to `m = remP`.
    if (r === n - 1) {
      if (remP > upperSym || remP > remRow[r]) return;
      const opt = model.optionByM[remP];
      if (!opt) return;
      const nextRem = remRow[r] - remP;
      if (nextRem > nextSuffixMax || !nextSuffixCan[nextRem]) return;

      const finalColPeak = opt.copies > colPeak ? opt.copies : colPeak;
      const lbPeak = curPeak + finalColPeak + nextSuffixPeak;
      if (lbPeak > bestPeak) return;
      if (lbPeak === bestPeak) {
        const lbScore =
          (curSess + colSess + opt.copies) * B +
          (curSpread + colSpread + opt.spread) +
          nextSuffixScore;
        if (lbScore >= bestSessSpread) return;
      }

      curMatrix[r][idx] = remP;
      remRow[r] = nextRem;
      dfs(
        idx,
        n,
        x,
        finalColPeak,
        colSess + opt.copies,
        colSpread + opt.spread,
        curPeak,
        curSess,
        curSpread,
      );
      remRow[r] = nextRem + remP;
      return;
    }

    const cands = orderedCandidates[idx];
    const childRemR = remR - 1;
    const childRowOff = childRemR * W;
    const dpMinPk = model.dpMinPeak;
    const dpAtMin = model.dpAtMinPeak;
    const dpAnySess = model.dpMinSess;
    const rowAvail = remRow[r];

    for (let ci = 0; ci < cands.length; ci++) {
      const opt = cands[ci];
      const m = opt.m;
      if (m > remP || m > upperSym || m > rowAvail) continue;

      const nextRem = rowAvail - m;
      if (nextRem > nextSuffixMax || !nextSuffixCan[nextRem]) continue;

      const childIdx = childRowOff + (remP - m);
      const childMinPeak = dpMinPk[childIdx];
      if (childMinPeak === INF) continue;

      const nextColPeak = opt.copies > colPeak ? opt.copies : colPeak;
      const estColPeak = nextColPeak > childMinPeak ? nextColPeak : childMinPeak;
      const lbPeak = curPeak + estColPeak + nextSuffixPeak;
      if (lbPeak > bestPeak) continue;

      if (lbPeak === bestPeak) {
        const remColScore =
          estColPeak === model.minPeak ? dpAtMin[childIdx] : dpAnySess[childIdx];
        const lbScore =
          (curSess + colSess + opt.copies) * B +
          (curSpread + colSpread + opt.spread) +
          remColScore +
          nextSuffixScore;
        if (lbScore >= bestSessSpread) continue;
      }

      curMatrix[r][idx] = m;
      remRow[r] = nextRem;
      dfs(
        idx,
        r + 1,
        colSum + m,
        nextColPeak,
        colSess + opt.copies,
        colSpread + opt.spread,
        curPeak,
        curSess,
        curSpread,
      );
      remRow[r] = rowAvail;
      if (foundGlobalOpt || nodes > MAX_BNB_NODES) return;
    }
  };

  dfs(0, 0, 0, 0, 0, 0, 0, 0, 0);

  if (!bestMatrix) return null;
  return evaluateMatrix(bestMatrix, models);
}

interface TableLayout {
  tableNumber: number; // 1-based physical table number
  round: number; // 0-based round index
  game: number; // 0-based game index
  copyNumber: number; // 1-based copy index
  capacity: number; // exact required player count
}

function buildTableLayouts(
  solution: MatrixSolution,
  models: readonly GameModel[],
): {
  layouts: TableLayout[];
  roundGameTables: number[][][]; // [round][game] -> array of layout indices
} {
  const n = models.length;
  const gameBaseTable = new Array<number>(n);
  let nextTableNumber = 1;
  for (let i = 0; i < n; i++) {
    gameBaseTable[i] = nextTableNumber;
    nextTableNumber += solution.peakPerGame[i];
  }

  const layouts: TableLayout[] = [];
  const roundGameTables: number[][][] = Array.from({ length: n }, () =>
    Array.from({ length: n }, () => []),
  );

  for (let r = 0; r < n; r++) {
    for (let i = 0; i < n; i++) {
      const m = solution.matrix[r][i];
      if (m === 0) continue;
      const copies = models[i].optionByM[m]!.copies;
      const baseSize = Math.floor(m / copies);
      const extras = m % copies;
      for (let c = 0; c < copies; c++) {
        const layoutIdx = layouts.length;
        layouts.push({
          tableNumber: gameBaseTable[i] + c,
          round: r,
          game: i,
          copyNumber: c + 1,
          capacity: baseSize + (c < extras ? 1 : 0),
        });
        roundGameTables[r][i].push(layoutIdx);
      }
    }
  }

  return { layouts, roundGameTables };
}

interface FlowEdge {
  to: number;
  rev: number;
  cap: number;
  origCap: number;
  cost: number;
}

/**
 * Phase 2A helper: computes an n x n integer matrix A[r][g] (number of
 * community hosts playing game g in round r) with row sums = numHosts,
 * column sums = numHosts, and 0 <= A[r][g] <= M[r][g], provably minimizing
 * the total host-host co-seating pairs sum_{r,g} minPairCost(A[r][g], c_{r,g})
 * via successive shortest augmenting paths with Johnson potentials.
 *
 * Among tied globally optimal host distributions, a tiny strictly subordinate
 * secondary cost prefers spreading hosts across distinct games in each round.
 */
function solveHostMatrix(
  matrix: number[][],
  roundGameTables: number[][][],
  n: number,
  numHosts: number,
  rng: () => number,
): number[][] {
  if (n === 1) {
    return [[numHosts]];
  }

  const V = 2 * n + 2;
  const SRC = 0;
  const SNK = 2 * n + 1;
  const adj: FlowEdge[][] = Array.from({ length: V }, () => []);

  const addEdge = (u: number, v: number, cap: number, cost: number): void => {
    const fwdIdx = adj[u].length;
    const revIdx = adj[v].length;
    adj[u].push({ to: v, rev: revIdx, cap, origCap: cap, cost });
    adj[v].push({ to: u, rev: fwdIdx, cap: 0, origCap: 0, cost: -cost });
  };

  // Strict lexicographic scale: sum of secondary +1 costs across all n*numHosts
  // units of flow is <= n*numHosts < primaryWeight, so primary host-collision
  // optimality can never be overridden.
  const primaryWeight = n * numHosts + 1;

  const roundOrder = shuffleInPlace(
    Array.from({ length: n }, (_, r) => r),
    rng,
  );
  const gameOrder = Array.from({ length: n }, (_, g) => g);

  for (let ri = 0; ri < n; ri++) {
    const r = roundOrder[ri];
    addEdge(SRC, 1 + r, numHosts, 0);
  }

  for (let ri = 0; ri < n; ri++) {
    const r = roundOrder[ri];
    shuffleInPlace(gameOrder, rng);
    const u = 1 + r;
    for (let gi = 0; gi < n; gi++) {
      const g = gameOrder[gi];
      const m = Math.min(matrix[r][g], numHosts);
      if (m <= 0) continue;
      const c = roundGameTables[r][g].length;
      const v = 1 + n + g;

      // Tier 0 (0 table collisions): 1st host in (r, g) has cost 0;
      // remaining tier-0 hosts (2..min(c, m)) have secondary cost 1 so ties
      // naturally spread hosts across distinct games in each round.
      const tier0Cap = Math.min(c, m);
      addEdge(u, v, 1, 0);
      if (tier0Cap > 1) {
        addEdge(u, v, tier0Cap - 1, 1);
      }

      // Higher tiers q >= 1: each additional host beyond q*c adds q pairs.
      let rem = m - tier0Cap;
      let tier = 1;
      while (rem > 0) {
        const cap = Math.min(c, rem);
        addEdge(u, v, cap, tier * primaryWeight + 1);
        rem -= cap;
        tier++;
      }
    }
  }

  shuffleInPlace(gameOrder, rng);
  for (let gi = 0; gi < n; gi++) {
    const g = gameOrder[gi];
    addEdge(1 + n + g, SNK, numHosts, 0);
  }

  const targetFlow = n * numHosts;
  const pot = new Float64Array(V);
  const dist = new Float64Array(V);
  const parentNode = new Int32Array(V);
  const parentEdge = new Int32Array(V);
  const visited = new Uint8Array(V);
  let flow = 0;

  while (flow < targetFlow) {
    dist.fill(Number.POSITIVE_INFINITY);
    visited.fill(0);
    dist[SRC] = 0;

    for (let iter = 0; iter < V; iter++) {
      let u = -1;
      let bestD = Number.POSITIVE_INFINITY;
      for (let v = 0; v < V; v++) {
        if (!visited[v] && dist[v] < bestD) {
          bestD = dist[v];
          u = v;
        }
      }
      if (u === -1) break;
      visited[u] = 1;

      const edges = adj[u];
      const pu = pot[u];
      for (let ei = 0; ei < edges.length; ei++) {
        const e = edges[ei];
        if (e.cap <= 0) continue;
        const nd = bestD + e.cost + pu - pot[e.to];
        if (nd < dist[e.to]) {
          dist[e.to] = nd;
          parentNode[e.to] = u;
          parentEdge[e.to] = ei;
        }
      }
    }

    if (!Number.isFinite(dist[SNK])) {
      throw new Error('Host distribution flow invariant violated');
    }

    for (let v = 0; v < V; v++) {
      if (Number.isFinite(dist[v])) {
        pot[v] += dist[v];
      }
    }

    let add = targetFlow - flow;
    for (let v = SNK; v !== SRC; v = parentNode[v]) {
      const e = adj[parentNode[v]][parentEdge[v]];
      if (e.cap < add) add = e.cap;
    }

    for (let v = SNK; v !== SRC; v = parentNode[v]) {
      const p = parentNode[v];
      const ei = parentEdge[v];
      const e = adj[p][ei];
      e.cap -= add;
      adj[v][e.rev].cap += add;
    }

    flow += add;
  }

  const hostMatrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let r = 0; r < n; r++) {
    const edges = adj[1 + r];
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      if (e.to >= 1 + n && e.to < SNK && e.origCap > 0) {
        hostMatrix[r][e.to - (1 + n)] += e.origCap - e.cap;
      }
    }
  }

  return hostMatrix;
}

/**
 * Exact Kőnig bipartite matching decomposition for a subset of players
 * corresponding to a d-regular bipartite multigraph matrix (d = playerIndices.length).
 * Writes playerGame[u * n + r] = game index assigned to player u in round r.
 */
function konigDecomposeSubset(
  matrix: number[][],
  n: number,
  playerIndices: readonly number[],
  playerGame: Int16Array,
  rng: () => number,
): void {
  const count = playerIndices.length;
  if (count === 0) return;

  const rem = matrix.map((row) => Int16Array.from(row));
  const matchGame = new Int16Array(n);
  const matchRound = new Int16Array(n);
  const visited = new Uint8Array(n);
  const roundOrder = Array.from({ length: n }, (_, r) => r);
  const gameOrders = Array.from({ length: n }, () => Array.from({ length: n }, (_, g) => g));

  const tryAugment = (r: number): boolean => {
    const gOrder = gameOrders[r];
    for (let gi = 0; gi < n; gi++) {
      const g = gOrder[gi];
      if (rem[r][g] <= 0 || visited[g]) continue;
      visited[g] = 1;
      if (matchGame[g] === -1 || tryAugment(matchGame[g])) {
        matchGame[g] = r;
        matchRound[r] = g;
        return true;
      }
    }
    return false;
  };

  const playerOrder = shuffleInPlace([...playerIndices], rng);

  for (let pi = 0; pi < count; pi++) {
    const u = playerOrder[pi];
    matchGame.fill(-1);
    matchRound.fill(-1);
    shuffleInPlace(roundOrder, rng);
    for (let r = 0; r < n; r++) {
      shuffleInPlace(gameOrders[r], rng);
      const remRow = rem[r];
      gameOrders[r].sort((a, b) => remRow[b] - remRow[a]);
    }

    for (let ri = 0; ri < n; ri++) {
      const r = roundOrder[ri];
      visited.fill(0);
      const ok = tryAugment(r);
      if (!ok) {
        // Mathematically impossible for a d-regular bipartite multigraph.
        throw new Error('Kőnig matching decomposition invariant violated');
      }
    }

    const base = u * n;
    for (let r = 0; r < n; r++) {
      const g = matchRound[r];
      rem[r][g]--;
      playerGame[base + r] = g;
    }
  }
}

/**
 * Phase 2A: Exact Kőnig bipartite matching decomposition of the x-regular
 * bipartite multigraph defined by headcount matrix M.
 * When 2 <= numHosts < x, first splits M into an optimal host-count matrix A
 * and remainder (M - A) so community hosts achieve the exact global minimum
 * of table host overlaps before decomposing each group via Kőnig.
 * Returns playerGame[u * n + r] = game index assigned to player u in round r.
 */
function konigDecompose(
  matrix: number[][],
  roundGameTables: number[][][],
  n: number,
  x: number,
  isHost: Uint8Array,
  numHosts: number,
  rng: () => number,
): Int16Array {
  const playerGame = new Int16Array(x * n);

  if (numHosts < 2 || numHosts >= x) {
    konigDecomposeSubset(
      matrix,
      n,
      Array.from({ length: x }, (_, u) => u),
      playerGame,
      rng,
    );
    return playerGame;
  }

  const hostMatrix = solveHostMatrix(matrix, roundGameTables, n, numHosts, rng);
  const nonHostMatrix = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, g) => matrix[r][g] - hostMatrix[r][g]),
  );

  const hostIndices: number[] = [];
  const nonHostIndices: number[] = [];
  for (let u = 0; u < x; u++) {
    if (isHost[u]) hostIndices.push(u);
    else nonHostIndices.push(u);
  }

  konigDecomposeSubset(hostMatrix, n, hostIndices, playerGame, rng);
  konigDecomposeSubset(nonHostMatrix, n, nonHostIndices, playerGame, rng);
  return playerGame;
}

function pairPenalty(meetings: number): number {
  if (meetings <= 1) return 0;
  const d = meetings - 1;
  return d * d * d;
}

interface SeatingState {
  playerTable: Int32Array; // [u * n + r] -> layout index
  playerGame: Int16Array; // [u * n + r] -> game index
  playerRoundOfGame: Int16Array; // [u * n + g] -> round index
  tablePlayers: number[][]; // [layoutIdx] -> player indices
  tableHostCount: Int16Array; // [layoutIdx] -> count of community hosts at this table
  meet: Int16Array; // [u * x + v]
  energy: number; // convex repeat-tablemate penalty
  hostEnergy: number; // sum_t C(tableHostCount[t], 2)
}

function isBetterSeating(a: SeatingState, b: SeatingState): boolean {
  if (a.hostEnergy !== b.hostEnergy) return a.hostEnergy < b.hostEnergy;
  return a.energy < b.energy;
}

/**
 * Phase 2B: Greedy seating within each (round, game) minimizing incremental
 * pairwise repeat penalty (and separating community hosts across copies first),
 * returning a fully indexed SeatingState for Phase 3.
 */
function buildInitialSeating(
  playerGame: Int16Array,
  layouts: readonly TableLayout[],
  roundGameTables: number[][][],
  n: number,
  x: number,
  isHost: Uint8Array,
  numHosts: number,
  rng: () => number,
): SeatingState {
  const numTables = layouts.length;
  const playerTable = new Int32Array(x * n);
  const playerRoundOfGame = new Int16Array(x * n);
  const tablePlayers: number[][] = Array.from({ length: numTables }, () => []);
  const tableHostCount = new Int16Array(numTables);
  const meet = new Int16Array(x * x);
  let energy = 0;
  let hostEnergy = 0;

  for (let u = 0; u < x; u++) {
    const base = u * n;
    for (let r = 0; r < n; r++) {
      const g = playerGame[base + r];
      playerRoundOfGame[base + g] = r;
    }
  }

  const groupPlayers: number[][][] = Array.from({ length: n }, () =>
    Array.from({ length: n }, () => []),
  );
  for (let u = 0; u < x; u++) {
    const base = u * n;
    for (let r = 0; r < n; r++) {
      groupPlayers[r][playerGame[base + r]].push(u);
    }
  }

  const roundOrder = shuffleInPlace(
    Array.from({ length: n }, (_, r) => r),
    rng,
  );
  const gameOrder = Array.from({ length: n }, (_, g) => g);
  const separateHosts = numHosts >= 2 && numHosts < x;

  for (const r of roundOrder) {
    shuffleInPlace(gameOrder, rng);
    for (const g of gameOrder) {
      const tIds = roundGameTables[r][g];
      if (tIds.length === 0) continue;
      const roster = groupPlayers[r][g];

      if (tIds.length === 1) {
        const t = tIds[0];
        const occ = tablePlayers[t];
        for (let i = 0; i < roster.length; i++) {
          const u = roster[i];
          for (let j = 0; j < occ.length; j++) {
            const v = occ[j];
            const prev = meet[u * x + v];
            const next = prev + 1;
            meet[u * x + v] = next;
            meet[v * x + u] = next;
            energy += pairPenalty(next) - pairPenalty(prev);
          }
          if (isHost[u]) {
            hostEnergy += tableHostCount[t];
            tableHostCount[t]++;
          }
          occ.push(u);
          playerTable[u * n + r] = t;
        }
        continue;
      }

      let placementOrder: number[];
      if (separateHosts) {
        const hosts: number[] = [];
        const nonHosts: number[] = [];
        for (let i = 0; i < roster.length; i++) {
          const u = roster[i];
          if (isHost[u]) hosts.push(u);
          else nonHosts.push(u);
        }
        shuffleInPlace(hosts, rng);
        shuffleInPlace(nonHosts, rng);
        placementOrder = hosts.concat(nonHosts);
      } else {
        shuffleInPlace(roster, rng);
        placementOrder = roster;
      }

      for (let i = 0; i < placementOrder.length; i++) {
        const u = placementOrder[i];
        const uOff = u * x;
        const uIsHost = isHost[u] === 1;
        let bestT = -1;
        let bestHostCount = INF;
        let bestDelta = INF;
        let bestFill = INF;

        for (let ti = 0; ti < tIds.length; ti++) {
          const t = tIds[ti];
          const occ = tablePlayers[t];
          if (occ.length >= layouts[t].capacity) continue;

          const hCount = uIsHost && separateHosts ? tableHostCount[t] : 0;
          if (hCount > bestHostCount) continue;

          let delta = 0;
          for (let j = 0; j < occ.length; j++) {
            const prev = meet[uOff + occ[j]];
            delta += pairPenalty(prev + 1) - pairPenalty(prev);
          }
          if (
            hCount < bestHostCount ||
            delta < bestDelta ||
            (delta === bestDelta && occ.length < bestFill)
          ) {
            bestHostCount = hCount;
            bestDelta = delta;
            bestFill = occ.length;
            bestT = t;
          }
        }

        const occ = tablePlayers[bestT];
        for (let j = 0; j < occ.length; j++) {
          const v = occ[j];
          const next = meet[uOff + v] + 1;
          meet[uOff + v] = next;
          meet[v * x + u] = next;
        }
        if (uIsHost) {
          hostEnergy += tableHostCount[bestT];
          tableHostCount[bestT]++;
        }
        energy += bestDelta;
        occ.push(u);
        playerTable[u * n + r] = bestT;
      }
    }
  }

  return {
    playerTable,
    playerGame,
    playerRoundOfGame,
    tablePlayers,
    tableHostCount,
    meet,
    energy,
    hostEnergy,
  };
}

function cloneSeatingState(st: SeatingState): SeatingState {
  return {
    playerTable: new Int32Array(st.playerTable),
    playerGame: new Int16Array(st.playerGame),
    playerRoundOfGame: new Int16Array(st.playerRoundOfGame),
    tablePlayers: st.tablePlayers.map((arr) => [...arr]),
    tableHostCount: new Int16Array(st.tableHostCount),
    meet: new Int16Array(st.meet),
    energy: st.energy,
    hostEnergy: st.hostEnergy,
  };
}

/**
 * Phase 3: Conflict-driven bounded local search alternating between:
 *  - Move A: Intra-game table swap (2 tables of the same game in the same round)
 *  - Move B: Alternating-cycle game swap between 2 players across the disjoint
 *            round cycle where their game schedules differ
 * Preserves optimal host separation (never accepts moves with deltaHost > 0).
 */
function optimizeSeatingLocalSearch(
  state: SeatingState,
  layouts: readonly TableLayout[],
  roundGameTables: number[][][],
  n: number,
  x: number,
  isHost: Uint8Array,
  rng: () => number,
): SeatingState {
  if (state.energy === 0 || x <= 2) return state;

  const { playerTable, playerGame, playerRoundOfGame, tablePlayers, tableHostCount, meet } = state;

  const playerConflictCount = new Int16Array(x);
  for (let u = 0; u < x; u++) {
    const uOff = u * x;
    let cnt = 0;
    for (let v = 0; v < x; v++) {
      if (meet[uOff + v] >= 2) cnt++;
    }
    playerConflictCount[u] = cnt;
  }

  const incMeet = (a: number, b: number): number => {
    const idx1 = a * x + b;
    const prev = meet[idx1];
    const next = prev + 1;
    meet[idx1] = next;
    meet[b * x + a] = next;
    if (prev === 1) {
      playerConflictCount[a]++;
      playerConflictCount[b]++;
    }
    return pairPenalty(next) - pairPenalty(prev);
  };

  const decMeet = (a: number, b: number): number => {
    const idx1 = a * x + b;
    const prev = meet[idx1];
    const next = prev - 1;
    meet[idx1] = next;
    meet[b * x + a] = next;
    if (prev === 2) {
      playerConflictCount[a]--;
      playerConflictCount[b]--;
    }
    return pairPenalty(next) - pairPenalty(prev);
  };

  const evalHostDeltaPair = (u: number, t1: number, v: number, t2: number): number => {
    const hu = isHost[u];
    const hv = isHost[v];
    if (hu === hv) return 0;
    return hu === 1
      ? tableHostCount[t2] - tableHostCount[t1] + 1
      : tableHostCount[t1] - tableHostCount[t2] + 1;
  };

  // Exact O(|t1| + |t2|) delta for Move A (intra-game swap in a single round).
  const evalMoveA = (u: number, t1: number, v: number, t2: number): number => {
    let delta = 0;
    const p1 = tablePlayers[t1];
    const p2 = tablePlayers[t2];
    const uOff = u * x;
    const vOff = v * x;

    for (let i = 0; i < p1.length; i++) {
      const w = p1[i];
      if (w === u) continue;
      const muw = meet[uOff + w];
      const mvw = meet[vOff + w];
      delta += pairPenalty(muw - 1) - pairPenalty(muw);
      delta += pairPenalty(mvw + 1) - pairPenalty(mvw);
    }
    for (let i = 0; i < p2.length; i++) {
      const w = p2[i];
      if (w === v) continue;
      const mvw = meet[vOff + w];
      const muw = meet[uOff + w];
      delta += pairPenalty(mvw - 1) - pairPenalty(mvw);
      delta += pairPenalty(muw + 1) - pairPenalty(muw);
    }
    return delta;
  };

  const applyMoveA = (u: number, t1: number, v: number, t2: number, r: number): void => {
    const p1 = tablePlayers[t1];
    const p2 = tablePlayers[t2];
    let uIdx = -1;
    let vIdx = -1;

    for (let i = 0; i < p1.length; i++) {
      const w = p1[i];
      if (w === u) {
        uIdx = i;
        continue;
      }
      state.energy += decMeet(u, w);
      state.energy += incMeet(v, w);
    }
    for (let i = 0; i < p2.length; i++) {
      const w = p2[i];
      if (w === v) {
        vIdx = i;
        continue;
      }
      state.energy += decMeet(v, w);
      state.energy += incMeet(u, w);
    }

    const hu = isHost[u];
    const hv = isHost[v];
    if (hu !== hv) {
      state.hostEnergy += evalHostDeltaPair(u, t1, v, t2);
      tableHostCount[t1] += hv - hu;
      tableHostCount[t2] += hu - hv;
    }

    p1[uIdx] = v;
    p2[vIdx] = u;
    playerTable[u * n + r] = t2;
    playerTable[v * n + r] = t1;
  };

  const cycleBuf = new Int16Array(n);

  /**
   * Evaluates (and optionally commits) Move B: alternating-cycle game swap
   * between u and v starting at round r0. Rejects any cycle that increases
   * hostEnergy before touching meet[]. Uses reversible incremental meet[]
   * updates so multi-round shared tablemates are accounted for with 100% accuracy.
   */
  const tryMoveB = (u: number, v: number, r0: number, maxAcceptDelta: number): number => {
    const uBase = u * n;
    const vBase = v * n;
    if (playerGame[uBase + r0] === playerGame[vBase + r0]) return INF;

    // Trace the unique alternating cycle in O(L <= n).
    // A full n-cycle (len === n) just relabels u <-> v across all rounds (isomorphic no-op).
    let len = 0;
    let curR = r0;
    do {
      cycleBuf[len++] = curR;
      const gv = playerGame[vBase + curR];
      curR = playerRoundOfGame[uBase + gv];
    } while (curR !== r0 && len < n);

    if (curR !== r0 || len < 2 || len >= n) return INF;

    // Check exact host-collision delta across all distinct rounds in the cycle.
    const hu = isHost[u];
    const hv = isHost[v];
    let deltaHost = 0;
    if (hu !== hv) {
      for (let ci = 0; ci < len; ci++) {
        const r = cycleBuf[ci];
        const tu = playerTable[uBase + r];
        const tv = playerTable[vBase + r];
        deltaHost +=
          hu === 1
            ? tableHostCount[tv] - tableHostCount[tu] + 1
            : tableHostCount[tu] - tableHostCount[tv] + 1;
      }
      if (deltaHost > 0) return INF;
    }

    // Tentatively update meet[] across all rounds in the cycle to compute exact delta.
    let delta = 0;
    for (let ci = 0; ci < len; ci++) {
      const r = cycleBuf[ci];
      const tu = playerTable[uBase + r];
      const tv = playerTable[vBase + r];
      const pu = tablePlayers[tu];
      const pv = tablePlayers[tv];

      for (let i = 0; i < pu.length; i++) {
        const w = pu[i];
        if (w === u) continue;
        delta += decMeet(u, w);
        delta += incMeet(v, w);
      }
      for (let i = 0; i < pv.length; i++) {
        const w = pv[i];
        if (w === v) continue;
        delta += decMeet(v, w);
        delta += incMeet(u, w);
      }
    }

    if (delta <= maxAcceptDelta) {
      // Commit swap across the cycle.
      for (let ci = 0; ci < len; ci++) {
        const r = cycleBuf[ci];
        const tu = playerTable[uBase + r];
        const tv = playerTable[vBase + r];
        const gu = layouts[tu].game;
        const gv = layouts[tv].game;
        const pu = tablePlayers[tu];
        const pv = tablePlayers[tv];

        for (let i = 0; i < pu.length; i++) {
          if (pu[i] === u) {
            pu[i] = v;
            break;
          }
        }
        for (let i = 0; i < pv.length; i++) {
          if (pv[i] === v) {
            pv[i] = u;
            break;
          }
        }

        if (hu !== hv) {
          tableHostCount[tu] += hv - hu;
          tableHostCount[tv] += hu - hv;
        }

        playerTable[uBase + r] = tv;
        playerTable[vBase + r] = tu;
        playerGame[uBase + r] = gv;
        playerGame[vBase + r] = gu;
        playerRoundOfGame[uBase + gv] = r;
        playerRoundOfGame[vBase + gu] = r;
      }
      state.energy += delta;
      state.hostEnergy += deltaHost;
      return delta;
    }

    // Reject: revert meet[] cleanly.
    for (let ci = len - 1; ci >= 0; ci--) {
      const r = cycleBuf[ci];
      const tu = playerTable[uBase + r];
      const tv = playerTable[vBase + r];
      const pu = tablePlayers[tu];
      const pv = tablePlayers[tv];

      for (let i = 0; i < pv.length; i++) {
        const w = pv[i];
        if (w === v) continue;
        decMeet(u, w);
        incMeet(v, w);
      }
      for (let i = 0; i < pu.length; i++) {
        const w = pu[i];
        if (w === u) continue;
        decMeet(v, w);
        incMeet(u, w);
      }
    }
    return delta;
  };

  let bestState = cloneSeatingState(state);
  let evals = 0;
  let plateauSteps = 0;
  const maxPartnerSample = Math.min(x, 24);

  const playerScratch = Array.from({ length: x }, (_, i) => i);
  const roundScratch = Array.from({ length: n }, (_, r) => r);

  while (state.energy > 0 && evals < PHASE3_MAX_EVALS_PER_START) {
    // Collect players currently involved in at least one repeat pairing in O(x).
    const conflictPlayers: number[] = [];
    for (let u = 0; u < x; u++) {
      if (playerConflictCount[u] > 0) conflictPlayers.push(u);
    }

    if (conflictPlayers.length === 0) break;
    shuffleInPlace(conflictPlayers, rng);
    shuffleInPlace(playerScratch, rng);

    let improvedInPass = false;
    let zeroMoveA: { u: number; t1: number; v: number; t2: number; r: number } | null = null;
    let zeroACount = 0;
    let zeroMoveB: { u: number; v: number; r: number } | null = null;
    let zeroBCount = 0;
    const partnerLimit = conflictPlayers.length <= 10 ? x : maxPartnerSample;

    for (
      let ci = 0;
      ci < conflictPlayers.length && evals < PHASE3_MAX_EVALS_PER_START && state.energy > 0;
      ci++
    ) {
      const u = conflictPlayers[ci];
      const uOff = u * x;
      const uBase = u * n;

      // Identify rounds where u currently sits with a repeat tablemate.
      shuffleInPlace(roundScratch, rng);
      for (let ri = 0; ri < n && evals < PHASE3_MAX_EVALS_PER_START; ri++) {
        const r = roundScratch[ri];
        const t1 = playerTable[uBase + r];
        const occ1 = tablePlayers[t1];

        let roundHasConflict = false;
        for (let k = 0; k < occ1.length; k++) {
          const w = occ1[k];
          if (w !== u && meet[uOff + w] >= 2) {
            roundHasConflict = true;
            break;
          }
        }
        if (!roundHasConflict) continue;

        const g = layouts[t1].game;
        const siblingTables = roundGameTables[r][g];

        // Move A: intra-game swap with another table of the same game in round r.
        if (siblingTables.length >= 2) {
          let bestA: { v: number; t2: number; deltaHost: number; delta: number } | null = null;
          for (let ti = 0; ti < siblingTables.length; ti++) {
            const t2 = siblingTables[ti];
            if (t2 === t1) continue;
            const occ2 = tablePlayers[t2];
            for (let j = 0; j < occ2.length; j++) {
              const v = occ2[j];
              const deltaHost = evalHostDeltaPair(u, t1, v, t2);
              if (deltaHost > 0) continue;
              evals++;
              const delta = evalMoveA(u, t1, v, t2);
              if (
                (deltaHost < 0 || delta < 0) &&
                (!bestA ||
                  deltaHost < bestA.deltaHost ||
                  (deltaHost === bestA.deltaHost && delta < bestA.delta))
              ) {
                bestA = { v, t2, deltaHost, delta };
              } else if (deltaHost === 0 && delta === 0) {
                zeroACount++;
                if (rng() * zeroACount < 1) {
                  zeroMoveA = { u, t1, v, t2, r };
                }
              }
            }
          }
          if (bestA) {
            applyMoveA(u, t1, bestA.v, bestA.t2, r);
            improvedInPass = true;
            plateauSteps = 0;
            if (isBetterSeating(state, bestState)) {
              bestState = cloneSeatingState(state);
            }
            if (state.energy === 0) return state;
            break;
          }
        }

        // Move B: alternating-cycle game swap with a partner playing another game in round r.
        if (n >= 2) {
          const startOff = Math.floor(rng() * x);
          let tried = 0;
          let appliedB = false;
          for (let pi = 0; pi < x && tried < partnerLimit; pi++) {
            const v = playerScratch[(startOff + pi) % x];
            if (v === u || playerGame[v * n + r] === g) continue;
            const delta = tryMoveB(u, v, r, -1);
            if (delta === INF) continue;
            tried++;
            evals++;
            if (delta < 0) {
              improvedInPass = true;
              plateauSteps = 0;
              appliedB = true;
              if (isBetterSeating(state, bestState)) {
                bestState = cloneSeatingState(state);
              }
              if (state.energy === 0) return state;
              break;
            } else if (delta === 0) {
              zeroBCount++;
              if (rng() * zeroBCount < 1) {
                zeroMoveB = { u, v, r };
              }
            }
          }
          if (appliedB) break;
        }
      }

      if (improvedInPass) break;
    }

    if (improvedInPass) continue;

    // No strictly improving move found: take a plateau (delta === 0) or small kick step.
    if (plateauSteps >= PHASE3_MAX_PLATEAU_STEPS) break;
    plateauSteps++;

    if (zeroMoveA && (!zeroMoveB || rng() < 0.5)) {
      applyMoveA(zeroMoveA.u, zeroMoveA.t1, zeroMoveA.v, zeroMoveA.t2, zeroMoveA.r);
      continue;
    }
    if (zeroMoveB) {
      tryMoveB(zeroMoveB.u, zeroMoveB.v, zeroMoveB.r, 0);
      continue;
    }

    // Small bounded kick from a conflicting player to escape local minimum.
    const u = conflictPlayers[Math.floor(rng() * conflictPlayers.length)];
    const r = Math.floor(rng() * n);
    let kicked = false;
    const t1 = playerTable[u * n + r];
    const g = layouts[t1].game;
    const siblingTables = roundGameTables[r][g];
    if (siblingTables.length >= 2 && rng() < 0.5) {
      let otherIdx = Math.floor(rng() * (siblingTables.length - 1));
      if (siblingTables[otherIdx] === t1) otherIdx = siblingTables.length - 1;
      const otherT = siblingTables[otherIdx];
      const occ2 = tablePlayers[otherT];
      const v = occ2[Math.floor(rng() * occ2.length)];
      if (evalHostDeltaPair(u, t1, v, otherT) <= 0) {
        evals++;
        if (evalMoveA(u, t1, v, otherT) <= 2) {
          applyMoveA(u, t1, v, otherT, r);
          kicked = true;
        }
      }
    }
    if (!kicked && n >= 2) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const v = Math.floor(rng() * x);
        if (v === u || playerGame[v * n + r] === g) continue;
        const delta = tryMoveB(u, v, r, 2);
        if (delta === INF) continue;
        evals++;
        if (delta <= 2) {
          kicked = true;
          break;
        }
      }
    }
    if (!kicked) break;
  }

  return isBetterSeating(state, bestState) ? state : bestState;
}

function computePairingMetrics(
  meet: Int16Array,
  x: number,
): { totalRepeatPairings: number; maxPairMeetings: number } {
  let totalRepeatPairings = 0;
  let maxPairMeetings = 0;
  for (let u = 0; u < x; u++) {
    const uOff = u * x;
    for (let v = u + 1; v < x; v++) {
      const m = meet[uOff + v];
      if (m > maxPairMeetings) maxPairMeetings = m;
      if (m > 1) totalRepeatPairings += m - 1;
    }
  }
  return { totalRepeatPairings, maxPairMeetings };
}

function runFeasibilityAndPhase1(
  games: readonly TournamentGameInput[],
  players: readonly TournamentPlayerInput[],
): {
  feasibility: FeasibilityResult;
  sortedGames: TournamentGameInput[];
  activePlayers: TournamentPlayerInput[];
  models: GameModel[];
  matrixSolution: MatrixSolution | null;
} {
  const sortedGames = sortGames(games);
  const activePlayers = sortActivePlayers(players);
  const n = sortedGames.length;
  const x = activePlayers.length;
  const totalCopiesAvailable = sortedGames.reduce(
    (sum, g) => sum + (Number.isInteger(g.copies) && g.copies > 0 ? g.copies : 0),
    0,
  );

  const issues: FeasibilityIssue[] = [];
  const baseSummary = {
    rounds: n,
    active_players: x,
    total_copies_available: totalCopiesAvailable,
  };

  if (n === 0) {
    issues.push({
      code: 'NO_GAMES',
      message: 'Add at least 1 game to schedule the tournament.',
      suggestion: 'Add one or more games with min/max player counts and available copies.',
    });
  }

  let hasInvalidGameSpec = false;
  for (const g of sortedGames) {
    if (!Number.isInteger(g.min_players) || g.min_players < 2) {
      hasInvalidGameSpec = true;
      issues.push({
        code: 'INVALID_GAME_MIN_PLAYERS',
        tournament_game_id: g.id,
        message: `"${g.title}" must have a minimum player count of at least 2 (currently ${g.min_players}).`,
        suggestion: `Set minimum players for "${g.title}" to a whole number of at least 2.`,
      });
    }
    if (!Number.isInteger(g.max_players) || g.max_players < g.min_players) {
      hasInvalidGameSpec = true;
      issues.push({
        code: 'INVALID_GAME_MAX_PLAYERS',
        tournament_game_id: g.id,
        message: `"${g.title}" max players (${g.max_players}) cannot be less than min players (${g.min_players}).`,
        suggestion: `Set maximum players for "${g.title}" to at least ${Math.max(2, g.min_players)}.`,
      });
    }
    if (!Number.isInteger(g.copies) || g.copies < 1) {
      hasInvalidGameSpec = true;
      issues.push({
        code: 'INVALID_GAME_COPIES',
        tournament_game_id: g.id,
        message: `"${g.title}" must have at least 1 copy available (currently ${g.copies}).`,
        suggestion: `Set available copies for "${g.title}" to 1 or more, or remove it from the tournament.`,
      });
    }
  }

  if (x < 2) {
    issues.push({
      code: 'TOO_FEW_PLAYERS',
      message: `At least 2 active players are required to generate a schedule (currently ${x}).`,
      suggestion: 'Add or activate players so at least 2 players are active.',
    });
  }

  if (issues.length > 0 || hasInvalidGameSpec) {
    return {
      feasibility: { ok: false, issues, summary: baseSummary },
      sortedGames,
      activePlayers,
      models: [],
      matrixSolution: null,
    };
  }

  const models: GameModel[] = [];
  let totalRoundCapacity = 0;

  for (const g of sortedGames) {
    totalRoundCapacity += g.max_players * g.copies;

    if (x < g.min_players) {
      const diff = g.min_players - x;
      issues.push({
        code: 'PLAYERS_BELOW_GAME_MIN',
        tournament_game_id: g.id,
        message: `"${g.title}" requires at least ${g.min_players} players per table, but only ${x} active players are entered.`,
        suggestion: `Add ${diff} more player${diff === 1 ? '' : 's'}, lower "${g.title}" min players to ${x}, or remove "${g.title}".`,
      });
      continue;
    }

    const maxAllRounds = n * g.max_players * g.copies;
    if (x > maxAllRounds) {
      const neededCopies = Math.ceil(x / (n * g.max_players));
      const addCopies = neededCopies - g.copies;
      issues.push({
        code: 'GAME_CAPACITY_EXCEEDED',
        tournament_game_id: g.id,
        message: `"${g.title}" can accommodate at most ${maxAllRounds} player-slots across ${n} round${n === 1 ? '' : 's'} (${g.copies} cop${g.copies === 1 ? 'y' : 'ies'} × ${g.max_players} max players × ${n}), fewer than ${x} active players.`,
        suggestion: `Add ${addCopies} more cop${addCopies === 1 ? 'y' : 'ies'} of "${g.title}" (to ${neededCopies}), add more games/rounds, or reduce active players to ${maxAllRounds}.`,
      });
      continue;
    }

    const model = buildGameModel(g, n, x);
    models.push(model);

    if (model.minPeak >= INF) {
      let suggestion: string;
      if (g.min_players === g.max_players && x % g.min_players !== 0) {
        const rem = x % g.min_players;
        const addCount = g.min_players - rem;
        suggestion = `Add ${addCount} more player${addCount === 1 ? '' : 's'} (to ${x + addCount}) or remove ${rem} player${rem === 1 ? '' : 's'} (to ${x - rem}) so total players is divisible by ${g.min_players}, or widen "${g.title}"'s player range.`;
      } else {
        suggestion = `Adjust the active player count (${x}), add more copies of "${g.title}", or widen its allowed table size (${g.min_players}–${g.max_players}).`;
      }
      issues.push({
        code: 'GAME_HEADCOUNT_IMPOSSIBLE',
        tournament_game_id: g.id,
        message: `${x} active players cannot be split across ${n} round${n === 1 ? '' : 's'} into valid tables for "${g.title}" (${g.min_players}–${g.max_players} players/table, up to ${g.copies} cop${g.copies === 1 ? 'y' : 'ies'}).`,
        suggestion,
      });
    }
  }

  if (totalRoundCapacity < x) {
    const deficit = x - totalRoundCapacity;
    issues.push({
      code: 'TOTAL_ROUND_CAPACITY_INSUFFICIENT',
      message: `All games combined can seat at most ${totalRoundCapacity} players in a single round, but all ${x} active players must play every round.`,
      suggestion: `Add at least ${deficit} more seat${deficit === 1 ? '' : 's'} of capacity (by adding game copies or another game), or reduce active players to ${totalRoundCapacity}.`,
    });
  }

  if (issues.length > 0) {
    return {
      feasibility: { ok: false, issues, summary: baseSummary },
      sortedGames,
      activePlayers,
      models,
      matrixSolution: null,
    };
  }

  const matrixSolution = solveHeadcountMatrix(models, n, x);
  if (!matrixSolution) {
    issues.push({
      code: 'NO_VALID_ROUND_BALANCE',
      message: `No valid round-by-round player split exists that simultaneously satisfies every game's table size and copy limits for ${x} players across ${n} rounds.`,
      suggestion:
        'Add an extra copy to a constrained game, widen one game’s min/max player range, or adjust the active player count.',
    });
    return {
      feasibility: { ok: false, issues, summary: baseSummary },
      sortedGames,
      activePlayers,
      models,
      matrixSolution: null,
    };
  }

  return {
    feasibility: {
      ok: true,
      issues: [],
      summary: {
        ...baseSummary,
        min_tables_needed: matrixSolution.peakCopies,
      },
    },
    sortedGames,
    activePlayers,
    models,
    matrixSolution,
  };
}

export const tabletopTourPlugin: TournamentFormatPlugin<TabletopTourConfig> = {
  format: 'tabletop_tour',
  label: 'Tabletop Tour',
  description:
    'Every player plays every game once across N rounds, minimizing physical tables, table sessions, table-size spread, and repeat tablemates.',
  schedulingMode: 'upfront',
  allowsScheduleGeneration: true,
  allowsNextRound: false,
  allowsPlayerSwap: true,
  supportsSeeding: false,

  defaultConfig(): TabletopTourConfig {
    return { ...DEFAULT_TABLETOP_TOUR_CONFIG };
  },

  normalizeConfig(raw: unknown): TabletopTourConfig {
    return normalizeTabletopTourConfig(raw);
  },

  validateConfig(raw: unknown) {
    return validateTabletopTourConfig(raw);
  },

  checkFeasibility(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
  ): FeasibilityResult {
    return runFeasibilityAndPhase1(games, players).feasibility;
  },

  scoreTable(
    scoringType: ScoringType,
    entries: readonly ScoreInputEntry[],
    config: TabletopTourConfig,
  ) {
    return scoreTableNormalized(scoringType, entries, config);
  },

  computeStandings(input: StandingsComputationInput<TabletopTourConfig>): StandingRow[] {
    return computeStandings(input.players, input.scoreRecords);
  },

  generateSchedule(
    games: readonly TournamentGameInput[],
    players: readonly TournamentPlayerInput[],
    config: TabletopTourConfig,
    seed?: number,
  ): ScheduleGenerationResult {
    const cfgCheck = validateTabletopTourConfig(config);
    if (!cfgCheck.ok) {
      const feasibility: FeasibilityResult = {
        ok: false,
        issues: [
          {
            code: 'INVALID_CONFIG',
            message: cfgCheck.error,
            suggestion: 'Provide valid min_score, max_score, bonus_multiplier, and bonus_points.',
          },
        ],
      };
      return { ok: false, error: cfgCheck.error, feasibility };
    }

    const startMs = performance.now();
    const prep = runFeasibilityAndPhase1(games, players);
    if (!prep.feasibility.ok || !prep.matrixSolution) {
      const message =
        prep.feasibility.issues[0]?.message ?? 'Tournament configuration is not feasible.';
      return { ok: false, error: message, feasibility: prep.feasibility };
    }

    const { sortedGames, activePlayers, models, matrixSolution } = prep;
    const n = sortedGames.length;
    const x = activePlayers.length;
    const resolvedSeed = pickSeed(seed);
    const rng = createMulberry32(resolvedSeed);

    const { layouts, roundGameTables } = buildTableLayouts(matrixSolution, models);

    const isHost = new Uint8Array(x);
    let numHosts = 0;
    for (let u = 0; u < x; u++) {
      if (activePlayers[u].is_community_host === true) {
        isHost[u] = 1;
        numHosts++;
      }
    }

    // Multi-start Phase 2 + Phase 3, exiting early as soon as 0 repeats is reached
    // (hostEnergy is already at its exact global minimum from Phase 2).
    let bestSeating: SeatingState | null = null;
    for (let start = 0; start < PHASE3_NUM_STARTS; start++) {
      const playerGame = konigDecompose(
        matrixSolution.matrix,
        roundGameTables,
        n,
        x,
        isHost,
        numHosts,
        rng,
      );
      const initial = buildInitialSeating(
        playerGame,
        layouts,
        roundGameTables,
        n,
        x,
        isHost,
        numHosts,
        rng,
      );
      const optimized = optimizeSeatingLocalSearch(
        initial,
        layouts,
        roundGameTables,
        n,
        x,
        isHost,
        rng,
      );

      if (!bestSeating || isBetterSeating(optimized, bestSeating)) {
        bestSeating = optimized;
      }
      if (bestSeating.energy === 0) break;
    }

    const finalSeating = bestSeating!;
    const { totalRepeatPairings, maxPairMeetings } = computePairingMetrics(
      finalSeating.meet,
      x,
    );

    // Emit canonical output structures sorted cleanly by round_number, table_number.
    const rounds = Array.from({ length: n }, (_, r) => ({ round_number: r + 1 }));

    const tables = layouts.map((layout) => ({
      round_number: layout.round + 1,
      tournament_game_id: sortedGames[layout.game].id,
      table_number: layout.tableNumber,
      copy_number: layout.copyNumber,
    }));

    const assignments: GeneratedSchedule['assignments'] = [];
    for (let t = 0; t < layouts.length; t++) {
      const layout = layouts[t];
      const occupants = finalSeating.tablePlayers[t];
      for (let i = 0; i < occupants.length; i++) {
        assignments.push({
          round_number: layout.round + 1,
          table_number: layout.tableNumber,
          player_id: activePlayers[occupants[i]].id,
        });
      }
    }

    const solverMs = Math.max(0, Math.round((performance.now() - startMs) * 100) / 100);
    const totalCopiesAvailable = sortedGames.reduce((sum, g) => sum + g.copies, 0);

    const metrics: ScheduleMetrics = {
      total_tables_used: matrixSolution.peakCopies,
      total_copies_available: totalCopiesAvailable,
      total_table_sessions: matrixSolution.totalSessions,
      max_table_spread: matrixSolution.totalSpread > 0 ? 1 : 0,
      total_repeat_pairings: totalRepeatPairings,
      max_pair_meetings: maxPairMeetings,
      host_co_seatings: finalSeating.hostEnergy,
      solver_ms: solverMs,
    };

    return {
      ok: true,
      schedule: {
        seed: resolvedSeed,
        rounds,
        tables,
        assignments,
        metrics,
      },
    };
  },
};
