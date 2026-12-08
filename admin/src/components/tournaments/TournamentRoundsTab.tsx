import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Edit3,
  Search,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TableScoreSheet } from './TableScoreSheet';
import { fetchAdmin, showApiError } from '@/lib/api';
import {
  formatRoundForWhatsApp,
  formatScore,
  formatTableRank,
  SCORING_TYPE_META,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type {
  TournamentDetailPayload,
  TournamentRoundRecord,
  TournamentTableRecord,
} from '@/lib/types';

interface Props {
  detail: TournamentDetailPayload;
  onDetailChange: (next: TournamentDetailPayload) => void;
  onGoToSetup: () => void;
}

export function TournamentRoundsTab({ detail, onDetailChange, onGoToSetup }: Props) {
  const [selectedRoundNumber, setSelectedRoundNumber] = useState<number>(() => {
    const firstOpen = detail.rounds.find((r) => r.tables_scored < r.tables_total);
    return firstOpen?.round_number ?? detail.rounds[0]?.round_number ?? 1;
  });
  const [viewMode, setViewMode] = useState<'by_table' | 'by_player'>('by_table');
  const [playerSearch, setPlayerSearch] = useState('');

  // Score sheet state
  const [scoringTableId, setScoringTableId] = useState<string | null>(null);

  // Swap dialog state
  const [swapSourceTable, setSwapSourceTable] = useState<TournamentTableRecord | null>(null);
  const [swapPlayerAId, setSwapPlayerAId] = useState<string>('');
  const [swapPlayerBId, setSwapPlayerBId] = useState<string>('');
  const [swapping, setSwapping] = useState(false);

  // Keep selected round valid when schedule changes
  useEffect(() => {
    if (detail.rounds.length === 0) return;
    if (!detail.rounds.some((r) => r.round_number === selectedRoundNumber)) {
      const firstOpen = detail.rounds.find((r) => r.tables_scored < r.tables_total);
      setSelectedRoundNumber(firstOpen?.round_number ?? detail.rounds[0].round_number);
    }
  }, [detail.rounds, selectedRoundNumber]);

  const currentRound: TournamentRoundRecord | null = useMemo(
    () =>
      detail.rounds.find((r) => r.round_number === selectedRoundNumber) ??
      detail.rounds[0] ??
      null,
    [detail.rounds, selectedRoundNumber],
  );

  const scoringTable: TournamentTableRecord | null = useMemo(() => {
    if (!scoringTableId) return null;
    for (const r of detail.rounds) {
      const match = r.tables.find((t) => t.id === scoringTableId);
      if (match) return match;
    }
    return null;
  }, [detail.rounds, scoringTableId]);

  const gameCopyCountsInRound = useMemo(() => {
    const counts = new Map<string, number>();
    if (!currentRound) return counts;
    for (const t of currentRound.tables) {
      counts.set(t.tournament_game_id, (counts.get(t.tournament_game_id) ?? 0) + 1);
    }
    return counts;
  }, [currentRound]);

  // Build player itinerary map across all rounds
  const playerItineraries = useMemo(() => {
    const map = new Map<
      string,
      {
        player_id: string;
        display_name: string;
        is_active: boolean;
        rounds: Array<{
          round_number: number;
          table_id: string;
          table_number: number;
          game_title: string;
          scored: boolean;
          round_score: number | null;
          bonus_awarded: boolean;
        }>;
      }
    >();

    for (const p of detail.players) {
      if (p.is_active) {
        map.set(p.id, {
          player_id: p.id,
          display_name: p.display_name,
          is_active: p.is_active,
          rounds: [],
        });
      }
    }

    for (const round of detail.rounds) {
      for (const table of round.tables) {
        for (const tp of table.players) {
          let entry = map.get(tp.player_id);
          if (!entry) {
            entry = {
              player_id: tp.player_id,
              display_name: tp.display_name,
              is_active: tp.is_active,
              rounds: [],
            };
            map.set(tp.player_id, entry);
          }
          entry.rounds.push({
            round_number: round.round_number,
            table_id: table.id,
            table_number: table.table_number,
            game_title: table.game_title,
            scored: Boolean(table.scored_at),
            round_score: tp.round_score,
            bonus_awarded: tp.bonus_awarded,
          });
        }
      }
    }

    const q = playerSearch.trim().toLowerCase();
    return Array.from(map.values())
      .map((item) => ({
        ...item,
        rounds: [...item.rounds].sort((a, b) => a.round_number - b.round_number),
      }))
      .filter((item) => !q || item.display_name.toLowerCase().includes(q))
      .sort((a, b) => a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' }));
  }, [detail.players, detail.rounds, playerSearch]);

  async function handleCopyRound() {
    if (!currentRound) return;
    const text = formatRoundForWhatsApp(detail.tournament.name, currentRound);
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied Round ${currentRound.round_number} for WhatsApp`);
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  function openSwapDialog(table: TournamentTableRecord) {
    setSwapSourceTable(table);
    setSwapPlayerAId(table.players[0]?.player_id ?? '');
    setSwapPlayerBId('');
  }

  async function handleConfirmSwap() {
    if (!currentRound || !swapPlayerAId || !swapPlayerBId) return;
    setSwapping(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}/rounds/${currentRound.id}/swap`,
        {
          method: 'POST',
          body: JSON.stringify({
            player_a_id: swapPlayerAId,
            player_b_id: swapPlayerBId,
          }),
        },
      );
      onDetailChange(updated);
      setSwapSourceTable(null);
      toast.success('Players swapped');
    } catch (err) {
      showApiError(err);
    } finally {
      setSwapping(false);
    }
  }

  if (detail.rounds.length === 0) {
    return (
      <div className="rounded-lg border border-dashed bg-card p-8 text-center space-y-3">
        <Users className="h-8 w-8 mx-auto text-muted-foreground" />
        <div className="space-y-1">
          <h2 className="text-base font-semibold">No rounds generated yet</h2>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            Pick your games and confirm the player roster in Setup, then generate balanced rounds and tables with one tap.
          </p>
        </div>
        <Button onClick={onGoToSetup}>Go to Setup</Button>
      </div>
    );
  }

  const otherUnscoredTablesInRound =
    currentRound && swapSourceTable
      ? currentRound.tables
          .filter((t) => t.id !== swapSourceTable.id && !t.scored_at)
          .sort((a, b) => a.table_number - b.table_number)
      : [];

  return (
    <div className="space-y-4">
      {/* Controls bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        {/* View toggle */}
        <div className="inline-flex rounded-md border bg-muted/50 p-0.5 self-start">
          <button
            type="button"
            aria-pressed={viewMode === 'by_table'}
            onClick={() => setViewMode('by_table')}
            className={cn(
              'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors',
              viewMode === 'by_table'
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            By Table
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'by_player'}
            onClick={() => setViewMode('by_player')}
            className={cn(
              'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors',
              viewMode === 'by_player'
                ? 'bg-card text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            By Player
          </button>
        </div>

        {viewMode === 'by_table' && currentRound && (
          <Button variant="outline" size="sm" onClick={handleCopyRound}>
            <Copy className="h-3.5 w-3.5 mr-1.5" />
            Copy Round {currentRound.round_number} for WhatsApp
          </Button>
        )}
      </div>

      {/* By Table View */}
      {viewMode === 'by_table' && currentRound && (
        <>
          {/* Round selector pills */}
          <div
            className="flex items-center gap-2 overflow-x-auto pb-1"
            role="group"
            aria-label="Select round"
          >
            {detail.rounds.map((r) => {
              const active = r.round_number === currentRound.round_number;
              const complete = r.tables_total > 0 && r.tables_scored === r.tables_total;
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedRoundNumber(r.round_number)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border whitespace-nowrap transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card hover:bg-muted border-border text-foreground',
                  )}
                >
                  <span>Round {r.round_number}</span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.25 text-[11px]',
                      active
                        ? 'bg-white/20 text-primary-foreground'
                        : complete
                          ? 'bg-status-confirmed text-status-confirmed-foreground'
                          : 'bg-muted text-muted-foreground',
                    )}
                  >
                    {complete && <CheckCircle2 className="h-3 w-3" />}
                    {r.tables_scored}/{r.tables_total}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Tables grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {[...currentRound.tables]
              .sort((a, b) => a.table_number - b.table_number)
              .map((table) => {
                const isScored = Boolean(table.scored_at);
                const multiCopy =
                  (gameCopyCountsInRound.get(table.tournament_game_id) ?? 0) > 1 ||
                  table.copy_number > 1;
                const displayPlayers = isScored
                  ? [...table.players].sort((a, b) => {
                      const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
                      const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
                      if (ra !== rb) return ra - rb;
                      return a.display_name.localeCompare(b.display_name);
                    })
                  : table.players;

                const canSwap =
                  !isScored &&
                  currentRound.tables.filter((t) => !t.scored_at).length > 1;

                return (
                  <div
                    key={table.id}
                    className={cn(
                      'rounded-lg border bg-card p-4 flex flex-col gap-3 shadow-2xs',
                      isScored && 'border-emerald-200/80',
                    )}
                  >
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold uppercase tracking-wide text-primary">
                            Table {table.table_number}
                          </span>
                          {multiCopy && (
                            <Badge variant="outline" className="text-[10px] font-normal">
                              Copy {table.copy_number}
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-[10px] font-normal">
                            {SCORING_TYPE_META[table.scoring_type].shortLabel}
                          </Badge>
                        </div>
                        <h3 className="font-semibold text-base leading-snug mt-0.5 truncate">
                          {table.game_title}
                        </h3>
                      </div>

                      {isScored ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-status-confirmed text-status-confirmed-foreground px-2 py-0.5 text-xs font-medium shrink-0">
                          <CheckCircle2 className="h-3 w-3" /> Scored
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-status-pending text-status-pending-foreground px-2 py-0.5 text-xs font-medium shrink-0">
                          Pending
                        </span>
                      )}
                    </div>

                    {/* Seated Players */}
                    <ul className="divide-y rounded-md border bg-background/50 flex-1">
                      {displayPlayers.map((p) => (
                        <li
                          key={p.player_id}
                          className="px-2.5 py-2 flex items-center justify-between gap-2 text-sm"
                        >
                          <div className="min-w-0 flex items-center gap-1.5 flex-1">
                            {isScored && p.table_rank !== null && (
                              <span
                                className={cn(
                                  'text-xs font-medium w-8 shrink-0',
                                  p.table_rank === 1
                                    ? 'text-primary font-semibold'
                                    : 'text-muted-foreground',
                                )}
                              >
                                {formatTableRank(p.table_rank).replace(' (tie)', 'T')}
                              </span>
                            )}
                            <span
                              className={cn(
                                'truncate',
                                !p.is_active && 'text-muted-foreground line-through',
                              )}
                            >
                              {p.display_name}
                            </span>
                            {p.team_label && table.scoring_type === 'team_vp' && (
                              <Badge variant="outline" className="text-[10px] font-normal shrink-0">
                                {p.team_label}
                              </Badge>
                            )}
                          </div>

                          {isScored && (
                            <div className="flex items-center gap-1.5 text-xs shrink-0">
                              {p.raw_vp !== null && (
                                <span className="text-muted-foreground">
                                  {formatScore(p.raw_vp)} VP
                                </span>
                              )}
                              {p.is_winner === true && (
                                <Trophy className="h-3.5 w-3.5 text-primary" aria-label="Winner" />
                              )}
                              {p.bonus_awarded && (
                                <span
                                  className="inline-flex items-center text-primary font-semibold"
                                  title="Bonus awarded"
                                >
                                  <Sparkles className="h-3 w-3" />
                                </span>
                              )}
                              <span className="font-semibold text-foreground min-w-8 text-right">
                                {formatScore(p.round_score)}
                              </span>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>

                    {table.notes && (
                      <p className="text-xs text-muted-foreground italic truncate">
                        Note: {table.notes}
                      </p>
                    )}

                    {/* Actions */}
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        size="sm"
                        variant={isScored ? 'outline' : 'default'}
                        className="flex-1"
                        onClick={() => setScoringTableId(table.id)}
                      >
                        {isScored ? (
                          <>
                            <Edit3 className="h-3.5 w-3.5 mr-1.5" /> Edit Scores
                          </>
                        ) : (
                          <>
                            <ClipboardCheck className="h-3.5 w-3.5 mr-1.5" /> Enter Scores
                          </>
                        )}
                      </Button>
                      {canSwap && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openSwapDialog(table)}
                          aria-label={`Swap player on Table ${table.table_number}`}
                        >
                          <ArrowLeftRight className="h-3.5 w-3.5 sm:mr-1" />
                          <span className="hidden sm:inline">Swap</span>
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </>
      )}

      {/* By Player View */}
      {viewMode === 'by_player' && (
        <div className="space-y-3">
          <div className="relative max-w-sm">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={playerSearch}
              onChange={(e) => setPlayerSearch(e.target.value)}
              placeholder="Find a player to see their tables…"
              aria-label="Search player schedule"
              className="pl-9"
            />
          </div>

          {playerItineraries.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4">No players match.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {playerItineraries.map((item) => (
                <div key={item.player_id} className="rounded-lg border bg-card p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        'font-semibold text-sm truncate',
                        !item.is_active && 'text-muted-foreground line-through',
                      )}
                    >
                      {item.display_name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item.rounds.length} {item.rounds.length === 1 ? 'round' : 'rounds'}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {item.rounds.map((slot) => (
                      <button
                        key={`${item.player_id}-${slot.round_number}`}
                        type="button"
                        onClick={() => setScoringTableId(slot.table_id)}
                        className="w-full text-left rounded-md border bg-background/60 hover:bg-muted/60 px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 transition-colors"
                      >
                        <span className="truncate">
                          <strong className="text-primary">R{slot.round_number}:</strong>{' '}
                          Table {slot.table_number} · {slot.game_title}
                        </span>
                        {slot.scored ? (
                          <span className="font-semibold text-foreground shrink-0">
                            {formatScore(slot.round_score)}
                            {slot.bonus_awarded ? ' ★' : ''}
                          </span>
                        ) : (
                          <span className="text-muted-foreground shrink-0">Pending</span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Score Sheet */}
      <TableScoreSheet
        open={Boolean(scoringTable)}
        tournamentId={detail.tournament.id}
        table={scoringTable}
        config={detail.tournament.config}
        onOpenChange={(o) => {
          if (!o) setScoringTableId(null);
        }}
        onSaved={onDetailChange}
      />

      {/* 2-step Swap Player Dialog */}
      <Dialog
        open={Boolean(swapSourceTable)}
        onOpenChange={(o) => {
          if (!o && !swapping) setSwapSourceTable(null);
        }}
      >
        <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Swap a player — Round {currentRound?.round_number}
            </DialogTitle>
          </DialogHeader>
          {swapSourceTable && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  1. Pick player from Table {swapSourceTable.table_number} ({swapSourceTable.game_title})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {swapSourceTable.players.map((p) => {
                    const selected = swapPlayerAId === p.player_id;
                    return (
                      <button
                        key={p.player_id}
                        type="button"
                        onClick={() => setSwapPlayerAId(p.player_id)}
                        className={cn(
                          'px-3 py-1.5 rounded-md text-sm border transition-colors',
                          selected
                            ? 'bg-primary text-primary-foreground border-primary font-medium'
                            : 'bg-card hover:bg-muted border-border',
                        )}
                      >
                        {p.display_name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  2. Swap seats with someone at another unscored table
                </div>
                {otherUnscoredTablesInRound.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No other unscored tables in this round to swap with.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                    {otherUnscoredTablesInRound.map((t) => (
                      <div key={t.id} className="rounded-md border p-2.5 space-y-1.5">
                        <div className="text-xs font-medium text-muted-foreground">
                          Table {t.table_number} · {t.game_title}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {t.players.map((p) => {
                            const selected = swapPlayerBId === p.player_id;
                            return (
                              <button
                                key={p.player_id}
                                type="button"
                                onClick={() => setSwapPlayerBId(p.player_id)}
                                className={cn(
                                  'px-2.5 py-1 rounded-md text-xs border transition-colors',
                                  selected
                                    ? 'bg-primary text-primary-foreground border-primary font-medium'
                                    : 'bg-card hover:bg-muted border-border',
                                )}
                              >
                                {p.display_name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setSwapSourceTable(null)}
              disabled={swapping}
            >
              Cancel
            </Button>
            <Button
              onClick={handleConfirmSwap}
              disabled={swapping || !swapPlayerAId || !swapPlayerBId}
            >
              {swapping ? 'Swapping…' : 'Confirm swap'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
