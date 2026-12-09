import { Fragment, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Link2,
  Sparkles,
  Trophy,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { fetchAdmin, showApiError } from '@/lib/api';
import {
  formatKnockoutPlacement,
  formatOrdinal,
  formatScore,
  formatStandingsForWhatsApp,
  formatTableRank,
  normalizeConfigForFormat,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type {
  RoundScoreSummary,
  StandingRow,
  TournamentDetailPayload,
  TournamentFormat,
  TournamentRoundRecord,
} from '@/lib/types';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';
const PUBLIC_LEADERBOARD_BASE = 'https://boardgamecompany.in/leaderboard';

interface Props {
  detail: TournamentDetailPayload;
  onDetailChange: (next: TournamentDetailPayload) => void;
}

function rankBadgeStyle(rank: number): string {
  if (rank === 1) return 'bg-amber-100 text-amber-900 border-amber-300 font-bold';
  if (rank === 2) return 'bg-slate-100 text-slate-800 border-slate-300 font-semibold';
  if (rank === 3) return 'bg-orange-100 text-orange-900 border-orange-300 font-semibold';
  return 'bg-muted/60 text-muted-foreground border-transparent font-medium';
}

function formatOutcome(rs: RoundScoreSummary): string {
  if (rs.raw_vp !== null && rs.raw_vp !== undefined) {
    const teamPart = rs.team_label ? ` (${rs.team_label})` : '';
    return `${formatScore(rs.raw_vp)} VP${teamPart}`;
  }
  if (rs.manual_rank !== null && rs.manual_rank !== undefined) {
    return `Place ${formatOrdinal(rs.manual_rank)}`;
  }
  if (rs.is_winner !== null && rs.is_winner !== undefined) {
    return rs.is_winner ? 'Winner' : 'Other';
  }
  return '—';
}

function KnockoutPlacementBadge({ row }: { row: StandingRow }) {
  const status = row.elimination_status;
  const label = formatKnockoutPlacement(row);

  if (status === 'champion') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 text-amber-950 px-2 py-0.5 text-xs font-semibold">
        🏆 Champion
      </span>
    );
  }
  if (status === 'runner_up') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-300 text-slate-900 px-2 py-0.5 text-xs font-semibold">
        🥈 Runner-Up
      </span>
    );
  }
  if (status === 'active') {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-100 text-emerald-900 px-2 py-0.5 text-xs font-medium">
        {label}
      </span>
    );
  }
  if (status === 'losers_bracket') {
    return (
      <span className="inline-flex items-center rounded-full bg-orange-100 text-orange-900 px-2 py-0.5 text-xs font-medium">
        Losers Bracket
      </span>
    );
  }
  return (
    <Badge variant="outline" className="text-xs font-normal text-muted-foreground">
      {label}
    </Badge>
  );
}

function HillTableBadge({ tableNumber }: { tableNumber: number | null | undefined }) {
  if (tableNumber === null || tableNumber === undefined) {
    return <span className="text-muted-foreground">—</span>;
  }
  if (tableNumber === 1) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 text-amber-950 px-2 py-0.5 text-xs font-semibold whitespace-nowrap">
        👑 Table 1
      </span>
    );
  }
  return (
    <Badge variant="outline" className="text-xs font-normal whitespace-nowrap">
      Table {tableNumber}
    </Badge>
  );
}

function OpenPlayStatusBadge({ row }: { row: StandingRow }) {
  if (row.qualified === false) {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-100 text-amber-900 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap">
        {row.tiebreaker_label || 'Unqualified'}
      </span>
    );
  }
  if (row.tiebreaker_label) {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap">
        {row.tiebreaker_label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap">
      Qualified
    </span>
  );
}

