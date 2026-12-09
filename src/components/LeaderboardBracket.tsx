import { useMemo } from 'react';
import type {
  BracketFeedTarget,
  PublicRoundBye,
  PublicRoundOverview,
  PublicRoundTable,
  PublicRoundTablePlayer,
  PublicTournamentLeaderboard,
} from './Leaderboard';

interface LeaderboardBracketProps {
  tournament: PublicTournamentLeaderboard;
  searchQuery: string;
  onSelectPlayer: (playerId: string) => void;
}

const RANK_EPS = 1e-6;

function formatCompactScore(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 100) / 100;
  const normalized = rounded === 0 ? 0 : rounded;
  return Number(normalized.toFixed(2)).toString();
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

function wbRoundLabel(bracketSize: number, wbRound: number): string {
  return `Winners ${singleElimRoundLabel(bracketSize, wbRound)}`;
}

function lbRoundLabel(totalWbRounds: number, lbRound: number): string {
  const totalLbRounds = 2 * (totalWbRounds - 1);
  if (lbRound === totalLbRounds) return 'Losers Final';
  if (lbRound === totalLbRounds - 1 && totalLbRounds >= 2) return 'Losers Semifinal';
  return `Losers Round ${lbRound}`;
}

function sortTablePlayersByRank(players: readonly PublicRoundTablePlayer[]): PublicRoundTablePlayer[] {
  return [...players].sort((a, b) => {
    const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
    const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
    if (Math.abs(ra - rb) > RANK_EPS) return ra - rb;
    const wa = a.is_winner === true ? 0 : 1;
    const wb = b.is_winner === true ? 0 : 1;
    if (wa !== wb) return wa - wb;
    const sa = a.round_score ?? Number.NEGATIVE_INFINITY;
    const sb = b.round_score ?? Number.NEGATIVE_INFINITY;
    if (sb !== sa) return sb - sa;
    return a.display_name.localeCompare(b.display_name);
  });
}

function getMatchWinnerLoser(table: PublicRoundTable): {
  winnerId: string | null;
  loserId: string | null;
} {
  if (!table.scored || table.players.length === 0) {
    return { winnerId: null, loserId: null };
  }
  const sorted = sortTablePlayersByRank(table.players);
  return {
    winnerId: sorted[0]?.player_id ?? null,
    loserId: sorted[1]?.player_id ?? null,
  };
}

function getPodAdvancerIds(table: PublicRoundTable, defaultAdvances: number): Set<string> {
  const set = new Set<string>();
  if (!table.scored || table.players.length === 0) return set;
  const advances = table.meta?.advances_count ?? defaultAdvances;
  const sorted = sortTablePlayersByRank(table.players);
  for (let i = 0; i < Math.min(advances, sorted.length); i++) {
    set.add(sorted[i].player_id);
  }
  return set;
}

type SlotEntry =
  | { kind: 'player'; playerId: string; name: string; playerData?: PublicRoundTablePlayer }
  | { kind: 'bye' }
  | { kind: 'tbd'; label: string };

interface BracketNodeData {
  id: string;
  label: string;
  table: PublicRoundTable | null;
  slots: [SlotEntry, SlotEntry];
  winnerId: string | null;
  variant: 'default' | 'gold' | 'bronze' | 'bye' | 'empty';
  isChampionship?: boolean;
}

interface BracketColumnData {
  key: string;
  title: string;
  isHighlight?: boolean;
  connectorToNext: 'fork' | 'straight' | 'none';
  nodes: BracketNodeData[];
}

function formatPlayerMetric(
  table: PublicRoundTable,
  playerData: PublicRoundTablePlayer,
  isWinner: boolean,
): string | null {
  if (!table.scored) return null;
  if (playerData.raw_vp !== null && playerData.raw_vp !== undefined) {
    return `${formatCompactScore(playerData.raw_vp)} VP`;
  }
  if (table.scoring_type === 'single_winner' || table.scoring_type === 'team_win_loss') {
    return isWinner ? 'WIN' : 'LOSS';
  }
  if (playerData.round_score !== null && playerData.round_score !== undefined) {
    return formatCompactScore(playerData.round_score);
  }
  return null;
}

function buildSlotsFromTable(
  table: PublicRoundTable,
  playerNames: Map<string, string>,
): [SlotEntry, SlotEntry] {
  const byId = new Map(table.players.map((p) => [p.player_id, p]));
  const orderedIds: string[] = [];

  if (table.meta?.slot_order && table.meta.slot_order.length > 0) {
    for (const id of table.meta.slot_order) {
      if (byId.has(id) && !orderedIds.includes(id)) {
        orderedIds.push(id);
      }
    }
  }
  for (const p of table.players) {
    if (!orderedIds.includes(p.player_id)) {
      orderedIds.push(p.player_id);
    }
  }

  const toSlot = (idx: number): SlotEntry => {
    const id = orderedIds[idx];
    if (!id) return { kind: 'tbd', label: 'TBD' };
    const pData = byId.get(id);
    return {
      kind: 'player',
      playerId: id,
      name: pData?.display_name ?? playerNames.get(id) ?? 'Unknown',
      playerData: pData,
    };
  };

  return [toSlot(0), toSlot(1)];
}

