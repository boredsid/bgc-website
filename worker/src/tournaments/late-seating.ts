// Late seating for a Tabletop Tour that is already under way.
//
// When a player joins after scoring has started (a walk-in, or a registration
// picked up by a later sync), we seat them in the open spots of the rounds that
// haven't started yet, without moving anyone who is already seated. Rounds
// before that simply have no table for them, so they count as 0 in standings
// (standings add up round scores; a missing round adds nothing).
//
// A round "has started" once any of its tables has a score. Seating only ever
// goes into rounds after the last round with a score, so a table that someone
// is still playing in a partly-scored round is never touched.

import type { RuntimeRound, TournamentGameInput } from './types';

/** Upper bound on search nodes per player; the first path explored is the greedy one. */
const MAX_SEARCH_NODES = 20_000;

export interface LateSeat {
  round_number: number;
  table_id: string;
  table_number: number;
  tournament_game_id: string;
  game_title: string;
}

export interface LateSeatingPlayerPlan {
  player_id: string;
  seats: LateSeat[];
  /** Rounds at or after `from_round` where every table was already full. */
  full_rounds: number[];
}

export interface LateSeatingPlan {
  /** First round the new players were considered for. Earlier rounds count as 0. */
  from_round: number;
  players: LateSeatingPlayerPlan[];
}

/**
 * The first round a late player can still be seated in: the round after the
 * last one with any scored table. `null` when every round has scores (or
 * there is no schedule), meaning nothing is left to seat them in.
 */
export function firstOpenRoundNumber(rounds: readonly RuntimeRound[]): number | null {
  if (rounds.length === 0) return null;
  let lastScored = 0;
  let lastRound = 0;
  for (const round of rounds) {
    lastRound = Math.max(lastRound, round.round_number);
    if (round.tables.some((t) => t.scored)) {
      lastScored = Math.max(lastScored, round.round_number);
    }
  }
  const next = lastScored + 1;
  return next <= lastRound ? next : null;
}

/** True once any table in the tournament has a score. */
export function hasTournamentStarted(rounds: readonly RuntimeRound[]): boolean {
  return rounds.some((r) => r.tables.some((t) => t.scored));
}

interface CandidateTable {
  id: string;
  round_number: number;
  table_number: number;
  tournament_game_id: string;
  game_title: string;
  maxPlayers: number;
}

interface SearchCost {
  repeatGames: number;
  hostCollisions: number;
  repeatMeetings: number;
  sizeSum: number;
}

function compareCost(a: SearchCost, b: SearchCost): number {
  if (a.repeatGames !== b.repeatGames) return a.repeatGames - b.repeatGames;
  if (a.hostCollisions !== b.hostCollisions) return a.hostCollisions - b.hostCollisions;
  if (a.repeatMeetings !== b.repeatMeetings) return a.repeatMeetings - b.repeatMeetings;
  return a.sizeSum - b.sizeSum;
}

/**
 * Seats each new player, in order, into open seats of rounds `fromRound`
 * onwards. One table per round; a round with no open seat is reported in
 * `full_rounds`. Choice of tables, in priority order: avoid playing a game
 * twice, keep community hosts on separate tables, avoid meeting the same
 * person twice, prefer the emptier table. Earlier players in `playerIds` are
 * taken into account for later ones.
 */
