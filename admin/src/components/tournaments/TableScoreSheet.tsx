import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Plus, Sparkles, Trash2, Trophy, Users } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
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
  ScoredEntry,
  ScoreInputEntry,
  TournamentConfig,
  TournamentDetailPayload,
  TournamentFormat,
  TournamentTableRecord,
} from '@/lib/types';

export interface TableScoreSheetProps {
  open: boolean;
  tournamentId: string;
  table: TournamentTableRecord | null;
  config: TournamentConfig;
  format?: TournamentFormat;
  roundLabel?: string | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (detail: TournamentDetailPayload) => void;
}

function parseNumericInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function defaultTeamAssignments(table: TournamentTableRecord): {
  teamNames: string[];
  playerTeam: Record<string, string>;
  teamVpText: Record<string, string>;
} {
  const existingLabels = Array.from(
    new Set(
      table.players
        .map((p) => (p.team_label ?? '').trim())
        .filter((l) => l.length > 0),
    ),
  );

  if (existingLabels.length >= 2) {
    const playerTeam: Record<string, string> = {};
    const teamVpText: Record<string, string> = {};
    for (const label of existingLabels) {
      teamVpText[label] = '';
    }
    for (const p of table.players) {
      const label = (p.team_label ?? '').trim() || existingLabels[0];
      playerTeam[p.player_id] = label;
      if (p.raw_vp !== null && p.raw_vp !== undefined && teamVpText[label] === '') {
        teamVpText[label] = String(p.raw_vp);
      }
    }
    return { teamNames: existingLabels, playerTeam, teamVpText };
  }

  // Group equal raw_vp values if already scored without team labels; else split into Team 1 / Team 2
  const teamNames = ['Team 1', 'Team 2'];
  const playerTeam: Record<string, string> = {};
  const teamVpText: Record<string, string> = { 'Team 1': '', 'Team 2': '' };
  const half = Math.ceil(table.players.length / 2);
  table.players.forEach((p, idx) => {
    const label = idx < half ? 'Team 1' : 'Team 2';
    playerTeam[p.player_id] = label;
    if (p.raw_vp !== null && p.raw_vp !== undefined && teamVpText[label] === '') {
      teamVpText[label] = String(p.raw_vp);
    }
  });
  return { teamNames, playerTeam, teamVpText };
}

