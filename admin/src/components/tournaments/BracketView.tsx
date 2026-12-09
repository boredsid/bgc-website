import { useMemo } from 'react';
import { CheckCircle2, Trophy } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatScore, normalizeConfigForFormat } from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import type {
  RoundByeEntry,
  TournamentDetailPayload,
  TournamentTablePlayerRecord,
  TournamentTableRecord,
} from '@/lib/types';

export interface BracketViewProps {
  detail: TournamentDetailPayload;
  onSelectTable: (tableId: string) => void;
}

function nextPowerOf2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function singleElimRoundLabel(bracketSize: number, bracketRound: number): string {
  const slotsRemaining = bracketSize / Math.pow(2, bracketRound - 1);
  if (slotsRemaining <= 2) return 'Final';
  if (slotsRemaining === 4) return 'Semifinals';
  if (slotsRemaining === 8) return 'Quarterfinals';
  return `Round of ${slotsRemaining}`;
}

function lbRoundLabel(totalWbRounds: number, lbRound: number): string {
  const totalLbRounds = 2 * (totalWbRounds - 1);
  if (lbRound === totalLbRounds) return 'Losers Final';
  if (lbRound === totalLbRounds - 1 && totalLbRounds >= 2) return 'Losers Semifinal';
  return `Losers Round ${lbRound}`;
}

function orderedTablePlayers(table: TournamentTableRecord): TournamentTablePlayerRecord[] {
  const slotOrder = table.meta?.slot_order;
  if (slotOrder && slotOrder.length > 0) {
    const byId = new Map(table.players.map((p) => [p.player_id, p]));
    const ordered: TournamentTablePlayerRecord[] = [];
    for (const pid of slotOrder) {
      const match = byId.get(pid);
      if (match) ordered.push(match);
    }
    for (const p of table.players) {
      if (!slotOrder.includes(p.player_id)) ordered.push(p);
    }
    return ordered;
  }
  if (table.scored_at) {
    return [...table.players].sort((a, b) => {
      const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
      const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
      if (ra !== rb) return ra - rb;
      return a.display_name.localeCompare(b.display_name);
    });
  }
  return table.players;
}

function advancingPlayerIds(
  table: TournamentTableRecord,
  defaultAdvances: number,
): Set<string> {
  if (!table.scored_at) return new Set();
  const advances = table.meta?.advances_count ?? defaultAdvances;
  const sorted = [...table.players].sort((a, b) => {
    const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
    const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
    if (Math.abs(ra - rb) > 1e-6) return ra - rb;
    const wa = a.is_winner === true ? 0 : 1;
    const wb = b.is_winner === true ? 0 : 1;
    if (wa !== wb) return wa - wb;
    const sa = b.round_score ?? Number.NEGATIVE_INFINITY;
    const sb = a.round_score ?? Number.NEGATIVE_INFINITY;
    return sa - sb;
  });
  return new Set(sorted.slice(0, advances).map((p) => p.player_id));
}