function MatchNodeCard({
  node,
  searchNormalized,
  onSelectPlayer,
}: {
  node: BracketNodeData;
  searchNormalized: string;
  onSelectPlayer: (playerId: string) => void;
}) {
  if (node.variant === 'empty') {
    return (
      <div
        className="w-full rounded-xl px-3 py-4 text-center text-xs font-heading font-semibold text-[#1A1A1A]/35"
        style={{
          background: '#FAFAF5',
          border: '2px dashed rgba(26,26,26,0.22)',
        }}
      >
        No match (Bye)
      </div>
    );
  }

  const hasSearchMatch =
    searchNormalized.length > 0 &&
    node.slots.some(
      (s) => s.kind === 'player' && s.name.toLowerCase().includes(searchNormalized),
    );

  const headerBg =
    node.variant === 'gold'
      ? '#FFD166'
      : node.variant === 'bronze'
        ? '#FFEDD5'
        : node.variant === 'bye'
          ? '#FFF8E7'
          : '#FAFAF5';

  const statusText = node.table
    ? node.table.scored
      ? 'Final'
      : 'Pending'
    : node.variant === 'bye'
      ? 'Bye'
      : 'Upcoming';

  const statusBg = node.table
    ? node.table.scored
      ? '#A8E6CF'
      : '#FFD166'
    : node.variant === 'bye'
      ? '#FFD166'
      : '#FFFFFF';

  const waveTag = node.table?.meta?.wave ? `Wave ${node.table.meta.wave}` : null;

  return (
    <div
      className="w-full rounded-xl overflow-hidden bg-white"
      style={{
        border: node.variant === 'gold' ? '3px solid #1A1A1A' : '2px solid #1A1A1A',
        boxShadow: hasSearchMatch
          ? '4px 4px 0 #F47B20'
          : node.variant === 'gold'
            ? '5px 5px 0 #1A1A1A'
            : '3px 3px 0 #1A1A1A',
      }}
    >
      <div
        className="px-2.5 py-1.5 flex items-center justify-between gap-2"
        style={{ background: headerBg, borderBottom: '2px solid #1A1A1A' }}
      >
        <span className="font-heading font-bold text-[11px] uppercase tracking-wider text-[#1A1A1A] truncate">
          {node.label}
          {waveTag && <span className="opacity-65 font-semibold"> · {waveTag}</span>}
        </span>
        <span
          className="inline-flex items-center px-2 py-0.5 rounded-full font-heading font-bold text-[10px] uppercase tracking-wide shrink-0 text-[#1A1A1A]"
          style={{ background: statusBg, border: '1.5px solid #1A1A1A' }}
        >
          {statusText}
        </span>
      </div>

      <div className="divide-y divide-black/15">
        {node.slots.map((slot, idx) => {
          if (slot.kind === 'bye') {
            return (
              <div
                key={`bye-${idx}`}
                className="px-3 py-2 flex items-center justify-between text-xs font-heading font-semibold uppercase tracking-wider text-[#1A1A1A]/35 bg-[#FAFAF5]/60"
              >
                <span>BYE</span>
              </div>
            );
          }

          if (slot.kind === 'tbd') {
            return (
              <div
                key={`tbd-${idx}`}
                className="px-3 py-2 flex items-center justify-between text-xs font-heading font-semibold text-[#1A1A1A]/45 bg-white"
              >
                <span className="truncate">{slot.label}</span>
              </div>
            );
          }

          const isMatch =
            searchNormalized.length > 0 && slot.name.toLowerCase().includes(searchNormalized);
          const isWinner = node.winnerId !== null && node.winnerId === slot.playerId;
          const isLoser = Boolean(node.table?.scored && node.winnerId && !isWinner);
          const metric =
            node.table && slot.playerData
              ? formatPlayerMetric(node.table, slot.playerData, isWinner)
              : null;

          const rowBg = isMatch
            ? '#FFD166'
            : isWinner
              ? '#A8E6CF'
              : node.variant === 'bye'
                ? '#FFFDF5'
                : '#FFFFFF';

          return (
            <button
              key={`${slot.playerId}-${idx}`}
              type="button"
              onClick={() => onSelectPlayer(slot.playerId)}
              className="w-full text-left px-3 py-2 flex items-center justify-between gap-2 border-0 cursor-pointer transition-colors hover:brightness-95"
              style={{ background: rowBg }}
            >
              <span
                className={`min-w-0 flex items-center gap-1.5 font-heading text-sm truncate ${
                  isWinner || isMatch
                    ? 'font-bold text-[#1A1A1A]'
                    : isLoser
                      ? 'font-medium text-[#1A1A1A]/55'
                      : 'font-semibold text-[#1A1A1A]'
                }`}
              >
                {isWinner && (
                  <span className="shrink-0 text-xs" aria-hidden="true">
                    {node.isChampionship ? '🏆' : '✓'}
                  </span>
                )}
                <span className="truncate">{slot.name}</span>
              </span>
              {metric && (
                <span
                  className={`font-heading text-xs tabular-nums shrink-0 ${
                    isWinner ? 'font-bold text-[#1A1A1A]' : 'font-semibold text-[#1A1A1A]/65'
                  }`}
                >
                  {metric}
                </span>
              )}
              {!metric && node.variant === 'bye' && (
                <span className="font-heading text-[10px] font-bold uppercase tracking-wide text-[#1A1A1A]/65 shrink-0">
                  Advances →
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function BracketTreeView({
  columns,
  searchNormalized,
  onSelectPlayer,
}: {
  columns: BracketColumnData[];
  searchNormalized: string;
  onSelectPlayer: (playerId: string) => void;
}) {
  if (columns.length === 0) return null;

  return (
    <>
      {/* Desktop horizontal bracket tree */}
      <div className="hidden md:block overflow-x-auto pb-3">
        <div className="inline-flex flex-col min-w-max px-1 pt-1 pb-2">
          {/* Column headers */}
          <div className="flex items-stretch gap-8 mb-3">
            {columns.map((col) => (
              <div
                key={`hdr-${col.key}`}
                className="w-[240px] shrink-0 px-3 py-2 rounded-xl text-center font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]"
                style={{
                  background: col.isHighlight ? '#FFD166' : '#FAFAF5',
                  border: '2px solid #1A1A1A',
                  boxShadow: '3px 3px 0 #1A1A1A',
                }}
              >
                {col.title}
              </div>
            ))}
          </div>

          {/* Aligned grid columns with brutalist connector lines */}
          <div className="flex items-stretch gap-8">
            {columns.map((col, colIdx) => {
              const hasIncoming = colIdx > 0 && columns[colIdx - 1].connectorToNext !== 'none';
              return (
                <div
                  key={`col-${col.key}`}
                  className="w-[240px] shrink-0 grid"
                  style={{
                    gridTemplateRows: `repeat(${Math.max(1, col.nodes.length)}, minmax(0, 1fr))`,
                  }}
                >
                  {col.nodes.map((node, nodeIdx) => {
                    const isTopOfPair = nodeIdx % 2 === 0;
                    return (
                      <div
                        key={node.id}
                        className="relative flex items-center py-2.5"
                      >
                        {/* Incoming horizontal stub */}
                        {hasIncoming && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute left-[-17px] top-1/2 -translate-y-1/2 w-[17px] h-[2px] bg-[#1A1A1A]"
                          />
                        )}

                        <MatchNodeCard
                          node={node}
                          searchNormalized={searchNormalized}
                          onSelectPlayer={onSelectPlayer}
                        />

                        {/* Outgoing straight connector */}
                        {col.connectorToNext === 'straight' && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute right-[-17px] top-1/2 -translate-y-1/2 w-[17px] h-[2px] bg-[#1A1A1A]"
                          />
                        )}

                        {/* Outgoing 2-to-1 bracket fork */}
                        {col.connectorToNext === 'fork' && (
                          <>
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-[-17px] top-1/2 -translate-y-1/2 w-[17px] h-[2px] bg-[#1A1A1A]"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-[-17px] w-[2px] bg-[#1A1A1A]"
                              style={
                                isTopOfPair
                                  ? { top: 'calc(50% - 1px)', bottom: 0 }
                                  : { top: 0, bottom: 'calc(50% - 1px)' }
                              }
                            />
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Mobile stacked rounds */}
      <div className="md:hidden space-y-5">
        {columns.map((col) => {
          const visibleNodes = col.nodes.filter((n) => n.variant !== 'empty');
          if (visibleNodes.length === 0) return null;
          return (
            <div key={`mob-${col.key}`} className="space-y-2.5">
              <div
                className="inline-flex items-center px-3.5 py-1.5 rounded-full font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]"
                style={{
                  background: col.isHighlight ? '#FFD166' : '#FAFAF5',
                  border: '2px solid #1A1A1A',
                  boxShadow: '3px 3px 0 #1A1A1A',
                }}
              >
                {col.title}
              </div>
              <div className="space-y-3">
                {visibleNodes.map((node) => (
                  <MatchNodeCard
                    key={`mob-${node.id}`}
                    node={node}
                    searchNormalized={searchNormalized}
                    onSelectPlayer={onSelectPlayer}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function Round1ByesBanner({
  byes,
  searchNormalized,
  onSelectPlayer,
}: {
  byes: PublicRoundBye[];
  searchNormalized: string;
  onSelectPlayer: (playerId: string) => void;
}) {
  if (byes.length === 0) return null;

  return (
    <div
      className="rounded-xl px-4 py-3 flex flex-wrap items-center gap-2"
      style={{
        background: '#FFD166',
        border: 'var(--border)',
        boxShadow: 'var(--shadow-sm)',
      }}
    >
      <span className="font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A] mr-1">
        Round 1 Byes:
      </span>
      {byes.map((bye) => {
        const isMatch =
          searchNormalized.length > 0 &&
          bye.display_name.toLowerCase().includes(searchNormalized);
        return (
          <button
            key={bye.player_id}
            type="button"
            onClick={() => onSelectPlayer(bye.player_id)}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-full font-heading font-bold text-xs cursor-pointer transition-transform hover:-translate-y-0.5"
            style={{
              background: isMatch ? '#F47B20' : '#FFFFFF',
              color: isMatch ? '#FFFFFF' : '#1A1A1A',
              border: '2px solid #1A1A1A',
            }}
          >
            <span>{bye.display_name}</span>
            <span className="opacity-65">→</span>
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1v1 Single Elimination Bracket
// ---------------------------------------------------------------------------

function SingleEliminationBracket({
  tournament,
  sortedRounds,
  playerNames,
  searchNormalized,
  onSelectPlayer,
}: {
  tournament: PublicTournamentLeaderboard;
  sortedRounds: PublicRoundOverview[];
  playerNames: Map<string, string>;
  searchNormalized: string;
  onSelectPlayer: (playerId: string) => void;
}) {
  const { columns, thirdPlaceNode, round1Byes } = useMemo(() => {
    const r1 = sortedRounds[0];
    const B =
      r1?.meta?.bracket_size ??
      nextPowerOf2(Math.max(2, tournament.standings.length));
    const k = Math.max(1, r1?.meta?.total_wb_rounds ?? Math.round(Math.log2(B)));

    const tableByMatchId = new Map<string, PublicRoundTable>();
    const roundLabelByBracketRound = new Map<number, string>();
    const r1Byes: PublicRoundBye[] = r1?.byes ?? [];
    const byesByTarget = new Map<string, PublicRoundBye>();

    for (const bye of r1Byes) {
      if (bye.target_match_id && typeof bye.target_slot === 'number') {
        byesByTarget.set(`${bye.target_match_id}:${bye.target_slot}`, bye);
      }
    }

    let tpTable: PublicRoundTable | null = null;
    for (const r of sortedRounds) {
      if (r.meta?.label) {
        roundLabelByBracketRound.set(r.round_number, r.meta.label);
      }
      for (const tbl of r.tables) {
        const mid = tbl.meta?.match_id;
        if (tbl.meta?.bracket === 'third_place' || mid === 'TP-1') {
          tpTable = tbl;
        } else if (mid) {
          tableByMatchId.set(mid, tbl);
        }
      }
    }

    // Track known incoming player IDs for upcoming rounds
    const knownSlots = new Map<string, [string | null, string | null]>();
    const setKnown = (target: BracketFeedTarget | null | undefined, playerId: string | null) => {
      if (!target || !playerId) return;
      let pair = knownSlots.get(target.match_id);
      if (!pair) {
        pair = [null, null];
        knownSlots.set(target.match_id, pair);
      }
      pair[target.slot] = playerId;
    };

    for (const bye of r1Byes) {
      if (bye.target_match_id && typeof bye.target_slot === 'number') {
        setKnown({ match_id: bye.target_match_id, slot: bye.target_slot }, bye.player_id);
      }
    }

    const cols: BracketColumnData[] = [];

    for (let r = 1; r <= k; r++) {
      const matchesInRound = Math.max(1, Math.round(B / Math.pow(2, r)));
      const isFinalRound = r === k;
      const colNodes: BracketNodeData[] = [];

      for (let m = 0; m < matchesInRound; m++) {
        const matchId = `W-R${r}-M${m + 1}`;
        const table = tableByMatchId.get(matchId) ?? null;

        if (table) {
          const { winnerId, loserId } = getMatchWinnerLoser(table);
          if (table.scored) {
            if (table.meta?.feeds_winner_to) {
              setKnown(table.meta.feeds_winner_to, winnerId);
            } else if (r < k) {
              setKnown({ match_id: `W-R${r + 1}-M${Math.floor(m / 2) + 1}`, slot: m % 2 }, winnerId);
            }
            if (table.meta?.feeds_loser_to) {
              setKnown(table.meta.feeds_loser_to, loserId);
            } else if (r === k - 1 && tournament.format_meta?.third_place_match && B >= 4) {
              setKnown({ match_id: 'TP-1', slot: m }, loserId);
            }
          }

          colNodes.push({
            id: matchId,
            label: isFinalRound ? '🏆 Final' : `Table ${table.table_number}`,
            table,
            slots: buildSlotsFromTable(table, playerNames),
            winnerId,
            variant: isFinalRound ? 'gold' : 'default',
            isChampionship: isFinalRound,
          });
          continue;
        }

        // Check Round 1 Bye match
        if (r === 1 && k > 1) {
          const targetId = `W-R2-M${Math.floor(m / 2) + 1}`;
          const targetSlot = m % 2;
          const bye = byesByTarget.get(`${targetId}:${targetSlot}`);
          if (bye) {
            colNodes.push({
              id: matchId,
              label: 'First-Round Bye',
              table: null,
              slots: [
                { kind: 'player', playerId: bye.player_id, name: bye.display_name },
                { kind: 'bye' },
              ],
              winnerId: null,
              variant: 'bye',
            });
            continue;
          }
        }

        // Future / ungenerated match placeholder
        const incoming = knownSlots.get(matchId);
        const makeSlot = (pid: string | null): SlotEntry =>
          pid
            ? { kind: 'player', playerId: pid, name: playerNames.get(pid) ?? 'Unknown' }
            : { kind: 'tbd', label: 'TBD' };

        colNodes.push({
          id: matchId,
          label: isFinalRound ? '🏆 Final' : `Match ${m + 1}`,
          table: null,
          slots: [makeSlot(incoming?.[0] ?? null), makeSlot(incoming?.[1] ?? null)],
          winnerId: null,
          variant: isFinalRound ? 'gold' : 'default',
          isChampionship: isFinalRound,
        });
      }

      cols.push({
        key: `se-r${r}`,
        title: roundLabelByBracketRound.get(r) || singleElimRoundLabel(B, r),
        isHighlight: isFinalRound,
        connectorToNext: r < k ? 'fork' : 'none',
        nodes: colNodes,
      });
    }

    // Separate 3rd Place Match card
    let tpNode: BracketNodeData | null = null;
    if (
      tpTable ||
      (tournament.format_meta?.third_place_match && B >= 4 && tournament.standings.length >= 4)
    ) {
      if (tpTable) {
        const { winnerId } = getMatchWinnerLoser(tpTable);
        tpNode = {
          id: 'TP-1',
          label: `🥉 3rd Place Match · Table ${tpTable.table_number}`,
          table: tpTable,
          slots: buildSlotsFromTable(tpTable, playerNames),
          winnerId,
          variant: 'bronze',
        };
      } else {
        const tpIncoming = knownSlots.get('TP-1');
        const makeTpSlot = (pid: string | null): SlotEntry =>
          pid
            ? { kind: 'player', playerId: pid, name: playerNames.get(pid) ?? 'Unknown' }
            : { kind: 'tbd', label: 'Semifinal Loser' };
        tpNode = {
          id: 'TP-1',
          label: '🥉 3rd Place Match',
          table: null,
          slots: [makeTpSlot(tpIncoming?.[0] ?? null), makeTpSlot(tpIncoming?.[1] ?? null)],
          winnerId: null,
          variant: 'bronze',
        };
      }
    }

    return { columns: cols, thirdPlaceNode: tpNode, round1Byes: r1Byes };
  }, [playerNames, sortedRounds, tournament.format_meta?.third_place_match, tournament.standings.length]);

  return (
    <div className="space-y-5">
      <Round1ByesBanner
        byes={round1Byes}
        searchNormalized={searchNormalized}
        onSelectPlayer={onSelectPlayer}
      />

      <div className="card-brutal p-4 sm:p-6 hover:!transform-none">
        <BracketTreeView
          columns={columns}
          searchNormalized={searchNormalized}
          onSelectPlayer={onSelectPlayer}
        />

        {thirdPlaceNode && (
          <div
            className="mt-6 pt-5 flex flex-col sm:flex-row sm:items-center gap-4"
            style={{ borderTop: '2px dashed rgba(26,26,26,0.2)' }}
          >
            <div className="sm:w-44 shrink-0">
              <span
                className="inline-flex items-center px-3 py-1 rounded-full font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]"
                style={{ background: '#FFEDD5', border: '2px solid #1A1A1A' }}
              >
                🥉 Bronze Medal
              </span>
              <p className="text-xs text-[#1A1A1A]/65 mt-1.5 font-medium">
                Played between semifinalists for 3rd place.
              </p>
            </div>
            <div className="w-full sm:w-[270px]">
              <MatchNodeCard
                node={thirdPlaceNode}
                searchNormalized={searchNormalized}
                onSelectPlayer={onSelectPlayer}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 1v1 Double Elimination Bracket
// ---------------------------------------------------------------------------

type DeSlotOccupant = string | 'BYE' | null;

interface VirtualDeMatch {
  match_id: string;
  bracket: 'winners' | 'losers' | 'grand_final' | 'grand_final_reset';
  bracket_round: number;
  match_index: number;
  stage: number;
  feeds_winner_to: BracketFeedTarget | null;
  feeds_loser_to: BracketFeedTarget | null;
}

function buildDeMatches(B: number): {
  k: number;
  totalLbRounds: number;
  byStage: Map<number, VirtualDeMatch[]>;
  wbByRound: Map<number, VirtualDeMatch[]>;
  lbByRound: Map<number, VirtualDeMatch[]>;
} {
  const k = Math.max(2, Math.round(Math.log2(B)));
  const totalLbRounds = 2 * (k - 1);
  const byStage = new Map<number, VirtualDeMatch[]>();
  const wbByRound = new Map<number, VirtualDeMatch[]>();
  const lbByRound = new Map<number, VirtualDeMatch[]>();

  const addStage = (vm: VirtualDeMatch) => {
    const list = byStage.get(vm.stage) ?? [];
    list.push(vm);
    byStage.set(vm.stage, list);
  };

  for (let w = 1; w <= k; w++) {
    const M = Math.round(B / Math.pow(2, w));
    const stage = w === 1 ? 1 : 2 * w - 2;
    const roundList: VirtualDeMatch[] = [];
    for (let m = 0; m < M; m++) {
      const i = m + 1;
      const match_id = `W-R${w}-M${i}`;
      const feeds_winner_to: BracketFeedTarget =
        w < k
          ? { match_id: `W-R${w + 1}-M${Math.floor(m / 2) + 1}`, slot: m % 2 }
          : { match_id: 'GF-1', slot: 0 };

      let feeds_loser_to: BracketFeedTarget;
      if (w === 1) {
        feeds_loser_to = { match_id: `L-R1-M${Math.floor(m / 2) + 1}`, slot: m % 2 };
      } else {
        const lbDropRound = 2 * (w - 1);
        const targetMatch =
          w % 2 === 0
            ? M - i + 1
            : ((i - 1 + Math.floor(M / 2)) % M) + 1;
        feeds_loser_to = { match_id: `L-R${lbDropRound}-M${targetMatch}`, slot: 1 };
      }

      const vm: VirtualDeMatch = {
        match_id,
        bracket: 'winners',
        bracket_round: w,
        match_index: m,
        stage,
        feeds_winner_to,
        feeds_loser_to,
      };
      roundList.push(vm);
      addStage(vm);
    }
    wbByRound.set(w, roundList);
  }

  for (let l = 1; l <= totalLbRounds; l++) {
    const pairIdx = Math.floor((l + 1) / 2);
    const M = Math.round(B / Math.pow(2, pairIdx + 1));
    const stage = l + 1;
    const roundList: VirtualDeMatch[] = [];
    for (let m = 0; m < M; m++) {
      const i = m + 1;
      const match_id = `L-R${l}-M${i}`;
      let feeds_winner_to: BracketFeedTarget;
      if (l === totalLbRounds) {
        feeds_winner_to = { match_id: 'GF-1', slot: 1 };
      } else if (l % 2 === 1) {
        feeds_winner_to = { match_id: `L-R${l + 1}-M${i}`, slot: 0 };
      } else {
        feeds_winner_to = { match_id: `L-R${l + 1}-M${Math.floor(m / 2) + 1}`, slot: m % 2 };
      }

      const vm: VirtualDeMatch = {
        match_id,
        bracket: 'losers',
        bracket_round: l,
        match_index: m,
        stage,
        feeds_winner_to,
        feeds_loser_to: null,
      };
      roundList.push(vm);
      addStage(vm);
    }
    lbByRound.set(l, roundList);
  }

  addStage({
    match_id: 'GF-1',
    bracket: 'grand_final',
    bracket_round: 1,
    match_index: 0,
    stage: 2 * k,
    feeds_winner_to: null,
    feeds_loser_to: null,
  });

  return { k, totalLbRounds, byStage, wbByRound, lbByRound };
}

function DoubleEliminationBracket({
  tournament,
  sortedRounds,
  playerNames,
  searchNormalized,
  onSelectPlayer,
}: {
  tournament: PublicTournamentLeaderboard;
  sortedRounds: PublicRoundOverview[];
  playerNames: Map<string, string>;
  searchNormalized: string;
  onSelectPlayer: (playerId: string) => void;
}) {
  const { wbColumns, lbColumns, gf1Node, gf2Node, championName, round1Byes } = useMemo(() => {
    const r1 = sortedRounds[0];
    const B =
      r1?.meta?.bracket_size ??
      nextPowerOf2(Math.max(4, tournament.standings.length));
    const { k, totalLbRounds, byStage, wbByRound, lbByRound } = buildDeMatches(B);

    const tableByMatchId = new Map<string, PublicRoundTable>();
    const recordedByesByTarget = new Map<string, string>();
    const r1Byes: PublicRoundBye[] = r1?.byes ?? [];

    for (const r of sortedRounds) {
      for (const bye of r.byes ?? []) {
        if (bye.target_match_id && typeof bye.target_slot === 'number') {
          recordedByesByTarget.set(`${bye.target_match_id}:${bye.target_slot}`, bye.player_id);
        }
      }
      for (const tbl of r.tables) {
        if (tbl.meta?.match_id) {
          tableByMatchId.set(tbl.meta.match_id, tbl);
        }
      }
    }

    const slots = new Map<string, [DeSlotOccupant, DeSlotOccupant]>();
    const setSlot = (target: BracketFeedTarget | null, occupant: DeSlotOccupant) => {
      if (!target || occupant === null) return;
      let pair = slots.get(target.match_id);
      if (!pair) {
        pair = [null, null];
        slots.set(target.match_id, pair);
      }
      pair[target.slot] = occupant;
    };

    const maxStage = 2 * k;
    for (let stage = 1; stage <= maxStage; stage++) {
      const stageMatches = byStage.get(stage) ?? [];
      for (const vm of stageMatches) {
        const played = tableByMatchId.get(vm.match_id);
        if (played) {
          if (played.meta?.slot_order && played.meta.slot_order.length === 2) {
            slots.set(vm.match_id, [played.meta.slot_order[0], played.meta.slot_order[1]]);
          } else if (played.players.length >= 2) {
            slots.set(vm.match_id, [played.players[0].player_id, played.players[1].player_id]);
          }
          if (played.scored) {
            const { winnerId, loserId } = getMatchWinnerLoser(played);
            setSlot(vm.feeds_winner_to, winnerId);
            setSlot(vm.feeds_loser_to, loserId);
          }
          continue;
        }

        if (stage === 1) {
          const winTarget = vm.feeds_winner_to!;
          const byePlayer =
            recordedByesByTarget.get(`${winTarget.match_id}:${winTarget.slot}`) ?? 'BYE';
          slots.set(vm.match_id, [byePlayer, 'BYE']);
          setSlot(vm.feeds_winner_to, byePlayer);
          setSlot(vm.feeds_loser_to, 'BYE');
          continue;
        }

        const pair = slots.get(vm.match_id);
        if (!pair) continue;
        const [s0, s1] = pair;
        if (s0 === null || s1 === null) continue;
        if (s0 === 'BYE' && s1 === 'BYE') {
          setSlot(vm.feeds_winner_to, 'BYE');
          setSlot(vm.feeds_loser_to, 'BYE');
        } else if (s0 !== 'BYE' && s1 === 'BYE') {
          setSlot(vm.feeds_winner_to, s0);
          setSlot(vm.feeds_loser_to, 'BYE');
        } else if (s0 === 'BYE' && s1 !== 'BYE') {
          setSlot(vm.feeds_winner_to, s1);
          setSlot(vm.feeds_loser_to, 'BYE');
        }
      }
    }

    const toSlotEntry = (occ: DeSlotOccupant, tbdLabel: string): SlotEntry => {
      if (occ === 'BYE') return { kind: 'bye' };
      if (!occ) return { kind: 'tbd', label: tbdLabel };
      return { kind: 'player', playerId: occ, name: playerNames.get(occ) ?? 'Unknown' };
    };

    const buildDeNode = (
      vm: VirtualDeMatch,
      defaultLabel: string,
      tbdLabels: [string, string] = ['TBD', 'TBD'],
    ): BracketNodeData => {
      const table = tableByMatchId.get(vm.match_id) ?? null;
      if (table) {
        const { winnerId } = getMatchWinnerLoser(table);
        return {
          id: vm.match_id,
          label: `Table ${table.table_number}`,
          table,
          slots: buildSlotsFromTable(table, playerNames),
          winnerId,
          variant: 'default',
        };
      }

      const pair = slots.get(vm.match_id) ?? [null, null];
      if (pair[0] === 'BYE' && pair[1] === 'BYE') {
        return {
          id: vm.match_id,
          label: defaultLabel,
          table: null,
          slots: [{ kind: 'bye' }, { kind: 'bye' }],
          winnerId: null,
          variant: 'empty',
        };
      }
      if ((pair[0] && pair[0] !== 'BYE' && pair[1] === 'BYE') || (pair[1] && pair[1] !== 'BYE' && pair[0] === 'BYE')) {
        const realId = (pair[0] !== 'BYE' ? pair[0] : pair[1]) as string;
        return {
          id: vm.match_id,
          label: 'Bye Advance',
          table: null,
          slots: [
            { kind: 'player', playerId: realId, name: playerNames.get(realId) ?? 'Unknown' },
            { kind: 'bye' },
          ],
          winnerId: null,
          variant: 'bye',
        };
      }

      return {
        id: vm.match_id,
        label: defaultLabel,
        table: null,
        slots: [toSlotEntry(pair[0], tbdLabels[0]), toSlotEntry(pair[1], tbdLabels[1])],
        winnerId: null,
        variant: 'default',
      };
    };

    // Winners Bracket columns
    const wbCols: BracketColumnData[] = [];
    for (let w = 1; w <= k; w++) {
      const vms = wbByRound.get(w) ?? [];
      wbCols.push({
        key: `wb-r${w}`,
        title: wbRoundLabel(B, w),
        isHighlight: w === k,
        connectorToNext: w < k ? 'fork' : 'none',
        nodes: vms.map((vm, idx) => buildDeNode(vm, `WB Match ${idx + 1}`)),
      });
    }

    // Losers Bracket columns
    const lbCols: BracketColumnData[] = [];
    for (let l = 1; l <= totalLbRounds; l++) {
      const vms = lbByRound.get(l) ?? [];
      const connector: 'fork' | 'straight' | 'none' =
        l === totalLbRounds ? 'none' : l % 2 === 1 ? 'straight' : 'fork';
      lbCols.push({
        key: `lb-r${l}`,
        title: lbRoundLabel(k, l),
        isHighlight: l === totalLbRounds,
        connectorToNext: connector,
        nodes: vms.map((vm, idx) =>
          buildDeNode(
            vm,
            `LB Match ${idx + 1}`,
            l % 2 === 0 ? ['LB Winner', 'WB Drop-down'] : ['TBD', 'TBD'],
          ),
        ),
      });
    }

    // Grand Final & optional Grand Final Reset
    const gf1Table = tableByMatchId.get('GF-1') ?? null;
    const gf1Pair = slots.get('GF-1') ?? [null, null];
    let gf1: BracketNodeData;
    let gf2: BracketNodeData | null = null;
    let champName: string | null = null;

    if (gf1Table) {
      const { winnerId } = getMatchWinnerLoser(gf1Table);
      const wbChampId = gf1Table.meta?.slot_order?.[0] ?? (gf1Pair[0] !== 'BYE' ? gf1Pair[0] : null);
      const lbChampId = gf1Table.meta?.slot_order?.[1] ?? (gf1Pair[1] !== 'BYE' ? gf1Pair[1] : null);
      const lbWonGf1 = Boolean(gf1Table.scored && winnerId && lbChampId && winnerId === lbChampId);
      const resetAllowed = Boolean(tournament.format_meta?.bracket_reset);

      gf1 = {
        id: 'GF-1',
        label: `🏆 Grand Final · Table ${gf1Table.table_number}`,
        table: gf1Table,
        slots: buildSlotsFromTable(gf1Table, playerNames),
        winnerId,
        variant: 'gold',
        isChampionship: !(lbWonGf1 && resetAllowed),
      };

      const gf2Table = tableByMatchId.get('GF-2') ?? null;
      if (gf2Table) {
        const gf2Res = getMatchWinnerLoser(gf2Table);
        gf2 = {
          id: 'GF-2',
          label: `🔥 Grand Final Reset · Table ${gf2Table.table_number}`,
          table: gf2Table,
          slots: buildSlotsFromTable(gf2Table, playerNames),
          winnerId: gf2Res.winnerId,
          variant: 'gold',
          isChampionship: true,
        };
        if (gf2Table.scored && gf2Res.winnerId) {
          champName = playerNames.get(gf2Res.winnerId) ?? null;
        }
      } else if (lbWonGf1 && resetAllowed) {
        gf2 = {
          id: 'GF-2',
          label: '🔥 Grand Final Reset',
          table: null,
          slots: [
            toSlotEntry(wbChampId, 'WB Champion'),
            toSlotEntry(lbChampId, 'LB Champion'),
          ],
          winnerId: null,
          variant: 'gold',
          isChampionship: true,
        };
      } else if (gf1Table.scored && winnerId) {
        champName = playerNames.get(winnerId) ?? null;
      }
    } else {
      gf1 = {
        id: 'GF-1',
        label: '🏆 Grand Final',
        table: null,
        slots: [
          toSlotEntry(gf1Pair[0], 'Winners Bracket Champ'),
          toSlotEntry(gf1Pair[1], 'Losers Bracket Champ'),
        ],
        winnerId: null,
        variant: 'gold',
        isChampionship: true,
      };
    }

    return {
      wbColumns: wbCols,
      lbColumns: lbCols,
      gf1Node: gf1,
      gf2Node: gf2,
      championName: champName,
      round1Byes: r1Byes,
    };
  }, [playerNames, sortedRounds, tournament.format_meta?.bracket_reset, tournament.standings.length]);

  return (
    <div className="space-y-6">
      <Round1ByesBanner
        byes={round1Byes}
        searchNormalized={searchNormalized}
        onSelectPlayer={onSelectPlayer}
      />

      {/* Winners Bracket */}
      <div className="card-brutal overflow-hidden hover:!transform-none">
        <div
          className="px-5 py-3 flex items-center justify-between gap-2"
          style={{ background: '#A8E6CF', borderBottom: 'var(--border)' }}
        >
          <span className="font-heading font-bold text-sm uppercase tracking-wider text-[#1A1A1A]">
            Winners Bracket
          </span>
          <span className="text-xs font-heading font-semibold text-[#1A1A1A]/75">
            Undefeated Path
          </span>
        </div>
        <div className="p-4 sm:p-6">
          <BracketTreeView
            columns={wbColumns}
            searchNormalized={searchNormalized}
            onSelectPlayer={onSelectPlayer}
          />
        </div>
      </div>

      {/* Losers Bracket */}
      <div className="card-brutal overflow-hidden hover:!transform-none">
        <div
          className="px-5 py-3 flex items-center justify-between gap-2"
          style={{ background: '#FFEDD5', borderBottom: 'var(--border)' }}
        >
          <span className="font-heading font-bold text-sm uppercase tracking-wider text-[#1A1A1A]">
            Losers Bracket
          </span>
          <span className="text-xs font-heading font-semibold text-[#1A1A1A]/75">
            Elimination Path
          </span>
        </div>
        <div className="p-4 sm:p-6">
          <BracketTreeView
            columns={lbColumns}
            searchNormalized={searchNormalized}
            onSelectPlayer={onSelectPlayer}
          />
        </div>
      </div>

      {/* Grand Final Championship Box */}
      <div
        className="card-brutal overflow-hidden hover:!transform-none"
        style={{ background: '#FFF8E7' }}
      >
        <div
          className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2"
          style={{ background: '#FFD166', borderBottom: 'var(--border)' }}
        >
          <span className="font-heading font-bold text-sm sm:text-base uppercase tracking-wider text-[#1A1A1A]">
            🏆 Championship · Grand Final
          </span>
          {tournament.format_meta?.bracket_reset && (
            <span
              className="inline-flex items-center px-2.5 py-0.5 rounded-full font-heading font-bold text-xs bg-white text-[#1A1A1A]"
              style={{ border: '2px solid #1A1A1A' }}
            >
              Bracket Reset Enabled
            </span>
          )}
        </div>

        <div className="p-5 sm:p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
            <div className="space-y-2">
              <div className="label-brutal">Grand Final Match</div>
              <MatchNodeCard
                node={gf1Node}
                searchNormalized={searchNormalized}
                onSelectPlayer={onSelectPlayer}
              />
            </div>

            {gf2Node && (
              <div className="space-y-2">
                <div className="label-brutal text-[#D96A15] opacity-100">
                  Bracket Reset · Winner Takes All!
                </div>
                <MatchNodeCard
                  node={gf2Node}
                  searchNormalized={searchNormalized}
                  onSelectPlayer={onSelectPlayer}
                />
              </div>
            )}
          </div>

          {championName && (
            <div
              className="rounded-xl px-4 py-3 flex items-center justify-between gap-3"
              style={{
                background: '#FFD166',
                border: '3px solid #1A1A1A',
                boxShadow: '4px 4px 0 #1A1A1A',
              }}
            >
              <span className="font-heading font-bold text-base sm:text-lg text-[#1A1A1A]">
                🏆 Tournament Champion: {championName}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Multiplayer Pod Elimination Bracket
// ---------------------------------------------------------------------------

function MultiplayerPodsBracket({
  tournament,
  sortedRounds,
  searchNormalized,
  onSelectPlayer,
}: {
  tournament: PublicTournamentLeaderboard;
  sortedRounds: PublicRoundOverview[];
  searchNormalized: string;
  onSelectPlayer: (playerId: string) => void;
}) {
  const defaultAdvance = tournament.format_meta?.advance_per_table ?? 1;
  const latestRound = sortedRounds[sortedRounds.length - 1];
  const estimatedTotalStages = latestRound?.meta?.total_wb_rounds ?? sortedRounds.length;
  const hasFinalStage = sortedRounds.some((r) => r.meta?.is_final);
  const upcomingStageLabels: string[] = [];

  if (!hasFinalStage && estimatedTotalStages > sortedRounds.length) {
    for (let r = sortedRounds.length + 1; r <= estimatedTotalStages; r++) {
      if (r === estimatedTotalStages) upcomingStageLabels.push('Final Table');
      else if (r === estimatedTotalStages - 1) upcomingStageLabels.push('Semifinals');
      else upcomingStageLabels.push(`Round ${r}`);
    }
  }

  return (
    <div className="card-brutal p-4 sm:p-6 hover:!transform-none">
      <div className="overflow-x-auto pb-2">
        <div className="flex flex-col md:flex-row md:min-w-max items-stretch gap-6">
          {sortedRounds.map((round) => {
            const label = round.meta?.label || `Round ${round.round_number}`;
            const isFinal = Boolean(round.meta?.is_final);
            const firstAdv = round.tables[0]?.meta?.advances_count ?? (isFinal ? 1 : defaultAdvance);

            return (
              <div
                key={round.round_number}
                className="w-full md:w-[290px] shrink-0 flex flex-col gap-3"
              >
                <div
                  className="px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-2"
                  style={{
                    background: isFinal ? '#FFD166' : '#FAFAF5',
                    border: '2px solid #1A1A1A',
                    boxShadow: '3px 3px 0 #1A1A1A',
                  }}
                >
                  <span className="font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]">
                    {isFinal ? `🏆 ${label}` : label}
                  </span>
                  <span className="text-[11px] font-heading font-semibold text-[#1A1A1A]/70">
                    {isFinal ? 'Champion' : `Top ${firstAdv} advance`}
                  </span>
                </div>

                <div className="space-y-3">
                  {[...round.tables]
                    .sort((a, b) => a.table_number - b.table_number)
                    .map((table) => {
                      const advancers = getPodAdvancerIds(table, isFinal ? 1 : defaultAdvance);
                      const orderedPlayers = table.scored
                        ? sortTablePlayersByRank(table.players)
                        : table.players;
                      const hasMatch =
                        searchNormalized.length > 0 &&
                        table.players.some((p) =>
                          p.display_name.toLowerCase().includes(searchNormalized),
                        );

                      return (
                        <div
                          key={`${round.round_number}-${table.table_number}`}
                          className="rounded-xl overflow-hidden bg-white"
                          style={{
                            border: isFinal ? '3px solid #1A1A1A' : '2px solid #1A1A1A',
                            boxShadow: hasMatch
                              ? '4px 4px 0 #F47B20'
                              : isFinal
                                ? '5px 5px 0 #1A1A1A'
                                : '3px 3px 0 #1A1A1A',
                          }}
                        >
                          <div
                            className="px-3 py-2 flex items-center justify-between gap-2"
                            style={{
                              background: isFinal ? '#FFF8E7' : '#FAFAF5',
                              borderBottom: '2px solid #1A1A1A',
                            }}
                          >
                            <span className="font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]">
                              {isFinal ? 'Final Table' : `Pod ${table.table_number}`}
                              {table.meta?.wave && (
                                <span className="opacity-65 font-semibold">
                                  {' '}
                                  · Wave {table.meta.wave}
                                </span>
                              )}
                            </span>
                            <span
                              className="inline-flex items-center px-2 py-0.5 rounded-full font-heading font-bold text-[10px] uppercase text-[#1A1A1A]"
                              style={{
                                background: table.scored ? '#A8E6CF' : '#FFD166',
                                border: '1.5px solid #1A1A1A',
                              }}
                            >
                              {table.scored ? 'Scored' : 'Pending'}
                            </span>
                          </div>

                          <div className="divide-y divide-black/10">
                            {orderedPlayers.map((player) => {
                              const isMatch =
                                searchNormalized.length > 0 &&
                                player.display_name.toLowerCase().includes(searchNormalized);
                              const advances = advancers.has(player.player_id);
                              const rowBg = isMatch
                                ? '#FFD166'
                                : advances
                                  ? '#A8E6CF'
                                  : '#FFFFFF';

                              return (
                                <button
                                  key={player.player_id}
                                  type="button"
                                  onClick={() => onSelectPlayer(player.player_id)}
                                  className="w-full text-left px-3 py-2 flex items-center justify-between gap-2 border-0 cursor-pointer transition-colors hover:brightness-95"
                                  style={{ background: rowBg }}
                                >
                                  <span
                                    className={`min-w-0 flex items-center gap-1.5 font-heading text-sm truncate ${
                                      advances || isMatch
                                        ? 'font-bold text-[#1A1A1A]'
                                        : table.scored
                                          ? 'font-medium text-[#1A1A1A]/60'
                                          : 'font-semibold text-[#1A1A1A]'
                                    }`}
                                  >
                                    {advances && (
                                      <span className="shrink-0 text-xs" aria-hidden="true">
                                        {isFinal ? '🏆' : '✓'}
                                      </span>
                                    )}
                                    <span className="truncate">{player.display_name}</span>
                                  </span>

                                  <span className="shrink-0 flex items-center gap-1.5">
                                    {table.scored && player.raw_vp !== null && (
                                      <span className="text-xs font-heading font-semibold text-[#1A1A1A]/75 tabular-nums">
                                        {formatCompactScore(player.raw_vp)} VP
                                      </span>
                                    )}
                                    {advances && (
                                      <span
                                        className="inline-flex items-center px-1.5 py-0.5 rounded-full font-heading font-bold text-[10px] uppercase bg-white text-[#1A1A1A]"
                                        style={{ border: '1.5px solid #1A1A1A' }}
                                      >
                                        {isFinal ? '1st' : 'Adv'}
                                      </span>
                                    )}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            );
          })}

          {upcomingStageLabels.map((stageLabel, idx) => (
            <div
              key={`upcoming-${idx}`}
              className="w-full md:w-[240px] shrink-0 flex flex-col gap-3"
            >
              <div
                className="px-3.5 py-2.5 rounded-xl text-center font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]/60"
                style={{
                  background: stageLabel === 'Final Table' ? '#FFF8E7' : '#FAFAF5',
                  border: '2px dashed rgba(26,26,26,0.35)',
                }}
              >
                {stageLabel === 'Final Table' ? `🏆 ${stageLabel}` : stageLabel}
              </div>
              <div
                className="rounded-xl p-6 text-center text-xs font-heading font-semibold text-[#1A1A1A]/45"
                style={{
                  background: '#FAFAF5',
                  border: '2px dashed rgba(26,26,26,0.22)',
                }}
              >
                Waiting for previous stage results
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Exported Component
// ---------------------------------------------------------------------------

export default function LeaderboardBracket({
  tournament,
  searchQuery,
  onSelectPlayer,
}: LeaderboardBracketProps) {
  const sortedRounds = useMemo(
    () => [...tournament.rounds].sort((a, b) => a.round_number - b.round_number),
    [tournament.rounds],
  );

  const playerNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of tournament.standings) {
      map.set(row.player_id, row.display_name);
    }
    for (const round of tournament.rounds) {
      for (const bye of round.byes ?? []) {
        if (!map.has(bye.player_id)) map.set(bye.player_id, bye.display_name);
      }
      for (const table of round.tables) {
        for (const p of table.players) {
          if (!map.has(p.player_id)) map.set(p.player_id, p.display_name);
        }
      }
    }
    return map;
  }, [tournament.rounds, tournament.standings]);

  const searchNormalized = searchQuery.trim().toLowerCase();

  if (sortedRounds.length === 0) {
    return (
      <div className="card-brutal p-10 text-center text-[#1A1A1A]/65 font-heading hover:!transform-none">
        The bracket hasn&apos;t been generated yet. Check back once Round 1 matches are posted.
      </div>
    );
  }

  const isDoubleElim = tournament.format_meta?.bracket_type === 'double_elimination';
  const isPods =
    !isDoubleElim &&
    ((tournament.format_meta?.pod_size ?? 2) > 2 ||
      sortedRounds.some((r) => r.tables.some((t) => t.meta?.bracket === 'pods')));

  if (isDoubleElim) {
    return (
      <DoubleEliminationBracket
        tournament={tournament}
        sortedRounds={sortedRounds}
        playerNames={playerNames}
        searchNormalized={searchNormalized}
        onSelectPlayer={onSelectPlayer}
      />
    );
  }

  if (isPods) {
    return (
      <MultiplayerPodsBracket
        tournament={tournament}
        sortedRounds={sortedRounds}
        searchNormalized={searchNormalized}
        onSelectPlayer={onSelectPlayer}
      />
    );
  }

  return (
    <SingleEliminationBracket
      tournament={tournament}
      sortedRounds={sortedRounds}
      playerNames={playerNames}
      searchNormalized={searchNormalized}
      onSelectPlayer={onSelectPlayer}
    />
  );
}
