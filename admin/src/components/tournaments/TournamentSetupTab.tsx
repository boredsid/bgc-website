import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RefreshCw,
  Shuffle,
  Trash2,
  UserMinus,
  UserPlus,
  UserCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NumberInput } from '@/components/NumberInput';
import { GameSearchPicker } from '@/components/GameSearchPicker';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { parsePhone } from '@/lib/validation';
import {
  describeLateSeating,
  hasTournamentStarted,
  isScheduleStale,
  lateSeatRoundOptions,
  parseGamePlayerBounds,
  SCORING_TYPE_META,
  SCORING_TYPE_ORDER,
  TOURNAMENT_FORMAT_META,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type {
  FeasibilityIssue,
  FeasibilityResult,
  Game,
  KingOfTheHillConfig,
  KnockoutConfig,
  LateSeatingSummary,
  ScoringType,
  TournamentDetailPayload,
  TournamentFormat,
  TournamentGameRecord,
  TournamentPlayerRecord,
} from '@/lib/types';

/** Shows the outcome of seating late joiners: a success toast plus any "no open seat" warnings. */
function toastLateSeating(seating: LateSeatingSummary) {
  const { summary, warnings } = describeLateSeating(seating);
  toast.success(summary);
  for (const w of warnings) toast.warning(w, { duration: 10_000 });
}

/** "Seat them from" picker for players joining a running Tabletop Tour. */
function SeatFromRoundField({
  options,
  value,
  onChange,
  disabled,
}: {
  options: number[];
  value: number | null;
  onChange: (round: number) => void;
  disabled?: boolean;
}) {
  if (options.length === 0) {
    return (
      <div className="text-xs rounded-md bg-amber-50 text-amber-950 border border-amber-200 p-2">
        Every round has already started, so they’ll be added to the roster but not seated anywhere.
      </div>
    );
  }
  const from = value ?? options[0];
  return (
    <div className="space-y-1.5">
      <Label htmlFor="seat-from-round">Seat them from</Label>
      <Select
        value={String(from)}
        onValueChange={(v) => onChange(Number(v))}
        disabled={disabled}
      >
        <SelectTrigger id="seat-from-round" className="w-full h-9">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((n, i) => (
            <SelectItem key={n} value={String(n)}>
              Round {n}
              {i === 0 ? ' (next unscored round)' : ''}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        They get an open seat at a table in Round {from}
        {from < options[options.length - 1] ? ' and every round after it' : ''}. Nobody already seated moves.
        {from > 1 ? ` Rounds before Round ${from} count as 0.` : ''} If a round is still being played, start from the one after it.
      </p>
    </div>
  );
}

interface Props {
  detail: TournamentDetailPayload;
  onDetailChange: (next: TournamentDetailPayload) => void;
  onRefresh: () => Promise<void> | void;
  onGoToRounds: () => void;
}

interface PhoneLookupResponse {
  user: {
    id?: string | null;
    found: boolean;
    name: string | null;
    email: string | null;
    is_community_host?: boolean;
  };
}

function isGuestPlaceholder(player: TournamentPlayerRecord): boolean {
  return (
    (player.seat_index !== null && player.seat_index > 1) ||
    /\+\d+$/.test(player.display_name.trim())
  );
}

interface GameCardProps {
  game: TournamentGameRecord;
  format: TournamentFormat;
  index: number;
  totalGames: number;
  issues: FeasibilityIssue[];
  busy: boolean;
  onUpdate: (
    tgId: string,
    patch: Partial<{
      copies: number;
      min_players: number;
      max_players: number;
      scoring_type: ScoringType;
    }>,
  ) => Promise<void>;
  onMove: (index: number, delta: -1 | 1) => Promise<void>;
  onDelete: (tg: TournamentGameRecord) => Promise<void>;
}

function formatGamesSubtitle(format: TournamentFormat): string {
  switch (format) {
    case 'single_game_open':
      return '1 game required — everyone plays this game across all heats.';
    case 'round_robin':
      return '1v1 matches — games must allow 2 players. Multiple games rotate across rounds.';
    case 'king_of_the_hill':
      return 'Add 1 game to play every round, or multiple games to rotate each round.';
    case 'open_play':
      return 'Game pool — players can log any of these games from Games Log.';
    case 'knockout':
      return '1 game required — all bracket matches are played on this game.';
    case 'tabletop_tour':
    default:
      return 'Add one game per round — every player plays each selected game once.';
  }
}

function TournamentGameCard({
  game,
  format,
  index,
  totalGames,
  issues,
  busy,
  onUpdate,
  onMove,
  onDelete,
}: GameCardProps) {
  const [copies, setCopies] = useState<number | null>(game.copies);
  const [minPlayers, setMinPlayers] = useState<number | null>(game.min_players);
  const [maxPlayers, setMaxPlayers] = useState<number | null>(game.max_players);

  useEffect(() => {
    setCopies(game.copies);
    setMinPlayers(game.min_players);
    setMaxPlayers(game.max_players);
  }, [game.copies, game.min_players, game.max_players]);

  const effectiveCopies = Math.max(1, Math.round(copies ?? game.copies));
  const effectiveMin = Math.max(2, Math.round(minPlayers ?? game.min_players));
  const effectiveMax = Math.max(effectiveMin, Math.round(maxPlayers ?? game.max_players));
  const roundsCount = Math.max(1, totalGames);
  const perRoundCap = effectiveCopies * effectiveMax;
  const acrossRoundsCap = perRoundCap * roundsCount;

  const capacitySummary =
    format === 'open_play'
      ? `${effectiveMin}–${effectiveMax} players/game · ${effectiveCopies} ${effectiveCopies === 1 ? 'copy' : 'copies'}`
      : format === 'round_robin'
        ? `1v1 matches · up to ${effectiveCopies} simultaneous ${effectiveCopies === 1 ? 'table' : 'tables'}`
        : format === 'knockout'
          ? `${effectiveMin}–${effectiveMax} players/table · ${effectiveCopies} ${effectiveCopies === 1 ? 'copy' : 'copies'} (extra matches run in waves)`
          : format === 'single_game_open' || format === 'king_of_the_hill'
            ? `Up to ${perRoundCap}/round across ${effectiveCopies} ${effectiveCopies === 1 ? 'copy' : 'copies'}`
            : `Up to ${perRoundCap}/round · ${acrossRoundsCap} across ${roundsCount} ${roundsCount === 1 ? 'round' : 'rounds'}`;

  async function commitBounds() {
    const nextCopies = Math.max(1, Math.round(copies ?? game.copies));
    const nextMin = Math.max(2, Math.round(minPlayers ?? game.min_players));
    const nextMax = Math.max(nextMin, Math.round(maxPlayers ?? game.max_players));
    setCopies(nextCopies);
    setMinPlayers(nextMin);
    setMaxPlayers(nextMax);
    if (
      nextCopies === game.copies &&
      nextMin === game.min_players &&
      nextMax === game.max_players
    ) {
      return;
    }
    await onUpdate(game.id, {
      copies: nextCopies,
      min_players: nextMin,
      max_players: nextMax,
    });
  }

  return (
    <div
      className={cn(
        'rounded-lg border bg-card p-3.5 space-y-3',
        issues.length > 0 && 'border-amber-400 ring-1 ring-amber-300/60',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded bg-muted text-xs font-medium text-muted-foreground">
              {index + 1}
            </span>
            <h3 className="font-semibold text-sm truncate">{game.game.title}</h3>
            {game.game.complexity && (
              <Badge variant="outline" className="text-[11px] font-normal">
                {game.game.complexity}
              </Badge>
            )}
            {game.has_scored_tables && (
              <Badge variant="secondary" className="text-[11px]">
                Scored
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            {capacitySummary}
            {game.game.player_count ? ` (box: ${game.game.player_count})` : ''}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {totalGames > 1 && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                disabled={busy || index === 0}
                onClick={() => onMove(index, -1)}
                aria-label={`Move ${game.game.title} up`}
              >
                <ArrowUp className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                disabled={busy || index === totalGames - 1}
                onClick={() => onMove(index, 1)}
                aria-label={`Move ${game.game.title} down`}
              >
                <ArrowDown className="h-4 w-4" />
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-destructive"
            disabled={busy || game.has_scored_tables}
            onClick={() => onDelete(game)}
            aria-label={`Remove ${game.game.title}`}
            title={
              game.has_scored_tables
                ? 'Cannot remove a game that already has scored tables'
                : 'Remove game'
            }
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5 items-end">
        <div>
          <Label className="text-xs text-muted-foreground">Copies</Label>
          <NumberInput
            value={copies}
            onChange={setCopies}
            onBlur={commitBounds}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            disabled={busy}
            aria-label={`${game.game.title} copies`}
            className="mt-1 h-9"
          />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Min / table</Label>
          <NumberInput
            value={minPlayers}
            onChange={setMinPlayers}
            onBlur={commitBounds}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            disabled={busy}
            aria-label={`${game.game.title} min players`}
            className="mt-1 h-9"
          />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Max / table</Label>
          <NumberInput
            value={maxPlayers}
            onChange={setMaxPlayers}
            onBlur={commitBounds}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            disabled={busy}
            aria-label={`${game.game.title} max players`}
            className="mt-1 h-9"
          />
        </div>
        <div className="col-span-3">
          <Label className="text-xs text-muted-foreground">Scoring mode</Label>
          <Select
            value={game.scoring_type}
            disabled={busy || game.has_scored_tables}
            onValueChange={(val) =>
              onUpdate(game.id, { scoring_type: val as ScoringType })
            }
          >
            <SelectTrigger
              className="mt-1 w-full h-9"
              aria-label={`${game.game.title} scoring type`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SCORING_TYPE_ORDER.map((st) => (
                <SelectItem key={st} value={st}>
                  {SCORING_TYPE_META[st].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        {SCORING_TYPE_META[game.scoring_type].description}
      </p>

      {issues.length > 0 && (
        <div className="rounded-md bg-amber-50 border border-amber-200 px-2.5 py-2 text-xs text-amber-950 space-y-1">
          {issues.map((issue, idx) => (
            <div key={`${issue.code}-${idx}`}>
              <span className="font-medium">{issue.message}</span>{' '}
              <span className="text-amber-800">{issue.suggestion}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function TournamentSetupTab({
  detail,
  onDetailChange,
  onRefresh,
  onGoToRounds,
}: Props) {
  const tournamentId = detail.tournament.id;
  const format = detail.tournament.format;
  const formatMeta = TOURNAMENT_FORMAT_META[format];
  const isManualSeeding =
    formatMeta.supportsSeeding &&
    (detail.tournament.config as Partial<KingOfTheHillConfig & KnockoutConfig>).seeding ===
      'manual';
  const [busy, setBusy] = useState(false);
  const [savingSeeds, setSavingSeeds] = useState(false);

  // Add Game dialog
  const [gamePickerOpen, setGamePickerOpen] = useState(false);
  const [libraryGames, setLibraryGames] = useState<Game[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(false);

  // Sync from event dialog
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncIncludeHosts, setSyncIncludeHosts] = useState(false);
  const [syncIncludePending, setSyncIncludePending] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Late joiners in a running Tabletop Tour: which round to seat them from.
  const rosterStarted = useMemo(() => hasTournamentStarted(detail.rounds), [detail.rounds]);
  const seatRoundOptions = useMemo(() => lateSeatRoundOptions(detail), [detail]);
  const seatsLateJoiners = rosterStarted && format === 'tabletop_tour';
  const [seatFromRound, setSeatFromRound] = useState<number | null>(null);
  const seatFromPayload =
    seatsLateJoiners && seatRoundOptions.length > 0
      ? { seat_from_round: seatFromRound ?? seatRoundOptions[0] }
      : {};

  // Walk-in & Edit player dialog (phone-first)
  const [playerDialogOpen, setPlayerDialogOpen] = useState(false);
  const [editingPlayer, setEditingPlayer] = useState<TournamentPlayerRecord | null>(null);
  const [playerPhone, setPlayerPhone] = useState('');
  const [playerName, setPlayerName] = useState('');
  const [playerUserId, setPlayerUserId] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<PhoneLookupResponse | null>(null);
  const [savingPlayer, setSavingPlayer] = useState(false);

  // Excluded players collapse
  const [excludedOpen, setExcludedOpen] = useState(false);

  // Generate / Re-shuffle state
  const [generating, setGenerating] = useState(false);
  const [confirmForceOpen, setConfirmForceOpen] = useState(false);
  const [generateIssues, setGenerateIssues] = useState<FeasibilityIssue[] | null>(null);

  const loadLibrary = useCallback(() => {
    if (libraryGames.length > 0) return;
    setLoadingLibrary(true);
    fetchAdmin<{ games: Game[] }>('/api/admin/games')
      .then((res) => setLibraryGames(res.games))
      .catch(showApiError)
      .finally(() => setLoadingLibrary(false));
  }, [libraryGames.length]);

  useEffect(() => {
    if (gamePickerOpen) loadLibrary();
  }, [gamePickerOpen, loadLibrary]);

  const sortedGames = useMemo(
    () =>
      [...detail.games].sort((a, b) => {
        if (a.display_order !== b.display_order) return a.display_order - b.display_order;
        return a.created_at.localeCompare(b.created_at);
      }),
    [detail.games],
  );

  const activePlayers = useMemo(() => {
    const active = detail.players.filter((p) => p.is_active);
    if (!isManualSeeding) return active;
    return [...active].sort((a, b) => {
      const sa = a.seed ?? Number.POSITIVE_INFINITY;
      const sb = b.seed ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
        sensitivity: 'base',
      });
      if (nameCmp !== 0) return nameCmp;
      return a.id.localeCompare(b.id);
    });
  }, [detail.players, isManualSeeding]);
  const inactivePlayers = useMemo(
    () => detail.players.filter((p) => !p.is_active),
    [detail.players],
  );
  const activeHostCount = useMemo(
    () => activePlayers.filter((p) => p.is_community_host).length,
    [activePlayers],
  );

  const stale = useMemo(() => isScheduleStale(detail), [detail]);
  const hasAnyScores = useMemo(
    () =>
      detail.rounds.some((r) => r.tables_scored > 0) ||
      detail.tournament.status === 'in_progress' ||
      detail.tournament.status === 'completed',
    [detail.rounds, detail.tournament.status],
  );

  // ---- Games CRUD ----
  async function handleAddGame(game: Game, libraryCopies: number) {
    setBusy(true);
    try {
      const bounds = parseGamePlayerBounds(game.player_count, game.max_players);
      const res = await fetchAdmin<{
        game: TournamentGameRecord;
        feasibility: FeasibilityResult;
      }>(`/api/admin/tournaments/${tournamentId}/games`, {
        method: 'POST',
        body: JSON.stringify({
          game_id: game.id,
          copies: Math.max(1, libraryCopies),
          min_players: bounds.min,
          max_players: bounds.max,
          scoring_type: 'individual_vp',
          display_order: sortedGames.length,
        }),
      });
      onDetailChange({
        ...detail,
        games: [...detail.games, res.game],
        feasibility: res.feasibility,
      });
      setGenerateIssues(null);
      setGamePickerOpen(false);
      toast.success(`Added ${game.title}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateGame(
    tgId: string,
    patch: Partial<{
      copies: number;
      min_players: number;
      max_players: number;
      scoring_type: ScoringType;
    }>,
  ) {
    setBusy(true);
    try {
      const res = await fetchAdmin<{
        game: TournamentGameRecord;
        feasibility: FeasibilityResult;
      }>(`/api/admin/tournaments/${tournamentId}/games/${tgId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      onDetailChange({
        ...detail,
        games: detail.games.map((g) => (g.id === tgId ? res.game : g)),
        feasibility: res.feasibility,
      });
      setGenerateIssues(null);
    } catch (err) {
      showApiError(err);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveGame(index: number, delta: -1 | 1) {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= sortedGames.length) return;
    const current = sortedGames[index];
    const swapWith = sortedGames[targetIdx];
    const orderA = current.display_order === swapWith.display_order ? index : current.display_order;
    const orderB =
      current.display_order === swapWith.display_order ? targetIdx : swapWith.display_order;

    setBusy(true);
    try {
      await Promise.all([
        fetchAdmin(`/api/admin/tournaments/${tournamentId}/games/${current.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ display_order: orderB }),
        }),
        fetchAdmin(`/api/admin/tournaments/${tournamentId}/games/${swapWith.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ display_order: orderA }),
        }),
      ]);
      await onRefresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteGame(tg: TournamentGameRecord) {
    setBusy(true);
    try {
      const res = await fetchAdmin<{
        success: true;
        id: string;
        feasibility: FeasibilityResult;
      }>(`/api/admin/tournaments/${tournamentId}/games/${tg.id}`, {
        method: 'DELETE',
      });
      onDetailChange({
        ...detail,
        games: detail.games.filter((g) => g.id !== tg.id),
        feasibility: res.feasibility,
      });
      setGenerateIssues(null);
      toast.success(`Removed ${tg.game.title}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  // ---- Players CRUD ----
  async function handleSyncPlayers() {
    setSyncing(true);
    try {
      const res = await fetchAdmin<{
        mode: 'refresh' | 'add_only';
        added: number;
        removed: number;
        cancelled_count: number;
        seating: LateSeatingSummary | null;
        detail: TournamentDetailPayload;
      }>(`/api/admin/tournaments/${tournamentId}/players/sync`, {
        method: 'POST',
        body: JSON.stringify({
          include_hosts: syncIncludeHosts,
          include_pending: syncIncludePending,
          ...seatFromPayload,
        }),
      });
      onDetailChange(res.detail);
      setSyncOpen(false);
      setGenerateIssues(null);
      const parts: string[] = [];
      if (res.added === 0 && res.removed === 0) {
        parts.push('Roster is up to date');
      } else {
        if (res.added > 0) parts.push(`Added ${res.added} player${res.added === 1 ? '' : 's'}`);
        if (res.removed > 0) {
          parts.push(`Removed ${res.removed} who no longer match${res.removed === 1 ? 'es' : ''}`);
        }
      }
      if (res.cancelled_count > 0) {
        parts.push(`${res.cancelled_count} cancelled registration${res.cancelled_count === 1 ? '' : 's'} flagged`);
      }
      if (res.seating && res.added > 0) {
        const { warnings, summary } = describeLateSeating(res.seating);
        toast.success(
          [summary, ...parts.filter((p) => !p.startsWith('Added'))].join(' · '),
        );
        for (const w of warnings) toast.warning(w, { duration: 10_000 });
      } else {
        toast.success(parts.join(' · '));
      }
    } catch (err) {
      showApiError(err);
    } finally {
      setSyncing(false);
    }
  }

  function openSync() {
    setSeatFromRound(null);
    setSyncOpen(true);
  }

  function openAddWalkIn() {
    setSeatFromRound(null);
    setEditingPlayer(null);
    setPlayerPhone('');
    setPlayerName('');
    setPlayerUserId(null);
    setLookupResult(null);
    setPlayerDialogOpen(true);
  }

  function openEditPlayer(player: TournamentPlayerRecord) {
    setEditingPlayer(player);
    setPlayerPhone(player.phone ?? '');
    setPlayerName(player.display_name);
    setPlayerUserId(player.user_id);
    setLookupResult(null);
    setPlayerDialogOpen(true);
  }

  async function handlePhoneBlur() {
    const digits = parsePhone(playerPhone);
    if (digits.length !== 10) return;
    try {
      const res = await fetchAdmin<PhoneLookupResponse>('/api/admin/lookup-phone', {
        method: 'POST',
        body: JSON.stringify({ phone: digits }),
      });
      setLookupResult(res);
      if (res.user.found) {
        if (res.user.name && (!playerName.trim() || (editingPlayer && isGuestPlaceholder(editingPlayer)))) {
          setPlayerName(res.user.name);
        }
        if (res.user.id) {
          setPlayerUserId(res.user.id);
        }
      }
    } catch (err) {
      showApiError(err);
    }
  }

  async function handleSavePlayer() {
    const trimmedName = playerName.trim();
    if (!trimmedName) {
      toast.error('Please enter a player name.');
      return;
    }
    const rawPhone = playerPhone.trim();
    const digits = rawPhone ? parsePhone(rawPhone) : '';
    if (rawPhone && digits.length !== 10) {
      toast.error('Phone must be 10 digits (or leave it blank).');
      return;
    }

    setSavingPlayer(true);
    try {
      if (editingPlayer) {
        const phoneChanged = (digits || null) !== (editingPlayer.phone ?? null);
        const bodyPayload: Record<string, unknown> = {
          display_name: trimmedName,
          phone: digits || null,
        };
        if (playerUserId) {
          bodyPayload.user_id = playerUserId;
        } else if (phoneChanged && !digits) {
          bodyPayload.user_id = null;
        }
        const res = await fetchAdmin<{
          player: TournamentPlayerRecord;
          feasibility: FeasibilityResult;
        }>(`/api/admin/tournaments/${tournamentId}/players/${editingPlayer.id}`, {
          method: 'PATCH',
          body: JSON.stringify(bodyPayload),
        });
        onDetailChange({
          ...detail,
          players: detail.players.map((p) => (p.id === editingPlayer.id ? res.player : p)),
          feasibility: res.feasibility,
        });
        toast.success('Player updated');
      } else {
        const res = await fetchAdmin<{
          player: TournamentPlayerRecord;
          seating: LateSeatingSummary | null;
          detail: TournamentDetailPayload;
        }>(`/api/admin/tournaments/${tournamentId}/players`, {
          method: 'POST',
          body: JSON.stringify({
            display_name: trimmedName,
            phone: digits || null,
            ...(playerUserId ? { user_id: playerUserId } : {}),
            ...seatFromPayload,
          }),
        });
        onDetailChange(res.detail);
        if (res.seating) {
          toastLateSeating(res.seating);
        } else {
          toast.success(`Added ${res.player.display_name}`);
        }
      }
      setGenerateIssues(null);
      setPlayerDialogOpen(false);
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingPlayer(false);
    }
  }

  async function handleToggleActive(player: TournamentPlayerRecord) {
    setBusy(true);
    try {
      const res = await fetchAdmin<{
        player: TournamentPlayerRecord;
        feasibility: FeasibilityResult;
      }>(`/api/admin/tournaments/${tournamentId}/players/${player.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !player.is_active }),
      });
      onDetailChange({
        ...detail,
        players: detail.players.map((p) => (p.id === player.id ? res.player : p)),
        feasibility: res.feasibility,
      });
      setGenerateIssues(null);
      toast.success(
        res.player.is_active
          ? `Restored ${res.player.display_name}`
          : `Excluded ${res.player.display_name}`,
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemovePlayer(player: TournamentPlayerRecord) {
    setBusy(true);
    try {
      const res = await fetchAdmin<{
        success: true;
        id: string;
        feasibility: FeasibilityResult;
      }>(`/api/admin/tournaments/${tournamentId}/players/${player.id}`, {
        method: 'DELETE',
      });
      onDetailChange({
        ...detail,
        players: detail.players.filter((p) => p.id !== player.id),
        feasibility: res.feasibility,
      });
      toast.success(`Removed ${player.display_name}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSeedOrder(orderedIds: string[], toastMsg?: string) {
    setSavingSeeds(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${tournamentId}/players/seeds`,
        {
          method: 'POST',
          body: JSON.stringify({ player_ids: orderedIds }),
        },
      );
      onDetailChange(updated);
      if (toastMsg) toast.success(toastMsg);
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingSeeds(false);
    }
  }

  async function handleMoveSeed(index: number, delta: -1 | 1) {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= activePlayers.length) return;
    const nextOrder = activePlayers.map((p) => p.id);
    const tmp = nextOrder[index];
    nextOrder[index] = nextOrder[targetIdx];
    nextOrder[targetIdx] = tmp;
    await handleSaveSeedOrder(nextOrder);
  }

  async function handleShuffleSeeds() {
    if (activePlayers.length < 2) return;
    const ids = activePlayers.map((p) => p.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = ids[i];
      ids[i] = ids[j];
      ids[j] = tmp;
    }
    await handleSaveSeedOrder(ids, 'Seeds shuffled');
  }

  // ---- Generate / Re-shuffle Schedule ----
  async function runGenerate(force: boolean) {
    setGenerating(true);
    setGenerateIssues(null);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${tournamentId}/generate`,
        {
          method: 'POST',
          body: JSON.stringify(force ? { force: true } : {}),
        },
      );
      setConfirmForceOpen(false);
      onDetailChange(updated);
      toast.success(
        detail.rounds.length === 0
          ? formatMeta.schedulingMode === 'round_by_round'
            ? format === 'knockout'
              ? 'Generated Round 1 bracket!'
              : 'Generated Round 1 tables!'
            : `Generated ${updated.rounds.length} rounds!`
          : formatMeta.schedulingMode === 'round_by_round'
            ? 'Round 1 re-generated!'
            : 'Schedule re-shuffled!',
      );
    } catch (err) {
      if (err instanceof ApiError) {
        const data = err.data as { code?: string; issues?: FeasibilityIssue[] } | null;
        if (err.status === 409 && data?.code === 'schedule_has_scores') {
          setConfirmForceOpen(true);
          return;
        }
        if (err.status === 422 && data?.issues) {
          setGenerateIssues(data.issues);
          toast.error(err.message);
          return;
        }
      }
      showApiError(err);
    } finally {
      setGenerating(false);
    }
  }

  function handleGenerateClick() {
    if (hasAnyScores) {
      setConfirmForceOpen(true);
      return;
    }
    runGenerate(false);
  }

  const displayedIssues = generateIssues ?? detail.feasibility.issues;
  const metrics = detail.tournament.schedule_metrics;

  return (
    <div className="space-y-6">
      {/* Stale schedule reminder */}
      {stale && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-amber-950">
            <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium">Schedule needs a refresh</div>
              <p className="text-xs text-amber-900 mt-0.5">
                Active players or games changed since rounds were generated. Re-shuffle so everyone is seated accurately.
              </p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={handleGenerateClick}
            disabled={generating || !detail.feasibility.ok}
            className="shrink-0"
          >
            <Shuffle className="h-3.5 w-3.5 mr-1.5" />
            {generating ? 'Shuffling…' : 'Re-shuffle Schedule'}
          </Button>
        </div>
      )}

      {/* Feasibility & Schedule Action Bar */}
      <div className="rounded-lg border bg-card p-4 space-y-3">
        {detail.feasibility.ok && !generateIssues ? (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 flex items-start gap-2.5 text-emerald-950">
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
            <div className="text-sm">
              <div className="font-medium">
                {formatMeta.schedulingMode === 'ad_hoc'
                  ? 'Ready to log games'
                  : formatMeta.schedulingMode === 'round_by_round'
                    ? format === 'knockout'
                      ? 'Ready to generate bracket'
                      : 'Ready to generate Round 1'
                    : 'Ready to generate schedule'}
              </div>
              {detail.feasibility.summary && (
                <div className="text-xs text-emerald-900 mt-0.5">
                  {formatMeta.schedulingMode === 'ad_hoc' ? (
                    <>
                      {detail.games.length} {detail.games.length === 1 ? 'game' : 'games'} in pool ·{' '}
                      {detail.feasibility.summary.active_players} active players
                      {detail.feasibility.summary.note ? ` · ${detail.feasibility.summary.note}` : ''}
                    </>
                  ) : (
                    <>
                      {detail.feasibility.summary.rounds}{' '}
                      {detail.feasibility.summary.rounds === 1 ? 'round' : 'rounds'} ·{' '}
                      {detail.feasibility.summary.active_players} active players ·{' '}
                      {detail.feasibility.summary.total_copies_available} total game copies available
                      {detail.feasibility.summary.note ? ` · ${detail.feasibility.summary.note}` : ''}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2 text-amber-950">
            <div className="flex items-center gap-2 text-sm font-medium">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
              {formatMeta.schedulingMode === 'ad_hoc'
                ? 'Setup needs a couple of items before logging games'
                : 'Schedule needs a few tweaks before generating'}
            </div>
            <ul className="space-y-1.5 text-xs pl-6 list-disc">
              {displayedIssues.map((issue, idx) => (
                <li key={`${issue.code}-${idx}`}>
                  <span className="font-medium">{issue.message}</span>
                  {issue.suggestion && (
                    <span className="block text-amber-900">{issue.suggestion}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            {formatMeta.schedulingMode !== 'ad_hoc' && metrics && detail.rounds.length > 0 && (
              <>
                <Badge variant="outline" className="text-xs font-normal">
                  Tables used: {metrics.total_tables_used}/{metrics.total_copies_available}
                </Badge>
                <Badge variant="outline" className="text-xs font-normal">
                  Max spread: {metrics.max_table_spread}
                </Badge>
                <Badge variant="outline" className="text-xs font-normal">
                  Repeat tablemates: {metrics.total_repeat_pairings}
                </Badge>
                {format === 'tabletop_tour' &&
                  typeof metrics.host_co_seatings === 'number' &&
                  activeHostCount >= 2 && (
                    <Badge variant="outline" className="text-xs font-normal">
                      Host overlaps: {metrics.host_co_seatings}
                    </Badge>
                  )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {formatMeta.schedulingMode === 'ad_hoc' ? (
              <Button onClick={onGoToRounds} disabled={!detail.feasibility.ok}>
                Go to Games Log <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            ) : (
              <>
                {detail.rounds.length > 0 && (
                  <Button variant="outline" size="sm" onClick={onGoToRounds}>
                    {format === 'knockout' ? 'Go to Bracket' : 'Go to Round 1'}{' '}
                    <ArrowRight className="h-3.5 w-3.5 ml-1" />
                  </Button>
                )}
                <Button
                  onClick={handleGenerateClick}
                  disabled={generating || !detail.feasibility.ok}
                >
                  <Shuffle className="h-4 w-4 mr-1.5" />
                  {generating
                    ? 'Generating…'
                    : formatMeta.schedulingMode === 'round_by_round'
                      ? detail.rounds.length > 0
                        ? 'Reset & Re-generate Round 1'
                        : format === 'knockout'
                          ? 'Generate Bracket (Round 1)'
                          : 'Generate Round 1'
                      : detail.rounds.length > 0
                        ? 'Re-shuffle Schedule'
                        : 'Generate Rounds & Tables'}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Games Section */}
      <section className="space-y-3">
        <div className="flex items-start sm:items-center justify-between gap-2 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold">Games</h2>
              <Badge variant="secondary">{sortedGames.length}</Badge>
              {formatMeta.singleGameOnly && (
                <Badge variant="outline" className="text-[11px] font-normal">
                  1 game required
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              {formatGamesSubtitle(format)}
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => setGamePickerOpen(true)}
            disabled={busy || (formatMeta.singleGameOnly && sortedGames.length >= 1)}
            title={
              formatMeta.singleGameOnly && sortedGames.length >= 1
                ? 'This format uses 1 game. Remove the current game to select another.'
                : undefined
            }
          >
            <Plus className="h-4 w-4 mr-1" /> Add game from library
          </Button>
        </div>

        {sortedGames.length === 0 ? (
          <div className="rounded-lg border border-dashed bg-card/50 p-6 text-center space-y-2">
            <p className="text-sm text-muted-foreground">
              {formatMeta.singleGameOnly
                ? 'No game selected yet. Pick the 1 game for this tournament.'
                : format === 'open_play'
                  ? 'No games in the pool yet. Add the games players can play and log.'
                  : format === 'round_robin'
                    ? 'No games selected yet. Add a 2-player-capable game to schedule 1v1 matches.'
                    : 'No games selected yet. Add one game per round — every player plays each game once.'}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setGamePickerOpen(true)}
            >
              <Plus className="h-4 w-4 mr-1" /> Pick your first game
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            {sortedGames.map((g, idx) => (
              <TournamentGameCard
                key={g.id}
                game={g}
                format={format}
                index={idx}
                totalGames={sortedGames.length}
                issues={displayedIssues.filter((i) => i.tournament_game_id === g.id)}
                busy={busy}
                onUpdate={handleUpdateGame}
                onMove={handleMoveGame}
                onDelete={handleDeleteGame}
              />
            ))}
          </div>
        )}
      </section>

      {/* Players Section */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold">Players</h2>
            <Badge variant="secondary">{activePlayers.length} active</Badge>
            {inactivePlayers.length > 0 && (
              <Badge variant="outline" className="text-muted-foreground font-normal">
                {inactivePlayers.length} excluded
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isManualSeeding && activePlayers.length >= 2 && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleShuffleSeeds}
                disabled={busy || savingSeeds}
              >
                <Shuffle className="h-3.5 w-3.5 mr-1.5" />
                {savingSeeds ? 'Saving…' : 'Shuffle seeds'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={openSync}
              disabled={busy}
            >
              <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Sync from event
            </Button>
            <Button size="sm" onClick={openAddWalkIn} disabled={busy}>
              <UserPlus className="h-3.5 w-3.5 mr-1.5" /> Add walk-in
            </Button>
          </div>
        </div>

        {isManualSeeding && activePlayers.length > 0 && (
          <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            Manual seeding is enabled — <strong className="text-foreground">#1</strong> is the top
            seed. Use the arrows to set seed order before generating Round 1.
          </div>
        )}

        {activePlayers.length === 0 ? (
          <div className="rounded-lg border border-dashed bg-card/50 p-6 text-center space-y-2">
            <p className="text-sm text-muted-foreground">
              No active players yet. Sync confirmed registrations from the event or add walk-ins.
            </p>
          </div>
        ) : (
          <div className="rounded-lg border bg-card divide-y">
            {activePlayers.map((p, idx) => {
              const guest = isGuestPlaceholder(p);
              const regCancelled = p.registration_status === 'cancelled';
              return (
                <div
                  key={p.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1 flex items-center gap-2.5">
                    {isManualSeeding && (
                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          className="inline-flex items-center justify-center h-6 min-w-7 px-1.5 rounded bg-primary/10 text-primary text-xs font-semibold"
                          title={`Seed #${idx + 1}`}
                        >
                          #{idx + 1}
                        </span>
                        <div className="flex flex-col">
                          <button
                            type="button"
                            disabled={busy || savingSeeds || idx === 0}
                            onClick={() => handleMoveSeed(idx, -1)}
                            aria-label={`Move ${p.display_name} seed up`}
                            className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || savingSeeds || idx === activePlayers.length - 1}
                            onClick={() => handleMoveSeed(idx, 1)}
                            aria-label={`Move ${p.display_name} seed down`}
                            className="p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-sm truncate">
                          {p.display_name}
                        </span>
                        {guest && (
                          <Badge
                            variant="outline"
                            className="text-[10px] border-primary/40 text-primary bg-primary/5"
                          >
                            Guest seat · rename
                          </Badge>
                        )}
                        {p.is_community_host && (
                          <Badge
                            variant="outline"
                            className="text-[10px] border-accent/40 text-accent bg-accent/10"
                          >
                            Host
                          </Badge>
                        )}
                        {regCancelled && (
                          <span className="inline-flex items-center rounded-full bg-status-pending text-status-pending-foreground px-2 py-0.5 text-[10px] font-medium">
                            Reg cancelled
                          </span>
                        )}
                        {p.source === 'walk_in' && (
                          <Badge variant="outline" className="text-[10px] font-normal">
                            Walk-in
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {p.phone ? p.phone : 'No phone linked'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      onClick={() => openEditPlayer(p)}
                      disabled={busy}
                      aria-label={`Edit ${p.display_name}`}
                    >
                      <Pencil className="h-3.5 w-3.5 sm:mr-1" />
                      <span className="hidden sm:inline">Edit</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive"
                      onClick={() => handleToggleActive(p)}
                      disabled={busy}
                      aria-label={`Exclude ${p.display_name}`}
                    >
                      <UserMinus className="h-3.5 w-3.5 sm:mr-1" />
                      <span className="hidden sm:inline">Exclude</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {inactivePlayers.length > 0 && (
          <div className="rounded-lg border bg-card/70">
            <button
              type="button"
              onClick={() => setExcludedOpen((o) => !o)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground"
              aria-expanded={excludedOpen}
            >
              <span className="flex items-center gap-1.5">
                {excludedOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                Excluded players ({inactivePlayers.length})
              </span>
              <span>Not seated in schedule</span>
            </button>
            {excludedOpen && (
              <div className="border-t divide-y">
                {inactivePlayers.map((p) => (
                  <div
                    key={p.id}
                    className="px-3.5 py-2 flex items-center justify-between gap-2 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="text-muted-foreground line-through truncate block">
                        {p.display_name}
                      </span>
                      {p.registration_status === 'cancelled' && (
                        <span className="text-[11px] text-amber-800">Reg cancelled</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => handleToggleActive(p)}
                        disabled={busy}
                      >
                        <UserCheck className="h-3.5 w-3.5 mr-1" /> Restore
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        onClick={() => handleRemovePlayer(p)}
                        disabled={busy}
                        aria-label={`Delete ${p.display_name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Add Game Picker Dialog */}
      <Dialog open={gamePickerOpen} onOpenChange={setGamePickerOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add game from library</DialogTitle>
          </DialogHeader>
          <GameSearchPicker
            games={libraryGames}
            selectedGameIds={detail.games.map((g) => g.game_id)}
            loading={loadingLibrary}
            onSelect={handleAddGame}
            autoFocus
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setGamePickerOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sync from Event Dialog */}
      <Dialog open={syncOpen} onOpenChange={setSyncOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sync players from event</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {!rosterStarted ? (
              <p className="text-muted-foreground">
                Makes the roster match the event: adds new registrations and removes seats that were cancelled or that the options below leave out. Walk-ins, renamed players and players you excluded stay as they are.
                {detail.rounds.length > 0 ? ' Re-shuffle the schedule afterwards so it matches.' : ''}
              </p>
            ) : (
              <p className="text-muted-foreground">
                The tournament has started, so this only adds new registrations. Nobody is removed. Cancelled registrations are flagged on the roster.
              </p>
            )}
            <label className="flex items-center gap-2.5 cursor-pointer">
              <Checkbox
                checked={syncIncludeHosts}
                onCheckedChange={(v) => setSyncIncludeHosts(v === true)}
              />
              <span>Include community hosts</span>
            </label>
            <label className="flex items-center gap-2.5 cursor-pointer">
              <Checkbox
                checked={syncIncludePending}
                onCheckedChange={(v) => setSyncIncludePending(v === true)}
              />
              <span>Include pending registrations</span>
            </label>
            {seatsLateJoiners && (
              <SeatFromRoundField
                options={seatRoundOptions}
                value={seatFromRound}
                onChange={setSeatFromRound}
                disabled={syncing}
              />
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSyncOpen(false)} disabled={syncing}>
              Cancel
            </Button>
            <Button onClick={handleSyncPlayers} disabled={syncing}>
              {syncing ? 'Syncing…' : 'Sync now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Walk-in / Edit Player Phone-first Dialog */}
      <Dialog open={playerDialogOpen} onOpenChange={setPlayerDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingPlayer ? 'Edit player' : 'Add walk-in player'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="tp-phone">Phone (optional — looks up existing BGC player)</Label>
              <Input
                id="tp-phone"
                value={playerPhone}
                onChange={(e) => {
                  setPlayerPhone(e.target.value);
                  setPlayerUserId(null);
                  setLookupResult(null);
                }}
                onBlur={handlePhoneBlur}
                placeholder="10-digit mobile number"
                inputMode="numeric"
                className="mt-1"
              />
            </div>

            {lookupResult?.user.found && (
              <div className="text-xs rounded-md bg-emerald-50 text-emerald-900 border border-emerald-200 p-2">
                Found existing BGC player
                {lookupResult.user.name ? ` (${lookupResult.user.name})` : ''} — their details are linked.
              </div>
            )}
            {lookupResult && !lookupResult.user.found && (
              <div className="text-xs rounded-md bg-muted text-muted-foreground p-2">
                No existing user with this phone — saving as a walk-in player.
              </div>
            )}

            <div>
              <Label htmlFor="tp-name">Display name</Label>
              <Input
                id="tp-name"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="Player name"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSavePlayer();
                }}
                className="mt-1"
              />
            </div>

            {!editingPlayer && seatsLateJoiners && (
              <SeatFromRoundField
                options={seatRoundOptions}
                value={seatFromRound}
                onChange={setSeatFromRound}
                disabled={savingPlayer}
              />
            )}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setPlayerDialogOpen(false)}
              disabled={savingPlayer}
            >
              Cancel
            </Button>
            <Button onClick={handleSavePlayer} disabled={savingPlayer}>
              {savingPlayer ? 'Saving…' : editingPlayer ? 'Save changes' : 'Add player'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirm Force Re-shuffle Dialog */}
      <Dialog open={confirmForceOpen} onOpenChange={setConfirmForceOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Re-shuffle and clear existing scores?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This tournament already has scored tables. Re-generating the schedule will wipe all entered scores and rebuild every round and table from scratch. This can’t be undone.
          </p>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setConfirmForceOpen(false)}
              disabled={generating}
            >
              Keep current schedule
            </Button>
            <Button
              variant="destructive"
              onClick={() => runGenerate(true)}
              disabled={generating}
            >
              {generating ? 'Re-shuffling…' : 'Wipe scores & re-shuffle'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