export function planLateSeating(input: {
  games: readonly TournamentGameInput[];
  rounds: readonly RuntimeRound[];
  playerIds: readonly string[];
  fromRound: number;
  hostIds?: ReadonlySet<string>;
}): LateSeatingPlan {
  const gameById = new Map(input.games.map((g) => [g.id, g]));

  const eligibleRounds = [...input.rounds]
    .filter((r) => r.round_number >= input.fromRound)
    .sort((a, b) => a.round_number - b.round_number);

  // Live occupancy per table, updated as each new player is placed.
  const occupants = new Map<string, string[]>();
  const tablesByRound: CandidateTable[][] = eligibleRounds.map((round) =>
    [...round.tables]
      .filter((t) => !t.scored)
      .sort((a, b) => a.table_number - b.table_number)
      .map((t) => {
        occupants.set(
          t.id,
          t.players.map((p) => p.player_id),
        );
        const game = gameById.get(t.tournament_game_id);
        return {
          id: t.id,
          round_number: t.round_number || round.round_number,
          table_number: t.table_number,
          tournament_game_id: t.tournament_game_id,
          game_title: game?.title ?? t.game_title,
          maxPlayers: game?.max_players ?? t.players.length,
        };
      }),
  );

  const plans: LateSeatingPlayerPlan[] = [];

  for (const playerId of input.playerIds) {
    const isIncomingHost = Boolean(input.hostIds?.has(playerId));
    // Already seated somewhere in a round (shouldn't happen for a new player,
    // but never double-seat): skip that round without calling it full.
    const alreadySeated = tablesByRound.map((tables) =>
      tables.some((t) => occupants.get(t.id)!.includes(playerId)),
    );
    const candidatesByRound: CandidateTable[][] = tablesByRound.map((tables, idx) =>
      alreadySeated[idx]
        ? []
        : tables.filter((t) => occupants.get(t.id)!.length < t.maxPlayers),
    );

    let best: { cost: SearchCost; picks: Array<CandidateTable | null> } | null = null;
    let nodes = 0;
    const picks: Array<CandidateTable | null> = [];
    const gamesUsed = new Map<string, number>();
    const met = new Map<string, number>();

    const search = (depth: number, cost: SearchCost) => {
      if (best && compareCost(cost, best.cost) >= 0) return;
      if (depth === candidatesByRound.length) {
        best = { cost: { ...cost }, picks: [...picks] };
        return;
      }
      const candidates = candidatesByRound[depth];
      if (candidates.length === 0) {
        picks.push(null);
        search(depth + 1, cost);
        picks.pop();
        return;
      }

      const scored = candidates.map((table) => {
        const tableOccupants = occupants.get(table.id)!;
        const gameRepeat = (gamesUsed.get(table.tournament_game_id) ?? 0) > 0 ? 1 : 0;
        let hostCollisions = 0;
        let meetingRepeats = 0;
        for (const other of tableOccupants) {
          if (isIncomingHost && input.hostIds?.has(other)) hostCollisions++;
          if ((met.get(other) ?? 0) > 0) meetingRepeats++;
        }
        return { table, gameRepeat, hostCollisions, meetingRepeats, size: tableOccupants.length };
      });
      scored.sort(
        (a, b) =>
          a.gameRepeat - b.gameRepeat ||
          a.hostCollisions - b.hostCollisions ||
          a.meetingRepeats - b.meetingRepeats ||
          a.size - b.size ||
          a.table.table_number - b.table.table_number,
      );

      for (const option of scored) {
        if (nodes >= MAX_SEARCH_NODES && best) return;
        nodes++;
        const tableOccupants = occupants.get(option.table.id)!;
        picks.push(option.table);
        gamesUsed.set(
          option.table.tournament_game_id,
          (gamesUsed.get(option.table.tournament_game_id) ?? 0) + 1,
        );
        for (const other of tableOccupants) met.set(other, (met.get(other) ?? 0) + 1);

        search(depth + 1, {
          repeatGames: cost.repeatGames + option.gameRepeat,
          hostCollisions: cost.hostCollisions + option.hostCollisions,
          repeatMeetings: cost.repeatMeetings + option.meetingRepeats,
          sizeSum: cost.sizeSum + option.size,
        });

        for (const other of tableOccupants) met.set(other, (met.get(other) ?? 1) - 1);
        gamesUsed.set(
          option.table.tournament_game_id,
          (gamesUsed.get(option.table.tournament_game_id) ?? 1) - 1,
        );
        picks.pop();
      }
    };

    search(0, { repeatGames: 0, hostCollisions: 0, repeatMeetings: 0, sizeSum: 0 });

    const chosen: Array<CandidateTable | null> =
      (best as { picks: Array<CandidateTable | null> } | null)?.picks ??
      candidatesByRound.map(() => null);

    const seats: LateSeat[] = [];
    const fullRounds: number[] = [];
    chosen.forEach((table, idx) => {
      if (!table) {
        if (!alreadySeated[idx]) fullRounds.push(eligibleRounds[idx].round_number);
        return;
      }
      occupants.get(table.id)!.push(playerId);
      seats.push({
        round_number: table.round_number,
        table_id: table.id,
        table_number: table.table_number,
        tournament_game_id: table.tournament_game_id,
        game_title: table.game_title,
      });
    });

    plans.push({ player_id: playerId, seats, full_rounds: fullRounds });
  }

  return { from_round: input.fromRound, players: plans };
}
