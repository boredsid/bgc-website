import { describe, expect, it } from 'vitest';
import { firstOpenRoundNumber, hasTournamentStarted, planLateSeating } from './late-seating';
import type { RuntimeRound, TournamentGameInput } from './types';

function game(id: string, max: number, min = 2): TournamentGameInput {
  return {
    id,
    game_id: `lib-${id}`,
    title: id.toUpperCase(),
    copies: 4,
    min_players: min,
    max_players: max,
    scoring_type: 'individual_vp',
    display_order: 0,
  };
}

/** tables: [tableNumber, gameId, playerIds, scored?] */
function round(
  n: number,
  tables: Array<[number, string, string[], boolean?]>,
): RuntimeRound {
  return {
    id: `r${n}`,
    round_number: n,
    status: 'pending',
    meta: null,
    tables: tables.map(([t, g, players, scored]) => ({
      id: `r${n}t${t}`,
      round_number: n,
      tournament_game_id: g,
      game_title: g.toUpperCase(),
      scoring_type: 'individual_vp',
      table_number: t,
      copy_number: t,
      scored: scored === true,
      meta: null,
      players: players.map((player_id) => ({
        player_id,
        raw_vp: null,
        manual_rank: null,
        is_winner: null,
        team_label: null,
        effective_vp: null,
        table_rank: null,
        bonus_awarded: false,
        round_score: null,
      })),
    })),
  };
}

describe('firstOpenRoundNumber / hasTournamentStarted', () => {
  it('is the round after the last one with any score', () => {
    const rounds = [
      round(1, [[1, 'a', ['p1'], true]]),
      round(2, [[1, 'a', ['p1'], true], [2, 'b', ['p2']]]),
      round(3, [[1, 'a', ['p1']]]),
    ];
    expect(hasTournamentStarted(rounds)).toBe(true);
    expect(firstOpenRoundNumber(rounds)).toBe(3);
  });

  it('is round 1 before any score, and null once every round has one', () => {
    expect(firstOpenRoundNumber([round(1, [[1, 'a', ['p1']]])])).toBe(1);
    expect(hasTournamentStarted([round(1, [[1, 'a', ['p1']]])])).toBe(false);
    expect(firstOpenRoundNumber([round(1, [[1, 'a', ['p1'], true]])])).toBeNull();
    expect(firstOpenRoundNumber([])).toBeNull();
  });
});

describe('planLateSeating', () => {
  const games = [game('a', 4), game('b', 4), game('c', 4)];

  it('avoids playing the same game twice even when that table is emptier', () => {
    const rounds = [
      round(2, [[1, 'a', ['p1', 'p2']], [2, 'b', ['p3', 'p4', 'p5']]]),
      round(3, [[1, 'a', ['p3']], [2, 'c', ['p1', 'p4', 'p5']]]),
    ];
    const plan = planLateSeating({ games, rounds, playerIds: ['new'], fromRound: 2 });
    const seats = plan.players[0].seats;
    expect(new Set(seats.map((s) => s.tournament_game_id)).size).toBe(2);
  });

  it('avoids meeting the same person twice when games allow', () => {
    // Round 2: only one open table (with p1). Round 3: p1 is at table 1, p9 at table 2.
    const rounds = [
      round(2, [[1, 'a', ['p1', 'p2', 'p3']], [2, 'b', ['p4', 'p5', 'p6', 'p7']]]),
      round(3, [[1, 'b', ['p1', 'p8']], [2, 'c', ['p9', 'p10']]]),
    ];
    const plan = planLateSeating({ games, rounds, playerIds: ['new'], fromRound: 2 });
    expect(plan.players[0].seats.map((s) => s.table_id)).toEqual(['r2t1', 'r3t2']);
  });

  it('reports rounds where every table is full and never exceeds max players', () => {
    const rounds = [round(2, [[1, 'a', ['p1', 'p2', 'p3', 'p4']]]), round(3, [[1, 'b', ['p1', 'p2', 'p3']]])];
    const plan = planLateSeating({ games, rounds, playerIds: ['n1', 'n2'], fromRound: 2 });
    expect(plan.players[0]).toMatchObject({ full_rounds: [2] });
    expect(plan.players[0].seats.map((s) => s.round_number)).toEqual([3]);
    // Second newcomer: round 3 table is now full too.
    expect(plan.players[1]).toMatchObject({ seats: [], full_rounds: [2, 3] });
  });

  it('only considers rounds from fromRound on', () => {
    const rounds = [round(2, [[1, 'a', ['p1']]]), round(3, [[1, 'b', ['p2']]])];
    const plan = planLateSeating({ games, rounds, playerIds: ['new'], fromRound: 3 });
    expect(plan.from_round).toBe(3);
    expect(plan.players[0].seats.map((s) => s.round_number)).toEqual([3]);
  });

  it('spreads several newcomers instead of stacking one table', () => {
    const rounds = [round(2, [[1, 'a', ['p1', 'p2']], [2, 'b', ['p3', 'p4']]])];
    const plan = planLateSeating({ games, rounds, playerIds: ['n1', 'n2'], fromRound: 2 });
    expect(plan.players.map((p) => p.seats[0].table_number).sort()).toEqual([1, 2]);
  });

  it('seats a late-joining community host at a host-free table even if it is fuller or repeats a tablemate', () => {
    // Round 2: Table 1 has host h1 (size 2), Table 2 has no hosts (size 3) -> host picks Table 2 (with p3, p4, p5)
    // Round 3: Table 1 has host h2 (size 2, fresh tablemates), Table 2 has no hosts (size 3, includes p3) -> host still picks Table 2
    const rounds = [
      round(2, [[1, 'a', ['h1', 'p2']], [2, 'b', ['p3', 'p4', 'p5']]]),
      round(3, [[1, 'a', ['h2', 'p6']], [2, 'c', ['p3', 'p7', 'p8']]]),
    ];
    const plan = planLateSeating({
      games,
      rounds,
      playerIds: ['new-host'],
      fromRound: 2,
      hostIds: new Set(['h1', 'h2', 'new-host']),
    });
    expect(plan.players[0].seats.map((s) => s.table_id)).toEqual(['r2t2', 'r3t2']);
  });

  it('still avoids repeating a game before avoiding a host overlap', () => {
    // Round 2: only Table 1 (game a) has space; Round 3: Table 1 (game a, no host) vs Table 2 (game b, has h1)
    const rounds = [
      round(2, [[1, 'a', ['p1', 'p2']], [2, 'b', ['p3', 'p4', 'p5', 'p6']]]),
      round(3, [[1, 'a', ['p7', 'p8']], [2, 'b', ['h1', 'p9']]]),
    ];
    const plan = planLateSeating({
      games,
      rounds,
      playerIds: ['new-host'],
      fromRound: 2,
      hostIds: new Set(['h1', 'new-host']),
    });
    expect(plan.players[0].seats.map((s) => s.table_id)).toEqual(['r2t1', 'r3t2']);
  });

  it('spreads two late-joining hosts across separate tables', () => {
    // Table 1 is emptier, so non-hosts would fill it first, but two incoming hosts must split across Table 1 and Table 2.
    const rounds = [round(2, [[1, 'a', ['p1']], [2, 'b', ['p2', 'p3']]])];
    const plan = planLateSeating({
      games,
      rounds,
      playerIds: ['nh1', 'nh2'],
      fromRound: 2,
      hostIds: new Set(['nh1', 'nh2']),
    });
    expect(plan.players.map((p) => p.seats[0].table_number).sort()).toEqual([1, 2]);
  });
});
