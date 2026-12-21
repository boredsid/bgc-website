import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  Edit3,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Trophy,
  Undo2,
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
import { LogOpenPlayModal } from './LogOpenPlayModal';
import { BracketView } from './BracketView';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import {
  formatRoundForWhatsApp,
  formatScore,
  formatTableRank,
  SCORING_TYPE_META,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type {
  BracketKind,
  PlayerMovement,
  TournamentDetailPayload,
  TournamentRoundRecord,
  TournamentTableRecord,
} from '@/lib/types';

interface Props {
  detail: TournamentDetailPayload;
  onDetailChange: (next: TournamentDetailPayload) => void;
  onGoToSetup: () => void;
}

type ViewMode = 'bracket' | 'by_table' | 'by_player';

function roundDisplayLabel(round: TournamentRoundRecord): string {
  return round.meta?.label?.trim() || `Round ${round.round_number}`;
}

function bracketLabel(bracket?: BracketKind): string | null {
  switch (bracket) {
    case 'winners':
      return 'Winners';
    case 'losers':
      return 'Losers';
    case 'grand_final':
      return 'Grand Final';
    case 'grand_final_reset':
      return 'Grand Final Reset';
    case 'third_place':
      return '3rd Place';
    default:
      return null;
  }
}

function MovementChip({ movement }: { movement?: PlayerMovement }) {
  if (!movement || movement === 'stayed') return null;
  if (movement === 'promoted') {
    return (
      <span className="inline-flex items-center rounded bg-emerald-100 text-emerald-800 px-1.5 py-0.25 text-[10px] font-medium shrink-0">
        ↑ Up
      </span>
    );
  }
  if (movement === 'relegated') {
    return (
      <span className="inline-flex items-center rounded bg-amber-100 text-amber-900 px-1.5 py-0.25 text-[10px] font-medium shrink-0">
        ↓ Down
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded bg-sky-100 text-sky-900 px-1.5 py-0.25 text-[10px] font-medium shrink-0">
      New
    </span>
  );
}

function formatPlayedTimestamp(iso?: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Intl.DateTimeFormat('en-IN', {
      hour: 'numeric',
      minute: '2-digit',
      day: 'numeric',
      month: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(ms));
  } catch {
    return null;
  }
}

export function TournamentRoundsTab({ detail, onDetailChange, onGoToSetup }: Props) {
  const format = detail.tournament.format;
  const isOpenPlay = format === 'open_play';
  const isKnockout = format === 'knockout';

  const [selectedRoundNumber, setSelectedRoundNumber] = useState<number>(() => {
    const firstOpen = detail.rounds.find((r) => r.tables_scored < r.tables_total);
    return firstOpen?.round_number ?? detail.rounds[detail.rounds.length - 1]?.round_number ?? 1;
  });
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    isKnockout ? 'bracket' : 'by_table',
  );
  const [playerSearch, setPlayerSearch] = useState('');

  // Open Play state
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [openPlayGameFilter, setOpenPlayGameFilter] = useState<string>('all');
  const [openPlaySearch, setOpenPlaySearch] = useState('');
  const [deleteTableTarget, setDeleteTableTarget] = useState<{
    roundNumber: number;
    table: TournamentTableRecord;
  } | null>(null);
  const [deletingTable, setDeletingTable] = useState(false);

  // Score sheet state
  const [scoringTableId, setScoringTableId] = useState<string | null>(null);

  // Swap dialog state
  const [swapSourceTable, setSwapSourceTable] = useState<TournamentTableRecord | null>(null);
  const [swapPlayerAId, setSwapPlayerAId] = useState<string>('');
  const [swapPlayerBId, setSwapPlayerBId] = useState<string>('');
  const [swapping, setSwapping] = useState(false);

  // Next round / Undo round state
  const [generatingNext, setGeneratingNext] = useState(false);
  const [undoDialogOpen, setUndoDialogOpen] = useState(false);
  const [undoForceRequired, setUndoForceRequired] = useState(false);
  const [undoingRound, setUndoingRound] = useState(false);

  // Reset view mode cleanly if format changes (e.g. navigating between tournaments)
  useEffect(() => {
    setViewMode(isKnockout ? 'bracket' : 'by_table');
  }, [detail.tournament.id, isKnockout]);

  // Keep selected round valid when schedule changes
  useEffect(() => {
    if (detail.rounds.length === 0) return;
    if (!detail.rounds.some((r) => r.round_number === selectedRoundNumber)) {
      const firstOpen = detail.rounds.find((r) => r.tables_scored < r.tables_total);
      setSelectedRoundNumber(
        firstOpen?.round_number ?? detail.rounds[detail.rounds.length - 1].round_number,
      );
    }
  }, [detail.rounds, selectedRoundNumber]);

  const playersById = useMemo(
    () => new Map(detail.players.map((p) => [p.id, p.display_name])),
    [detail.players],
  );
  const hostPlayerIds = useMemo(
    () => new Set(detail.players.filter((p) => p.is_community_host).map((p) => p.id)),
    [detail.players],
  );

  const currentRound: TournamentRoundRecord | null = useMemo(
    () =>
      detail.rounds.find((r) => r.round_number === selectedRoundNumber) ??
      detail.rounds[0] ??
      null,
    [detail.rounds, selectedRoundNumber],
  );

  const latestRound: TournamentRoundRecord | null = useMemo(() => {
    if (detail.rounds.length === 0) return null;
    return detail.rounds.reduce((best, r) =>
      r.round_number > best.round_number ? r : best,
    );
  }, [detail.rounds]);

  const scoringTarget: { table: TournamentTableRecord; roundLabel: string } | null = useMemo(() => {
    if (!scoringTableId) return null;
    for (const r of detail.rounds) {
      const match = r.tables.find((t) => t.id === scoringTableId);
      if (match) {
        return { table: match, roundLabel: roundDisplayLabel(r) };
      }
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
          round_label: string;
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
      const rLabel = roundDisplayLabel(round);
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
            round_label: rLabel,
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
      .sort((a, b) =>
        a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' }),
      );
  }, [detail.players, detail.rounds, playerSearch]);

  // Open Play newest-first flat list of logged games
  const openPlayEntries = useMemo(() => {
    if (!isOpenPlay) return [];
    const q = openPlaySearch.trim().toLowerCase();
    const list: Array<{
      roundNumber: number;
      playedAt: string | null;
      table: TournamentTableRecord;
    }> = [];
    for (const r of detail.rounds) {
      for (const t of r.tables) {
        if (openPlayGameFilter !== 'all' && t.tournament_game_id !== openPlayGameFilter) {
          continue;
        }
        if (q) {
          const matchesGame = t.game_title.toLowerCase().includes(q);
          const matchesPlayer = t.players.some((p) =>
            p.display_name.toLowerCase().includes(q),
          );
          if (!matchesGame && !matchesPlayer) continue;
        }
        list.push({
          roundNumber: r.round_number,
          playedAt: r.meta?.played_at ?? t.scored_at,
          table: t,
        });
      }
    }
    return list.sort((a, b) => b.roundNumber - a.roundNumber);
  }, [isOpenPlay, detail.rounds, openPlayGameFilter, openPlaySearch]);

  async function handleCopyRound() {
    if (!currentRound) return;
    const label = roundDisplayLabel(currentRound);
    const text = formatRoundForWhatsApp(detail.tournament.name, currentRound, {
      playersById,
      format,
    });
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${label} for WhatsApp`);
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

  async function handleStartNextRound() {
    setGeneratingNext(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}/rounds/next`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
      onDetailChange(updated);
      const newest = updated.rounds.reduce(
        (best, r) => (r.round_number > best.round_number ? r : best),
        updated.rounds[0],
      );
      if (newest) {
        setSelectedRoundNumber(newest.round_number);
        toast.success(`Started ${roundDisplayLabel(newest)}`);
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setGeneratingNext(false);
    }
  }

  function openUndoDialog() {
    if (!latestRound) return;
    setUndoForceRequired(latestRound.tables_scored > 0);
    setUndoDialogOpen(true);
  }

  async function handleConfirmUndo(force: boolean) {
    if (!latestRound) return;
    const label = roundDisplayLabel(latestRound);
    setUndoingRound(true);
    try {
      const qs = force ? '?force=true' : '';
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}/rounds/${latestRound.id}${qs}`,
        { method: 'DELETE' },
      );
      onDetailChange(updated);
      setUndoDialogOpen(false);
      toast.success(`Undid ${label}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data as { code?: string } | null;
        if (data?.code === 'round_has_scores') {
          setUndoForceRequired(true);
          return;
        }
      }
      showApiError(err);
    } finally {
      setUndoingRound(false);
    }
  }

  async function handleConfirmDeleteOpenPlayTable() {
    if (!deleteTableTarget) return;
    setDeletingTable(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}/open-play/tables/${deleteTableTarget.table.id}`,
        { method: 'DELETE' },
      );
      onDetailChange(updated);
      setDeleteTableTarget(null);
      toast.success(`Deleted Game #${deleteTableTarget.roundNumber}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setDeletingTable(false);
    }
  }

  // ---- OPEN PLAY MODE ----
  if (isOpenPlay) {
    const canLog = detail.games.length > 0 && detail.players.length >= 2;
    return (
      <div className="space-y-4">
        {/* Top bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <Button
            onClick={() => setLogModalOpen(true)}
            disabled={!canLog}
            className="self-start"
          >
            <Plus className="h-4 w-4 mr-1.5" /> Log a Game
          </Button>

          <div className="flex items-center gap-2 flex-wrap flex-1 sm:justify-end">
            <div className="relative flex-1 sm:max-w-xs">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                value={openPlaySearch}
                onChange={(e) => setOpenPlaySearch(e.target.value)}
                placeholder="Search player or game…"
                aria-label="Filter logged games"
                className="pl-8 h-9 text-sm"
              />
            </div>
          </div>
        </div>

        {/* Game filter pills when > 1 game in pool */}
        {detail.games.length > 1 && (
          <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter by game">
            <button
              type="button"
              aria-pressed={openPlayGameFilter === 'all'}
              onClick={() => setOpenPlayGameFilter('all')}
              className={cn(
                'px-2.5 py-1 rounded-full text-xs font-medium border transition-colors',
                openPlayGameFilter === 'all'
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-card hover:bg-muted border-border text-foreground',
              )}
            >
              All games
            </button>
            {detail.games.map((g) => (
              <button
                key={g.id}
                type="button"
                aria-pressed={openPlayGameFilter === g.id}
                onClick={() => setOpenPlayGameFilter(g.id)}
                className={cn(
                  'px-2.5 py-1 rounded-full text-xs font-medium border transition-colors',
                  openPlayGameFilter === g.id
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-card hover:bg-muted border-border text-foreground',
                )}
              >
                {g.game.title}
              </button>
            ))}
          </div>
        )}

        {!canLog ? (
          <div className="rounded-lg border border-dashed bg-card p-8 text-center space-y-3">
            <Users className="h-8 w-8 mx-auto text-muted-foreground" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Add games and players first</h2>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Add at least 1 game to the pool and 2 players in Setup, then log finished games here as tables wrap up.
              </p>
            </div>
            <Button onClick={onGoToSetup}>Go to Setup</Button>
          </div>
        ) : openPlayEntries.length === 0 ? (
          <div className="rounded-lg border border-dashed bg-card p-8 text-center space-y-3">
            <ClipboardCheck className="h-8 w-8 mx-auto text-muted-foreground" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold">
                {detail.rounds.length === 0
                  ? 'No games logged yet'
                  : 'No logged games match your filter'}
              </h2>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                {detail.rounds.length === 0
                  ? 'Whenever a table finishes a game, tap “Log a Game” to record players and scores right away.'
                  : 'Try clearing the search box or choosing All games.'}
              </p>
            </div>
            {detail.rounds.length === 0 && (
              <Button onClick={() => setLogModalOpen(true)}>
                <Plus className="h-4 w-4 mr-1.5" /> Log your first game
              </Button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {openPlayEntries.map(({ roundNumber, playedAt, table }) => {
              const timestamp = formatPlayedTimestamp(playedAt);
              const ranked = [...table.players].sort((a, b) => {
                const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
                const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
                if (ra !== rb) return ra - rb;
                return a.display_name.localeCompare(b.display_name);
              });
              return (
                <div
                  key={table.id}
                  className="rounded-2xl border border-[#BFDAD4] bg-[#F4F9F8] p-4 flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold uppercase tracking-wide text-primary">
                          Game #{roundNumber}
                        </span>
                        <Badge variant="outline" className="text-[10px] font-normal">
                          {SCORING_TYPE_META[table.scoring_type].shortLabel}
                        </Badge>
                      </div>
                      <h3 className="font-semibold text-base leading-snug mt-0.5 truncate">
                        {table.game_title}
                      </h3>
                      {timestamp && (
                        <div className="text-[11px] text-muted-foreground mt-0.5">{timestamp}</div>
                      )}
                    </div>
                  </div>

                  <ul className="divide-y rounded-md border bg-background/50 flex-1">
                    {ranked.map((p) => (
                      <li
                        key={p.player_id}
                        className="px-2.5 py-2 flex items-center justify-between gap-2 text-sm"
                      >
                        <div className="min-w-0 flex items-center gap-1.5 flex-1">
                          {p.table_rank !== null && (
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
                          <span className="truncate">{p.display_name}</span>
                        </div>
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
                            <Sparkles className="h-3 w-3 text-primary" aria-label="Bonus" />
                          )}
                          <span className="font-semibold text-foreground min-w-8 text-right">
                            {formatScore(p.round_score)}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>

                  {table.notes && (
                    <p className="text-xs text-muted-foreground italic truncate">
                      Note: {table.notes}
                    </p>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1"
                      onClick={() => setScoringTableId(table.id)}
                    >
                      <Edit3 className="h-3.5 w-3.5 mr-1.5" /> Edit Scores
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => setDeleteTableTarget({ roundNumber, table })}
                      aria-label={`Delete Game #${roundNumber}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Log New Game Modal */}
        <LogOpenPlayModal
          open={logModalOpen}
          detail={detail}
          onOpenChange={setLogModalOpen}
          onSaved={onDetailChange}
        />

        {/* Edit Logged Game Scores */}
        <TableScoreSheet
          open={Boolean(scoringTarget)}
          tournamentId={detail.tournament.id}
          table={scoringTarget?.table ?? null}
          config={detail.tournament.config}
          format="open_play"
          roundLabel={scoringTarget ? `Game #${scoringTarget.table.round_number}` : null}
          onOpenChange={(o) => {
            if (!o) setScoringTableId(null);
          }}
          onSaved={onDetailChange}
        />

        {/* Confirm Delete Logged Game */}
        <Dialog
          open={Boolean(deleteTableTarget)}
          onOpenChange={(o) => {
            if (!o && !deletingTable) setDeleteTableTarget(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                Delete Game #{deleteTableTarget?.roundNumber} ({deleteTableTarget?.table.game_title})?
              </DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              This removes the logged game and recalculates standings immediately. This can’t be undone.
            </p>
            <DialogFooter>
              <Button
                variant="ghost"
                onClick={() => setDeleteTableTarget(null)}
                disabled={deletingTable}
              >
                Keep game
              </Button>
              <Button
                variant="destructive"
                onClick={handleConfirmDeleteOpenPlayTable}
                disabled={deletingTable}
              >
                {deletingTable ? 'Deleting…' : 'Delete game'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // ---- EMPTY STATE FOR SCHEDULED / ROUND-BY-ROUND FORMATS ----
  if (detail.rounds.length === 0) {
    return (
      <div className="rounded-lg border border-dashed bg-card p-8 text-center space-y-3">
        <Users className="h-8 w-8 mx-auto text-muted-foreground" />
        <div className="space-y-1">
          <h2 className="text-base font-semibold">
            {isKnockout ? 'No bracket generated yet' : 'No rounds generated yet'}
          </h2>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {isKnockout
              ? 'Pick your game and confirm the player roster in Setup, then generate Round 1 of the bracket with one tap.'
              : 'Pick your games and confirm the player roster in Setup, then generate balanced rounds and tables with one tap.'}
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

  const nextRound = detail.next_round;
  const showUndo = Boolean(detail.undo_last_round_available && latestRound);
  const currentRoundByes = currentRound?.meta?.byes ?? [];
  const currentRoundLabel = currentRound ? roundDisplayLabel(currentRound) : '';

  return (
    <div className="space-y-4">
      {/* Round-by-Round Progression Bar */}
      {(nextRound?.available || (nextRound?.label && nextRound?.reason) || showUndo) && (
        <div className="space-y-2">
          {nextRound?.available && nextRound.label && (
            <div className="rounded-lg border border-primary/35 bg-primary/8 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-foreground">
                  {nextRound.is_final
                    ? `Ready for ${nextRound.label}`
                    : `Ready to start ${nextRound.label}`}
                </div>
                <p className="text-xs text-muted-foreground">
                  All current tables are scored. Generate the next matchups now.
                </p>
              </div>
              <Button
                size="sm"
                onClick={handleStartNextRound}
                disabled={generatingNext}
                className="self-start sm:self-auto shrink-0"
              >
                {generatingNext ? (
                  'Starting…'
                ) : (
                  <>
                    Start {nextRound.label} <ArrowRight className="h-4 w-4 ml-1.5" />
                  </>
                )}
              </Button>
            </div>
          )}

          {nextRound && !nextRound.available && nextRound.label && nextRound.reason && (
            <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 shrink-0" />
                {nextRound.reason}
              </span>
              {showUndo && latestRound && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground hover:text-destructive"
                  onClick={openUndoDialog}
                >
                  <Undo2 className="h-3.5 w-3.5 mr-1" />
                  Undo {roundDisplayLabel(latestRound)}
                </Button>
              )}
            </div>
          )}

          {showUndo &&
            latestRound &&
            !(nextRound && !nextRound.available && nextRound.label && nextRound.reason) && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground hover:text-destructive"
                  onClick={openUndoDialog}
                >
                  <Undo2 className="h-3.5 w-3.5 mr-1" />
                  Undo {roundDisplayLabel(latestRound)}
                </Button>
              </div>
            )}
        </div>
      )}

      {/* Controls bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        {/* View toggle */}
        <div className="inline-flex rounded-md border bg-muted/50 p-0.5 self-start">
          {isKnockout && (
            <button
              type="button"
              aria-pressed={viewMode === 'bracket'}
              onClick={() => setViewMode('bracket')}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors',
                viewMode === 'bracket'
                  ? 'bg-card text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              Bracket
            </button>
          )}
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
            {isKnockout ? 'By Match' : 'By Table'}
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

        {(viewMode === 'by_table' || viewMode === 'bracket') && currentRound && (
          <Button variant="outline" size="sm" onClick={handleCopyRound}>
            <Copy className="h-3.5 w-3.5 mr-1.5" />
            Copy {currentRoundLabel} for WhatsApp
          </Button>
        )}
      </div>

      {/* Knockout Visual Bracket View */}
      {viewMode === 'bracket' && isKnockout && (
        <BracketView detail={detail} onSelectTable={setScoringTableId} />
      )}

      {/* By Table / By Match View */}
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
                  <span>{roundDisplayLabel(r)}</span>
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

          {/* Byes Banner */}
          {currentRoundByes.length > 0 && (
            <div className="rounded-md border border-dashed bg-muted/30 px-3.5 py-2.5 text-xs flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-foreground">
                Byes ({currentRoundByes.length}):
              </span>
              {currentRoundByes.map((b, idx) => (
                <Badge key={`${b.player_id}-${idx}`} variant="secondary" className="font-normal">
                  {playersById.get(b.player_id) ?? 'Player'}
                  {b.reason ? ` · ${b.reason}` : ''}
                </Badge>
              ))}
            </div>
          )}

          {/* Tables grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {[...currentRound.tables]
              .sort((a, b) => a.table_number - b.table_number)
              .map((table) => {
                const isScored = Boolean(table.scored_at);
                const isHill = Boolean(table.meta?.is_hill);
                const wave = table.meta?.wave;
                const physicalBoard = table.meta?.physical_table;
                const brkLabel = isKnockout ? bracketLabel(table.meta?.bracket) : null;
                const multiCopy =
                  !isKnockout &&
                  ((gameCopyCountsInRound.get(table.tournament_game_id) ?? 0) > 1 ||
                    table.copy_number > 1);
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
                      'rounded-2xl border bg-white p-4 flex flex-col gap-3',
                      isHill && 'border-amber-400 bg-amber-50/45 ring-1 ring-amber-300/60',
                      !isHill && isScored && 'border-[#BFDAD4] bg-[#F4F9F8]',
                      !isHill && !isScored && 'border-[#E5DACB]',
                    )}
                  >
                    {/* Card Header */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isHill ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 text-amber-950 px-2 py-0.5 text-[11px] font-semibold">
                              👑 Table {table.table_number} · The Hill
                            </span>
                          ) : (
                            <span className="text-xs font-semibold uppercase tracking-wide text-primary">
                              Table {table.table_number}
                            </span>
                          )}
                          {brkLabel && (
                            <Badge variant="secondary" className="text-[10px]">
                              {brkLabel}
                            </Badge>
                          )}
                          {wave && (
                            <Badge variant="outline" className="text-[10px] font-normal">
                              Wave {wave} · Board {physicalBoard ?? table.copy_number}
                            </Badge>
                          )}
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
                      {displayPlayers.map((p) => {
                        const movement = table.meta?.movements?.[p.player_id];
                        return (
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
                              {(p.is_community_host || hostPlayerIds.has(p.player_id)) && (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] border-accent/40 text-accent bg-accent/10 shrink-0"
                                >
                                  Host
                                </Badge>
                              )}
                              <MovementChip movement={movement} />
                              {p.team_label && table.scoring_type === 'team_vp' && (
                                <Badge
                                  variant="outline"
                                  className="text-[10px] font-normal shrink-0"
                                >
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
                                  <Trophy
                                    className="h-3.5 w-3.5 text-primary"
                                    aria-label="Winner"
                                  />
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
                        );
                      })}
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
                          <strong className="text-primary">{slot.round_label}:</strong> Table{' '}
                          {slot.table_number} · {slot.game_title}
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
        open={Boolean(scoringTarget)}
        tournamentId={detail.tournament.id}
        table={scoringTarget?.table ?? null}
        config={detail.tournament.config}
        format={format}
        roundLabel={scoringTarget?.roundLabel ?? null}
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
            <DialogTitle>Swap a player — {currentRoundLabel}</DialogTitle>
          </DialogHeader>
          {swapSourceTable && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  1. Pick player from Table {swapSourceTable.table_number} (
                  {swapSourceTable.game_title})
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
                        {(p.is_community_host || hostPlayerIds.has(p.player_id)) ? ' · Host' : ''}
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
                                {(p.is_community_host || hostPlayerIds.has(p.player_id)) ? ' · Host' : ''}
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

      {/* Confirm Undo Latest Round Dialog */}
      <Dialog
        open={undoDialogOpen}
        onOpenChange={(o) => {
          if (!o && !undoingRound) setUndoDialogOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Undo {latestRound ? roundDisplayLabel(latestRound) : 'latest round'}?
            </DialogTitle>
          </DialogHeader>
          <div className="text-sm text-muted-foreground space-y-2">
            {undoForceRequired && latestRound ? (
              <p className="text-destructive font-medium">
                {roundDisplayLabel(latestRound)} already has {latestRound.tables_scored} scored{' '}
                {latestRound.tables_scored === 1 ? 'table' : 'tables'}. Undoing this round will
                permanently delete those scores and remove the round.
              </p>
            ) : (
              <p>
                This removes {latestRound ? roundDisplayLabel(latestRound) : 'the latest round'} so
                you can edit earlier round scores or adjust players before generating it again.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setUndoDialogOpen(false)}
              disabled={undoingRound}
            >
              Keep round
            </Button>
            <Button
              variant="destructive"
              onClick={() => handleConfirmUndo(undoForceRequired)}
              disabled={undoingRound}
            >
              {undoingRound
                ? 'Undoing…'
                : undoForceRequired
                  ? 'Delete scores & undo round'
                  : 'Undo round'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