export function TableScoreSheet({
  open,
  tournamentId,
  table,
  config,
  format = 'tabletop_tour',
  roundLabel,
  onOpenChange,
  onSaved,
}: TableScoreSheetProps) {
  const [vpText, setVpText] = useState<Record<string, string>>({});
  const [manualRanks, setManualRanks] = useState<Record<string, number | null>>({});
  const [winners, setWinners] = useState<Record<string, boolean>>({});
  const [tiebreakerWinners, setTiebreakerWinners] = useState<Record<string, boolean>>({});
  const [teamMode, setTeamMode] = useState<'by_team' | 'per_player'>('by_team');
  const [teamNames, setTeamNames] = useState<string[]>(['Team 1', 'Team 2']);
  const [playerTeam, setPlayerTeam] = useState<Record<string, string>>({});
  const [teamVpText, setTeamVpText] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !table) return;
    const nextVp: Record<string, string> = {};
    const nextRank: Record<string, number | null> = {};
    const nextWin: Record<string, boolean> = {};
    const nextTb: Record<string, boolean> = {};
    for (const p of table.players) {
      nextVp[p.player_id] = p.raw_vp !== null && p.raw_vp !== undefined ? String(p.raw_vp) : '';
      nextRank[p.player_id] = p.manual_rank ?? null;
      nextWin[p.player_id] = p.is_winner === true;
      if (p.is_winner === true) nextTb[p.player_id] = true;
    }
    setVpText(nextVp);
    setManualRanks(nextRank);
    setWinners(nextWin);
    setTiebreakerWinners(nextTb);
    setNotes(table.notes ?? '');
    setServerError(null);

    if (table.scoring_type === 'team_vp') {
      const defaults = defaultTeamAssignments(table);
      setTeamNames(defaults.teamNames);
      setPlayerTeam(defaults.playerTeam);
      setTeamVpText(defaults.teamVpText);
      // If table was previously scored with distinct per-player VPs and no team labels, default to per_player
      const hasLabels = table.players.some((p) => Boolean(p.team_label?.trim()));
      const hasVps = table.players.some((p) => p.raw_vp !== null);
      setTeamMode(hasVps && !hasLabels ? 'per_player' : 'by_team');
    } else {
      setTeamMode('by_team');
    }
    setConfirmClearOpen(false);
  }, [open, table]);

  const rawEntries: ScoreInputEntry[] = useMemo(() => {
    if (!table) return [];
    const st = table.scoring_type;
    if (st === 'individual_vp') {
      return table.players.map((p) => ({
        player_id: p.player_id,
        raw_vp: parseNumericInput(vpText[p.player_id] ?? ''),
      }));
    }
    if (st === 'individual_rank') {
      return table.players.map((p) => ({
        player_id: p.player_id,
        manual_rank: manualRanks[p.player_id] ?? null,
      }));
    }
    if (st === 'single_winner') {
      return table.players.map((p) => ({
        player_id: p.player_id,
        is_winner: winners[p.player_id] === true,
      }));
    }
    if (st === 'team_win_loss') {
      return table.players.map((p) => ({
        player_id: p.player_id,
        is_winner: winners[p.player_id] === true,
        team_label: winners[p.player_id] === true ? 'Winners' : 'Others',
      }));
    }
    // team_vp
    if (teamMode === 'by_team') {
      return table.players.map((p) => {
        const label = playerTeam[p.player_id] ?? teamNames[0] ?? 'Team 1';
        return {
          player_id: p.player_id,
          raw_vp: parseNumericInput(teamVpText[label] ?? ''),
          team_label: label,
        };
      });
    }
    return table.players.map((p) => ({
      player_id: p.player_id,
      raw_vp: parseNumericInput(vpText[p.player_id] ?? ''),
      team_label: playerTeam[p.player_id] ?? null,
    }));
  }, [table, vpText, manualRanks, winners, teamMode, playerTeam, teamNames, teamVpText]);

  const rawTieCheck = useMemo(() => {
    if (
      !table ||
      format !== 'knockout' ||
      (table.scoring_type !== 'individual_vp' && table.scoring_type !== 'team_vp')
    ) {
      return null;
    }
    const check = previewTableScores(table.scoring_type, rawEntries, config, {
      format,
      tableMeta: table.meta,
    });
    if (!check.ok && check.code === 'knockout_cutoff_tie' && check.tied_player_ids) {
      return {
        tiedPlayerIds: check.tied_player_ids,
        slotsNeeded: check.slots_needed ?? 1,
      };
    }
    return null;
  }, [table, format, rawEntries, config]);

  const entries: ScoreInputEntry[] = useMemo(() => {
    if (!rawTieCheck) return rawEntries;
    const tiedSet = new Set(rawTieCheck.tiedPlayerIds);
    return rawEntries.map((entry) =>
      tiedSet.has(entry.player_id)
        ? { ...entry, is_winner: tiebreakerWinners[entry.player_id] === true }
        : entry,
    );
  }, [rawEntries, rawTieCheck, tiebreakerWinners]);

  const preview = useMemo(() => {
    if (!table) return null;
    return previewTableScores(table.scoring_type, entries, config, {
      format,
      tableMeta: table.meta,
    });
  }, [table, entries, config, format]);

  const previewByPlayer = useMemo(() => {
    const map = new Map<string, ScoredEntry>();
    if (preview?.ok) {
      for (const r of preview.results) {
        map.set(r.player_id, r);
      }
    }
    return map;
  }, [preview]);

  const hasRankTies = useMemo(() => {
    if (!table || table.scoring_type !== 'individual_rank') return false;
    const seen = new Set<number>();
    for (const p of table.players) {
      const r = manualRanks[p.player_id];
      if (r != null) {
        if (seen.has(r)) return true;
        seen.add(r);
      }
    }
    return false;
  }, [table, manualRanks]);

  function handleSwitchTeamMode(nextMode: 'by_team' | 'per_player') {
    if (!table || nextMode === teamMode) return;
    if (nextMode === 'per_player') {
      const synced: Record<string, string> = {};
      for (const p of table.players) {
        const label = playerTeam[p.player_id] ?? teamNames[0] ?? 'Team 1';
        synced[p.player_id] = teamVpText[label] ?? '';
      }
      setVpText(synced);
    } else {
      const syncedTeamVp: Record<string, string> = { ...teamVpText };
      for (const p of table.players) {
        const label = playerTeam[p.player_id] ?? teamNames[0] ?? 'Team 1';
        const val = vpText[p.player_id] ?? '';
        if (val !== '') syncedTeamVp[label] = val;
      }
      setTeamVpText(syncedTeamVp);
    }
    setTeamMode(nextMode);
  }

  function addTeam() {
    if (!table) return;
    const maxTeams = Math.max(2, table.players.length);
    if (teamNames.length >= maxTeams) return;
    const nextLabel = `Team ${teamNames.length + 1}`;
    setTeamNames((prev) => [...prev, nextLabel]);
    setTeamVpText((prev) => ({ ...prev, [nextLabel]: '' }));
  }

  async function handleSave() {
    if (!table || !preview?.ok) return;
    setSaving(true);
    setServerError(null);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${tournamentId}/tables/${table.id}/scores`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            entries,
            notes: notes.trim() || null,
          }),
        },
      );
      toast.success(
        format === 'open_play'
          ? `Game #${table.round_number} scores updated`
          : `Table ${table.table_number} scores saved`,
      );
      onSaved(updated);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data as { code?: string; error?: string } | null;
        if (data?.code === 'downstream_round_exists') {
          const msg =
            data.error ||
            'A later round has already been generated. Undo the latest round first to edit these scores.';
          setServerError(msg);
          toast.error(msg);
          return;
        }
      }
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  async function handleClearScores() {
    if (!table) return;
    setClearing(true);
    setServerError(null);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${tournamentId}/tables/${table.id}/scores`,
        { method: 'DELETE' },
      );
      toast.success(`Table ${table.table_number} scores cleared`);
      setConfirmClearOpen(false);
      onSaved(updated);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data as { code?: string; error?: string } | null;
        if (data?.code === 'downstream_round_exists') {
          const msg =
            data.error ||
            'A later round has already been generated. Undo the latest round first to clear these scores.';
          setConfirmClearOpen(false);
          setServerError(msg);
          toast.error(msg);
          return;
        }
      }
      showApiError(err);
    } finally {
      setClearing(false);
    }
  }

  function handleToggleTiebreaker(playerId: string) {
    if (!rawTieCheck) return;
    setServerError(null);
    setTiebreakerWinners((prev) => {
      if (rawTieCheck.slotsNeeded === 1) {
        const next: Record<string, boolean> = {};
        for (const pid of rawTieCheck.tiedPlayerIds) {
          next[pid] = pid === playerId ? !prev[playerId] : false;
        }
        return next;
      }
      return {
        ...prev,
        [playerId]: !prev[playerId],
      };
    });
  }

  if (!table) return null;

  const scoringMeta = SCORING_TYPE_META[table.scoring_type];
  const n = table.players.length;
  const activeTeamsInUse = teamNames.filter((t) =>
    table.players.some((p) => (playerTeam[p.player_id] ?? teamNames[0]) === t),
  );
  const rrCfg = format === 'round_robin' ? normalizeConfigForFormat('round_robin', config) : null;
  const opCfg = format === 'open_play' ? normalizeConfigForFormat('open_play', config) : null;
  const koCfg = format === 'knockout' ? normalizeConfigForFormat('knockout', config) : null;
  const isMatchPoints = rrCfg?.scoring_mode === 'match_points';
  const isWinPoints = opCfg?.scoring_mode === 'win_points';
  const koAdvances = koCfg
    ? table.meta?.advances_count ??
      (koCfg.bracket_type === 'double_elimination' ? 1 : koCfg.advance_per_table)
    : null;
  const headerRoundBadge =
    format === 'open_play'
      ? `Game #${table.round_number}`
      : roundLabel?.trim() || `Round ${table.round_number}`;
  const playerById = new Map(table.players.map((p) => [p.player_id, p]));

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          className="!h-[95dvh] md:!h-full md:!right-0 md:!left-auto md:!top-0 md:!bottom-0 md:!w-full md:!max-w-xl rounded-t-[20px] md:rounded-none flex flex-col p-0 gap-0 bg-[#FFF8F0] border-l border-[#E8DECF]"
        >
          <SheetHeader className="px-4 pt-4 md:px-6 md:pt-5 pb-3.5 border-b border-[#E8DECF] bg-white shrink-0">
            <div className="flex items-center gap-2 pr-8 flex-wrap">
              <Badge variant="outline" className="bg-[#F5EFE5] border-[#E3D8C6] text-[#3B362F]">{headerRoundBadge}</Badge>
              {format !== 'open_play' && (
                <Badge variant="outline" className="bg-[#F5EFE5] border-[#E3D8C6] text-[#3B362F]">
                  Table {table.table_number}
                </Badge>
              )}
              <Badge variant="secondary" className="bg-[#E3EFEC] text-[#1F5048] border-0">{scoringMeta.label}</Badge>
              {koAdvances !== null && (
                <Badge variant="outline" className="border-[#F4C9A3] bg-[#FFF4EA] text-[#9A3F05]">
                  Top {koAdvances} advance{koAdvances === 1 ? 's' : ''}
                </Badge>
              )}
            </div>
            <SheetTitle className="sg text-[22px] font-bold text-[#1A1A1A] mt-1">{table.game_title}</SheetTitle>
            <SheetDescription className="text-[14px] text-[#5E574C]">{scoringMeta.description}</SheetDescription>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 space-y-4">
            {serverError && (
              <div
                role="alert"
                className="rounded-[12px] border border-[#E9B4B4] bg-[#FEE2E2] px-3.5 py-2.5 text-[13px] text-[#7F1D1D] flex items-start gap-2"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{serverError}</span>
              </div>
            )}

            {/* Live Average / Bonus / Mode Summary Banner */}
            {(isMatchPoints ||
              isWinPoints ||
              table.scoring_type === 'individual_vp' ||
              table.scoring_type === 'team_vp' ||
              table.scoring_type === 'individual_rank') && (
              <div
                className="fr-card-teal px-3.5 py-2.5 text-[13px] text-[#1F5048] flex flex-wrap items-center justify-between gap-2"
                data-testid="live-summary-bar"
              >
                {isMatchPoints && rrCfg ? (
                  <>
                    <span>
                      Match Points:{' '}
                      <strong className="text-foreground">
                        Win {formatScore(rrCfg.win_points)} · Draw {formatScore(rrCfg.draw_points)} ·
                        Loss {formatScore(rrCfg.loss_points)}
                      </strong>
                    </span>
                    {preview?.ok && preview.average_vp !== null && (
                      <span className="text-muted-foreground">
                        Avg VP: <strong className="text-foreground">{formatScore(preview.average_vp)}</strong>
                      </span>
                    )}
                  </>
                ) : isWinPoints && opCfg ? (
                  <>
                    <span>
                      Win Points:{' '}
                      <strong className="text-foreground">
                        Winner {formatScore(opCfg.win_points)} · Participant{' '}
                        {formatScore(opCfg.participation_points)}
                      </strong>
                    </span>
                    {preview?.ok && preview.average_vp !== null && (
                      <span className="text-muted-foreground">
                        Avg VP: <strong className="text-foreground">{formatScore(preview.average_vp)}</strong>
                      </span>
                    )}
                  </>
                ) : preview?.ok && preview.average_vp !== null ? (
                  <>
                    <span>
                      Table average:{' '}
                      <strong className="text-foreground">
                        {formatScore(preview.average_vp)}
                      </strong>
                    </span>
                    {preview.bonus_threshold !== null && config.bonus_points > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <Sparkles className="h-3.5 w-3.5 text-primary" />
                        Bonus (+{formatScore(config.bonus_points)}) at ≥{' '}
                        <strong className="text-foreground">
                          {formatScore(preview.bonus_threshold)}
                        </strong>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">No bonus threshold</span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    {preview && !preview.ok
                      ? preview.error
                      : 'Enter scores to preview table average and points.'}
                  </span>
                )}
              </div>
            )}

            {/* Knockout VP Tiebreaker Inline Picker */}
            {rawTieCheck && (
              <div
                data-testid="knockout-tiebreaker-box"
                className={cn(
                  'rounded-lg border p-3 space-y-2.5',
                  preview?.ok
                    ? 'border-emerald-300 bg-emerald-50/70 text-emerald-950'
                    : 'border-amber-300 bg-amber-50 text-amber-950',
                )}
              >
                <div className="flex items-start gap-2 text-xs">
                  <AlertTriangle
                    className={cn(
                      'h-4 w-4 shrink-0 mt-0.5',
                      preview?.ok ? 'text-emerald-700' : 'text-amber-700',
                    )}
                  />
                  <div>
                    <div className="font-semibold">
                      {preview?.ok
                        ? 'Tiebreaker resolved'
                        : 'Tie for advancement — pick the tiebreaker winner'}
                    </div>
                    <p className="mt-0.5 opacity-90">
                      {rawTieCheck.slotsNeeded === 1
                        ? 'Tap the 1 tied player who wins the tiebreaker and advances (their VP stays untouched):'
                        : `Tap ${rawTieCheck.slotsNeeded} tied players who win the tiebreaker and advance (their VP stays untouched):`}
                    </p>
                  </div>
                </div>
                <div
                  className="flex flex-wrap gap-2"
                  role="group"
                  aria-label="Pick tiebreaker winner"
                >
                  {rawTieCheck.tiedPlayerIds.map((pid) => {
                    const pl = playerById.get(pid);
                    const picked = tiebreakerWinners[pid] === true;
                    return (
                      <button
                        key={pid}
                        type="button"
                        aria-pressed={picked}
                        onClick={() => handleToggleTiebreaker(pid)}
                        className={cn(
                          'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors',
                          picked
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'bg-card text-foreground border-border hover:bg-muted',
                        )}
                      >
                        {picked && <Trophy className="h-3.5 w-3.5" />}
                        <span>{pl?.display_name ?? pid}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Mode 1: Individual VP */}
            {table.scoring_type === 'individual_vp' && (
              <div className="space-y-2.5">
                {table.players.map((p) => {
                  const res = previewByPlayer.get(p.player_id);
                  return (
                    <div
                      key={p.player_id}
                      className="rounded-lg border bg-card p-3 flex items-center gap-3"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-sm truncate">{p.display_name}</div>
                        <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                          {res ? (
                            <>
                              <span>{formatTableRank(res.table_rank)}</span>
                              {res.bonus_awarded && (
                                <span className="inline-flex items-center gap-0.5 text-primary font-medium">
                                  ★ +{formatScore(config.bonus_points)} bonus
                                </span>
                              )}
                            </>
                          ) : (
                            <span>Awaiting VP</span>
                          )}
                        </div>
                      </div>
                      <div className="w-24">
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="VP"
                          aria-label={`${p.display_name} VP`}
                          value={vpText[p.player_id] ?? ''}
                          onChange={(e) => {
                            setVpText((prev) => ({ ...prev, [p.player_id]: e.target.value }));
                            setTiebreakerWinners({});
                          }}
                          className="text-right font-medium"
                        />
                      </div>
                      <div className="w-16 text-right shrink-0">
                        <div className="text-[11px] text-muted-foreground">Score</div>
                        <div
                          className="text-sm font-semibold"
                          data-testid={`preview-score-${p.player_id}`}
                        >
                          {res ? formatScore(res.round_score) : '—'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Mode 2: Individual Rank */}
            {table.scoring_type === 'individual_rank' && (
              <div className="space-y-3">
                {hasRankTies && (
                  <div className="rounded-md bg-highlight/25 border border-highlight px-3 py-2 text-xs text-foreground">
                    Tie detected — tied players split points using fractional ranks automatically.
                  </div>
                )}
                {table.players.map((p) => {
                  const chosen = manualRanks[p.player_id];
                  const res = previewByPlayer.get(p.player_id);
                  return (
                    <div key={p.player_id} className="rounded-lg border bg-card p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-sm truncate">{p.display_name}</div>
                          {res && (
                            <div className="text-xs text-muted-foreground flex items-center gap-2">
                              <span>Rank {formatTableRank(res.table_rank)}</span>
                              {res.effective_vp !== null && (
                                <span>· Synth VP {formatScore(res.effective_vp)}</span>
                              )}
                              {res.bonus_awarded && (
                                <span className="text-primary font-medium">★ Bonus</span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[11px] text-muted-foreground">Score</div>
                          <div
                            className="text-sm font-semibold"
                            data-testid={`preview-score-${p.player_id}`}
                          >
                            {res ? formatScore(res.round_score) : '—'}
                          </div>
                        </div>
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
                                  [p.player_id]: active ? null : rankNum,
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

            {/* Mode 3: Single Winner */}
            {table.scoring_type === 'single_winner' && (
              <div className="space-y-2" role="radiogroup" aria-label="Select table winner">
                {table.players.map((p) => {
                  const isWin = winners[p.player_id] === true;
                  const res = previewByPlayer.get(p.player_id);
                  return (
                    <button
                      key={p.player_id}
                      type="button"
                      role="radio"
                      aria-checked={isWin}
                      onClick={() => {
                        const next: Record<string, boolean> = {};
                        for (const pl of table.players) {
                          next[pl.player_id] = pl.player_id === p.player_id;
                        }
                        setWinners(next);
                      }}
                      className={cn(
                        'w-full text-left rounded-lg border p-3.5 min-h-14 flex items-center justify-between gap-3 transition-all',
                        isWin
                          ? 'border-primary bg-primary/10 ring-1 ring-primary'
                          : 'bg-card hover:bg-muted/50',
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0">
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
                        <div className="min-w-0">
                          <div className="font-medium text-sm truncate">{p.display_name}</div>
                          <div className="text-xs text-muted-foreground">
                            {isWin ? 'Winner' : res ? 'Other player' : 'Tap to mark as winner'}
                          </div>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className="text-sm font-semibold"
                          data-testid={`preview-score-${p.player_id}`}
                        >
                          {res ? `${formatScore(res.round_score)} pts` : '—'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Mode 4: Team VP */}
            {table.scoring_type === 'team_vp' && (
              <div className="space-y-4">
                <div className="inline-flex rounded-md border bg-muted/50 p-0.5">
                  <button
                    type="button"
                    aria-pressed={teamMode === 'by_team'}
                    onClick={() => handleSwitchTeamMode('by_team')}
                    className={cn(
                      'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors',
                      teamMode === 'by_team'
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    By Team
                  </button>
                  <button
                    type="button"
                    aria-pressed={teamMode === 'per_player'}
                    onClick={() => handleSwitchTeamMode('per_player')}
                    className={cn(
                      'px-3 py-1.5 text-xs font-medium rounded-sm transition-colors',
                      teamMode === 'per_player'
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    Per Player
                  </button>
                </div>

                {teamMode === 'by_team' ? (
                  <>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                          1. Assign players to teams
                        </Label>
                        {teamNames.length < table.players.length && (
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
                      {table.players.map((p) => {
                        const assigned = playerTeam[p.player_id] ?? teamNames[0] ?? 'Team 1';
                        const res = previewByPlayer.get(p.player_id);
                        return (
                          <div
                            key={p.player_id}
                            className="rounded-lg border bg-card p-3 space-y-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-sm truncate">
                                {p.display_name}
                              </span>
                              <div className="flex items-center gap-2 text-xs shrink-0">
                                {res && (
                                  <>
                                    <span className="text-muted-foreground">
                                      {formatTableRank(res.table_rank)}
                                    </span>
                                    {res.bonus_awarded && (
                                      <span className="text-primary font-medium">★</span>
                                    )}
                                    <span
                                      className="font-semibold text-sm"
                                      data-testid={`preview-score-${p.player_id}`}
                                    >
                                      {formatScore(res.round_score)}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {teamNames.map((tName) => {
                                const active = assigned === tName;
                                return (
                                  <button
                                    key={tName}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() =>
                                      setPlayerTeam((prev) => ({
                                        ...prev,
                                        [p.player_id]: tName,
                                      }))
                                    }
                                    className={cn(
                                      'px-2.5 py-1 rounded-md text-xs font-medium border transition-colors',
                                      active
                                        ? 'bg-primary text-primary-foreground border-primary'
                                        : 'bg-background hover:bg-muted border-border',
                                    )}
                                  >
                                    {tName}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                        2. Enter each team’s VP
                      </Label>
                      {activeTeamsInUse.map((tName) => {
                        const members = table.players
                          .filter((p) => (playerTeam[p.player_id] ?? teamNames[0]) === tName)
                          .map((p) => p.display_name);
                        return (
                          <div
                            key={tName}
                            className="rounded-lg border bg-card p-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-sm flex items-center gap-1.5">
                                <Users className="h-3.5 w-3.5 text-muted-foreground" />
                                {tName}
                              </div>
                              <div className="text-xs text-muted-foreground truncate">
                                {members.join(', ')}
                              </div>
                            </div>
                            <div className="w-24">
                              <Input
                                type="text"
                                inputMode="decimal"
                                placeholder="Team VP"
                                aria-label={`${tName} VP`}
                                value={teamVpText[tName] ?? ''}
                                onChange={(e) => {
                                  setTeamVpText((prev) => ({
                                    ...prev,
                                    [tName]: e.target.value,
                                  }));
                                  setTiebreakerWinners({});
                                }}
                                className="text-right font-medium"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2.5">
                    {table.players.map((p) => {
                      const res = previewByPlayer.get(p.player_id);
                      return (
                        <div
                          key={p.player_id}
                          className="rounded-lg border bg-card p-3 flex items-center gap-3"
                        >
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-sm truncate">{p.display_name}</div>
                            <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2">
                              {res ? (
                                <>
                                  <span>{formatTableRank(res.table_rank)}</span>
                                  {res.bonus_awarded && (
                                    <span className="text-primary font-medium">★ Bonus</span>
                                  )}
                                </>
                              ) : (
                                <span>Awaiting VP</span>
                              )}
                            </div>
                          </div>
                          <div className="w-24">
                            <Input
                              type="text"
                              inputMode="decimal"
                              placeholder="VP"
                              aria-label={`${p.display_name} VP`}
                              value={vpText[p.player_id] ?? ''}
                              onChange={(e) => {
                                setVpText((prev) => ({
                                  ...prev,
                                  [p.player_id]: e.target.value,
                                }));
                                setTiebreakerWinners({});
                              }}
                              className="text-right font-medium"
                            />
                          </div>
                          <div className="w-16 text-right shrink-0">
                            <div className="text-[11px] text-muted-foreground">Score</div>
                            <div
                              className="text-sm font-semibold"
                              data-testid={`preview-score-${p.player_id}`}
                            >
                              {res ? formatScore(res.round_score) : '—'}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Mode 5: Team Win / Loss */}
            {table.scoring_type === 'team_win_loss' && (
              <div className="space-y-2.5">
                {preview && !preview.ok && (
                  <div className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                    {preview.error}
                  </div>
                )}
                <div className="space-y-2" role="group" aria-label="Select winning team players">
                  {table.players.map((p) => {
                    const isWin = winners[p.player_id] === true;
                    const res = previewByPlayer.get(p.player_id);
                    return (
                      <button
                        key={p.player_id}
                        type="button"
                        role="checkbox"
                        aria-checked={isWin}
                        onClick={() =>
                          setWinners((prev) => ({
                            ...prev,
                            [p.player_id]: !prev[p.player_id],
                          }))
                        }
                        className={cn(
                          'w-full text-left rounded-lg border p-3.5 min-h-14 flex items-center justify-between gap-3 transition-all',
                          isWin
                            ? 'border-primary bg-primary/10 ring-1 ring-primary'
                            : 'bg-card hover:bg-muted/50',
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0">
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
                          <div className="min-w-0">
                            <div className="font-medium text-sm truncate">{p.display_name}</div>
                            <div className="text-xs text-muted-foreground">
                              {isWin ? 'Winning team' : 'Losing team'}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div
                            className="text-sm font-semibold"
                            data-testid={`preview-score-${p.player_id}`}
                          >
                            {res ? `${formatScore(res.round_score)} pts` : '—'}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Optional table notes */}
            <div className="pt-3 border-t border-[#E8DECF] space-y-1.5">
              <Label htmlFor="table-score-notes">
                Note (optional)
              </Label>
              <Input
                id="table-score-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Tie-breaker, rule ruling…"
              />
            </div>
          </div>

          <div
            className="border-t border-[#E8DECF] bg-white px-4 md:px-6 py-3 flex items-center justify-between gap-2 shrink-0"
            style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
          >
            <div>
              {table.scored_at && format !== 'open_play' && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => setConfirmClearOpen(true)}
                  disabled={saving || clearing}
                >
                  <Trash2 className="h-4 w-4" /> Clear scores
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2 ml-auto">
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
                disabled={saving || !preview?.ok}
              >
                {saving ? 'Saving…' : 'Save Scores'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <Dialog open={confirmClearOpen} onOpenChange={setConfirmClearOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear Table {table.table_number} scores?</DialogTitle>
          </DialogHeader>
          <p className="text-[14px] text-[#5E574C] leading-relaxed">
            This removes all entered scores for {table.game_title} in Round{' '}
            {table.round_number} and recalculates tournament standings.
          </p>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setConfirmClearOpen(false)}
              disabled={clearing}
            >
              Keep scores
            </Button>
            <Button
              variant="destructive"
              onClick={handleClearScores}
              disabled={clearing}
            >
              {clearing ? 'Clearing…' : 'Clear scores'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