function shortRoundColumnLabel(
  round: TournamentRoundRecord,
  format: TournamentFormat,
  includeFinalTable: boolean,
): { text: string; isFinal: boolean } {
  const isFinal = Boolean(round.meta?.is_final);
  if (format === 'single_game_open') {
    if (isFinal) return { text: 'Final', isFinal: true };
    if (includeFinalTable || round.meta?.label?.toLowerCase().startsWith('heat')) {
      return { text: `H${round.round_number}`, isFinal: false };
    }
    return { text: `R${round.round_number}`, isFinal: false };
  }
  if (format === 'round_robin') {
    if (round.meta?.logical_round && round.meta?.wave) {
      return { text: `R${round.meta.logical_round}·W${round.meta.wave}`, isFinal: false };
    }
    return { text: `R${round.meta?.logical_round ?? round.round_number}`, isFinal: false };
  }
  return { text: `R${round.round_number}`, isFinal };
}

function PlayerBreakdown({
  row,
  format,
  showCountedColumn,
}: {
  row: StandingRow;
  format: TournamentFormat;
  showCountedColumn: boolean;
}) {
  if (row.round_scores.length === 0) {
    return (
      <div className="text-xs text-muted-foreground py-2">
        No scored {format === 'open_play' ? 'games' : 'rounds'} recorded for {row.display_name} yet.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted-foreground border-b">
            <th className="py-1.5 pr-3 font-medium">
              {format === 'open_play' ? 'Game' : 'Round'}
            </th>
            {format !== 'open_play' && <th className="py-1.5 pr-3 font-medium">Table</th>}
            <th className="py-1.5 pr-3 font-medium">Title</th>
            <th className="py-1.5 pr-3 font-medium">VP / Outcome</th>
            <th className="py-1.5 pr-3 font-medium">Rank</th>
            <th className="py-1.5 pr-3 font-medium">Bonus</th>
            {showCountedColumn && <th className="py-1.5 pr-3 font-medium">Counted</th>}
            <th className="py-1.5 text-right font-medium">Score</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {row.round_scores.map((rs, idx) => {
            const isDropped = showCountedColumn && rs.counted === false;
            return (
              <tr
                key={`${row.player_id}-r${rs.round_number}-${idx}`}
                className={cn(isDropped && 'opacity-60')}
              >
                <td className="py-1.5 pr-3 font-medium whitespace-nowrap">
                  {rs.round_label?.trim() ||
                    (format === 'open_play' ? `#${rs.round_number}` : `R${rs.round_number}`)}
                </td>
                {format !== 'open_play' && (
                  <td className="py-1.5 pr-3 text-muted-foreground whitespace-nowrap">
                    {rs.table_number ? `Table ${rs.table_number}` : '—'}
                  </td>
                )}
                <td className="py-1.5 pr-3">{rs.game_title || '—'}</td>
                <td className="py-1.5 pr-3 text-muted-foreground">{formatOutcome(rs)}</td>
                <td className="py-1.5 pr-3">{formatTableRank(rs.table_rank)}</td>
                <td className="py-1.5 pr-3">
                  {rs.bonus_awarded ? (
                    <span className="inline-flex items-center gap-0.5 text-primary font-medium">
                      <Sparkles className="h-3 w-3" /> Yes
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                {showCountedColumn && (
                  <td className="py-1.5 pr-3">
                    {rs.counted === false ? (
                      <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                        Dropped
                      </Badge>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-emerald-100 text-emerald-900 px-1.5 py-0.25 text-[10px] font-medium">
                        Counted
                      </span>
                    )}
                  </td>
                )}
                <td className="py-1.5 text-right font-semibold">
                  {formatScore(rs.round_score)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function TournamentLeaderboardTab({ detail, onDetailChange }: Props) {
  const format = detail.tournament.format;
  const isOpenPlay = format === 'open_play';
  const isRoundRobin = format === 'round_robin';
  const isKoth = format === 'king_of_the_hill';
  const isKnockout = format === 'knockout';
  const isSingleGameOpen = format === 'single_game_open';

  const openPlayCfg = useMemo(
    () => (isOpenPlay ? normalizeConfigForFormat('open_play', detail.tournament.config) : null),
    [isOpenPlay, detail.tournament.config],
  );
  const sgoCfg = useMemo(
    () =>
      isSingleGameOpen
        ? normalizeConfigForFormat('single_game_open', detail.tournament.config)
        : null,
    [isSingleGameOpen, detail.tournament.config],
  );

  const showOpenPlayCounted = Boolean(
    openPlayCfg && (openPlayCfg.best_k_games !== null || !openPlayCfg.allow_repeat_games),
  );

  const [expandedPlayerId, setExpandedPlayerId] = useState<string | null>(null);
  const [updatingPublic, setUpdatingPublic] = useState(false);
  const [completing, setCompleting] = useState(false);

  const activePlayerCount = useMemo(
    () => detail.players.filter((p) => p.is_active).length,
    [detail.players],
  );

  const roundsTotal = detail.rounds.length;
  const roundsCompleted = useMemo(
    () =>
      detail.rounds.filter((r) => r.tables_total > 0 && r.tables_scored === r.tables_total)
        .length,
    [detail.rounds],
  );
  const tablesTotal = useMemo(
    () => detail.rounds.reduce((sum, r) => sum + r.tables_total, 0),
    [detail.rounds],
  );
  const tablesScored = useMemo(
    () => detail.rounds.reduce((sum, r) => sum + r.tables_scored, 0),
    [detail.rounds],
  );

  const visibleStandings = useMemo(
    () => detail.standings.filter((row) => row.is_active || row.rounds_played > 0),
    [detail.standings],
  );

  const qualifiedCount = useMemo(
    () => visibleStandings.filter((row) => row.is_active && row.qualified !== false).length,
    [visibleStandings],
  );

  const leader = useMemo(() => {
    if (tablesScored === 0 || visibleStandings.length === 0) return null;
    return visibleStandings[0];
  }, [tablesScored, visibleStandings]);

  const sortedRounds = useMemo(
    () => [...detail.rounds].sort((a, b) => a.round_number - b.round_number),
    [detail.rounds],
  );

  // Round columns shown in desktop table
  const visibleRoundColumns = useMemo(() => {
    if (isOpenPlay || isKnockout) return [];
    if ((isRoundRobin || isKoth) && sortedRounds.length > 10) return [];
    return sortedRounds;
  }, [isOpenPlay, isKnockout, isRoundRobin, isKoth, sortedRounds]);

  const allScored = tablesTotal > 0 && tablesScored === tablesTotal;
  const canMarkCompleted =
    detail.tournament.status !== 'completed' &&
    detail.tournament.status !== 'cancelled' &&
    (isOpenPlay
      ? tablesScored > 0
      : allScored && !detail.next_round?.available);

  async function handleCopyStandings() {
    const text = formatStandingsForWhatsApp(
      detail.tournament.name,
      visibleStandings,
      roundsCompleted,
      roundsTotal,
      { format, tablesScored },
    );
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Standings copied for WhatsApp');
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  const publicUrl = `${PUBLIC_LEADERBOARD_BASE}?tournament=${detail.tournament.id}`;

  async function handleCopyPublicLink() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      toast.success('Public leaderboard link copied');
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  async function handleTogglePublic(next: boolean) {
    setUpdatingPublic(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_public: next }),
        },
      );
      onDetailChange(updated);
      toast.success(
        next
          ? 'Published to boardgamecompany.in/leaderboard'
          : 'Hidden from public leaderboard',
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setUpdatingPublic(false);
    }
  }

  async function handleMarkCompleted() {
    setCompleting(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: 'completed' }),
        },
      );
      onDetailChange(updated);
      toast.success('Tournament marked completed');
    } catch (err) {
      showApiError(err);
    } finally {
      setCompleting(false);
    }
  }

  function toggleExpand(playerId: string) {
    setExpandedPlayerId((prev) => (prev === playerId ? null : playerId));
  }

  // Compute desktop colSpan dynamically for expanded breakdown rows
  const desktopColSpan = useMemo(() => {
    if (isOpenPlay) return 6; // Rank, Player, Games, Wins, Status, Total Score
    if (isKnockout) return 5; // Rank, Player, Stage/Placement, Wins, Losses
    if (isRoundRobin) return 5 + visibleRoundColumns.length; // Rank, Player, [rounds], W-D-L, SB, Total Score
    if (isKoth) return 5 + visibleRoundColumns.length; // Rank, Player, Table, [rounds], Table Wins, Total Score
    return 4 + visibleRoundColumns.length; // Rank, Player, [rounds], Table Wins, Total Score
  }, [isOpenPlay, isKnockout, isRoundRobin, isKoth, visibleRoundColumns.length]);

  return (
    <div className="space-y-4">
      {/* Top KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">Active Players</div>
            <div className="text-2xl font-semibold mt-1">{activePlayerCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">
              {isOpenPlay ? 'Games Logged' : 'Rounds Completed'}
            </div>
            <div className="text-2xl font-semibold mt-1">
              {isOpenPlay
                ? tablesScored
                : roundsTotal > 0
                  ? `${roundsCompleted} / ${roundsTotal}`
                  : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">
              {isOpenPlay
                ? openPlayCfg && openPlayCfg.min_games_to_qualify > 0
                  ? 'Qualified Players'
                  : 'Games in Pool'
                : 'Tables Scored'}
            </div>
            <div className="text-2xl font-semibold mt-1">
              {isOpenPlay
                ? openPlayCfg && openPlayCfg.min_games_to_qualify > 0
                  ? `${qualifiedCount} / ${activePlayerCount}`
                  : detail.games.length
                : tablesTotal > 0
                  ? `${tablesScored} / ${tablesTotal}`
                  : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground flex items-center gap-1">
              <Trophy className="h-3.5 w-3.5 text-primary" />{' '}
              {isKnockout && leader?.elimination_status === 'champion'
                ? 'Champion'
                : 'Current Leader'}
            </div>
            <div className="text-lg font-semibold mt-1 truncate" title={leader?.display_name}>
              {leader ? leader.display_name : '—'}
            </div>
            {leader && (
              <div className="text-xs text-muted-foreground">
                {isKnockout
                  ? `${formatKnockoutPlacement(leader)} · ${leader.table_wins}W`
                  : `${formatScore(leader.total_score)} pts · ${leader.table_wins}W`}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Action bar */}
      <div className="rounded-lg border bg-card p-3 space-y-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={handleCopyStandings}>
            <Copy className="h-3.5 w-3.5 mr-1.5" /> Copy for WhatsApp
          </Button>
          <Button asChild variant="outline" size="sm">
            <a
              href={`${API_BASE}/api/admin/tournaments/${detail.tournament.id}/export`}
              download
            >
              <Download className="h-3.5 w-3.5 mr-1.5" /> Export CSV
            </a>
          </Button>
          {canMarkCompleted && (
            <Button size="sm" onClick={handleMarkCompleted} disabled={completing}>
              <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
              {completing ? 'Completing…' : 'Mark Completed'}
            </Button>
          )}
        </div>

        <div className="border-t pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Switch
              id="leaderboard-public-switch"
              checked={detail.tournament.is_public}
              onCheckedChange={handleTogglePublic}
              disabled={updatingPublic}
              className="mt-0.5"
            />
            <div>
              <Label
                htmlFor="leaderboard-public-switch"
                className="text-xs font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                Publish on boardgamecompany.in/leaderboard
              </Label>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Shows tables &amp; live standings publicly for Scheduled, In Progress, and Completed tournaments.
              </p>
            </div>
          </div>

          {detail.tournament.is_public && (
            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <Button asChild variant="outline" size="sm">
                <a href={publicUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                  Open public page
                </a>
              </Button>
              <Button variant="outline" size="sm" onClick={handleCopyPublicLink}>
                <Link2 className="h-3.5 w-3.5 mr-1.5" />
                Copy link
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Standings List / Table */}
      {visibleStandings.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">
          No players on the leaderboard yet.
        </div>
      ) : (
        <>
          {/* Mobile expandable cards */}
          <div className="md:hidden space-y-2">
            {visibleStandings.map((row) => {
              const expanded = expandedPlayerId === row.player_id;
              const byRound = new Map(row.round_scores.map((r) => [r.round_number, r]));
              const losses = row.losses ?? Math.max(0, row.rounds_played - row.table_wins);

              return (
                <div key={row.player_id} className="rounded-lg border bg-card overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleExpand(row.player_id)}
                    aria-expanded={expanded}
                    className="w-full text-left p-3 flex items-center gap-3 hover:bg-muted/30"
                  >
                    <span
                      className={cn(
                        'inline-flex items-center justify-center h-7 w-7 rounded-full border text-xs shrink-0',
                        rankBadgeStyle(row.rank),
                      )}
                    >
                      {row.rank}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="font-semibold text-sm truncate flex items-center gap-1.5 flex-wrap">
                        <span className="truncate">{row.display_name}</span>
                        {!row.is_active && (
                          <Badge variant="outline" className="text-[10px] font-normal">
                            Excluded
                          </Badge>
                        )}
                        {isKoth && <HillTableBadge tableNumber={row.current_table_number} />}
                        {isSingleGameOpen && row.tiebreaker_label && (
                          <Badge
                            variant="outline"
                            className="text-[10px] border-amber-300 bg-amber-50 text-amber-900"
                          >
                            {row.tiebreaker_label}
                          </Badge>
                        )}
                      </div>

                      <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2 flex-wrap">
                        {isKnockout ? (
                          <KnockoutPlacementBadge row={row} />
                        ) : isOpenPlay ? (
                          <>
                            <span>
                              {row.rounds_played} {row.rounds_played === 1 ? 'game' : 'games'} ·{' '}
                              {row.table_wins}W
                            </span>
                            <OpenPlayStatusBadge row={row} />
                          </>
                        ) : isRoundRobin ? (
                          <>
                            <span>
                              {row.table_wins}W–{row.ties ?? 0}D–{row.losses ?? 0}L
                            </span>
                            <span>SB: {formatScore(row.tiebreaker_value ?? 0)}</span>
                          </>
                        ) : (
                          <>
                            <span>{row.table_wins}W</span>
                            {row.bonus_count > 0 && (
                              <span className="text-primary">{row.bonus_count}★</span>
                            )}
                            {visibleRoundColumns.length > 0 && (
                              <span>
                                {visibleRoundColumns
                                  .map((r) => {
                                    const rs = byRound.get(r.round_number);
                                    const col = shortRoundColumnLabel(
                                      r,
                                      format,
                                      Boolean(sgoCfg?.include_final_table),
                                    );
                                    return rs
                                      ? `${col.text}: ${formatScore(rs.round_score)}${rs.bonus_awarded ? '★' : ''}`
                                      : `${col.text}: —`;
                                  })
                                  .join(' · ')}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0 flex items-center gap-1.5">
                      {isKnockout ? (
                        <div>
                          <div className="text-sm font-bold">
                            {row.table_wins}W–{losses}L
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="text-base font-bold">
                            {formatScore(row.total_score)}
                          </div>
                          <div className="text-[10px] text-muted-foreground">pts</div>
                        </div>
                      )}
                      {expanded ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                    </div>
                  </button>
                  {expanded && (
                    <div className="border-t bg-muted/20 px-3 py-2.5">
                      <PlayerBreakdown
                        row={row}
                        format={format}
                        showCountedColumn={showOpenPlayCounted}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop standings table */}
          <div className="hidden md:block rounded-md border bg-card overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16">Rank</TableHead>
                  <TableHead>Player</TableHead>

                  {isKoth && <TableHead className="w-28">Table</TableHead>}

                  {isKnockout && (
                    <>
                      <TableHead>Stage / Placement</TableHead>
                      <TableHead className="text-right w-20">Wins</TableHead>
                      <TableHead className="text-right w-20">Losses</TableHead>
                    </>
                  )}

                  {isOpenPlay && (
                    <>
                      <TableHead className="text-right w-20">Games</TableHead>
                      <TableHead className="text-right w-20">Wins</TableHead>
                      <TableHead className="w-32">Status</TableHead>
                      <TableHead className="text-right w-28">Total Score</TableHead>
                    </>
                  )}

                  {!isOpenPlay && !isKnockout && (
                    <>
                      {visibleRoundColumns.map((r) => {
                        const col = shortRoundColumnLabel(
                          r,
                          format,
                          Boolean(sgoCfg?.include_final_table),
                        );
                        return (
                          <TableHead
                            key={r.id}
                            className={cn(
                              'text-right w-20',
                              col.isFinal && 'text-amber-800 font-semibold bg-amber-50/50',
                            )}
                          >
                            {col.text}
                          </TableHead>
                        );
                      })}
                      {isRoundRobin ? (
                        <>
                          <TableHead className="text-right w-24">W–D–L</TableHead>
                          <TableHead className="text-right w-20" title="Sonneborn–Berger tiebreaker">
                            SB
                          </TableHead>
                        </>
                      ) : (
                        <TableHead className="text-right w-24">Table Wins</TableHead>
                      )}
                      <TableHead className="text-right w-28">Total Score</TableHead>
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleStandings.map((row) => {
                  const expanded = expandedPlayerId === row.player_id;
                  const byRound = new Map(row.round_scores.map((r) => [r.round_number, r]));
                  const losses = row.losses ?? Math.max(0, row.rounds_played - row.table_wins);

                  return (
                    <Fragment key={row.player_id}>
                      <TableRow
                        onClick={() => toggleExpand(row.player_id)}
                        className="cursor-pointer hover:bg-muted/40"
                      >
                        <TableCell>
                          <span
                            className={cn(
                              'inline-flex items-center justify-center h-6 min-w-6 px-1.5 rounded-full border text-xs',
                              rankBadgeStyle(row.rank),
                            )}
                          >
                            {row.rank}
                          </span>
                        </TableCell>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            )}
                            <span>{row.display_name}</span>
                            {!row.is_active && (
                              <Badge variant="outline" className="text-[10px] font-normal">
                                Excluded
                              </Badge>
                            )}
                            {isSingleGameOpen && row.tiebreaker_label && (
                              <Badge
                                variant="outline"
                                className="text-[10px] border-amber-300 bg-amber-50 text-amber-900"
                              >
                                {row.tiebreaker_label}
                              </Badge>
                            )}
                          </div>
                        </TableCell>

                        {isKoth && (
                          <TableCell>
                            <HillTableBadge tableNumber={row.current_table_number} />
                          </TableCell>
                        )}

                        {isKnockout && (
                          <>
                            <TableCell>
                              <KnockoutPlacementBadge row={row} />
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.table_wins}
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-muted-foreground">
                              {losses}
                            </TableCell>
                          </>
                        )}

                        {isOpenPlay && (
                          <>
                            <TableCell className="text-right tabular-nums">
                              {row.rounds_played}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.table_wins}
                            </TableCell>
                            <TableCell>
                              <OpenPlayStatusBadge row={row} />
                            </TableCell>
                            <TableCell className="text-right font-bold tabular-nums">
                              {formatScore(row.total_score)}
                            </TableCell>
                          </>
                        )}

                        {!isOpenPlay && !isKnockout && (
                          <>
                            {visibleRoundColumns.map((r) => {
                              const rs = byRound.get(r.round_number);
                              const isFinal = Boolean(r.meta?.is_final);
                              return (
                                <TableCell
                                  key={r.id}
                                  className={cn(
                                    'text-right tabular-nums',
                                    isFinal && 'bg-amber-50/40 font-medium',
                                  )}
                                >
                                  {rs ? (
                                    <span className="inline-flex items-center justify-end gap-0.5">
                                      {formatScore(rs.round_score)}
                                      {rs.bonus_awarded && (
                                        <span className="text-primary" title="Bonus awarded">
                                          ★
                                        </span>
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground">—</span>
                                  )}
                                </TableCell>
                              );
                            })}
                            {isRoundRobin ? (
                              <>
                                <TableCell className="text-right tabular-nums whitespace-nowrap">
                                  {row.table_wins}–{row.ties ?? 0}–{row.losses ?? 0}
                                </TableCell>
                                <TableCell className="text-right tabular-nums text-muted-foreground">
                                  {formatScore(row.tiebreaker_value ?? 0)}
                                </TableCell>
                              </>
                            ) : (
                              <TableCell className="text-right tabular-nums">
                                {row.table_wins}
                              </TableCell>
                            )}
                            <TableCell className="text-right font-bold tabular-nums">
                              {formatScore(row.total_score)}
                            </TableCell>
                          </>
                        )}
                      </TableRow>
                      {expanded && (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={desktopColSpan} className="p-4">
                            <PlayerBreakdown
                              row={row}
                              format={format}
                              showCountedColumn={showOpenPlayCounted}
                            />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}
    </div>
  );
}
