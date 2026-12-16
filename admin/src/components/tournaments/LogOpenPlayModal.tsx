import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus, Search, Sparkles, Trophy, UserPlus, Users } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { fetchAdmin, showApiError } from '@/lib/api';
import { parsePhone } from '@/lib/validation';
import {
  formatScore,
  formatTableRank,
  normalizeConfigForFormat,
  previewTableScores,
  SCORING_TYPE_META,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type {
  FeasibilityResult,
  ScoredEntry,
  ScoreInputEntry,
  TournamentDetailPayload,
  TournamentPlayerRecord,
} from '@/lib/types';

export interface LogOpenPlayModalProps {
  open: boolean;
  detail: TournamentDetailPayload;
  onOpenChange: (open: boolean) => void;
  onSaved: (next: TournamentDetailPayload) => void;
}

function parseNumericInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function LogOpenPlayModal({
  open,
  detail,
  onOpenChange,
  onSaved,
}: LogOpenPlayModalProps) {
  const tournamentId = detail.tournament.id;
  const openPlayConfig = useMemo(
    () => normalizeConfigForFormat('open_play', detail.tournament.config),
    [detail.tournament.config],
  );

  const sortedGames = useMemo(
    () =>
      [...detail.games].sort((a, b) => {
        if (a.display_order !== b.display_order) return a.display_order - b.display_order;
        return a.created_at.localeCompare(b.created_at);
      }),
    [detail.games],
  );

  const [selectedGameId, setSelectedGameId] = useState<string>('');
  const [selectedPlayerIds, setSelectedPlayerIds] = useState<string[]>([]);
  const [playerQuery, setPlayerQuery] = useState('');

  // Quick walk-in inline state
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [walkInName, setWalkInName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [addingWalkIn, setAddingWalkIn] = useState(false);

  // Score state
  const [vpText, setVpText] = useState<Record<string, string>>({});
  const [manualRanks, setManualRanks] = useState<Record<string, number | null>>({});
  const [winners, setWinners] = useState<Record<string, boolean>>({});
  const [teamMode, setTeamMode] = useState<'by_team' | 'per_player'>('by_team');
  const [teamNames, setTeamNames] = useState<string[]>(['Team 1', 'Team 2']);
  const [playerTeam, setPlayerTeam] = useState<Record<string, string>>({});
  const [teamVpText, setTeamVpText] = useState<Record<string, string>>({
    'Team 1': '',
    'Team 2': '',
  });
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSelectedGameId(sortedGames.length === 1 ? sortedGames[0].id : sortedGames[0]?.id ?? '');
      setSelectedPlayerIds([]);
      setPlayerQuery('');
      setWalkInOpen(false);
      setWalkInName('');
      setWalkInPhone('');
      setVpText({});
      setManualRanks({});
      setWinners({});
      setTeamMode('by_team');
      setTeamNames(['Team 1', 'Team 2']);
      setPlayerTeam({});
      setTeamVpText({ 'Team 1': '', 'Team 2': '' });
      setNotes('');
    }
    wasOpenRef.current = open;
  }, [open, sortedGames]);

  const selectedGame = useMemo(
    () => sortedGames.find((g) => g.id === selectedGameId) ?? null,
    [sortedGames, selectedGameId],
  );

  // Sort active players first, then inactive
  const sortedPlayers = useMemo(() => {
    const q = playerQuery.trim().toLowerCase();
    return [...detail.players]
      .filter((p) => {
        if (!q) return true;
        return (
          p.display_name.toLowerCase().includes(q) ||
          (p.phone ?? '').includes(q)
        );
      })
      .sort((a, b) => {
        if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
        return a.display_name.localeCompare(b.display_name, undefined, { sensitivity: 'base' });
      });
  }, [detail.players, playerQuery]);

  const playerById = useMemo(
    () => new Map(detail.players.map((p) => [p.id, p])),
    [detail.players],
  );

  const selectedPlayers: TournamentPlayerRecord[] = useMemo(
    () =>
      selectedPlayerIds
        .map((id) => playerById.get(id))
        .filter((p): p is TournamentPlayerRecord => Boolean(p)),
    [selectedPlayerIds, playerById],
  );

  function togglePlayer(playerId: string) {
    setSelectedPlayerIds((prev) => {
      if (prev.includes(playerId)) {
        return prev.filter((id) => id !== playerId);
      }
      if (selectedGame && prev.length >= selectedGame.max_players) {
        toast.error(`${selectedGame.game.title} allows at most ${selectedGame.max_players} players.`);
        return prev;
      }
      // Assign sensible default team when adding a player
      setPlayerTeam((pt) => {
        if (pt[playerId]) return pt;
        return { ...pt, [playerId]: prev.length % 2 === 0 ? 'Team 1' : 'Team 2' };
      });
      return [...prev, playerId];
    });
  }

  function handleSelectGame(gameId: string) {
    setSelectedGameId(gameId);
    setVpText({});
    setManualRanks({});
    setWinners({});
    setTeamVpText({ 'Team 1': '', 'Team 2': '' });
  }

  async function handleQuickWalkIn() {
    const trimmedName = walkInName.trim();
    if (!trimmedName) {
      toast.error('Enter the walk-in player’s name.');
      return;
    }
    const rawPhone = walkInPhone.trim();
    const digits = rawPhone ? parsePhone(rawPhone) : '';
    if (rawPhone && digits.length !== 10) {
      toast.error('Phone must be 10 digits (or leave it blank).');
      return;
    }

    setAddingWalkIn(true);
    try {
      const res = await fetchAdmin<{
        player: TournamentPlayerRecord;
        feasibility: FeasibilityResult;
      }>(`/api/admin/tournaments/${tournamentId}/players`, {
        method: 'POST',
        body: JSON.stringify({
          display_name: trimmedName,
          phone: digits || null,
        }),
      });
      onSaved({
        ...detail,
        players: [...detail.players, res.player],
        feasibility: res.feasibility,
      });
      setSelectedPlayerIds((prev) => {
        if (prev.includes(res.player.id)) return prev;
        if (selectedGame && prev.length >= selectedGame.max_players) return prev;
        return [...prev, res.player.id];
      });
      setPlayerTeam((pt) => ({
        ...pt,
        [res.player.id]: selectedPlayerIds.length % 2 === 0 ? 'Team 1' : 'Team 2',
      }));
      setWalkInName('');
      setWalkInPhone('');
      setWalkInOpen(false);
      toast.success(`Added & selected ${res.player.display_name}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setAddingWalkIn(false);
    }
  }

  const playerCountValid =
    Boolean(selectedGame) &&
    selectedPlayers.length >= (selectedGame?.min_players ?? 2) &&
    selectedPlayers.length <= (selectedGame?.max_players ?? 99);

  const entries: ScoreInputEntry[] = useMemo(() => {
    if (!selectedGame || selectedPlayers.length === 0) return [];
    const st = selectedGame.scoring_type;
    if (st === 'individual_vp') {
      return selectedPlayers.map((p) => ({
        player_id: p.id,
        raw_vp: parseNumericInput(vpText[p.id] ?? ''),
      }));
    }
    if (st === 'individual_rank') {
      return selectedPlayers.map((p) => ({
        player_id: p.id,
        manual_rank: manualRanks[p.id] ?? null,
      }));
    }
    if (st === 'single_winner') {
      return selectedPlayers.map((p) => ({
        player_id: p.id,
        is_winner: winners[p.id] === true,
      }));
    }
    if (st === 'team_win_loss') {
      return selectedPlayers.map((p) => ({
        player_id: p.id,
        is_winner: winners[p.id] === true,
        team_label: winners[p.id] === true ? 'Winners' : 'Others',
      }));
    }
    // team_vp
    if (teamMode === 'by_team') {
      return selectedPlayers.map((p) => {
        const label = playerTeam[p.id] ?? teamNames[0] ?? 'Team 1';
        return {
          player_id: p.id,
          raw_vp: parseNumericInput(teamVpText[label] ?? ''),
          team_label: label,
        };
      });
    }
    return selectedPlayers.map((p) => ({
      player_id: p.id,
      raw_vp: parseNumericInput(vpText[p.id] ?? ''),
      team_label: playerTeam[p.id] ?? null,
    }));
  }, [selectedGame, selectedPlayers, vpText, manualRanks, winners, teamMode, playerTeam, teamNames, teamVpText]);

  const preview = useMemo(() => {
    if (!selectedGame || !playerCountValid) return null;
    return previewTableScores(selectedGame.scoring_type, entries, openPlayConfig, {
      format: 'open_play',
    });
  }, [selectedGame, playerCountValid, entries, openPlayConfig]);

  const previewByPlayer = useMemo(() => {
    const map = new Map<string, ScoredEntry>();
    if (preview?.ok) {
      for (const r of preview.results) {
        map.set(r.player_id, r);
      }
    }
    return map;
  }, [preview]);

  function addTeam() {
    if (teamNames.length >= Math.max(2, selectedPlayers.length)) return;
    const nextLabel = `Team ${teamNames.length + 1}`;
    setTeamNames((prev) => [...prev, nextLabel]);
    setTeamVpText((prev) => ({ ...prev, [nextLabel]: '' }));
  }

  async function handleSave() {
    if (!selectedGame || !playerCountValid || !preview?.ok) return;
    setSaving(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${tournamentId}/open-play/tables`,
        {
          method: 'POST',
          body: JSON.stringify({
            tournament_game_id: selectedGame.id,
            entries,
            notes: notes.trim() || null,
          }),
        },
      );
      toast.success(`Logged ${selectedGame.game.title}`);
      onSaved(updated);
      onOpenChange(false);
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  const activeTeamsInUse = teamNames.filter((t) =>
    selectedPlayers.some((p) => (playerTeam[p.id] ?? teamNames[0]) === t),
  );
  const n = selectedPlayers.length;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="!h-[95dvh] md:!h-full md:!right-0 md:!left-auto md:!top-0 md:!bottom-0 md:!w-full md:!max-w-xl rounded-t-[20px] md:rounded-none flex flex-col p-0 gap-0 bg-[#FFF8F0] border-l border-[#E8DECF]"
      >
        <SheetHeader className="px-4 pt-4 md:px-6 md:pt-5 pb-3.5 border-b border-[#E8DECF] bg-white shrink-0">
          <SheetTitle className="sg text-[22px] font-bold text-[#1A1A1A]">Log a finished game</SheetTitle>
          <SheetDescription className="text-[14px] text-[#5E574C]">
            Pick the game, tap the players who played, and enter the scores.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 space-y-5">
          {/* Step 1: Pick Game */}
          <section className="space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              1. Pick game
            </div>
            {sortedGames.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Add at least one game in Setup before logging games.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Choose game">
                {sortedGames.map((g) => {
                  const selected = g.id === selectedGameId;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => handleSelectGame(g.id)}
                      className={cn(
                        'px-3 py-2 rounded-lg border text-left transition-colors',
                        selected
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-card hover:bg-muted border-border text-foreground',
                      )}
                    >
                      <div className="text-sm font-medium leading-tight">{g.game.title}</div>
                      <div
                        className={cn(
                          'text-[11px] mt-0.5',
                          selected ? 'text-primary-foreground/85' : 'text-muted-foreground',
                        )}
                      >
                        {g.min_players}–{g.max_players} players ·{' '}
                        {SCORING_TYPE_META[g.scoring_type].shortLabel}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Step 2: Pick Players */}
          {selectedGame && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    2. Pick players
                  </span>
                  <Badge
                    variant={playerCountValid ? 'secondary' : 'outline'}
                    className={cn(
                      'text-[11px]',
                      playerCountValid
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-200'
                        : 'text-amber-800 border-amber-300 bg-amber-50',
                    )}
                  >
                    {selectedPlayers.length} selected ({selectedGame.min_players}–
                    {selectedGame.max_players})
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setWalkInOpen((o) => !o)}
                >
                  <UserPlus className="h-3.5 w-3.5 mr-1" /> Quick walk-in
                </Button>
              </div>

              {walkInOpen && (
                <div className="rounded-lg border bg-muted/30 p-3 space-y-2.5">
                  <div className="text-xs font-medium">Add walk-in player</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      placeholder="Player name *"
                      aria-label="Walk-in player name"
                      value={walkInName}
                      onChange={(e) => setWalkInName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleQuickWalkIn();
                      }}
                    />
                    <Input
                      placeholder="10-digit phone (optional)"
                      aria-label="Walk-in player phone"
                      inputMode="numeric"
                      value={walkInPhone}
                      onChange={(e) => setWalkInPhone(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleQuickWalkIn();
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => setWalkInOpen(false)}
                      disabled={addingWalkIn}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={handleQuickWalkIn}
                      disabled={addingWalkIn || !walkInName.trim()}
                    >
                      {addingWalkIn ? 'Adding…' : 'Add & select'}
                    </Button>
                  </div>
                </div>
              )}

              <div className="relative">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  placeholder="Search players…"
                  aria-label="Search players to log"
                  value={playerQuery}
                  onChange={(e) => setPlayerQuery(e.target.value)}
                  className="pl-8 h-9 text-sm"
                />
              </div>

              <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto p-0.5">
                {sortedPlayers.map((p) => {
                  const selected = selectedPlayerIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => togglePlayer(p.id)}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-medium border transition-colors',
                        selected
                          ? 'bg-primary text-primary-foreground border-primary'
                          : p.is_active
                            ? 'bg-card hover:bg-muted border-border text-foreground'
                            : 'bg-muted/40 hover:bg-muted border-dashed border-border text-muted-foreground',
                      )}
                    >
                      {selected && <Check className="h-3 w-3" />}
                      <span>{p.display_name}</span>
                    </button>
                  );
                })}
                {sortedPlayers.length === 0 && (
                  <p className="text-xs text-muted-foreground py-2">
                    No matching players — use Quick walk-in above to add someone.
                  </p>
                )}
              </div>
            </section>
          )}

          {/* Step 3: Enter Scores */}
          {selectedGame && playerCountValid && (
            <section className="space-y-3 pt-2 border-t">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  3. Enter scores · {SCORING_TYPE_META[selectedGame.scoring_type].label}
                </span>
                <Badge variant="outline" className="text-[10px]">
                  {openPlayConfig.scoring_mode === 'win_points'
                    ? `Win ${formatScore(openPlayConfig.win_points)} / Play ${formatScore(openPlayConfig.participation_points)}`
                    : 'Normalized'}
                </Badge>
              </div>

              {/* Live summary bar */}
              {(selectedGame.scoring_type === 'individual_vp' ||
                selectedGame.scoring_type === 'team_vp' ||
                selectedGame.scoring_type === 'individual_rank') && (
                <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                  {preview?.ok ? (
                    openPlayConfig.scoring_mode === 'win_points' ? (
                      <span>
                        Win Points: Winner{' '}
                        <strong className="text-foreground">
                          {formatScore(openPlayConfig.win_points)}
                        </strong>{' '}
                        · Others{' '}
                        <strong className="text-foreground">
                          {formatScore(openPlayConfig.participation_points)}
                        </strong>
                      </span>
                    ) : preview.average_vp !== null ? (
                      <>
                        <span>
                          Table average:{' '}
                          <strong className="text-foreground">
                            {formatScore(preview.average_vp)}
                          </strong>
                        </span>
                        {preview.bonus_threshold !== null && openPlayConfig.bonus_points > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Sparkles className="h-3.5 w-3.5 text-primary" />
                            Bonus (+{formatScore(openPlayConfig.bonus_points)}) at ≥{' '}
                            <strong className="text-foreground">
                              {formatScore(preview.bonus_threshold)}
                            </strong>
                          </span>
                        ) : (
                          <span className="text-muted-foreground">No bonus</span>
                        )}
                      </>
                    ) : null
                  ) : (
                    <span className="text-muted-foreground">
                      {preview && !preview.ok
                        ? preview.error
                        : 'Enter scores to preview points.'}
                    </span>
                  )}
                </div>
              )}

              {/* Individual VP */}
              {selectedGame.scoring_type === 'individual_vp' && (
                <div className="space-y-2">
                  {selectedPlayers.map((p) => {
                    const res = previewByPlayer.get(p.id);
                    return (
                      <div
                        key={p.id}
                        className="rounded-lg border bg-card p-3 flex items-center gap-3"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm truncate">{p.display_name}</div>
                          <div className="text-xs text-muted-foreground">
                            {res ? (
                              <>
                                {formatTableRank(res.table_rank)}
                                {res.bonus_awarded && (
                                  <span className="text-primary font-medium ml-1.5">★ Bonus</span>
                                )}
                              </>
                            ) : (
                              'Awaiting VP'
                            )}
                          </div>
                        </div>
                        <div className="w-24">
                          <Input
                            type="text"
                            inputMode="decimal"
                            placeholder="VP"
                            aria-label={`${p.display_name} VP`}
                            value={vpText[p.id] ?? ''}
                            onChange={(e) =>
                              setVpText((prev) => ({ ...prev, [p.id]: e.target.value }))
                            }
                            className="text-right font-medium"
                          />
                        </div>
                        <div className="w-14 text-right shrink-0">
                          <div className="text-[11px] text-muted-foreground">Pts</div>
                          <div className="text-sm font-semibold">
                            {res ? formatScore(res.round_score) : '—'}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Individual Rank */}
              {selectedGame.scoring_type === 'individual_rank' && (
                <div className="space-y-2.5">
                  {selectedPlayers.map((p) => {
                    const chosen = manualRanks[p.id];
                    const res = previewByPlayer.get(p.id);
                    return (
                      <div key={p.id} className="rounded-lg border bg-card p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-sm truncate">{p.display_name}</span>
                          <span className="text-sm font-semibold">
                            {res ? `${formatScore(res.round_score)} pts` : '—'}
                          </span>
                        </div>
                        <div
                          className="flex items-center gap-1.5 flex-wrap"
                          role="group"
                          aria-label={`Rank for ${p.display_name}`}
                        >
                          {Array.from({ length: n }, (_, idx) => idx + 1).map((rankNum) => {
                            const active = chosen === rankNum;
                            return (
                              <button
                                key={rankNum}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  setManualRanks((prev) => ({
                                    ...prev,
                                    [p.id]: active ? null : rankNum,
                                  }))
                                }
                                className={cn(
                                  'min-w-10 h-9 px-2.5 rounded-md text-sm font-medium border transition-colors',
                                  active
                                    ? 'bg-primary text-primary-foreground border-primary'
                                    : 'bg-background hover:bg-muted border-border',
                                )}
                              >
                                {rankNum}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Single Winner */}
              {selectedGame.scoring_type === 'single_winner' && (
                <div className="space-y-2" role="radiogroup" aria-label="Select game winner">
                  {selectedPlayers.map((p) => {
                    const isWin = winners[p.id] === true;
                    const res = previewByPlayer.get(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={isWin}
                        onClick={() => {
                          const next: Record<string, boolean> = {};
                          for (const pl of selectedPlayers) {
                            next[pl.id] = pl.id === p.id;
                          }
                          setWinners(next);
                        }}
                        className={cn(
                          'w-full text-left rounded-lg border p-3 flex items-center justify-between gap-3 transition-all',
                          isWin
                            ? 'border-primary bg-primary/10 ring-1 ring-primary'
                            : 'bg-card hover:bg-muted/50',
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={cn(
                              'h-6 w-6 rounded-full border flex items-center justify-center shrink-0',
                              isWin
                                ? 'bg-primary border-primary text-primary-foreground'
                                : 'border-muted-foreground/40',
                            )}
                          >
                            {isWin && <Trophy className="h-3.5 w-3.5" />}
                          </span>
                          <span className="font-medium text-sm truncate">{p.display_name}</span>
                        </div>
                        <span className="text-sm font-semibold shrink-0">
                          {res ? `${formatScore(res.round_score)} pts` : '—'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Team VP */}
              {selectedGame.scoring_type === 'team_vp' && (
                <div className="space-y-3">
                  <div className="inline-flex rounded-md border bg-muted/50 p-0.5">
                    <button
                      type="button"
                      aria-pressed={teamMode === 'by_team'}
                      onClick={() => setTeamMode('by_team')}
                      className={cn(
                        'px-3 py-1 text-xs font-medium rounded-sm',
                        teamMode === 'by_team'
                          ? 'bg-card text-foreground shadow-2xs'
                          : 'text-muted-foreground',
                      )}
                    >
                      By Team
                    </button>
                    <button
                      type="button"
                      aria-pressed={teamMode === 'per_player'}
                      onClick={() => setTeamMode('per_player')}
                      className={cn(
                        'px-3 py-1 text-xs font-medium rounded-sm',
                        teamMode === 'per_player'
                          ? 'bg-card text-foreground shadow-2xs'
                          : 'text-muted-foreground',
                      )}
                    >
                      Per Player
                    </button>
                  </div>

                  {teamMode === 'by_team' ? (
                    <div className="space-y-3">
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <Label className="text-xs text-muted-foreground">Assign teams</Label>
                          {teamNames.length < selectedPlayers.length && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={addTeam}
                            >
                              <Plus className="h-3.5 w-3.5 mr-1" /> Add team
                            </Button>
                          )}
                        </div>
                        {selectedPlayers.map((p) => {
                          const assigned = playerTeam[p.id] ?? teamNames[0] ?? 'Team 1';
                          const res = previewByPlayer.get(p.id);
                          return (
                            <div
                              key={p.id}
                              className="rounded-lg border bg-card p-2.5 flex items-center justify-between gap-2 flex-wrap"
                            >
                              <span className="font-medium text-sm">{p.display_name}</span>
                              <div className="flex items-center gap-1.5">
                                {teamNames.map((tName) => (
                                  <button
                                    key={tName}
                                    type="button"
                                    aria-pressed={assigned === tName}
                                    onClick={() =>
                                      setPlayerTeam((prev) => ({ ...prev, [p.id]: tName }))
                                    }
                                    className={cn(
                                      'px-2 py-0.5 rounded text-xs border',
                                      assigned === tName
                                        ? 'bg-primary text-primary-foreground border-primary'
                                        : 'bg-background hover:bg-muted',
                                    )}
                                  >
                                    {tName}
                                  </button>
                                ))}
                                {res && (
                                  <span className="text-xs font-semibold ml-1">
                                    {formatScore(res.round_score)}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="space-y-2">
                        {activeTeamsInUse.map((tName) => (
                          <div
                            key={tName}
                            className="rounded-lg border bg-card p-2.5 flex items-center justify-between gap-3"
                          >
                            <span className="text-sm font-medium flex items-center gap-1.5">
                              <Users className="h-3.5 w-3.5 text-muted-foreground" />
                              {tName}
                            </span>
                            <Input
                              type="text"
                              inputMode="decimal"
                              placeholder="Team VP"
                              aria-label={`${tName} VP`}
                              value={teamVpText[tName] ?? ''}
                              onChange={(e) =>
                                setTeamVpText((prev) => ({ ...prev, [tName]: e.target.value }))
                              }
                              className="w-24 text-right font-medium"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {selectedPlayers.map((p) => {
                        const res = previewByPlayer.get(p.id);
                        return (
                          <div
                            key={p.id}
                            className="rounded-lg border bg-card p-3 flex items-center gap-3"
                          >
                            <span className="flex-1 font-medium text-sm truncate">
                              {p.display_name}
                            </span>
                            <Input
                              type="text"
                              inputMode="decimal"
                              placeholder="VP"
                              aria-label={`${p.display_name} VP`}
                              value={vpText[p.id] ?? ''}
                              onChange={(e) =>
                                setVpText((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              className="w-24 text-right font-medium"
                            />
                            <span className="w-12 text-right text-sm font-semibold">
                              {res ? formatScore(res.round_score) : '—'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Team Win/Loss */}
              {selectedGame.scoring_type === 'team_win_loss' && (
                <div className="space-y-2" role="group" aria-label="Select winning team players">
                  {selectedPlayers.map((p) => {
                    const isWin = winners[p.id] === true;
                    const res = previewByPlayer.get(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="checkbox"
                        aria-checked={isWin}
                        onClick={() =>
                          setWinners((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                        }
                        className={cn(
                          'w-full text-left rounded-lg border p-3 flex items-center justify-between gap-3 transition-all',
                          isWin
                            ? 'border-primary bg-primary/10 ring-1 ring-primary'
                            : 'bg-card hover:bg-muted/50',
                        )}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={cn(
                              'h-5 w-5 rounded border flex items-center justify-center shrink-0',
                              isWin
                                ? 'bg-primary border-primary text-primary-foreground'
                                : 'border-muted-foreground/40 bg-background',
                            )}
                          >
                            {isWin && <Check className="h-3.5 w-3.5" />}
                          </span>
                          <span className="font-medium text-sm truncate">{p.display_name}</span>
                        </div>
                        <span className="text-sm font-semibold shrink-0">
                          {res ? `${formatScore(res.round_score)} pts` : '—'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Optional notes */}
              <div className="pt-2 space-y-1.5">
                <Label htmlFor="open-play-notes">
                  Notes (optional)
                </Label>
                <Input
                  id="open-play-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Expansion used, tie-breaker note…"
                />
              </div>
            </section>
          )}
        </div>

        <div
          className="border-t border-[#E8DECF] bg-white px-4 md:px-6 py-3 flex items-center justify-end gap-2 shrink-0"
          style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
        >
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={saving || !playerCountValid || !preview?.ok}
          >
            {saving ? 'Saving…' : 'Save Game'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