function MatchCard({
  table,
  label,
  seedByPlayerId,
  defaultAdvances,
  onSelectTable,
  highlightFinal = false,
}: {
  table: TournamentTableRecord;
  label: string;
  seedByPlayerId: ReadonlyMap<string, number>;
  defaultAdvances: number;
  onSelectTable: (tableId: string) => void;
  highlightFinal?: boolean;
}) {
  const isScored = Boolean(table.scored_at);
  const players = orderedTablePlayers(table);
  const advancers = advancingPlayerIds(table, defaultAdvances);
  const wave = table.meta?.wave;
  const physicalBoard = table.meta?.physical_table;

  return (
    <button
      type="button"
      onClick={() => onSelectTable(table.id)}
      data-testid={`bracket-match-${table.meta?.match_id ?? table.id}`}
      className={cn(
        'w-full text-left rounded-lg border bg-card transition-all hover:border-primary/70 hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary overflow-hidden',
        highlightFinal && 'border-amber-400 ring-1 ring-amber-300/60',
        isScored && !highlightFinal && 'border-emerald-200',
      )}
    >
      <div className="px-2.5 py-1.5 bg-muted/40 border-b flex items-center justify-between gap-1.5 text-[11px]">
        <span className="font-medium text-muted-foreground truncate">{label}</span>
        <div className="flex items-center gap-1 shrink-0">
          {wave && (
            <span className="rounded bg-background border px-1.5 py-0.25 text-[10px] text-muted-foreground">
              W{wave}·B{physicalBoard ?? table.copy_number}
            </span>
          )}
          {isScored ? (
            <span className="inline-flex items-center gap-0.5 text-emerald-700 font-medium">
              <CheckCircle2 className="h-3 w-3" />
            </span>
          ) : (
            <span className="text-amber-700 font-medium">Pending</span>
          )}
        </div>
      </div>

      <div className="divide-y">
        {players.map((p) => {
          const isWinner = advancers.has(p.player_id);
          const seed = seedByPlayerId.get(p.player_id);
          const displayStat =
            p.raw_vp !== null && p.raw_vp !== undefined
              ? `${formatScore(p.raw_vp)}`
              : p.round_score !== null && p.round_score !== undefined
                ? `${formatScore(p.round_score)}`
                : null;
          return (
            <div
              key={p.player_id}
              className={cn(
                'px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs',
                isWinner && 'bg-emerald-50/80 font-semibold text-emerald-950',
                isScored && !isWinner && 'text-muted-foreground',
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                {seed !== undefined && (
                  <span className="text-[10px] text-muted-foreground w-4 shrink-0">#{seed}</span>
                )}
                <span className="truncate">{p.display_name}</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {displayStat !== null && (
                  <span className="tabular-nums text-[11px]">{displayStat}</span>
                )}
                {isWinner && (
                  <Trophy
                    className={cn(
                      'h-3 w-3 shrink-0',
                      highlightFinal ? 'text-amber-600' : 'text-emerald-700',
                    )}
                    aria-label="Advances"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </button>
  );
}

function PlaceholderMatchCard({
  label,
  slots,
  playerNameById,
  highlightFinal = false,
}: {
  label: string;
  slots: [string | null, string | null];
  playerNameById: ReadonlyMap<string, string>;
  highlightFinal?: boolean;
}) {
  return (
    <div
      className={cn(
        'w-full rounded-lg border border-dashed bg-muted/20 overflow-hidden',
        highlightFinal && 'border-amber-300',
      )}
    >
      <div className="px-2.5 py-1.5 bg-muted/30 border-b flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="font-medium truncate">{label}</span>
        <span>Upcoming</span>
      </div>
      <div className="divide-y">
        {slots.map((pid, idx) => (
          <div
            key={idx}
            className="px-2.5 py-1.5 text-xs flex items-center justify-between gap-2"
          >
            <span
              className={cn(
                'truncate',
                pid ? 'text-foreground font-medium' : 'text-muted-foreground italic',
              )}
            >
              {pid ? (playerNameById.get(pid) ?? 'Player') : 'TBD'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ByesChipBox({
  byes,
  playerNameById,
  seedByPlayerId,
}: {
  byes: readonly RoundByeEntry[];
  playerNameById: ReadonlyMap<string, string>;
  seedByPlayerId: ReadonlyMap<string, number>;
}) {
  if (byes.length === 0) return null;
  return (
    <div className="rounded-md border border-dashed bg-muted/25 p-2 space-y-1">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        Byes ({byes.length})
      </div>
      <div className="flex flex-wrap gap-1">
        {byes.map((b, idx) => {
          const seed = seedByPlayerId.get(b.player_id);
          return (
            <span
              key={`${b.player_id}-${idx}`}
              className="inline-flex items-center gap-1 rounded bg-card border px-1.5 py-0.5 text-[11px]"
            >
              {seed !== undefined && (
                <span className="text-[10px] text-muted-foreground">#{seed}</span>
              )}
              <span>{playerNameById.get(b.player_id) ?? 'Player'}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function BracketView({ detail, onSelectTable }: BracketViewProps) {
  const cfg = useMemo(
    () => normalizeConfigForFormat('knockout', detail.tournament.config),
    [detail.tournament.config],
  );

  const playerNameById = useMemo(
    () => new Map(detail.players.map((p) => [p.id, p.display_name])),
    [detail.players],
  );

  const seedByPlayerId = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of detail.players) {
      if (typeof p.seed === 'number' && Number.isFinite(p.seed)) {
        map.set(p.id, p.seed);
      }
    }
    return map;
  }, [detail.players]);

  const allTables = useMemo(
    () => detail.rounds.flatMap((r) => r.tables),
    [detail.rounds],
  );

  // Known future slots fed by scored matches or byes
  const projectedSlots = useMemo(() => {
    const map = new Map<string, [string | null, string | null]>();
    const put = (matchId: string, slot: number, pid: string) => {
      const pair = map.get(matchId) ?? [null, null];
      if (slot === 0 || slot === 1) pair[slot] = pid;
      map.set(matchId, pair);
    };

    for (const r of detail.rounds) {
      for (const bye of r.meta?.byes ?? []) {
        if (bye.target_match_id && typeof bye.target_slot === 'number') {
          put(bye.target_match_id, bye.target_slot, bye.player_id);
        }
      }
      for (const tbl of r.tables) {
        if (!tbl.scored_at) continue;
        const adv = Array.from(advancingPlayerIds(tbl, 1));
        const winner = adv[0];
        const loser = tbl.players.find((p) => p.player_id !== winner)?.player_id;
        if (winner && tbl.meta?.feeds_winner_to) {
          put(tbl.meta.feeds_winner_to.match_id, tbl.meta.feeds_winner_to.slot, winner);
        }
        if (loser && tbl.meta?.feeds_loser_to) {
          put(tbl.meta.feeds_loser_to.match_id, tbl.meta.feeds_loser_to.slot, loser);
        }
      }
    }
    return map;
  }, [detail.rounds]);

  const tableByMatchId = useMemo(() => {
    const map = new Map<string, TournamentTableRecord>();
    for (const t of allTables) {
      if (t.meta?.match_id) {
        map.set(t.meta.match_id, t);
      }
    }
    return map;
  }, [allTables]);

  if (detail.rounds.length === 0) {
    return null;
  }

  // ---- Mode C: Multiplayer Pod Elimination ----
  if (cfg.bracket_type === 'single_elimination' && cfg.pod_size >= 3) {
    const sortedRounds = [...detail.rounds].sort((a, b) => a.round_number - b.round_number);
    const estTotalRounds =
      sortedRounds[sortedRounds.length - 1]?.meta?.total_wb_rounds ?? sortedRounds.length;

    return (
      <div className="space-y-2" data-testid="knockout-pod-bracket">
        <div className="text-xs text-muted-foreground">
          Multiplayer pod elimination · top {cfg.advance_per_table} per pod advance to the next stage.
          Tap any pod to enter or edit scores.
        </div>
        <div className="overflow-x-auto pb-2">
          <div className="flex gap-4 min-w-max items-start">
            {sortedRounds.map((round) => {
              const isFinal = Boolean(round.meta?.is_final);
              const rLabel = round.meta?.label?.trim() || `Round ${round.round_number}`;
              const sortedTables = [...round.tables].sort((a, b) => a.table_number - b.table_number);

              return (
                <div key={round.id} className="w-64 shrink-0 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 pb-1 border-b">
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      {rLabel}
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      {round.tables_scored}/{round.tables_total}
                    </Badge>
                  </div>
                  <div className="space-y-2.5">
                    {sortedTables.map((tbl) => (
                      <MatchCard
                        key={tbl.id}
                        table={tbl}
                        label={
                          isFinal
                            ? 'Final Table'
                            : `Pod ${tbl.table_number} · Top ${tbl.meta?.advances_count ?? cfg.advance_per_table} advance`
                        }
                        seedByPlayerId={seedByPlayerId}
                        defaultAdvances={isFinal ? 1 : cfg.advance_per_table}
                        onSelectTable={onSelectTable}
                        highlightFinal={isFinal}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

            {estTotalRounds > sortedRounds.length && (
              <div className="w-56 shrink-0 space-y-2.5">
                <div className="pb-1 border-b text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {sortedRounds.length + 1 === estTotalRounds
                    ? 'Final Table'
                    : `Stage ${sortedRounds.length + 1}`}
                </div>
                <div className="rounded-lg border border-dashed bg-muted/20 p-4 text-xs text-muted-foreground text-center">
                  Score all pods in the current stage to generate the next stage.
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const activeCount = Math.max(2, detail.players.filter((p) => p.is_active).length);
  const bracketSize =
    detail.rounds[0]?.meta?.bracket_size ?? nextPowerOf2(activeCount);
  const totalWbRounds =
    detail.rounds[0]?.meta?.total_wb_rounds ?? Math.max(1, Math.round(Math.log2(bracketSize)));

  // ---- Mode B: 1v1 Double Elimination ----
  if (cfg.bracket_type === 'double_elimination') {
    const totalLbRounds = Math.max(1, 2 * (totalWbRounds - 1));
    const wbByesByRound = new Map<number, RoundByeEntry[]>();
    const lbByesByRound = new Map<number, RoundByeEntry[]>();
    for (const r of detail.rounds) {
      for (const b of r.meta?.byes ?? []) {
        if (b.bracket === 'losers') {
          const list = lbByesByRound.get(r.round_number) ?? [];
          list.push(b);
          lbByesByRound.set(r.round_number, list);
        } else {
          const list = wbByesByRound.get(1) ?? [];
          list.push(b);
          wbByesByRound.set(1, list);
        }
      }
    }

    const gf1 = tableByMatchId.get('GF-1') ?? allTables.find((t) => t.meta?.bracket === 'grand_final');
    const gf2 =
      tableByMatchId.get('GF-2') ?? allTables.find((t) => t.meta?.bracket === 'grand_final_reset');

    return (
      <div className="space-y-6" data-testid="knockout-de-bracket">
        {/* Winners Bracket */}
        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">Winners Bracket</h3>
            <Badge variant="outline" className="text-[11px] font-normal">
              {bracketSize}-slot
            </Badge>
          </div>
          <div className="overflow-x-auto pb-2">
            <div className="flex gap-4 min-w-max items-start">
              {Array.from({ length: totalWbRounds }, (_, idx) => {
                const w = idx + 1;
                const matchCount = Math.max(1, bracketSize / Math.pow(2, w));
                const colLabel = `Winners ${singleElimRoundLabel(bracketSize, w)}`;
                const realTables = allTables
                  .filter(
                    (t) =>
                      t.meta?.bracket === 'winners' &&
                      (t.meta?.bracket_round ?? t.round_number) === w,
                  )
                  .sort((a, b) => (a.meta?.match_index ?? a.table_number) - (b.meta?.match_index ?? b.table_number));

                return (
                  <div key={`wb-${w}`} className="w-56 shrink-0 space-y-2.5">
                    <div className="pb-1 border-b text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {colLabel}
                    </div>
                    <div className="space-y-2.5">
                      {realTables.length > 0
                        ? realTables.map((tbl, mIdx) => (
                            <MatchCard
                              key={tbl.id}
                              table={tbl}
                              label={`WB Match ${mIdx + 1}`}
                              seedByPlayerId={seedByPlayerId}
                              defaultAdvances={1}
                              onSelectTable={onSelectTable}
                            />
                          ))
                        : Array.from({ length: matchCount }, (__, mIdx) => {
                            const mid = `W-R${w}-M${mIdx + 1}`;
                            return (
                              <PlaceholderMatchCard
                                key={mid}
                                label={`WB Match ${mIdx + 1}`}
                                slots={projectedSlots.get(mid) ?? [null, null]}
                                playerNameById={playerNameById}
                              />
                            );
                          })}
                      {w === 1 && (
                        <ByesChipBox
                          byes={wbByesByRound.get(1) ?? []}
                          playerNameById={playerNameById}
                          seedByPlayerId={seedByPlayerId}
                        />
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Championship Column */}
              <div className="w-60 shrink-0 space-y-2.5">
                <div className="pb-1 border-b text-xs font-semibold uppercase tracking-wide text-amber-800">
                  Championship
                </div>
                {gf1 ? (
                  <MatchCard
                    table={gf1}
                    label="Grand Final"
                    seedByPlayerId={seedByPlayerId}
                    defaultAdvances={1}
                    onSelectTable={onSelectTable}
                    highlightFinal
                  />
                ) : (
                  <PlaceholderMatchCard
                    label="Grand Final"
                    slots={projectedSlots.get('GF-1') ?? [null, null]}
                    playerNameById={playerNameById}
                    highlightFinal
                  />
                )}
                {gf2 ? (
                  <MatchCard
                    table={gf2}
                    label="Grand Final Reset"
                    seedByPlayerId={seedByPlayerId}
                    defaultAdvances={1}
                    onSelectTable={onSelectTable}
                    highlightFinal
                  />
                ) : (
                  cfg.bracket_reset && (
                    <p className="text-[11px] text-muted-foreground px-1">
                      Reset match triggers if Losers champion wins Grand Final.
                    </p>
                  )
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Losers Bracket */}
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Losers Bracket</h3>
          <div className="overflow-x-auto pb-2">
            <div className="flex gap-4 min-w-max items-start">
              {Array.from({ length: totalLbRounds }, (_, idx) => {
                const l = idx + 1;
                const pairIdx = Math.floor((l + 1) / 2);
                const matchCount = Math.max(1, bracketSize / Math.pow(2, pairIdx + 1));
                const colLabel = lbRoundLabel(totalWbRounds, l);
                const realTables = allTables
                  .filter(
                    (t) => t.meta?.bracket === 'losers' && t.meta?.bracket_round === l,
                  )
                  .sort((a, b) => (a.meta?.match_index ?? a.table_number) - (b.meta?.match_index ?? b.table_number));

                return (
                  <div key={`lb-${l}`} className="w-56 shrink-0 space-y-2.5">
                    <div className="pb-1 border-b text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {colLabel}
                    </div>
                    <div className="space-y-2.5">
                      {realTables.length > 0
                        ? realTables.map((tbl, mIdx) => (
                            <MatchCard
                              key={tbl.id}
                              table={tbl}
                              label={`LB Match ${mIdx + 1}`}
                              seedByPlayerId={seedByPlayerId}
                              defaultAdvances={1}
                              onSelectTable={onSelectTable}
                            />
                          ))
                        : Array.from({ length: matchCount }, (__, mIdx) => {
                            const mid = `L-R${l}-M${mIdx + 1}`;
                            return (
                              <PlaceholderMatchCard
                                key={mid}
                                label={`LB Match ${mIdx + 1}`}
                                slots={projectedSlots.get(mid) ?? [null, null]}
                                playerNameById={playerNameById}
                              />
                            );
                          })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    );
  }

  // ---- Mode A: 1v1 Single Elimination ----
  const thirdPlaceTable =
    tableByMatchId.get('TP-1') ?? allTables.find((t) => t.meta?.bracket === 'third_place');

  return (
    <div className="space-y-3" data-testid="knockout-se-bracket">
      <div className="text-xs text-muted-foreground">
        {bracketSize}-slot Single Elimination bracket · tap any match to enter or edit scores.
      </div>
      <div className="overflow-x-auto pb-2">
        <div className="flex gap-4 min-w-max items-start">
          {Array.from({ length: totalWbRounds }, (_, idx) => {
            const rNum = idx + 1;
            const roundObj = detail.rounds.find((r) => r.round_number === rNum) ?? null;
            const isFinal = rNum === totalWbRounds;
            const colLabel =
              roundObj?.meta?.label?.trim() || singleElimRoundLabel(bracketSize, rNum);
            const expectedMatches = Math.max(1, bracketSize / Math.pow(2, rNum));
            const mainTables = (roundObj?.tables ?? [])
              .filter((t) => t.meta?.bracket !== 'third_place')
              .sort((a, b) => (a.meta?.match_index ?? a.table_number) - (b.meta?.match_index ?? b.table_number));
            const byes = roundObj?.meta?.byes ?? [];

            return (
              <div key={`se-${rNum}`} className="w-60 shrink-0 space-y-2.5">
                <div className="flex items-center justify-between gap-2 pb-1 border-b">
                  <span
                    className={cn(
                      'text-xs font-semibold uppercase tracking-wide',
                      isFinal ? 'text-amber-800' : 'text-muted-foreground',
                    )}
                  >
                    {colLabel}
                  </span>
                  {roundObj && (
                    <Badge variant="outline" className="text-[10px]">
                      {roundObj.tables_scored}/{roundObj.tables_total}
                    </Badge>
                  )}
                </div>

                <div className="space-y-2.5">
                  {roundObj
                    ? mainTables.map((tbl, mIdx) => (
                        <MatchCard
                          key={tbl.id}
                          table={tbl}
                          label={isFinal ? 'Championship Final' : `Match ${mIdx + 1}`}
                          seedByPlayerId={seedByPlayerId}
                          defaultAdvances={1}
                          onSelectTable={onSelectTable}
                          highlightFinal={isFinal}
                        />
                      ))
                    : Array.from({ length: expectedMatches }, (__, mIdx) => {
                        const mid = `W-R${rNum}-M${mIdx + 1}`;
                        return (
                          <PlaceholderMatchCard
                            key={mid}
                            label={isFinal ? 'Championship Final' : `Match ${mIdx + 1}`}
                            slots={projectedSlots.get(mid) ?? [null, null]}
                            playerNameById={playerNameById}
                            highlightFinal={isFinal}
                          />
                        );
                      })}

                  {byes.length > 0 && (
                    <ByesChipBox
                      byes={byes}
                      playerNameById={playerNameById}
                      seedByPlayerId={seedByPlayerId}
                    />
                  )}

                  {isFinal && (thirdPlaceTable || (cfg.third_place_match && bracketSize >= 4)) && (
                    <div className="pt-3 mt-3 border-t space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        3rd Place Match
                      </div>
                      {thirdPlaceTable ? (
                        <MatchCard
                          table={thirdPlaceTable}
                          label="3rd Place"
                          seedByPlayerId={seedByPlayerId}
                          defaultAdvances={1}
                          onSelectTable={onSelectTable}
                        />
                      ) : (
                        <PlaceholderMatchCard
                          label="3rd Place"
                          slots={projectedSlots.get('TP-1') ?? [null, null]}
                          playerNameById={playerNameById}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
